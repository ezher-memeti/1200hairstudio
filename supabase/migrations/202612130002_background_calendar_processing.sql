-- OPERATOR ONLY. Incremental upgrade; do not rerun original Calendar migrations.
-- Prerequisites: both existing Calendar schemas/functions; pg_net, Vault, pgcrypto.
BEGIN;
ALTER TABLE public.google_calendar_integrations ADD COLUMN reconcile_interval_seconds integer NOT NULL DEFAULT 86400 CHECK(reconcile_interval_seconds BETWEEN 3600 AND 604800);
ALTER TABLE public.customer_calendar_integrations ADD COLUMN reconcile_interval_seconds integer NOT NULL DEFAULT 86400 CHECK(reconcile_interval_seconds BETWEEN 3600 AND 604800);
-- Existing backlog must verify Google; only new appointment-driven jobs may use the hash fast path.
ALTER TABLE public.google_calendar_sync_jobs ADD COLUMN verify_external boolean NOT NULL DEFAULT true;
ALTER TABLE public.customer_calendar_sync_jobs ADD COLUMN verify_external boolean NOT NULL DEFAULT true;
-- A separate two-row gate avoids locking integration rows from queue triggers (lock-order inversion).
CREATE TABLE public.calendar_worker_dispatch (
 channel text PRIMARY KEY CHECK(channel IN('admin','customer')),
 dispatch_until timestamptz NOT NULL DEFAULT '-infinity',
 last_requested_at timestamptz
);
INSERT INTO public.calendar_worker_dispatch(channel) VALUES('admin'),('customer');
ALTER TABLE public.calendar_worker_dispatch ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.calendar_worker_dispatch FROM PUBLIC,anon,authenticated;
GRANT SELECT,UPDATE ON public.calendar_worker_dispatch TO service_role;


create or replace function public.gc_enqueue(p_integration uuid,p_appointment uuid,p_operation text default 'reconcile') returns void
language sql security definer set search_path='' as $$
 insert into public.google_calendar_sync_jobs as j(integration_id,appointment_id,operation,verify_external) values(p_integration,p_appointment,p_operation,false)
 on conflict(integration_id,appointment_id) do update set revision=j.revision+1,operation=excluded.operation,verify_external=false,
 status=case when j.status='processing' then 'processing' else 'pending' end,
 attempts=case when j.status='processing' then j.attempts else 0 end,available_at=now(),last_error_code=null,updated_at=now();
$$;

create or replace function public.gc_scan(p_id uuid,p_environment text,p_force boolean default false,p_test_ids uuid[] default '{}') returns integer language plpgsql security definer set search_path='' as $$
declare i public.google_calendar_integrations;a record;n integer:=0;last_id uuid;begin
 select * into i from public.google_calendar_integrations where id=p_id and environment=p_environment for update;
 if i.id is null or not i.sync_enabled or i.status<>'connected' then return 0;end if;
 if not p_force and i.scan_cursor is null and i.last_scan_at>now()-make_interval(secs=>i.reconcile_interval_seconds) then return 0;end if;
 for a in select x.id from (
 select p.id from public.appointments p where p.start_at>=date_trunc('day',now() at time zone 'Europe/Zurich') at time zone 'Europe/Zurich' and p.status in ('confirmed','completed','no_show')
 union select m.appointment_id from public.google_calendar_event_mappings m left join public.appointments p on p.id=m.appointment_id where m.integration_id=p_id and m.sync_status<>'deleted' and (p.id is null or p.status='cancelled' or p.start_at>=date_trunc('day',now() at time zone 'Europe/Zurich') at time zone 'Europe/Zurich')
 ) x where (p_environment='production' or x.id=any(p_test_ids)) and (i.scan_cursor is null or x.id>i.scan_cursor) and not exists(select 1 from public.google_calendar_sync_jobs j where j.integration_id=p_id and j.appointment_id=x.id and j.status in ('pending','processing','failed')) order by x.id limit 200 loop
 PERFORM public.gc_enqueue(p_id,a.id);
 UPDATE public.google_calendar_sync_jobs SET verify_external=true WHERE integration_id=p_id AND appointment_id=a.id;n:=n+1;last_id:=a.id;
 end loop;
 update public.google_calendar_integrations set scan_cursor=case when n=200 then last_id else null end,last_scan_at=case when n<200 then now() else last_scan_at end where id=p_id;
 return n;end $$;

