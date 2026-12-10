-- 009: 여행방을 여러 개 만들 수 있게 한다 (관리자만 만든다. 친구는 초대받은 방만 본다).
-- Supabase 대시보드 → SQL Editor 에 붙여 넣고 Run. 여러 번 실행해도 안전하다. (008 다음에 실행)
-- 003에서 만든 "전체 1개" 제약을 지운다
drop index if exists public.trips_single;
