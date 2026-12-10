-- 010: 여행방 삭제 (관리자). Supabase 대시보드 → SQL Editor 에 붙여 넣고 Run. 여러 번 실행해도 안전하다. (009 다음에 실행)
-- 지출·송금 기록이 멤버를 restrict로 물고 있어서 방만 지우면 실패할 수 있다 → 송금 기록 → 지출 → 방 순서로 한 트랜잭션에서 지운다.
-- 방을 지우면 멤버·초대·친구 세션·마무리한 정산·분석 사용량은 cascade로 함께 지워진다.
-- 지운 지출의 사진 경로를 돌려준다 (사진은 서버가 Storage에서 지운다). 방이 없으면 null
create or replace function public.delete_trip(p_trip uuid)
returns text[]
language plpgsql
set search_path = public
as $$
declare
  paths text[];
begin
  perform pg_advisory_xact_lock(hashtext('trip_split_payments:' || p_trip::text));
  if not exists (select 1 from public.trips where id = p_trip) then
    return null;
  end if;
  delete from public.settlement_payments where trip_id = p_trip;
  with gone as (delete from public.expenses where trip_id = p_trip returning receipt_path)
  select coalesce(array_agg(receipt_path) filter (where receipt_path is not null), '{}') into paths from gone;
  delete from public.trips where id = p_trip;
  return paths;
end;
$$;

revoke all on function public.delete_trip(uuid) from public, anon, authenticated;
grant execute on function public.delete_trip(uuid) to service_role;
