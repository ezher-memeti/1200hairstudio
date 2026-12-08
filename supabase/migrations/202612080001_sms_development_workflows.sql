-- OPERATOR-APPLIED ONLY, after 202612070001_twilio_sms.sql. No settings/backfill.
begin;
create table public.sms_development_workflows(
 id uuid primary key default gen_random_uuid(),owner_admin_id uuid references public.profiles(id) on delete set null,
 token_hash text not null unique check(token_hash ~ '^[a-f0-9]{64}$'),recipient_hash text not null check(recipient_hash ~ '^[a-f0-9]{64}$'),recipient_last4 text not null,
 enabled boolean not null default true,reminder_delay_minutes integer check(reminder_delay_minutes between 1 and 15),
 max_appointments integer not null default 3 check(max_appointments between 1 and 3),max_messages integer not null default 8 check(max_messages between 1 and 8),max_segments integer not null default 20 check(max_segments between 1 and 20),
 created_at timestamptz not null default now(),expires_at timestamptz not null default now()+interval '2 hours',revoked_at timestamptz
);
-- Intentionally no appointment FK: reserve an unpredictable ID BEFORE the normal
-- INSERT so production SMS cannot win a post-commit enrollment race. Keep the
-- tombstone after deletion/expiry to exclude these test IDs from production SMS.
create table public.sms_development_appointments(
 appointment_id uuid primary key default gen_random_uuid(),workflow_id uuid not null references public.sms_development_workflows(id) on delete restrict,
 expected_customer_id uuid references public.customers(id) on delete set null,reserved_at timestamptz not null default now(),registered_at timestamptz
);
alter table public.sms_queue add column development_workflow_id uuid references public.sms_development_workflows(id) on delete restrict;
create index sms_dev_due on public.sms_queue(development_workflow_id,scheduled_at,available_at) where status='PENDING';
do $$declare t text;begin foreach t in array array['sms_development_workflows','sms_development_appointments'] loop
 execute format('alter table public.%I enable row level security',t);execute format('revoke all on public.%I from public,anon,authenticated',t);execute format('grant all on public.%I to service_role',t);
end loop;end $$;
create function public.sms_dev_digest(p_text text) returns text language sql immutable set search_path='' as $$select pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_text,'UTF8')),'hex')$$;
create function public.sms_dev_phone(p_text text) returns text language plpgsql immutable set search_path='' as $$
declare p text:=regexp_replace(coalesce(p_text,''),'[[:space:]()./-]','','g');begin
 if p like '00%' then p:='+'||substr(p,3);elsif p like '0%' then p:='+41'||substr(p,2);end if;
 if p !~ '^\+[1-9][0-9]{6,14}$' then return null;end if;return p;
end $$;
create function public.sms_dev_active(p_id uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.sms_development_workflows w join public.profiles p on p.id=w.owner_admin_id where w.id=p_id and w.enabled and w.revoked_at is null and w.expires_at>now() and p.role='admin')
$$;
create function public.sms_dev_start(p_owner uuid,p_hash text,p_phone text,p_delay integer default null) returns uuid language plpgsql security definer set search_path='' as $$
declare wid uuid;
begin
 if not exists(select 1 from public.profiles where id=p_owner and role='admin') or p_hash !~ '^[a-f0-9]{64}$' or p_phone is distinct from public.sms_dev_phone(p_phone) or p_phone is null or(p_delay is not null and p_delay not between 1 and 15) then raise exception 'development_authorization_invalid';end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_owner::text,1208));
 update public.sms_development_workflows set enabled=false,revoked_at=now() where owner_admin_id=p_owner and enabled;
 update public.sms_queue set status='CANCELLED',provider_error='development_workflow_replaced',updated_at=now() where status='PENDING' and development_workflow_id in(select id from public.sms_development_workflows where owner_admin_id=p_owner);
 insert into public.sms_development_workflows(owner_admin_id,token_hash,recipient_hash,recipient_last4,reminder_delay_minutes) values(p_owner,p_hash,public.sms_dev_digest(p_phone),right(p_phone,4),p_delay) returning id into wid;return wid;
end $$;
create function public.sms_dev_reserve(p_hash text,p_customer uuid,p_phone text) returns uuid language plpgsql security definer set search_path='' as $$
declare w public.sms_development_workflows%rowtype;aid uuid;
begin
 select * into w from public.sms_development_workflows where token_hash=p_hash for update;
 if not found or p_phone is null or not public.sms_dev_active(w.id) or w.recipient_hash<>public.sms_dev_digest(p_phone) or p_phone is distinct from public.sms_dev_phone(p_phone) then raise exception 'development_authorization_invalid';end if;
 if (select count(*) from public.sms_development_appointments where workflow_id=w.id)>=w.max_appointments then raise exception 'development_appointment_limit';end if;
 insert into public.sms_development_appointments(workflow_id,expected_customer_id) values(w.id,p_customer) returning appointment_id into aid;return aid;
