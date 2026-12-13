-- OPERATOR ONLY. Roll back application code FIRST. Metadata/columns retained; no records deleted.
BEGIN;
DROP TRIGGER IF EXISTS gc_queue_wake ON public.google_calendar_sync_jobs;
DROP TRIGGER IF EXISTS cc_queue_wake ON public.customer_calendar_sync_jobs;


create or replace function public.gc_enqueue(p_integration uuid,p_appointment uuid,p_operation text default 'reconcile') returns void
language sql security definer set search_path='' as $$
 insert into public.google_calendar_sync_jobs as j(integration_id,appointment_id,operation) values(p_integration,p_appointment,p_operation)
 on conflict(integration_id,appointment_id) do update set revision=j.revision+1,operation=excluded.operation,
 status=case when j.status='processing' then 'processing' else 'pending' end,
 attempts=case when j.status='processing' then j.attempts else 0 end,available_at=now(),last_error_code=null,updated_at=now();
$$;

create or replace function public.gc_scan(p_id uuid,p_environment text,p_force boolean default false,p_test_ids uuid[] default '{}') returns integer language plpgsql security definer set search_path='' as $$
declare i public.google_calendar_integrations;a record;n integer:=0;last_id uuid;begin
 select * into i from public.google_calendar_integrations where id=p_id and environment=p_environment for update;
 if i.id is null or not i.sync_enabled or i.status<>'connected' then return 0;end if;
 if not p_force and i.scan_cursor is null and i.last_scan_at>now()-interval '15 minutes' then return 0;end if;
 for a in select x.id from (
 select p.id from public.appointments p where p.start_at>=date_trunc('day',now() at time zone 'Europe/Zurich') at time zone 'Europe/Zurich' and p.status in ('confirmed','completed','no_show')
 union select m.appointment_id from public.google_calendar_event_mappings m left join public.appointments p on p.id=m.appointment_id where m.integration_id=p_id and (p.id is null or p.status='cancelled' or p.start_at>=date_trunc('day',now() at time zone 'Europe/Zurich') at time zone 'Europe/Zurich')
 ) x where (p_environment='production' or x.id=any(p_test_ids)) and (i.scan_cursor is null or x.id>i.scan_cursor) and not exists(select 1 from public.google_calendar_sync_jobs j where j.integration_id=p_id and j.appointment_id=x.id and j.status in ('pending','processing','failed')) order by x.id limit 200 loop
 perform public.gc_enqueue(p_id,a.id);n:=n+1;last_id:=a.id;
 end loop;
 update public.google_calendar_integrations set scan_cursor=case when n=200 then last_id else null end,last_scan_at=case when n<200 then now() else last_scan_at end where id=p_id;
 return n;end $$;

create or replace function public.gc_display_changed() returns trigger language plpgsql security definer set search_path='' as $$
declare a record;i record;
begin
 for i in select * from public.google_calendar_integrations where environment='production' and status not in ('disconnected','connecting') loop
 if tg_table_name='customers' and not i.include_customer_name then continue;end if;
 for a in select p.id from public.appointments p where
 ((tg_table_name='services' and p.service_id=new.id) or (tg_table_name='customers' and p.customer_id=new.id)) and
 ((p.start_at>=date_trunc('day',now() at time zone 'Europe/Zurich') at time zone 'Europe/Zurich' and p.status in ('confirmed','completed','no_show')) or exists(select 1 from public.google_calendar_event_mappings m where m.integration_id=i.id and m.appointment_id=p.id)) loop
 perform public.gc_enqueue(i.id,a.id);
 end loop;end loop;return new;
exception when others then raise warning 'Calendar display enqueue unavailable (SQLSTATE %)',sqlstate;return new;end $$;

CREATE OR REPLACE FUNCTION public.cc_enqueue(p_integration uuid,p_appointment uuid,p_operation text DEFAULT 'reconcile') RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 INSERT INTO public.customer_calendar_sync_jobs AS j(integration_id,appointment_id,operation) VALUES(p_integration,p_appointment,p_operation)
 ON CONFLICT(integration_id,appointment_id) DO UPDATE SET revision=j.revision+1,operation=excluded.operation,
 status=CASE WHEN j.status='processing' THEN 'processing' ELSE 'pending' END,attempts=CASE WHEN j.status='processing' THEN j.attempts ELSE 0 END,available_at=now(),last_error_code=NULL;
