-- 008: 정산 마무리(저장)·정산 초기화. Supabase 대시보드 → SQL Editor 에 전체를 붙여 넣고 Run. 여러 번 실행해도 안전하다.
-- (007 다음에 실행)

-- ---------------------------------------------------------------- 1) 마무리한 정산
-- 관리자가 '정산 마무리'를 누른 시점의 멤버·지출·송금 기록 스냅샷 (영수증 사진·분석 결과는 넣지 않는다).
-- 정산을 초기화해도 남는다
create table if not exists public.settlement_archives (
  id uuid primary key,
  trip_id uuid not null references public.trips (id) on delete cascade,
  closed_at timestamptz not null default now(),
  snapshot jsonb not null
);
create index if not exists settlement_archives_trip_idx on public.settlement_archives (trip_id, closed_at desc);

-- ---------------------------------------------------------------- 2) 정산 초기화
-- 이 방의 송금 기록과 지출을 한 트랜잭션에서 지우고, 지운 지출의 사진 경로를 돌려준다 (사진은 서버가 Storage에서 지운다).
-- 송금 기록 넣기(insert_settlement_payment)와 같은 잠금을 잡아 그 사이에 송금이 끼어들지 않게 한다. 방·멤버·초대는 그대로
create or replace function public.reset_trip_expenses(p_trip uuid)
returns text[]
language plpgsql
set search_path = public
as $$
declare
  paths text[];
begin
  perform pg_advisory_xact_lock(hashtext('trip_split_payments:' || p_trip::text));
  delete from public.settlement_payments where trip_id = p_trip;
  with gone as (delete from public.expenses where trip_id = p_trip returning receipt_path)
  select coalesce(array_agg(receipt_path) filter (where receipt_path is not null), '{}') into paths from gone;
  return paths;
end;
$$;

alter table public.settlement_archives enable row level security;
revoke all on table public.settlement_archives from anon, authenticated;
grant all on table public.settlement_archives to service_role;

revoke all on function public.reset_trip_expenses(uuid) from public, anon, authenticated;
grant execute on function public.reset_trip_expenses(uuid) to service_role;
