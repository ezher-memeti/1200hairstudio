-- OPERATOR ONLY. Apply after Calendar migration, enable pg_net/pg_cron/Vault and pgcrypto (extensions schema).
-- Vault secrets (create through dashboard, not committed SQL):
-- google_calendar_job_url = https://1200hairstudio.ch/api/internal/jobs/google-calendar-sync
-- google_calendar_job_secret = Vercel Production GOOGLE_CALENDAR_JOB_SECRET (32+ random chars).
-- This dedicated Calendar schedule does not alter the event-driven push system.
-- Requires 202612130002_background_calendar_processing.sql. Preserve the minute recovery schedule.
CREATE OR REPLACE FUNCTION public.gc_scheduled_wake() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN PERFORM public.calendar_sql_maintenance();PERFORM public.calendar_request_wake('admin');END $$;
REVOKE ALL ON FUNCTION public.gc_scheduled_wake() FROM PUBLIC,anon,authenticated;
DO $$ BEGIN
 PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname='1200-google-calendar-sync';
 PERFORM cron.schedule('1200-google-calendar-sync','* * * * *','select public.gc_scheduled_wake()');
END $$;
