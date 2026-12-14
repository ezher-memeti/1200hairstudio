-- OPERATOR-APPLIED ONLY. Requires 202612070001_twilio_sms.sql.
-- Safe whether 202612080001 was applied or skipped. No historical backfill.
begin;
-- Retain former private reservation IDs as inert exclusion tombstones/diagnostics.
-- Never let an old explicitly authorized development record become production SMS.
create or replace function public.sms_retired_test(p_id uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
declare excluded boolean:=false;
begin
 if to_regclass('public.sms_development_appointments') is not null then
  execute 'select exists(select 1 from public.sms_development_appointments where appointment_id=$1)' into excluded using p_id;
 end if;
 return excluded;
end $$;
revoke all on function public.sms_retired_test(uuid) from public,anon,authenticated;
grant execute on function public.sms_retired_test(uuid) to service_role;
-- Stop old workflows first. Pending isolated jobs cannot migrate to production.
do $$begin
 if to_regclass('public.sms_development_workflows') is not null then
  execute 'update public.sms_development_workflows set enabled=false,revoked_at=coalesce(revoked_at,now()) where enabled';
 end if;
end $$;
update public.sms_queue set status='CANCELLED',provider_error='development_workflow_retired',updated_at=now()
 where environment like 'development:appointments:%' and status='PENDING';
-- In-flight provider outcomes remain unknown, never automatically resent.
update public.sms_queue set status='DELIVERY_UNKNOWN',provider_error='development_workflow_retired',updated_at=now()
 where environment like 'development:appointments:%' and status='PROCESSING';
drop trigger if exists sms_dev_before_insert on public.appointments;
create or replace function public.sms_enqueue(p_id uuid,p_kind text default null) returns void language plpgsql security definer set search_path='' as $$
declare a public.appointments%rowtype;s public.sms_settings%rowtype;l text;minutes integer;slot integer;
begin
 if public.sms_retired_test(p_id) then return;end if;
 select * into s from public.sms_settings where singleton;
 select * into a from public.appointments where id=p_id;
 if not found or not s.enabled or a.created_at<s.activated_at or not public.sms_has_consent(a.id) then return;end if;
 select coalesce(c.preferred_locale,a.booking_locale,'de') into l from public.customers c where c.id=a.customer_id;
 l:=coalesce(l,a.booking_locale,'de');if l not in('de','en') then l:='de';end if;
 if p_kind in('confirmation','rescheduled','cancelled') and
 ((p_kind='confirmation' and s.confirmation) or(p_kind='rescheduled' and s.rescheduled) or(p_kind='cancelled' and s.cancelled)) and
 ((p_kind='cancelled' and a.status='cancelled') or(a.status='confirmed' and a.start_at>now())) then
 insert into public.sms_queue(appointment_id,customer_id,kind,locale,environment,delivery_mode,revision,appointment_start,scheduled_at,idempotency_key)
 values(a.id,a.customer_id,p_kind,l,s.environment,s.delivery_mode,a.sms_revision,a.start_at,now(),concat(s.environment,':',s.delivery_mode,':',extract(epoch from s.activated_at),':',a.id,':',a.sms_revision,':',p_kind)) on conflict(idempotency_key) do nothing;
 end if;
 if a.status='confirmed' and s.reminder then
 for slot in 1..2 loop
  if slot=2 and not s.second_reminder then continue;end if;
  minutes:=case when slot=1 then s.reminder_minutes else s.second_minutes end;
  -- Never pair an immediate late reminder with a new booking confirmation.
  if a.start_at-make_interval(mins=>minutes)<=greatest(now(),a.created_at+interval '15 minutes') then continue;end if;
  insert into public.sms_queue(appointment_id,customer_id,kind,locale,environment,delivery_mode,revision,reminder_revision,appointment_start,scheduled_at,idempotency_key)
  values(a.id,a.customer_id,'reminder',l,s.environment,s.delivery_mode,a.sms_revision,s.reminder_revision,a.start_at,a.start_at-make_interval(mins=>minutes),concat(s.environment,':',s.delivery_mode,':',extract(epoch from s.activated_at),':',a.id,':',a.sms_revision,':reminder:',s.reminder_revision,':',slot)) on conflict(idempotency_key) do nothing;
 end loop;end if;
end $$;

create or replace function public.sms_current(p_id uuid,p_claim uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare q public.sms_queue%rowtype;a public.appointments%rowtype;s public.sms_settings%rowtype;p text;l text;
begin
 select * into q from public.sms_queue where id=p_id and claim_token=p_claim and status='PROCESSING' and lease_until>now();if not found then return null;end if;
 select * into s from public.sms_settings where singleton;
 if not s.enabled or q.environment<>s.environment or q.delivery_mode<>s.delivery_mode or q.created_at<s.activated_at then return null;end if;
 if public.sms_retired_test(q.appointment_id) or q.environment like 'development:appointments:%' then return null;end if;
 if q.kind<>'reminder' and q.created_at<now()-interval '24 hours' then return null;end if;
 if q.is_test then return jsonb_build_object('phone',q.phone,'start',q.appointment_start,'locale',q.locale);end if;
 select * into a from public.appointments where id=q.appointment_id;
 if not found or a.sms_revision<>q.revision or not public.sms_has_consent(a.id) or
 (q.kind='cancelled' and a.status<>'cancelled') or(q.kind<>'cancelled' and (a.status<>'confirmed' or a.start_at<=now())) or
 (q.kind='reminder' and (not s.reminder or q.reminder_revision<>s.reminder_revision or q.scheduled_at<now()-interval '15 minutes')) or
 (q.kind='confirmation' and not s.confirmation) or(q.kind='rescheduled' and not s.rescheduled) or(q.kind='cancelled' and not s.cancelled) then return null;end if;
 select case when c.is_registered then c.phone else coalesce(a.customer_phone,a.guest_phone,c.phone) end,coalesce(c.preferred_locale,a.booking_locale,'de') into p,l from public.customers c where c.id=a.customer_id;
 if a.customer_id is null then p:=coalesce(a.customer_phone,a.guest_phone);l:=coalesce(a.booking_locale,'de');end if;
 return jsonb_build_object('phone',p,'start',a.start_at,'locale',l);
end $$;

create or replace function public.sms_authorize_dispatch(p_id uuid,p_claim uuid,p_phone text,p_segments integer) returns text language plpgsql security definer set search_path='' as $$
declare q public.sms_queue%rowtype;s public.sms_settings%rowtype;n integer;
begin
 -- Shared lock serializes budget reservations across concurrent workers.
 select * into s from public.sms_settings where singleton for update;
 if not found then return 'settings_unavailable';end if;
 select * into q from public.sms_queue where id=p_id and claim_token=p_claim and status='PROCESSING' and lease_until>now() for update;
 if not found or public.sms_current(p_id,p_claim) is null then return 'ineligible';end if;
 if p_segments not between 1 and 10 or p_phone !~ '^\+[1-9][0-9]{6,14}$' then return 'invalid_recipient';end if;
 if q.dispatch_at is not null then return 'already_dispatched';end if;
 if q.delivery_mode='live' then
  select coalesce(sum(estimated_segments),0) into n from public.sms_queue where delivery_mode='live' and dispatch_at>=date_trunc('month',now() at time zone 'UTC') at time zone 'UTC';
  if n+p_segments>s.monthly_limit then return 'monthly_limit';end if;
  if (select count(*) from public.sms_queue where delivery_mode='live' and phone=p_phone and dispatch_at>now()-interval '24 hours')>=10 then return 'recipient_limit';end if;
 end if;
 update public.sms_queue set phone=p_phone,estimated_segments=p_segments,dispatch_at=now(),updated_at=now() where id=p_id;return 'authorized';
end $$;

create or replace function public.sms_apply_status(p_id uuid,p_sid text,p_status text,p_error text default null,p_segments integer default null,p_price numeric default null,p_currency text default null) returns boolean language plpgsql security definer set search_path='' as $$
declare q public.sms_queue%rowtype;oldrank integer;newrank integer;
begin
 if p_sid !~ '^SM[0-9a-fA-F]{32}$' or p_status not in('ACCEPTED','QUEUED','SENDING','SENT','DELIVERED','UNDELIVERED','FAILED') then return false;end if;
 select * into q from public.sms_queue where id=p_id and delivery_mode='live' and dispatch_at is not null for update;
 if not found or(q.provider_sid is not null and q.provider_sid<>p_sid) then return false;end if;
 oldrank:=case q.status when 'DELIVERED' then 5 when 'UNDELIVERED' then 4 when 'FAILED' then 4 when 'SENT' then 3 when 'QUEUED' then 2 else 0 end;
 newrank:=case p_status when 'DELIVERED' then 5 when 'UNDELIVERED' then 4 when 'FAILED' then 4 when 'SENT' then 3 else 2 end;
 update public.sms_queue set provider_sid=p_sid,
 status=case when newrank>oldrank then case when newrank=2 then 'QUEUED' else p_status end else status end,
 provider_error=case when newrank>oldrank then p_error else provider_error end,
 actual_segments=coalesce(p_segments,actual_segments),actual_price=coalesce(abs(p_price),actual_price),price_currency=coalesce(p_currency,price_currency),
 sent_at=case when p_status='SENT' then coalesce(sent_at,now()) else sent_at end,
 delivered_at=case when p_status='DELIVERED' then coalesce(delivered_at,now()) else delivered_at end,updated_at=now() where id=p_id;
 return true;
end $$;

create or replace function public.sms_finish(p_id uuid,p_claim uuid,p_result jsonb) returns void language plpgsql security definer set search_path='' as $$
declare q public.sms_queue%rowtype;state text;
begin
 select * into q from public.sms_queue where id=p_id and claim_token=p_claim for update;if not found then return;end if;
 -- An authenticated callback can arrive before the send response is persisted.
 if q.status not in('PROCESSING','DELIVERY_UNKNOWN') then return;end if;
 state:=p_result->>'status';
 if state='PENDING' and (q.attempts>=q.max_attempts or q.lease_until<now()) then state:='FAILED';end if;
 update public.sms_queue set status=state,provider_sid=coalesce(p_result->>'sid',provider_sid),provider_error=p_result->>'error',
 actual_segments=(p_result->>'segments')::integer,actual_price=abs((p_result->>'price')::numeric),price_currency=p_result->>'currency',
 available_at=now()+make_interval(secs=>least(3600,60*power(2,greatest(0,q.attempts-1)))::integer),
 -- Only an explicit no-acceptance rejection may return to PENDING.
 dispatch_at=case when state='PENDING' then null else dispatch_at end,
 processed_at=now(),updated_at=now() where id=p_id;
end $$;
-- Restored production functions no longer depend on the old development helpers.
-- Keep tables/column/FKs intact for diagnostics; do not delete existing records.
do $$declare r record;begin
 for r in select p.oid::regprocedure f from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'sms_dev_%' loop
  execute format('drop function %s',r.f);
 end loop;
end $$;
notify pgrst, 'reload schema';
commit;
