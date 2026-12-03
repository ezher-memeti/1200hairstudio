-- OPERATOR ONLY. Apply after Calendar migration, enable pg_net/pg_cron/Vault and pgcrypto (extensions schema).
-- Vault secrets (create through dashboard, not committed SQL):
-- google_calendar_job_url = https://1200hairstudio.ch/api/internal/jobs/google-calendar-sync
-- google_calendar_job_secret = Vercel Production GOOGLE_CALENDAR_JOB_SECRET (32+ random chars).
-- This dedicated Calendar schedule does not alter the event-driven push system.
create or replace function public.gc_scheduled_wake() returns void language plpgsql security definer set search_path='' as $$
declare target text; secret text; stamp text; signature text;
begin
 select decrypted_secret into target from vault.decrypted_secrets where name='google_calendar_job_url' limit 1;
 select decrypted_secret into secret from vault.decrypted_secrets where name='google_calendar_job_secret' limit 1;
 if target is distinct from 'https://1200hairstudio.ch/api/internal/jobs/google-calendar-sync' or secret is null or length(secret)<32 then return;end if;
 -- pg_net request headers can be read by DB-connected roles: never enqueue the secret.
 stamp:=floor(extract(epoch from clock_timestamp()))::bigint::text;
 signature:=encode(extensions.hmac(convert_to('POST'||chr(10)||'/api/internal/jobs/google-calendar-sync'||chr(10)||stamp,'UTF8'),convert_to(secret,'UTF8'),'sha256'),'hex');
 perform net.http_post(url:=target,headers:=jsonb_build_object('Content-Type','application/json','x-calendar-timestamp',stamp,'x-calendar-signature',signature),body:='{}'::jsonb,timeout_milliseconds:=55000);
exception when others then raise warning 'Calendar scheduled wake unavailable (SQLSTATE %)',sqlstate;
end $$;
revoke all on function public.gc_scheduled_wake() from public,anon,authenticated;
select cron.schedule('1200-google-calendar-sync','* * * * *','select public.gc_scheduled_wake()');
