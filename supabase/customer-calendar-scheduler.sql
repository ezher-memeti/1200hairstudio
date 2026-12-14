-- OPERATOR ONLY: independent customer schedule. Existing administrator/push/email jobs are unchanged.
-- Prerequisites: pg_cron, pg_net, Vault, pgcrypto in extensions.
-- Vault: customer_calendar_job_url = https://1200hairstudio.ch/api/internal/jobs/customer-calendar-sync
-- Vault: customer_calendar_job_secret = CUSTOMER_CALENDAR_JOB_SECRET (independent, 32+ random characters).
-- Requires 202612130002_background_calendar_processing.sql. Preserve the minute recovery schedule.
CREATE OR REPLACE FUNCTION public.cc_scheduled_wake() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN PERFORM public.calendar_request_wake('customer');END $$;
REVOKE ALL ON FUNCTION public.cc_scheduled_wake() FROM PUBLIC,anon,authenticated;
DO $$ BEGIN
 PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname='1200-customer-calendar-sync';
 PERFORM cron.schedule('1200-customer-calendar-sync','* * * * *','select public.cc_scheduled_wake()');
END $$;