CREATE OR REPLACE FUNCTION public.cc_enqueue(p_integration uuid,p_appointment uuid,p_operation text DEFAULT 'reconcile') RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 INSERT INTO public.customer_calendar_sync_jobs AS j(integration_id,appointment_id,operation,verify_external) VALUES(p_integration,p_appointment,p_operation,false)
 ON CONFLICT(integration_id,appointment_id) DO UPDATE SET revision=j.revision+1,operation=excluded.operation,verify_external=false,
 status=CASE WHEN j.status='processing' THEN 'processing' ELSE 'pending' END,attempts=CASE WHEN j.status='processing' THEN j.attempts ELSE 0 END,available_at=now(),last_error_code=NULL;
$$;

CREATE OR REPLACE FUNCTION public.cc_scan_one(p_id uuid,p_environment text,p_test_ids uuid[] DEFAULT '{}',p_force boolean DEFAULT false) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE i public.customer_calendar_integrations;a record;n integer:=0;last_id uuid;BEGIN
 SELECT * INTO i FROM public.customer_calendar_integrations WHERE id=p_id AND environment=p_environment FOR UPDATE;
 IF i.id IS NULL OR NOT i.sync_enabled OR i.status<>'connected' OR i.bound_profile_id IS DISTINCT FROM(SELECT profile_id FROM public.customers WHERE id=i.customer_id) OR NOT public.cc_eligible(i.customer_id) OR NOT EXISTS(SELECT 1 FROM public.customer_calendar_settings WHERE environment=p_environment AND enabled AND google_enabled) THEN RETURN 0;END IF;
 IF NOT p_force AND i.scan_cursor IS NULL AND i.last_scan_at>now()-make_interval(secs=>i.reconcile_interval_seconds) THEN RETURN 0;END IF;
 FOR a IN SELECT x.id FROM(SELECT p.id FROM public.appointments p WHERE p.customer_id=i.customer_id AND p.status IN('confirmed','completed','no_show') AND p.start_at>=date_trunc('day',now() AT TIME ZONE 'Europe/Zurich') AT TIME ZONE 'Europe/Zurich'
 UNION SELECT m.appointment_id FROM public.customer_calendar_event_mappings m LEFT JOIN public.appointments p ON p.id=m.appointment_id WHERE m.integration_id=i.id AND m.sync_status<>'deleted' AND(p.id IS NULL OR p.customer_id IS DISTINCT FROM i.customer_id OR p.status NOT IN('confirmed','completed','no_show') OR p.start_at>=date_trunc('day',now() AT TIME ZONE 'Europe/Zurich') AT TIME ZONE 'Europe/Zurich'))x
 WHERE(p_environment='production' OR x.id=ANY(p_test_ids)) AND(i.scan_cursor IS NULL OR x.id>i.scan_cursor) AND NOT EXISTS(SELECT 1 FROM public.customer_calendar_sync_jobs j WHERE j.integration_id=i.id AND j.appointment_id=x.id AND j.status IN('pending','processing','failed')) ORDER BY x.id LIMIT 200 LOOP
 PERFORM public.cc_enqueue(i.id,a.id);n:=n+1;last_id:=a.id;END LOOP;
 UPDATE public.customer_calendar_integrations SET scan_cursor=CASE WHEN n=200 THEN last_id ELSE NULL END,last_scan_at=CASE WHEN n<200 THEN now() ELSE last_scan_at END WHERE id=i.id;RETURN n;END $$;