$$;

CREATE OR REPLACE FUNCTION public.cc_scan_one(p_id uuid,p_environment text,p_test_ids uuid[] DEFAULT '{}',p_force boolean DEFAULT false) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE i public.customer_calendar_integrations;a record;n integer:=0;last_id uuid;BEGIN
 SELECT * INTO i FROM public.customer_calendar_integrations WHERE id=p_id AND environment=p_environment FOR UPDATE;
 IF i.id IS NULL OR NOT i.sync_enabled OR i.status<>'connected' OR i.bound_profile_id IS DISTINCT FROM(SELECT profile_id FROM public.customers WHERE id=i.customer_id) OR NOT public.cc_eligible(i.customer_id) OR NOT EXISTS(SELECT 1 FROM public.customer_calendar_settings WHERE environment=p_environment AND enabled AND google_enabled) THEN RETURN 0;END IF;
 IF NOT p_force AND i.scan_cursor IS NULL AND i.last_scan_at>now()-interval '15 minutes' THEN RETURN 0;END IF;
 FOR a IN SELECT x.id FROM(SELECT p.id FROM public.appointments p WHERE p.customer_id=i.customer_id AND p.status IN('confirmed','completed','no_show') AND p.start_at>=date_trunc('day',now() AT TIME ZONE 'Europe/Zurich') AT TIME ZONE 'Europe/Zurich'
 UNION SELECT m.appointment_id FROM public.customer_calendar_event_mappings m LEFT JOIN public.appointments p ON p.id=m.appointment_id WHERE m.integration_id=i.id AND(p.id IS NULL OR p.customer_id IS DISTINCT FROM i.customer_id OR p.status NOT IN('confirmed','completed','no_show') OR p.start_at>=date_trunc('day',now() AT TIME ZONE 'Europe/Zurich') AT TIME ZONE 'Europe/Zurich'))x
 WHERE(p_environment='production' OR x.id=ANY(p_test_ids)) AND(i.scan_cursor IS NULL OR x.id>i.scan_cursor) AND NOT EXISTS(SELECT 1 FROM public.customer_calendar_sync_jobs j WHERE j.integration_id=i.id AND j.appointment_id=x.id AND j.status IN('pending','processing','failed')) ORDER BY x.id LIMIT 200 LOOP
 PERFORM public.cc_enqueue(i.id,a.id);n:=n+1;last_id:=a.id;END LOOP;
 UPDATE public.customer_calendar_integrations SET scan_cursor=CASE WHEN n=200 THEN last_id ELSE NULL END,last_scan_at=CASE WHEN n<200 THEN now() ELSE last_scan_at END WHERE id=i.id;RETURN n;END $$;

