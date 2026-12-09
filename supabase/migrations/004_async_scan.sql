-- 004: 영수증 비동기 분석. 이미 schema.sql을 실행한 DB에서 한 번 실행 (SQL Editor → New query → Run).
-- 여러 번 실행해도 안전하다.

-- 사진만 올린 지출은 분석이 끝날 때까지 금액이 없다
alter table public.expenses alter column amount drop not null;

alter table public.expenses
  -- 사람이 넣은 금액이면 true: 분석 결과로 금액·통화·날짜를 덮어쓰지 않는다
  add column if not exists amount_manual boolean not null default true,
  -- none: 분석 안 함 · pending: 대기 · scanning: 분석 중 · done: 완료 · needs_review: 확인 필요
  add column if not exists scan_status text not null default 'none',
  add column if not exists scan_attempts integer not null default 0,
  -- 다음 시도 시각 (지수 백오프)
  add column if not exists scan_next_at timestamptz,
  -- 동시에 두 번 분석하지 않도록 잠금 토큰과 만료 시각
  add column if not exists scan_lock uuid,
  add column if not exists scan_locked_until timestamptz,
  add column if not exists scan_error text,
  add column if not exists scan_result jsonb;

alter table public.expenses drop constraint if exists expenses_scan_status_check;
alter table public.expenses add constraint expenses_scan_status_check
  check (scan_status in ('none', 'pending', 'scanning', 'done', 'needs_review'));

-- 금액은 분석 대기·중·확인 필요일 때만 비어 있을 수 있다
alter table public.expenses drop constraint if exists expenses_amount_or_scan;
alter table public.expenses add constraint expenses_amount_or_scan
  check (amount is not null or scan_status in ('pending', 'scanning', 'needs_review'));

-- 엔화 지출의 환율 필수 조건을 "금액이 있을 때만"으로 바꾼다 (사진만 올렸으면 분석이 끝날 때 채운다).
-- 이전 조건은 이름 없이 만들어져서 정의로 찾아 지운다
do $$
declare c text;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'public.expenses'::regclass and contype = 'c'
       and pg_get_constraintdef(oid) like '%krw_per_jpy_e4 IS NOT NULL%'
       and conname <> 'expenses_rate_check'
  loop
    execute format('alter table public.expenses drop constraint %I', c);
  end loop;
end $$;
alter table public.expenses drop constraint if exists expenses_rate_check;
alter table public.expenses add constraint expenses_rate_check
  check (currency = 'KRW' or krw_per_jpy_e4 is not null or amount is null);

create index if not exists expenses_scan_due_idx on public.expenses (scan_next_at)
  where scan_status in ('pending', 'scanning');

-- 분석할 지출을 잠그고 가져온다. 동시에 불러도 같은 지출을 두 번 주지 않는다 (for update skip locked).
-- 대상: 대기 중이고 차례가 된 것, 또는 분석 중인데 잠금이 만료된 것(중간에 죽은 경우). 시도 횟수 +1.
-- 잠금이 만료됐는데 이미 p_max_attempts번 시도했으면 확인 필요로 넘긴다.
create or replace function public.claim_receipt_scans(
  p_now timestamptz,
  p_lease_seconds integer,
  p_limit integer,
  p_max_attempts integer,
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
     order by x.scan_next_at nulls first
     limit p_limit
     for update skip locked
  )
  update public.expenses x
     set scan_status = 'scanning',
         scan_attempts = x.scan_attempts + 1,
         scan_lock = gen_random_uuid(),
         scan_locked_until = p_now + make_interval(secs => p_lease_seconds)
    from due
   where x.id = due.id
  returning x.id, x.trip_id, x.receipt_path, x.scan_attempts, x.scan_lock;
$$;

-- 함수는 기본으로 누구나 실행할 수 있으므로 막고, 서버(service role)만 허용
revoke all on function public.claim_receipt_scans(timestamptz, integer, integer, integer, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.claim_receipt_scans(timestamptz, integer, integer, integer, uuid, uuid)
  to service_role;
