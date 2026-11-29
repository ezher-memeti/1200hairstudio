-- OPERATOR ONLY: independent customer schedule. Existing administrator/push/email jobs are unchanged.
-- Prerequisites: pg_cron, pg_net, Vault, pgcrypto in extensions.
-- Vault: customer_calendar_job_url = https://1200hairstudio.ch/api/internal/jobs/customer-calendar-sync
-- Vault: customer_calendar_job_secret = CUSTOMER_CALENDAR_JOB_SECRET (independent, 32+ random characters).
CREATE OR REPLACE FUNCTION public.cc_scheduled_wake() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE target text;secret text;stamp text;signature text;BEGIN
 SELECT decrypted_secret INTO target FROM vault.decrypted_secrets WHERE name='customer_calendar_job_url' LIMIT 1;
 SELECT decrypted_secret INTO secret FROM vault.decrypted_secrets WHERE name='customer_calendar_job_secret' LIMIT 1;
 IF target IS DISTINCT FROM 'https://1200hairstudio.ch/api/internal/jobs/customer-calendar-sync' OR secret IS NULL OR length(secret)<32 THEN RETURN;END IF;
 stamp:=floor(extract(epoch FROM clock_timestamp()))::bigint::text;
 signature:=encode(extensions.hmac(convert_to('POST'||chr(10)||'/api/internal/jobs/customer-calendar-sync'||chr(10)||stamp,'UTF8'),convert_to(secret,'UTF8'),'sha256'),'hex');
 PERFORM net.http_post(url:=target,headers:=jsonb_build_object('Content-Type','application/json','x-customer-calendar-timestamp',stamp,'x-customer-calendar-signature',signature),body:='{}'::jsonb,timeout_milliseconds:=55000);
 EXCEPTION WHEN OTHERS THEN RAISE WARNING 'Customer calendar wake unavailable (SQLSTATE %)',SQLSTATE;END $$;
REVOKE ALL ON FUNCTION public.cc_scheduled_wake() FROM PUBLIC,anon,authenticated;
SELECT cron.schedule('1200-customer-calendar-sync','* * * * *','select public.cc_scheduled_wake()');
