-- 007: 일자별 환율, 송금 완료 기록. Supabase 대시보드 → SQL Editor 에 전체를 붙여 넣고 Run. 여러 번 실행해도 안전하다.
-- (006 다음에 실행)

-- ---------------------------------------------------------------- 1) 일자별 환율
-- 사람이 직접 고친 환율이면 true: 날짜가 바뀌거나 영수증 분석이 끝나도 자동 환율로 덮어쓰지 않는다
alter table public.expenses add column if not exists rate_manual boolean not null default false;

-- 지출 날짜 → 그 날짜의 JPY→KRW 환율 (Frankfurter, 주말·휴일이면 직전 공표일 값). 이미 지난 날짜만 저장한다
create table if not exists public.fx_rates (
  day date primary key,
  -- 1엔 = ?원 의 10^4 배 정수
  krw_per_jpy_e4 integer not null check (krw_per_jpy_e4 > 0),
  -- 실제 환율이 공표된 날 (주말이면 금요일 등)
  rate_date date not null,
  fetched_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- 2) 송금 완료 기록
-- 금액은 기록할 때의 스냅샷. 이후 지출이 바뀌면 남은 송금은 (정산 차액 − 기록된 송금)으로 다시 계산한다
create table if not exists public.settlement_payments (
  id uuid primary key,
  trip_id uuid not null references public.trips (id) on delete cascade,
  -- 송금 기록이 있는 멤버는 지우지 못한다
  from_member uuid not null references public.members (id) on delete restrict,
  to_member uuid not null references public.members (id) on delete restrict,
  amount_krw integer not null check (amount_krw > 0),
  -- sent: 보낸 사람이 '보냈어요' · received: 받는 사람이 '받았어요'
  status text not null check (status in ('sent', 'received')),
  created_at timestamptz not null default now(),
  received_at timestamptz,
  check (from_member <> to_member),
  check ((status = 'received') = (received_at is not null))
);
create index if not exists settlement_payments_trip_idx on public.settlement_payments (trip_id, created_at);

-- '보냈어요' 기록: 서버가 계산할 때 본 송금 기록(id 목록의 md5)이 그대로일 때만 넣는다.
-- 같은 송금을 두 번 누르거나 두 사람이 동시에 눌러도 한 번만 기록된다
create or replace function public.insert_settlement_payment(
  p_id uuid,
  p_trip uuid,
  p_from uuid,
  p_to uuid,
  p_amount integer,
  p_expected text
)
returns boolean
language plpgsql
set search_path = public
as $$
begin
  perform pg_advisory_xact_lock(hashtext('trip_split_payments:' || p_trip::text));
  if md5(coalesce((select string_agg(id::text, ',' order by id) from public.settlement_payments where trip_id = p_trip), ''))
     <> p_expected then
    return false;
  end if;
  insert into public.settlement_payments (id, trip_id, from_member, to_member, amount_krw, status)
  values (p_id, p_trip, p_from, p_to, p_amount, 'sent');
  return true;
end;
$$;

alter table public.fx_rates enable row level security;
alter table public.settlement_payments enable row level security;
revoke all on table public.fx_rates, public.settlement_payments from anon, authenticated;
grant all on table public.fx_rates, public.settlement_payments to service_role;

revoke all on function public.insert_settlement_payment(uuid, uuid, uuid, uuid, integer, text)
  from public, anon, authenticated;
grant execute on function public.insert_settlement_payment(uuid, uuid, uuid, uuid, integer, text)
  to service_role;
