-- OPERATOR-APPLIED ONLY, after 202612070001_twilio_sms.sql and app deployment.
-- Requires 202612130003_sms_pricing_backoff.sql before installing this version.
-- Enable pg_net, pg_cron and Vault in Supabase Dashboard first.
-- Vault: sms_worker_url = https://1200hairstudio.ch/api/internal/sms
-- Reuse admin_push_job_secret = existing ADMIN_PUSH_JOB_SECRET (>=32 chars).
create or replace function public.sms_wake() returns void language plpgsql security definer set search_path='' as $$
declare target text;secret text;
begin
 if not exists(select 1 from public.sms_queue q join public.sms_settings s on s.singleton where s.enabled and q.environment=s.environment and q.delivery_mode=s.delivery_mode and q.created_at>=s.activated_at and ((q.status='PENDING' and q.scheduled_at<=now() and q.available_at<=now()) or(q.status='PROCESSING' and q.lease_until<now()) or(q.delivery_mode='live' and q.provider_sid is not null and q.actual_price is null and q.dispatch_at is not null and q.pricing_next_attempt_at<=now() and (q.pricing_lease_until is null or q.pricing_lease_until<now()) and q.created_at>now()-interval '7 days'))) then return;end if;
 select decrypted_secret into target from vault.decrypted_secrets where name='sms_worker_url' limit 1;
 select decrypted_secret into secret from vault.decrypted_secrets where name='admin_push_job_secret' limit 1;
 if target is distinct from 'https://1200hairstudio.ch/api/internal/sms' or secret is null or length(secret)<32 then return;end if;
 perform net.http_post(url:=target,headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||secret),body:='{}'::jsonb,timeout_milliseconds:=50000);
exception when others then raise warning 'SMS wake unavailable (SQLSTATE %)',sqlstate;
end $$;
revoke all on function public.sms_wake() from public,anon,authenticated;
create or replace function public.sms_wake_trigger() returns trigger language plpgsql security definer set search_path='' as $$
begin perform public.sms_wake();return new;exception when others then raise warning 'SMS wake unavailable (SQLSTATE %)',sqlstate;return new;end $$;
revoke all on function public.sms_wake_trigger() from public,anon,authenticated;
drop trigger if exists sms_queue_wake on public.sms_queue;
create trigger sms_queue_wake after insert on public.sms_queue for each statement execute function public.sms_wake_trigger();
-- Only these dedicated jobs are replaced. Existing Calendar/email/push jobs stay intact.
do $$begin
 if to_regclass('cron.job') is null then raise exception 'Enable pg_cron first';end if;
 perform cron.unschedule(jobid) from cron.job where jobname in('1200-sms-worker','1200-sms-retention');
 perform cron.schedule('1200-sms-worker','* * * * *','select public.sms_wake()');
 perform cron.schedule('1200-sms-retention','15 3 * * *','select public.sms_cleanup()');
end $$;
