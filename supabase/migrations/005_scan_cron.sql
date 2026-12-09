-- 005: Supabase pg_cron이 2분마다 /api/internal/scan-due 를 불러 밀린 영수증 분석을 처리하게 한다.
-- 배포가 끝나 주소가 정해진 뒤, 004를 실행한 DB에서 한 번 실행한다.
--
-- 실행 전에 아래 두 곳을 바꾼다 (이 파일 자체에는 실제 값을 넣어 커밋하지 않는다):
--   <APP_URL>     : 배포 주소. 예) https://trip-split-xxxx.vercel.app  (끝에 / 없이)
--   <CRON_SECRET> : Vercel 환경변수 CRON_SECRET과 같은 값 (32자 이상 랜덤)
-- 두 값은 Supabase Vault에 암호화해 두고, cron 작업은 실행할 때 Vault에서 읽는다.
-- 다시 실행하면 비밀과 작업을 새 값으로 바꾼다.

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

delete from vault.secrets where name in ('trip_split_app_url', 'trip_split_cron_secret');
select vault.create_secret('<APP_URL>', 'trip_split_app_url', 'trip-split 배포 주소');
select vault.create_secret('<CRON_SECRET>', 'trip_split_cron_secret', 'trip-split /api/internal/scan-due 공유 비밀');

-- 같은 이름으로 다시 만들면 덮어쓴다
select cron.schedule(
  'trip-split-scan-due',
  '*/2 * * * *',
  $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'trip_split_app_url')
           || '/api/internal/scan-due',
    headers := jsonb_build_object(
      'content-type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'trip_split_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 5000
  );
  $$
);

-- cron 실행 기록은 저절로 지워지지 않으므로 하루 한 번 7일 지난 것을 지운다
select cron.schedule(
  'trip-split-cron-history-cleanup',
  '0 3 * * *',
  $$ delete from cron.job_run_details where end_time < now() - interval '7 days' $$
);

-- 확인:
--   select jobname, schedule, active from cron.job;
--   select status, start_time, return_message from cron.job_run_details order by start_time desc limit 10;
--   select status_code, content, error_msg, created from net._http_response order by created desc limit 10;
--     (status_code 202, content {"claimed":0} 이면 정상)
-- 끄기:
--   select cron.unschedule('trip-split-scan-due');