end $$;
create function public.sms_dev_before_insert() returns trigger language plpgsql security definer set search_path='' as $$
declare m public.sms_development_appointments%rowtype;raw_phone text;w public.sms_development_workflows%rowtype;
begin
 select * into m from public.sms_development_appointments where appointment_id=new.id;
 if not found then return new;end if;
 select * into w from public.sms_development_workflows where id=m.workflow_id;
 if not public.sms_dev_active(w.id) or m.registered_at is not null or m.reserved_at<now()-interval '10 minutes' or new.customer_id is distinct from m.expected_customer_id then raise exception 'development_authorization_invalid';end if;
 select case when c.is_registered then c.phone else coalesce(new.customer_phone,new.guest_phone,c.phone) end into raw_phone from public.customers c where c.id=new.customer_id;
 if new.customer_id is null then raw_phone:=coalesce(new.customer_phone,new.guest_phone);end if;
 if public.sms_dev_digest(public.sms_dev_phone(raw_phone)) is distinct from w.recipient_hash then raise exception 'development_recipient_changed';end if;
 new.created_at:=now();return new;
end $$;
create trigger sms_dev_before_insert before insert on public.appointments for each row execute function public.sms_dev_before_insert();
create function public.sms_dev_enqueue(p_id uuid,p_kind text default null) returns void language plpgsql security definer set search_path='' as $$
declare a public.appointments%rowtype;m public.sms_development_appointments%rowtype;w public.sms_development_workflows%rowtype;l text;due timestamptz;
begin
 select * into m from public.sms_development_appointments where appointment_id=p_id;select * into w from public.sms_development_workflows where id=m.workflow_id;
 select * into a from public.appointments where id=p_id;
 if not found or not public.sms_dev_active(w.id) or a.created_at<w.created_at or a.customer_id is distinct from m.expected_customer_id then return;end if;
 update public.sms_development_appointments set registered_at=coalesce(registered_at,now()) where appointment_id=p_id;
 if not public.sms_has_consent(a.id) then return;end if;
 select coalesce(c.preferred_locale,a.booking_locale,'de') into l from public.customers c where c.id=a.customer_id;l:=coalesce(l,a.booking_locale,'de');if l not in('de','en') then l:='de';end if;
 if p_kind in('confirmation','rescheduled','cancelled') and ((p_kind='cancelled' and a.status='cancelled') or(p_kind<>'cancelled' and a.status='confirmed' and a.start_at>now())) then
 insert into public.sms_queue(appointment_id,customer_id,kind,locale,environment,delivery_mode,revision,appointment_start,scheduled_at,idempotency_key,is_test,created_by,development_workflow_id)
 values(a.id,a.customer_id,p_kind,l,'development:appointments:'||w.id,'live',a.sms_revision,a.start_at,now(),concat('development:',w.id,':',a.id,':',a.sms_revision,':',p_kind),true,w.owner_admin_id,w.id) on conflict(idempotency_key) do nothing;
 end if;
 if a.status='confirmed' and w.reminder_delay_minutes is not null then
  due:=now()+make_interval(mins=>w.reminder_delay_minutes);
  if due>=a.start_at-interval '1 minute' or due>=w.expires_at then return;end if;
  insert into public.sms_queue(appointment_id,customer_id,kind,locale,environment,delivery_mode,revision,appointment_start,scheduled_at,idempotency_key,is_test,created_by,development_workflow_id)
  values(a.id,a.customer_id,'reminder',l,'development:appointments:'||w.id,'live',a.sms_revision,a.start_at,due,concat('development:',w.id,':',a.id,':',a.sms_revision,':reminder'),true,w.owner_admin_id,w.id) on conflict(idempotency_key) do nothing;
 end if;
end $$;
create function public.sms_dev_claim(p_workflow uuid,p_appointment uuid default null) returns setof public.sms_queue language plpgsql security definer set search_path='' as $$
begin
 if not public.sms_dev_active(p_workflow) then return;end if;
 update public.sms_queue set status='DELIVERY_UNKNOWN',provider_error='worker_lease_expired',updated_at=now() where development_workflow_id=p_workflow and status='PROCESSING' and lease_until<now();
 return query with picked as(select q.id from public.sms_queue q join public.sms_development_appointments m on m.appointment_id=q.appointment_id and m.workflow_id=p_workflow where q.development_workflow_id=p_workflow and q.environment='development:appointments:'||p_workflow and q.delivery_mode='live' and q.is_test and q.status='PENDING' and q.scheduled_at<=now() and q.available_at<=now() and (p_appointment is null or q.appointment_id=p_appointment) order by q.scheduled_at for update of q skip locked limit 3)
 update public.sms_queue q set status='PROCESSING',attempts=attempts+1,claim_token=gen_random_uuid(),lease_until=now()+interval '120 seconds',updated_at=now() from picked where q.id=picked.id returning q.*;
