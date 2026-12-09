-- 003: 여행방은 전체에서 1개만. 이미 schema.sql을 실행한 DB에서 한 번 실행 (여러 번 실행해도 안전).
-- 상수 식에 unique index를 걸면 행을 2개 이상 넣을 수 없다.
create unique index if not exists trips_single on public.trips ((true));
