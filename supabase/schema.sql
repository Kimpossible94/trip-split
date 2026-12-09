-- trip-split 스키마. Supabase 대시보드 → SQL Editor → New query 에 전체를 붙여 넣고 Run.
-- 처음 한 번 실행하는 용도다. (if not exists / on conflict 라 다시 실행해도 기존 데이터는 지우지 않는다)
--
-- 접근 제어: 모든 테이블에 RLS를 켜고 정책을 하나도 만들지 않는다.
-- → 브라우저용(anon/publishable) 키로는 아무것도 읽고 쓸 수 없고,
--   서버(/api)의 secret(service_role) 키만 접근한다. 권한 판단(관리자/멤버)은 /api가 한다.

create table if not exists public.trips (
  id uuid primary key,
  name text not null check (char_length(name) between 1 and 100),
  created_at timestamptz not null default now()
);

create table if not exists public.members (
  id uuid primary key,
  trip_id uuid not null references public.trips (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 20),
  -- 나머지 배분 순서 (초대한 순서)
  position integer not null,
  -- 관리자 본인의 멤버 (여행방을 만들 때 관리자가 넣은 이름). 관리자 로그인으로 이 멤버로 참여한다
  is_admin boolean not null default false,
  created_at timestamptz not null default now(),
  unique (trip_id, name)
);
-- 여행방은 전체에서 1개만 (상수 식 unique index)
create unique index if not exists trips_single on public.trips ((true));

create index if not exists members_trip_idx on public.members (trip_id, position);
create unique index if not exists members_one_admin_per_trip on public.members (trip_id) where is_admin;

-- 초대 토큰: 원문은 링크에만 있고 DB에는 SHA-256 해시만. 1회용, 24시간 만료
create table if not exists public.invites (
  token_hash text primary key,
  member_id uuid not null references public.members (id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists invites_member_idx on public.invites (member_id);

-- 세션: 쿠키에는 id + 서명(SESSION_SECRET), DB에는 상태. 재발급·삭제 시 revoked_at으로 끊는다
create table if not exists public.sessions (
  id uuid primary key,
  kind text not null check (kind in ('admin', 'member')),
  member_id uuid references public.members (id) on delete cascade,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  check ((kind = 'admin') = (member_id is null))
);
create index if not exists sessions_member_idx on public.sessions (member_id);

-- 관리자 로그인 시도 기록 (잠금 판단용. ip 컬럼과 판정 함수는 migrations/006_security.sql)
create table if not exists public.login_attempts (
  id bigint generated always as identity primary key,
  ok boolean not null,
  at timestamptz not null default now()
);
create index if not exists login_attempts_at_idx on public.login_attempts (at desc);

create table if not exists public.expenses (
  id uuid primary key,
  trip_id uuid not null references public.trips (id) on delete cascade,
  -- 지출에 들어 있는 멤버는 삭제할 수 없다 (/api에서 먼저 막고, 결제자는 FK로도 막는다)
  payer_id uuid not null references public.members (id) on delete restrict,
  store text not null default '',
  date date not null,
  -- 정수 엔 또는 정수 원. 사진만 올리고 분석 전이면 null (정산에서 제외)
  amount integer check (amount >= 0),
  currency text not null check (currency in ('JPY', 'KRW')),
  -- 이 지출의 환율: 1엔 = ?원 의 10^4 배 정수 (8.2016원 → 82016). 엔화 지출에는 필수
  krw_per_jpy_e4 integer check (krw_per_jpy_e4 > 0),
  participant_ids jsonb not null check (jsonb_typeof(participant_ids) = 'array'),
  -- { "kind": "equal" } 또는 { "kind": "items", "items": [...] }
  split jsonb not null,
  -- receipts 버킷 안의 경로: <trip_id>/<uuid>.jpg
  receipt_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists expenses_trip_idx on public.expenses (trip_id, date, created_at);

-- 영수증 비동기 분석 컬럼·제약·잠금 함수는 migrations/004_async_scan.sql, 로그인 잠금·사진 경로 unique·하루 분석 상한은 006
-- (새 DB도 schema.sql 다음에 migrations를 순서대로 실행)

alter table public.trips enable row level security;
alter table public.members enable row level security;
alter table public.invites enable row level security;
alter table public.sessions enable row level security;
alter table public.login_attempts enable row level security;
alter table public.expenses enable row level security;

revoke all on table public.trips, public.members, public.invites, public.sessions, public.login_attempts, public.expenses
  from anon, authenticated;
grant all on table public.trips, public.members, public.invites, public.sessions, public.login_attempts, public.expenses
  to service_role;

-- 영수증 사진: 비공개 버킷, JPEG만, 장당 4MB까지
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('receipts', 'receipts', false, 4194304, array['image/jpeg'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;