end $$;
create function public.sms_dev_current(p_id uuid,p_claim uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare q public.sms_queue%rowtype;a public.appointments%rowtype;w public.sms_development_workflows%rowtype;m public.sms_development_appointments%rowtype;phone text;l text;
begin
 select * into q from public.sms_queue where id=p_id and claim_token=p_claim and status='PROCESSING' and lease_until>now();if not found or q.development_workflow_id is null then return null;end if;
 select * into w from public.sms_development_workflows where id=q.development_workflow_id;select * into m from public.sms_development_appointments where appointment_id=q.appointment_id and workflow_id=w.id;
 if not found or not public.sms_dev_active(w.id) or q.environment<>'development:appointments:'||w.id or q.delivery_mode<>'live' or not q.is_test or q.created_by is distinct from w.owner_admin_id or q.created_at<w.created_at then return null;end if;
 select * into a from public.appointments where id=q.appointment_id;
 if not found or a.created_at<w.created_at or a.customer_id is distinct from m.expected_customer_id or a.sms_revision<>q.revision or not public.sms_has_consent(a.id) or(q.kind='cancelled' and a.status<>'cancelled') or(q.kind<>'cancelled' and(a.status<>'confirmed' or a.start_at<=now())) or(q.kind='reminder' and q.scheduled_at<now()-interval '5 minutes') or(q.kind<>'reminder' and q.created_at<now()-interval '15 minutes') then return null;end if;
 select case when c.is_registered then c.phone else coalesce(a.customer_phone,a.guest_phone,c.phone) end,coalesce(c.preferred_locale,a.booking_locale,'de') into phone,l from public.customers c where c.id=a.customer_id;
 if a.customer_id is null then phone:=coalesce(a.customer_phone,a.guest_phone);l:=coalesce(a.booking_locale,'de');end if;
 phone:=public.sms_dev_phone(phone);if public.sms_dev_digest(phone) is distinct from w.recipient_hash then return null;end if;
 return jsonb_build_object('phone',phone,'start',a.start_at,'locale',l);
end $$;
create function public.sms_dev_revoke(p_id uuid,p_owner uuid) returns void language plpgsql security definer set search_path='' as $$
begin
 update public.sms_development_workflows set enabled=false,revoked_at=now() where id=p_id and owner_admin_id=p_owner;
 if found then update public.sms_queue set status='CANCELLED',provider_error='development_workflow_revoked',updated_at=now() where development_workflow_id=p_id and status='PENDING';end if;
end $$;

-- Preserve existing production behavior; the explicit private test marker is the only branch.
create or replace function public.sms_enqueue(p_id uuid,p_kind text default null) returns void language plpgsql security definer set search_path='' as $$
declare a public.appointments%rowtype;s public.sms_settings%rowtype;l text;minutes integer;slot integer;
begin
 if exists(select 1 from public.sms_development_appointments where appointment_id=p_id) then perform public.sms_dev_enqueue(p_id,p_kind);return;end if;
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

-- Preserve existing production behavior; the explicit private test marker is the only branch.
create or replace function public.sms_current(p_id uuid,p_claim uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare q public.sms_queue%rowtype;a public.appointments%rowtype;s public.sms_settings%rowtype;p text;l text;
begin
 select * into q from public.sms_queue where id=p_id and claim_token=p_claim and status='PROCESSING' and lease_until>now();if not found then return null;end if;
 if q.development_workflow_id is not null then return public.sms_dev_current(p_id,p_claim);end if;
 select * into s from public.sms_settings where singleton;
 if not s.enabled or q.environment<>s.environment or q.delivery_mode<>s.delivery_mode or q.created_at<s.activated_at then return null;end if;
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

-- Preserve existing production behavior; the explicit private test marker is the only branch.
create or replace function public.sms_authorize_dispatch(p_id uuid,p_claim uuid,p_phone text,p_segments integer) returns text language plpgsql security definer set search_path='' as $$
declare q public.sms_queue%rowtype;s public.sms_settings%rowtype;n integer;
begin
 -- Shared lock serializes budget reservations across concurrent workers.
 select * into s from public.sms_settings where singleton for update;
 if not found then return 'settings_unavailable';end if;
 select * into q from public.sms_queue where id=p_id and claim_token=p_claim and status='PROCESSING' and lease_until>now() for update;
 if not found or public.sms_current(p_id,p_claim) is null then return 'ineligible';end if;
 if p_segments not between 1 and 10 or p_phone !~ '^\+[1-9][0-9]{6,14}$' then return 'invalid_recipient';end if;
 if q.development_workflow_id is not null and (
 (select count(*) from public.sms_queue where development_workflow_id=q.development_workflow_id and dispatch_at is not null)>=(select max_messages from public.sms_development_workflows where id=q.development_workflow_id) or
 (select coalesce(sum(estimated_segments),0) from public.sms_queue where development_workflow_id=q.development_workflow_id and dispatch_at is not null)+p_segments>(select max_segments from public.sms_development_workflows where id=q.development_workflow_id)) then return 'development_limit';end if;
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

-- Existing function signatures and grants remain backward-compatible.
do $$declare r record;begin for r in select p.oid::regprocedure f from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'sms_dev_%' loop
 execute format('revoke all on function %s from public,anon,authenticated',r.f);execute format('grant execute on function %s to service_role',r.f);
end loop;end $$;
notify pgrst, 'reload schema';
commit;