CREATE OR REPLACE FUNCTION public.cc_reconcile(p_environment text,p_customers uuid[] DEFAULT '{}',p_appointments uuid[] DEFAULT '{}') RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE i record;n integer:=0;BEGIN
 FOR i IN SELECT g.id FROM public.customer_calendar_integrations g WHERE g.environment=p_environment AND g.status='connected' AND g.sync_enabled AND(p_environment='production' OR g.customer_id=ANY(p_customers)) AND(g.last_scan_at IS NULL OR g.last_scan_at<now()-make_interval(secs=>g.reconcile_interval_seconds) OR g.scan_cursor IS NOT NULL) ORDER BY g.last_scan_at NULLS FIRST,g.id LIMIT 20 FOR UPDATE SKIP LOCKED LOOP n:=n+public.cc_scan_one(i.id,p_environment,p_appointments);END LOOP;
 -- Bounded cleanup retains mappings and deletion metadata, removes only old completed jobs/states.
 DELETE FROM public.customer_calendar_sync_jobs WHERE id IN(SELECT j.id FROM public.customer_calendar_sync_jobs j JOIN public.customer_calendar_integrations g ON g.id=j.integration_id WHERE g.environment=p_environment AND j.status='completed' AND j.completed_at<now()-interval '30 days' LIMIT 200);
 DELETE FROM public.customer_calendar_oauth_states WHERE state_hash IN(SELECT state_hash FROM public.customer_calendar_oauth_states WHERE environment=p_environment AND expires_at<now()-interval '1 day' LIMIT 200);
 FOR i IN SELECT g.id FROM public.customer_calendar_integrations g LEFT JOIN public.customers c ON c.id=g.customer_id WHERE g.environment=p_environment AND g.status<>'disconnected' AND(NOT public.cc_eligible(g.customer_id) OR g.bound_profile_id IS DISTINCT FROM c.profile_id) LIMIT 20 FOR UPDATE OF g SKIP LOCKED LOOP
 UPDATE public.customer_calendar_integrations SET status='disconnected',sync_enabled=false,epoch=epoch+1 WHERE id=i.id;
 UPDATE public.customer_calendar_sync_jobs SET status='superseded',locked_by=NULL,lease_expires_at=NULL WHERE integration_id=i.id AND(status IN('pending','failed') OR status='processing' AND lease_expires_at<now());END LOOP;
 DELETE FROM public.customer_calendar_credentials WHERE integration_id IN(SELECT g.id FROM public.customer_calendar_integrations g LEFT JOIN public.customers c ON c.id=g.customer_id WHERE g.environment=p_environment AND(NOT public.cc_eligible(g.customer_id) OR g.bound_profile_id IS DISTINCT FROM c.profile_id) LIMIT 20);
 RETURN n;END $$;

create or replace function public.gc_display_changed() returns trigger language plpgsql security definer set search_path='' as $$
declare a record;i record;
begin
 if tg_table_name='services' then
   if (new.name,new.name_de) is not distinct from (old.name,old.name_de) then return new;end if;
 else
   if new.full_name is not distinct from old.full_name then return new;end if;
 end if;
 for i in select * from public.google_calendar_integrations where environment='production' and status not in ('disconnected','connecting') loop
 if tg_table_name='customers' and not i.include_customer_name then continue;end if;
 for a in select p.id from public.appointments p where
 ((tg_table_name='services' and p.service_id=new.id) or (tg_table_name='customers' and p.customer_id=new.id)) and
 ((p.start_at>=date_trunc('day',now() at time zone 'Europe/Zurich') at time zone 'Europe/Zurich' and p.status in ('confirmed','completed','no_show')) or exists(select 1 from public.google_calendar_event_mappings m where m.integration_id=i.id and m.appointment_id=p.id)) loop
 perform public.gc_enqueue(i.id,a.id);
 end loop;end loop;return new;
exception when others then raise warning 'Calendar display enqueue unavailable (SQLSTATE %)',sqlstate;return new;end $$;

