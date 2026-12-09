-- 002: 관리자도 여행방마다 자기 멤버를 가진다.
-- 이미 schema.sql을 실행한 DB에서 한 번 실행 (SQL Editor → New query → Run). 여러 번 실행해도 안전하다.
alter table public.members add column if not exists is_admin boolean not null default false;
create unique index if not exists members_one_admin_per_trip on public.members (trip_id) where is_admin;
