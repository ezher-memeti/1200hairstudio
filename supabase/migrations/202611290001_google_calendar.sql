begin;
create table public.google_calendar_integrations (
 id uuid primary key default gen_random_uuid(), environment text not null,
 connected_by uuid references public.profiles(id), google_account_identifier text, google_account_email text,
 oauth_client_hash text, google_calendar_id text, google_calendar_name text not null default '1200 HAIRSTUDIO — Appointments',
 status text not null default 'disconnected' check(status in ('connecting','connected','paused','reconnect_required','disconnected','error')),
 sync_enabled boolean not null default false, include_customer_name boolean not null default false,
 event_locale text not null default 'de' check(event_locale in ('de','en')), timezone text not null default 'Europe/Zurich' check(timezone='Europe/Zurich'),
 epoch bigint not null default 1, last_wake_seconds bigint not null default 0, action_window timestamptz, action_count integer not null default 0, provision_state text not null default 'none' check(provision_state in ('none','uncertain','ready')),
 last_successful_sync_at timestamptz, last_sync_attempt_at timestamptz, last_error_code text,
 connected_at timestamptz, disconnected_at timestamptz, last_scan_at timestamptz, scan_cursor uuid,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create unique index google_calendar_one_active on public.google_calendar_integrations(environment) where status<>'disconnected';
create index google_calendar_environment on public.google_calendar_integrations(environment,created_at desc);
create table public.google_calendar_credentials (
 integration_id uuid primary key references public.google_calendar_integrations(id),
 encrypted_refresh_token text not null, encryption_key_version text not null, granted_scopes text[] not null,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table public.google_calendar_oauth_states (
 state_hash text primary key, integration_id uuid not null references public.google_calendar_integrations(id),
 admin_user_id uuid not null references public.profiles(id), session_hash text not null, environment text not null,
 encrypted_verifier text not null, epoch bigint not null, return_path text not null,
 expires_at timestamptz not null default now()+interval '10 minutes', consumed_at timestamptz,created_at timestamptz not null default now()
);
create index google_calendar_state_rate on public.google_calendar_oauth_states(admin_user_id,created_at);
create table public.google_calendar_event_mappings (
 id uuid primary key default gen_random_uuid(), integration_id uuid not null references public.google_calendar_integrations(id),
 appointment_id uuid not null, google_calendar_id text not null, google_event_id text not null,
 event_generation integer not null default 1 check(event_generation>0), google_event_etag text,
 sync_status text not null default 'pending' check(sync_status in ('pending','synced','failed','deleted')),
 last_synced_payload_hash text, last_synced_at timestamptz, last_error_code text, external_deleted_at timestamptz,
 created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
 unique(integration_id,appointment_id),unique(google_calendar_id,google_event_id)
);
-- Deliberately no appointment FK: deletion metadata must survive hard-deleted appointments.
create index google_calendar_mapping_appointment on public.google_calendar_event_mappings(appointment_id);
create table public.google_calendar_sync_jobs (
 id uuid primary key default gen_random_uuid(),integration_id uuid not null references public.google_calendar_integrations(id),appointment_id uuid not null,
 operation text not null default 'reconcile' check(operation in ('reconcile','delete')),
 status text not null default 'pending' check(status in ('pending','processing','completed','failed','superseded')),
 revision bigint not null default 1,attempts integer not null default 0,max_attempts integer not null default 8,
 available_at timestamptz not null default now(),locked_at timestamptz,locked_by uuid,lease_expires_at timestamptz,
 last_error_code text,completed_at timestamptz,created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
 unique(integration_id,appointment_id)
);
create index google_calendar_queue on public.google_calendar_sync_jobs(integration_id,status,available_at);
create index google_calendar_leases on public.google_calendar_sync_jobs(lease_expires_at) where status='processing';
do $$ declare t text;begin
 foreach t in array array['google_calendar_integrations','google_calendar_credentials','google_calendar_oauth_states','google_calendar_event_mappings','google_calendar_sync_jobs'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant all on public.%I to service_role',t);
 end loop;
end $$;
create function public.gc_enqueue(p_integration uuid,p_appointment uuid,p_operation text default 'reconcile') returns void
language sql security definer set search_path='' as $$
 insert into public.google_calendar_sync_jobs as j(integration_id,appointment_id,operation) values(p_integration,p_appointment,p_operation)
 on conflict(integration_id,appointment_id) do update set revision=j.revision+1,operation=excluded.operation,
 status=case when j.status='processing' then 'processing' else 'pending' end,
 attempts=case when j.status='processing' then j.attempts else 0 end,available_at=now(),last_error_code=null,updated_at=now();
$$;
create function public.gc_appointment_changed() returns trigger language plpgsql security definer set search_path='' as $$
declare a uuid; i record;
begin
 if tg_op='UPDATE' and (new.start_at,new.end_at,new.status,new.service_id,new.customer_id,new.customer_name,new.guest_name,new.booking_reference)
 is not distinct from (old.start_at,old.end_at,old.status,old.service_id,old.customer_id,old.customer_name,old.guest_name,old.booking_reference) then return new;end if;
 a:=case when tg_op='DELETE' then old.id else new.id end;
 for i in select id from public.google_calendar_integrations where environment='production' and status not in ('disconnected','connecting') loop
 perform public.gc_enqueue(i.id,a,case when tg_op='DELETE' then 'delete' else 'reconcile' end);
 end loop;
 if tg_op='DELETE' then return old;end if;return new;
exception when others then raise warning 'Calendar enqueue unavailable (SQLSTATE %)',sqlstate;
 if tg_op='DELETE' then return old;end if;return new;
end $$;
create trigger google_calendar_appointment_changed after insert or update or delete on public.appointments for each row execute function public.gc_appointment_changed();
create function public.gc_display_changed() returns trigger language plpgsql security definer set search_path='' as $$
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
create trigger google_calendar_service_changed after update of name,name_de on public.services for each row execute function public.gc_display_changed();
create trigger google_calendar_customer_changed after update of full_name on public.customers for each row execute function public.gc_display_changed();
create function public.gc_begin_oauth(p_environment text,p_admin uuid,p_session text,p_hash text,p_verifier text,p_return text) returns jsonb
language plpgsql security definer set search_path='' as $$ declare i public.google_calendar_integrations;begin
 if not exists(select 1 from public.profiles where id=p_admin and role='admin') or p_return not in ('/de/admin/site-settings/integrations','/en/admin/site-settings/integrations') then raise exception 'forbidden';end if;
 perform pg_advisory_xact_lock(hashtextextended('gc:'||p_environment,0));
 if (select count(*) from public.google_calendar_oauth_states where admin_user_id=p_admin and created_at>now()-interval '10 minutes')>=3 then raise exception 'rate_limited';end if;
 select * into i from public.google_calendar_integrations where environment=p_environment order by created_at desc limit 1 for update;
 if i.id is null then insert into public.google_calendar_integrations(environment,connected_by) values(p_environment,p_admin) returning * into i;end if;
 if exists(select 1 from public.google_calendar_sync_jobs where integration_id=i.id and status='processing' and lease_expires_at>now()) then raise exception 'draining';end if;
 update public.google_calendar_integrations set status='connecting',sync_enabled=false,epoch=epoch+1,connected_by=p_admin,updated_at=now() where id=i.id returning * into i;
 insert into public.google_calendar_oauth_states(state_hash,integration_id,admin_user_id,session_hash,environment,encrypted_verifier,epoch,return_path)
 values(p_hash,i.id,p_admin,p_session,p_environment,p_verifier,i.epoch,p_return);
 delete from public.google_calendar_oauth_states where expires_at<now()-interval '1 day';
 return to_jsonb(i);
 end $$;
create function public.gc_consume_oauth(p_hash text,p_admin uuid,p_session text,p_environment text) returns jsonb
language plpgsql security definer set search_path='' as $$ declare s public.google_calendar_oauth_states;begin
 update public.google_calendar_oauth_states set consumed_at=now() where state_hash=p_hash and admin_user_id=p_admin and session_hash=p_session and environment=p_environment and consumed_at is null and expires_at>now() returning * into s;
 if s.state_hash is null or not exists(select 1 from public.google_calendar_integrations i where i.id=s.integration_id and i.epoch=s.epoch and i.status='connecting' and i.environment=p_environment) then return null;end if;
 return to_jsonb(s);end $$;
create function public.gc_save_credentials(p_id uuid,p_environment text,p_epoch bigint,p_sub text,p_email text,p_client text,p_token text,p_version text,p_scopes text[]) returns void
language plpgsql security definer set search_path='' as $$ declare i public.google_calendar_integrations;begin
 select * into i from public.google_calendar_integrations where id=p_id and environment=p_environment for update;
 if i.id is null or i.epoch<>p_epoch or i.status<>'connecting' then raise exception 'stale_connection';end if;
 if i.google_account_identifier is not null and (i.google_account_identifier<>p_sub or i.oauth_client_hash<>p_client) then raise exception 'wrong_account';end if;
 if p_token is null or p_token='' then raise exception 'missing_refresh_token';end if;
 insert into public.google_calendar_credentials(integration_id,encrypted_refresh_token,encryption_key_version,granted_scopes) values(p_id,p_token,p_version,p_scopes)
 on conflict(integration_id) do update set encrypted_refresh_token=excluded.encrypted_refresh_token,encryption_key_version=excluded.encryption_key_version,granted_scopes=excluded.granted_scopes,updated_at=now();
 update public.google_calendar_integrations set google_account_identifier=p_sub,google_account_email=p_email,oauth_client_hash=p_client,last_error_code=null,updated_at=now() where id=p_id;
 end $$;
create function public.gc_provision_claim(p_id uuid,p_environment text,p_epoch bigint) returns boolean language plpgsql security definer set search_path='' as $$ begin
 update public.google_calendar_integrations set provision_state='uncertain',updated_at=now() where id=p_id and environment=p_environment and epoch=p_epoch and status='connecting' and provision_state='none' and google_calendar_id is null;
 return found;end $$;
create function public.gc_set_calendar(p_id uuid,p_environment text,p_epoch bigint,p_calendar text) returns boolean language plpgsql security definer set search_path='' as $$ begin
 update public.google_calendar_integrations set google_calendar_id=p_calendar,provision_state='ready',status='connected',sync_enabled=false,last_error_code=null,connected_at=now(),updated_at=now() where id=p_id and environment=p_environment and epoch=p_epoch and status in ('connecting','error','reconnect_required','paused');return found;end $$;
create function public.gc_scan(p_id uuid,p_environment text,p_force boolean default false,p_test_ids uuid[] default '{}') returns integer language plpgsql security definer set search_path='' as $$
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
-- A short-lived signed scheduler timestamp may be consumed only once per environment.
create function public.gc_accept_wake(p_environment text,p_seconds bigint) returns boolean language plpgsql security definer set search_path='' as $$ begin
 if abs(extract(epoch from clock_timestamp())-p_seconds)>90 then return false;end if;
 update public.google_calendar_integrations set last_wake_seconds=p_seconds where environment=p_environment and status<>'disconnected' and last_wake_seconds<p_seconds;
 return found;end $$;
create function public.gc_claim(p_environment text) returns setof public.google_calendar_sync_jobs language plpgsql security definer set search_path='' as $$ declare i public.google_calendar_integrations;begin
 select * into i from public.google_calendar_integrations where environment=p_environment and status='connected' and sync_enabled for update;
 if i.id is null then return;end if;
 delete from public.google_calendar_sync_jobs where id in (select id from public.google_calendar_sync_jobs where integration_id=i.id and status='completed' and completed_at<now()-interval '30 days' limit 200);
 update public.google_calendar_sync_jobs set status=case when attempts>=max_attempts then 'failed' else 'pending' end,locked_by=null,lease_expires_at=null,last_error_code='lease_expired' where integration_id=i.id and status='processing' and lease_expires_at<now();
 if exists(select 1 from public.google_calendar_sync_jobs where integration_id=i.id and status='failed' and last_error_code='lease_expired') then perform public.gc_problem(i.id,p_environment,'repeated_failure');end if;
 return query with c as(select j.id from public.google_calendar_sync_jobs j where j.integration_id=i.id and j.status='pending' and j.available_at<=now() and j.attempts<j.max_attempts order by j.available_at,j.id limit 4 for update of j skip locked)
 update public.google_calendar_sync_jobs j set status='processing',attempts=attempts+1,locked_at=now(),lease_expires_at=now()+interval '3 minutes',locked_by=gen_random_uuid(),updated_at=now() from c where j.id=c.id returning j.*;
 end $$;
create function public.gc_job_valid(p_job uuid,p_lock uuid,p_environment text,p_epoch bigint) returns boolean language sql security definer set search_path='' as $$
 select exists(select 1 from public.google_calendar_sync_jobs j join public.google_calendar_integrations i on i.id=j.integration_id where j.id=p_job and j.locked_by=p_lock and j.status='processing' and j.lease_expires_at>now() and i.environment=p_environment and i.epoch=p_epoch and i.sync_enabled and i.status='connected');$$;
create function public.gc_finish(p_job uuid,p_lock uuid,p_revision bigint,p_error text default null,p_retry_seconds integer default null) returns text language plpgsql security definer set search_path='' as $$ declare j public.google_calendar_sync_jobs;final_status text;begin
 select * into j from public.google_calendar_sync_jobs where id=p_job and locked_by=p_lock and status='processing' for update;
 if j.id is null then return 'stale';end if;
 update public.google_calendar_sync_jobs set status=case when j.revision<>p_revision or p_error='stopped' then 'pending' when p_error is null then 'completed' when p_retry_seconds is not null and j.attempts<j.max_attempts then 'pending' else 'failed' end,
 attempts=case when j.revision<>p_revision or p_error='stopped' then 0 else attempts end,available_at=case when j.revision<>p_revision or p_error='stopped' then now() else now()+make_interval(secs=>least(86400,greatest(0,coalesce(p_retry_seconds,0)))) end,last_error_code=case when j.revision<>p_revision then null else p_error end,locked_by=null,lease_expires_at=null,completed_at=case when p_error is null and j.revision=p_revision then now() else null end,updated_at=now() where id=j.id returning status into final_status;
 return final_status;end $$;
create function public.gc_control(p_id uuid,p_environment text,p_action text,p_locale text default null,p_names boolean default null,p_enable boolean default null,p_appointment uuid default null) returns text language plpgsql security definer set search_path='' as $$ declare i public.google_calendar_integrations;begin
 select * into i from public.google_calendar_integrations where id=p_id and environment=p_environment for update;
 if i.id is null then raise exception 'not_found';end if;
 if i.action_window>now()-interval '1 minute' and i.action_count>=10 then raise exception 'rate_limited';end if;
 update public.google_calendar_integrations set action_count=case when action_window>now()-interval '1 minute' then action_count+1 else 1 end,action_window=case when action_window>now()-interval '1 minute' then action_window else now() end where id=p_id;
 if p_action='disconnect' then
 update public.google_calendar_integrations set sync_enabled=false,epoch=epoch+1,status='paused',updated_at=now() where id=p_id;
 update public.google_calendar_sync_jobs set status='superseded',locked_by=null,lease_expires_at=null where integration_id=p_id and status='processing' and lease_expires_at<now();
 if exists(select 1 from public.google_calendar_sync_jobs where integration_id=p_id and status='processing') then return 'draining';end if;
 delete from public.google_calendar_credentials where integration_id=p_id;
 update public.google_calendar_integrations set status='disconnected',disconnected_at=now() where id=p_id;
 update public.google_calendar_sync_jobs set status='superseded' where integration_id=p_id and status in ('pending','processing');return 'disconnected';
 elsif p_action='settings' then
 if i.status not in ('connected','paused') or i.provision_state<>'ready' then raise exception 'reconnect_required';end if;
 if p_locale is not null and p_locale not in ('de','en') then raise exception 'invalid_settings';end if;
 if coalesce(p_locale,i.event_locale) is distinct from i.event_locale or coalesce(p_names,i.include_customer_name) is distinct from i.include_customer_name then
 update public.google_calendar_sync_jobs j set status='pending',revision=j.revision+1,attempts=0,available_at=now(),last_error_code=null,updated_at=now()
 from public.appointments a where j.integration_id=p_id and j.appointment_id=a.id and j.status='failed' and a.status in ('confirmed','completed','no_show') and a.start_at>=date_trunc('day',now() at time zone 'Europe/Zurich') at time zone 'Europe/Zurich';
 end if;
 update public.google_calendar_integrations set event_locale=coalesce(p_locale,event_locale),include_customer_name=coalesce(p_names,include_customer_name),sync_enabled=coalesce(p_enable,sync_enabled),status=case when coalesce(p_enable,sync_enabled) then 'connected' else 'paused' end,epoch=epoch+1,scan_cursor=null,last_scan_at=null,updated_at=now() where id=p_id;
 elsif p_action='retry' then
 if i.status<>'connected' or not i.sync_enabled then raise exception 'paused';end if;
 if p_appointment is not null then perform public.gc_enqueue(p_id,p_appointment);else
 update public.google_calendar_sync_jobs set status='pending',attempts=0,available_at=now(),last_error_code=null where integration_id=p_id and status='failed';end if;
 elsif p_action='replace' then
 if i.sync_enabled or exists(select 1 from public.google_calendar_sync_jobs where integration_id=p_id and status='processing' and lease_expires_at>now()) then return 'draining';end if;
 -- Existing external events are preserved. A new calendar uses a new generation of event IDs.
 update public.google_calendar_event_mappings set event_generation=event_generation+1,sync_status='pending',external_deleted_at=now() where integration_id=p_id;
 update public.google_calendar_integrations set google_calendar_id=null,provision_state='none',status='connecting',epoch=epoch+1,scan_cursor=null,last_scan_at=null where id=p_id;
 elsif p_action='sync' then
 if i.status<>'connected' or not i.sync_enabled then raise exception 'paused';end if;
 update public.google_calendar_integrations set scan_cursor=null,last_scan_at=null where id=p_id;
 elsif p_action='recover' then null;
 else raise exception 'invalid_action';end if;return 'ok';end $$;
create function public.gc_problem(p_id uuid,p_environment text,p_code text,p_pause boolean default false,p_epoch bigint default null) returns void language plpgsql security definer set search_path='' as $$ declare i public.google_calendar_integrations;begin
 if p_code not in ('authorization','calendar_missing','provisioning_unknown','ownership_conflict','repeated_failure','configuration') then raise exception 'invalid_error';end if;
 select * into i from public.google_calendar_integrations where id=p_id and environment=p_environment for update;if i.id is null or (p_epoch is not null and i.epoch<>p_epoch) then return;end if;
 update public.google_calendar_integrations set last_error_code=p_code,status=case when p_pause then 'reconnect_required' else status end,sync_enabled=case when p_pause then false else sync_enabled end,epoch=case when p_pause then epoch+1 else epoch end,updated_at=now() where id=p_id;
 if p_environment='production' and i.last_error_code is distinct from p_code then
 begin insert into public.admin_notifications(admin_user_id,kind,entity_id) select id,'calendar_integration_issue',p_id from public.profiles where role='admin';
 exception when others then raise warning 'Calendar issue notification unavailable (SQLSTATE %)',sqlstate;end;
 end if;end $$;
alter table public.admin_notifications drop constraint if exists admin_notifications_kind_check;
alter table public.admin_notifications add constraint admin_notifications_kind_check check(kind in ('customer_registered','appointment_confirmed','appointment_completed','calendar_integration_issue'));
-- Explicit function grants, including internal helpers. No browser-facing RPC access.
do $$ declare f record;begin
 for f in select p.oid::regprocedure signature,p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'gc\_%' escape '\' loop
 execute format('revoke all on function %s from public,anon,authenticated',f.signature);
 if f.proname not in ('gc_enqueue','gc_appointment_changed','gc_display_changed') then execute format('grant execute on function %s to service_role',f.signature);end if;
 end loop;end $$;
commit;