-- Retention stays entirely in SQL, including when there are no eligible integrations.
CREATE FUNCTION public.calendar_sql_maintenance() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE i record;
BEGIN
 DELETE FROM public.google_calendar_oauth_states WHERE state_hash IN(SELECT state_hash FROM public.google_calendar_oauth_states WHERE expires_at<now()-interval '1 day' LIMIT 200);
 DELETE FROM public.customer_calendar_oauth_states WHERE state_hash IN(SELECT state_hash FROM public.customer_calendar_oauth_states WHERE expires_at<now()-interval '1 day' LIMIT 200);
 DELETE FROM public.google_calendar_sync_jobs WHERE id IN(SELECT id FROM public.google_calendar_sync_jobs WHERE status='completed' AND completed_at<now()-interval '30 days' LIMIT 200);
 DELETE FROM public.customer_calendar_sync_jobs WHERE id IN(SELECT id FROM public.customer_calendar_sync_jobs WHERE status='completed' AND completed_at<now()-interval '30 days' LIMIT 200);
 -- Retain the existing customer ownership fences even without a Vercel wake.
 FOR i IN SELECT g.id FROM public.customer_calendar_integrations g
 WHERE g.environment='production' AND g.status<>'disconnected' AND (NOT public.cc_eligible(g.customer_id) OR g.bound_profile_id IS DISTINCT FROM(SELECT c.profile_id FROM public.customers c WHERE c.id=g.customer_id))
 LIMIT 20 FOR UPDATE OF g SKIP LOCKED LOOP
  UPDATE public.customer_calendar_integrations SET status='disconnected',sync_enabled=false,epoch=epoch+1 WHERE id=i.id;
  UPDATE public.customer_calendar_sync_jobs SET status='superseded',locked_by=NULL,lease_expires_at=NULL WHERE integration_id=i.id AND(status IN('pending','failed') OR status='processing' AND lease_expires_at<now());
 END LOOP;
 DELETE FROM public.customer_calendar_credentials WHERE integration_id IN(
 SELECT g.id FROM public.customer_calendar_integrations g WHERE g.environment='production' AND (NOT public.cc_eligible(g.customer_id) OR g.bound_profile_id IS DISTINCT FROM(SELECT c.profile_id FROM public.customers c WHERE c.id=g.customer_id)) LIMIT 20);