CREATE OR REPLACE FUNCTION public.cc_reconcile(p_environment text,p_customers uuid[] DEFAULT '{}',p_appointments uuid[] DEFAULT '{}') RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE i record;n integer:=0;BEGIN
 FOR i IN SELECT g.id FROM public.customer_calendar_integrations g WHERE g.environment=p_environment AND g.status='connected' AND g.sync_enabled AND(p_environment='production' OR g.customer_id=ANY(p_customers)) AND(g.last_scan_at IS NULL OR g.last_scan_at<now()-interval '15 minutes' OR g.scan_cursor IS NOT NULL) ORDER BY g.last_scan_at NULLS FIRST,g.id LIMIT 20 FOR UPDATE SKIP LOCKED LOOP n:=n+public.cc_scan_one(i.id,p_environment,p_appointments);END LOOP;
 -- Bounded cleanup retains mappings and deletion metadata, removes only old completed jobs/states.
 DELETE FROM public.customer_calendar_sync_jobs WHERE id IN(SELECT j.id FROM public.customer_calendar_sync_jobs j JOIN public.customer_calendar_integrations g ON g.id=j.integration_id WHERE g.environment=p_environment AND j.status='completed' AND j.completed_at<now()-interval '30 days' LIMIT 200);
 DELETE FROM public.customer_calendar_oauth_states WHERE state_hash IN(SELECT state_hash FROM public.customer_calendar_oauth_states WHERE environment=p_environment AND expires_at<now()-interval '1 day' LIMIT 200);
 FOR i IN SELECT g.id FROM public.customer_calendar_integrations g LEFT JOIN public.customers c ON c.id=g.customer_id WHERE g.environment=p_environment AND g.status<>'disconnected' AND(NOT public.cc_eligible(g.customer_id) OR g.bound_profile_id IS DISTINCT FROM c.profile_id) LIMIT 20 FOR UPDATE OF g SKIP LOCKED LOOP
 UPDATE public.customer_calendar_integrations SET status='disconnected',sync_enabled=false,epoch=epoch+1 WHERE id=i.id;
 UPDATE public.customer_calendar_sync_jobs SET status='superseded',locked_by=NULL,lease_expires_at=NULL WHERE integration_id=i.id AND(status IN('pending','failed') OR status='processing' AND lease_expires_at<now());END LOOP;
 DELETE FROM public.customer_calendar_credentials WHERE integration_id IN(SELECT g.id FROM public.customer_calendar_integrations g LEFT JOIN public.customers c ON c.id=g.customer_id WHERE g.environment=p_environment AND(NOT public.cc_eligible(g.customer_id) OR g.bound_profile_id IS DISTINCT FROM c.profile_id) LIMIT 20);
 RETURN n;END $$;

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

CREATE OR REPLACE FUNCTION public.cc_scheduled_wake() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE target text;secret text;stamp text;signature text;BEGIN
 SELECT decrypted_secret INTO target FROM vault.decrypted_secrets WHERE name='customer_calendar_job_url' LIMIT 1;
 SELECT decrypted_secret INTO secret FROM vault.decrypted_secrets WHERE name='customer_calendar_job_secret' LIMIT 1;
 IF target IS DISTINCT FROM 'https://1200hairstudio.ch/api/internal/jobs/customer-calendar-sync' OR secret IS NULL OR length(secret)<32 THEN RETURN;END IF;
 stamp:=floor(extract(epoch FROM clock_timestamp()))::bigint::text;
 signature:=encode(extensions.hmac(convert_to('POST'||chr(10)||'/api/internal/jobs/customer-calendar-sync'||chr(10)||stamp,'UTF8'),convert_to(secret,'UTF8'),'sha256'),'hex');
 PERFORM net.http_post(url:=target,headers:=jsonb_build_object('Content-Type','application/json','x-customer-calendar-timestamp',stamp,'x-customer-calendar-signature',signature),body:='{}'::jsonb,timeout_milliseconds:=55000);
 EXCEPTION WHEN OTHERS THEN RAISE WARNING 'Customer calendar wake unavailable (SQLSTATE %)',SQLSTATE;END $$;

create or replace function public.sms_wake() returns void language plpgsql security definer set search_path='' as $$
declare target text;secret text;
begin
 if not exists(select 1 from public.sms_queue q join public.sms_settings s on s.singleton where s.enabled and q.environment=s.environment and q.delivery_mode=s.delivery_mode and q.created_at>=s.activated_at and ((q.status='PENDING' and q.scheduled_at<=now() and q.available_at<=now()) or(q.status='PROCESSING' and q.lease_until<now()) or(q.delivery_mode='live' and q.provider_sid is not null and q.actual_price is null and q.created_at>now()-interval '7 days'))) then return;end if;
 select decrypted_secret into target from vault.decrypted_secrets where name='sms_worker_url' limit 1;
 select decrypted_secret into secret from vault.decrypted_secrets where name='admin_push_job_secret' limit 1;
 if target is distinct from 'https://1200hairstudio.ch/api/internal/sms' or secret is null or length(secret)<32 then return;end if;
 perform net.http_post(url:=target,headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||secret),body:='{}'::jsonb,timeout_milliseconds:=50000);
exception when others then raise warning 'SMS wake unavailable (SQLSTATE %)',sqlstate;
end $$;

-- Keep private gate rows, pricing state and new columns for diagnostics/forward recovery.
-- Existing minute cron jobs and SMS retention schedule are unchanged.
COMMIT;
