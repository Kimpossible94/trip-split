-- 006: 보안 리뷰 반영. Supabase 대시보드 → SQL Editor 에 전체를 붙여 넣고 Run. 여러 번 실행해도 안전하다.
--
-- 1) 관리자 로그인 잠금을 함수 하나에서 원자적으로 (판정 + 시도 기록), IP별 5회/15분 + 전역 50회/15분
-- 2) 영수증 사진 경로는 지출 하나에만 (다른 지출의 사진을 가리키지 못하게)
-- 3) 방마다 하루 영수증 분석 시도 상한

-- ---------------------------------------------------------------- 1) 로그인 잠금
alter table public.login_attempts add column if not exists ip text;
create index if not exists login_attempts_ip_idx on public.login_attempts (ip, at desc);

-- 잠겨 있으면 locked_until만, 아니면 '실패'로 미리 기록한 시도 id를 돌려준다.
-- 비밀번호가 맞으면 서버가 그 행을 ok = true로 바꾼다. 서버가 중간에 죽어도 실패로 남는다(안전한 쪽).
-- advisory lock으로 직렬화하므로 동시에 여러 번 틀려도 정확히 한도까지만 통과한다.
create or replace function public.admin_login_begin(
  p_ip text,
  p_now timestamptz,
  p_window_seconds integer,
  p_max_per_ip integer,
  p_max_global integer
)
returns table (attempt_id bigint, locked_until timestamptz)
language plpgsql
set search_path = public
as $$
declare
  v_window interval := make_interval(secs => p_window_seconds);
  v_ip_ok timestamptz;
  v_all_ok timestamptz;
  v_ip_until timestamptz;
  v_all_until timestamptz;
  v_until timestamptz;
  v_id bigint;
begin
  perform pg_advisory_xact_lock(hashtext('trip_split_admin_login'));

  -- 하루 지난 기록은 판단에 쓰지 않으니 정리
  delete from public.login_attempts where at < p_now - interval '1 day';

  -- 성공하면 그 뒤 실패부터 다시 센다
  select max(at) into v_ip_ok from public.login_attempts where ip = p_ip and ok;
  select max(at) into v_all_ok from public.login_attempts where ok;

  -- 창 안의 실패가 한도 이상이면, 한도째 최근 실패가 창 밖으로 나갈 때까지 잠김
  select a.at + v_window into v_ip_until
    from public.login_attempts a
   where a.ip = p_ip and not a.ok and a.at > p_now - v_window and a.at > coalesce(v_ip_ok, '-infinity')
   order by a.at desc
  offset p_max_per_ip - 1 limit 1;

  select a.at + v_window into v_all_until
    from public.login_attempts a
   where not a.ok and a.at > p_now - v_window and a.at > coalesce(v_all_ok, '-infinity')
   order by a.at desc
  offset p_max_global - 1 limit 1;

  v_until := greatest(v_ip_until, v_all_until);
  if v_until is not null and v_until > p_now then
    return query select null::bigint, v_until;
    return;
  end if;

  insert into public.login_attempts (ok, at, ip) values (false, p_now, p_ip) returning id into v_id;
  return query select v_id, null::timestamptz;
end;
$$;

revoke all on function public.admin_login_begin(text, timestamptz, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.admin_login_begin(text, timestamptz, integer, integer, integer)
  to service_role;

-- ---------------------------------------------------------------- 2) 사진 경로는 지출 하나에만
create unique index if not exists expenses_receipt_path_key
  on public.expenses (receipt_path) where receipt_path is not null;

-- ---------------------------------------------------------------- 3) 하루 분석 시도 상한
create table if not exists public.scan_usage (
  trip_id uuid not null references public.trips (id) on delete cascade,
  -- 일본 날짜 기준
  day date not null,
  count integer not null default 0,
  primary key (trip_id, day)
);
alter table public.scan_usage enable row level security;
revoke all on table public.scan_usage from anon, authenticated;
grant all on table public.scan_usage to service_role;

-- 004의 함수를 상한 인자가 있는 것으로 바꾼다 (인자가 달라 겹치지 않게 옛 것은 지운다)
drop function if exists public.claim_receipt_scans(timestamptz, integer, integer, integer, uuid, uuid);

-- 오늘 상한에 닿은 방의 지출은 가져가지 않고 대기로 남긴다 (다음 날 이어서).
-- 동시에 불리면 한 번에 가져가는 개수(p_limit)만큼 넘을 수 있다
create or replace function public.claim_receipt_scans(
  p_now timestamptz,
  p_lease_seconds integer,
  p_limit integer,
  p_max_attempts integer,
  p_daily_cap integer,
  p_trip uuid default null,
  p_expense uuid default null
)
returns table (id uuid, trip_id uuid, receipt_path text, scan_attempts integer, scan_lock uuid)
language sql
set search_path = public
as $$
  update public.expenses x
     set scan_status = 'needs_review', scan_error = 'network', scan_lock = null, scan_locked_until = null
   where x.scan_status = 'scanning'
     and x.scan_locked_until < p_now
     and x.scan_attempts >= p_max_attempts;

  with due as (
    select x.id
      from public.expenses x
     where x.receipt_path is not null
       and ((x.scan_status = 'pending' and x.scan_next_at <= p_now)
         or (x.scan_status = 'scanning' and x.scan_locked_until < p_now))
       and (p_trip is null or x.trip_id = p_trip)
       and (p_expense is null or x.id = p_expense)
       and not exists (
         select 1 from public.scan_usage u
          where u.trip_id = x.trip_id
            and u.day = (p_now at time zone 'Asia/Tokyo')::date
            and u.count >= p_daily_cap)
     order by x.scan_next_at nulls first
     limit p_limit
     for update skip locked
  ),
  claimed as (
    update public.expenses x
       set scan_status = 'scanning',
           scan_attempts = x.scan_attempts + 1,
           scan_lock = gen_random_uuid(),
           scan_locked_until = p_now + make_interval(secs => p_lease_seconds)
      from due
     where x.id = due.id
    returning x.id, x.trip_id, x.receipt_path, x.scan_attempts, x.scan_lock
  ),
  usage as (
    insert into public.scan_usage (trip_id, day, count)
    select c.trip_id, (p_now at time zone 'Asia/Tokyo')::date, count(*) from claimed c group by c.trip_id
    on conflict (trip_id, day) do update set count = public.scan_usage.count + excluded.count
  )
  select * from claimed;
$$;

revoke all on function public.claim_receipt_scans(timestamptz, integer, integer, integer, integer, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.claim_receipt_scans(timestamptz, integer, integer, integer, integer, uuid, uuid)
  to service_role;