END $$;
CREATE FUNCTION public.calendar_request_wake(p_channel text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE target text;secret text;stamp text;signature text;path text;header_prefix text;vault_prefix text;
BEGIN
 IF p_channel NOT IN('admin','customer') THEN RETURN;END IF;
 -- Try-lock never stalls appointment transactions behind another wake request.
 IF NOT pg_try_advisory_xact_lock(hashtextextended('calendar-dispatch:'||p_channel,0)) THEN RETURN;END IF;
 IF EXISTS(SELECT 1 FROM public.calendar_worker_dispatch WHERE channel=p_channel AND dispatch_until>clock_timestamp()) THEN RETURN;END IF;
 IF p_channel='admin' THEN
  IF NOT EXISTS(SELECT 1 FROM public.google_calendar_integrations i WHERE i.environment='production' AND i.status='connected' AND i.sync_enabled AND i.google_calendar_id IS NOT NULL AND (
   i.last_scan_at IS NULL OR i.scan_cursor IS NOT NULL OR i.last_scan_at<=now()-make_interval(secs=>i.reconcile_interval_seconds) OR
   EXISTS(SELECT 1 FROM public.google_calendar_sync_jobs j WHERE j.integration_id=i.id AND ((j.status='pending' AND j.available_at<=now() AND j.attempts<j.max_attempts) OR (j.status='processing' AND j.lease_expires_at<now()))))) THEN RETURN;END IF;
  path:='/api/internal/jobs/google-calendar-sync';header_prefix:='x-calendar';vault_prefix:='google_calendar';
 ELSE
  IF NOT EXISTS(SELECT 1 FROM public.customer_calendar_integrations i JOIN public.customer_calendar_settings s ON s.environment=i.environment JOIN public.customers c ON c.id=i.customer_id
   WHERE i.environment='production' AND s.enabled AND s.google_enabled AND i.status='connected' AND i.sync_enabled AND i.google_calendar_id IS NOT NULL AND i.bound_profile_id=c.profile_id AND public.cc_eligible(c.id) AND (
   i.last_scan_at IS NULL OR i.scan_cursor IS NOT NULL OR i.last_scan_at<=now()-make_interval(secs=>i.reconcile_interval_seconds) OR
   EXISTS(SELECT 1 FROM public.customer_calendar_sync_jobs j WHERE j.integration_id=i.id AND ((j.status='pending' AND j.available_at<=now() AND j.attempts<j.max_attempts) OR(j.status='processing' AND j.lease_expires_at<now()))))) THEN RETURN;END IF;
  path:='/api/internal/jobs/customer-calendar-sync';header_prefix:='x-customer-calendar';vault_prefix:='customer_calendar';
 END IF;
 SELECT decrypted_secret INTO target FROM vault.decrypted_secrets WHERE name=vault_prefix||'_job_url' LIMIT 1;
 SELECT decrypted_secret INTO secret FROM vault.decrypted_secrets WHERE name=vault_prefix||'_job_secret' LIMIT 1;
 IF target IS DISTINCT FROM 'https://1200hairstudio.ch'||path OR secret IS NULL OR length(secret)<32 THEN RETURN;END IF;
 UPDATE public.calendar_worker_dispatch SET dispatch_until=clock_timestamp()+interval '55 seconds',last_requested_at=clock_timestamp()
 WHERE channel=p_channel AND dispatch_until<=clock_timestamp();
 IF NOT FOUND THEN RETURN;END IF;
 stamp:=floor(extract(epoch FROM clock_timestamp()))::bigint::text;
 signature:=encode(extensions.hmac(convert_to('POST'||chr(10)||path||chr(10)||stamp,'UTF8'),convert_to(secret,'UTF8'),'sha256'),'hex');
 -- pg_net dispatches AFTER COMMIT. Rollback also rolls back the gate and request.
 PERFORM net.http_post(url:=target,headers:=jsonb_build_object('Content-Type','application/json',header_prefix||'-timestamp',stamp,header_prefix||'-signature',signature),body:='{}'::jsonb,timeout_milliseconds:=55000);
EXCEPTION WHEN OTHERS THEN RAISE WARNING 'Calendar wake unavailable (SQLSTATE %)',SQLSTATE;
END $$;
CREATE OR REPLACE FUNCTION public.gc_scheduled_wake() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN PERFORM public.calendar_sql_maintenance();PERFORM public.calendar_request_wake('admin');END $$;
CREATE OR REPLACE FUNCTION public.cc_scheduled_wake() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN PERFORM public.calendar_request_wake('customer');END $$;
CREATE FUNCTION public.calendar_queue_wake() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM public.calendar_request_wake(CASE WHEN TG_TABLE_NAME='google_calendar_sync_jobs' THEN 'admin' ELSE 'customer' END);
 RETURN NULL;
EXCEPTION WHEN OTHERS THEN RAISE WARNING 'Calendar queue wake unavailable (SQLSTATE %)',SQLSTATE;RETURN NULL;
END $$;
CREATE TRIGGER gc_queue_wake AFTER INSERT OR UPDATE ON public.google_calendar_sync_jobs FOR EACH STATEMENT EXECUTE FUNCTION public.calendar_queue_wake();
CREATE TRIGGER cc_queue_wake AFTER INSERT OR UPDATE ON public.customer_calendar_sync_jobs FOR EACH STATEMENT EXECUTE FUNCTION public.calendar_queue_wake();
-- New functions are private; replaced functions keep their existing ACLs.
REVOKE ALL ON FUNCTION public.calendar_request_wake(text),public.calendar_queue_wake(),public.calendar_sql_maintenance(),public.gc_scheduled_wake(),public.cc_scheduled_wake() FROM PUBLIC,anon,authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
