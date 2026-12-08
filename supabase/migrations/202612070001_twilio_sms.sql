-- Operator-applied only. No backfill and no changes to existing RLS policies.
begin;
alter table public.appointments add column sms_opt_in boolean not null default false,
 add column sms_opted_out boolean not null default false,
 add column sms_consented_at timestamptz,
 add column sms_consent_source text,
 add column sms_revision bigint not null default 1;
create table public.sms_settings(
 singleton boolean primary key default true check(singleton),enabled boolean not null default false,
 environment text not null default 'production',delivery_mode text not null default 'mock' check(delivery_mode in('mock','test','live')),
 activated_at timestamptz not null default now(),
 confirmation boolean not null default true,reminder boolean not null default true,rescheduled boolean not null default true,cancelled boolean not null default true,
 reminder_minutes integer not null default 1440 check(reminder_minutes between 30 and 10080),
 second_reminder boolean not null default false,second_minutes integer not null default 120 check(second_minutes between 15 and 10080),
 reminder_revision bigint not null default 1,monthly_limit integer not null default 100 check(monthly_limit between 1 and 10000),
 updated_at timestamptz not null default now(),check(not second_reminder or second_minutes<reminder_minutes)
);
insert into public.sms_settings(singleton) values(true);
create table public.sms_customer_preferences(
 customer_id uuid primary key references public.customers(id) on delete cascade,
 enabled boolean not null default false,consented_at timestamptz,source text not null default 'account',updated_at timestamptz not null default now()
);
-- Queue is also the retained delivery history. No second, redundant logs table.
create table public.sms_queue(
 id uuid primary key default gen_random_uuid(),appointment_id uuid references public.appointments(id) on delete set null,
 customer_id uuid references public.customers(id) on delete set null,
 kind text not null check(kind in('confirmation','reminder','rescheduled','cancelled')),
 locale text not null check(locale in('de','en')),environment text not null,delivery_mode text not null check(delivery_mode in('mock','test','live')),
 revision bigint not null default 1,reminder_revision bigint not null default 1,
 appointment_start timestamptz not null,scheduled_at timestamptz not null,
 status text not null default 'PENDING' check(status in('PENDING','PROCESSING','QUEUED','SENT','DELIVERED','UNDELIVERED','FAILED','CANCELLED','SKIPPED','SIMULATED','DELIVERY_UNKNOWN')),
 attempts integer not null default 0,max_attempts integer not null default 4,available_at timestamptz not null default now(),
 claim_token uuid,lease_until timestamptz,dispatch_at timestamptz,processed_at timestamptz,sent_at timestamptz,delivered_at timestamptz,
 idempotency_key text not null unique,provider_sid text unique,provider_error text,
 phone text,estimated_segments integer,actual_segments integer,actual_price numeric(12,6),price_currency text,
 is_test boolean not null default false,created_by uuid references public.profiles(id) on delete set null,
 created_at timestamptz not null default now(),updated_at timestamptz not null default now()
);
create index sms_due on public.sms_queue(environment,delivery_mode,available_at,scheduled_at) where status='PENDING';
create index sms_history on public.sms_queue(created_at desc,id desc);
create index sms_filter_history on public.sms_queue(environment,status,kind,created_at desc,id desc);
create index sms_appointment on public.sms_queue(appointment_id,status);
create index sms_live_budget on public.sms_queue(dispatch_at) where delivery_mode='live';
do $$declare t text;begin foreach t in array array['sms_settings','sms_customer_preferences','sms_queue'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant all on public.%I to service_role',t);
end loop;end $$;

create function public.sms_has_consent(p_appointment uuid) returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select not a.sms_opted_out and (coalesce(p.enabled,false) or (a.sms_opt_in and (p.customer_id is null or a.sms_consented_at>p.updated_at))) from public.appointments a left join public.sms_customer_preferences p on p.customer_id=a.customer_id where a.id=p_appointment),false)
$$;
create function public.sms_enqueue(p_id uuid,p_kind text default null) returns void language plpgsql security definer set search_path='' as $$
declare a public.appointments%rowtype;s public.sms_settings%rowtype;l text;minutes integer;slot integer;
begin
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
create function public.sms_appointment_before() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='INSERT' then
  new.sms_revision:=1;
  new.sms_consented_at:=case when new.sms_opt_in then now() else null end;
  new.sms_consent_source:=case when new.sms_opt_in then 'booking' else null end;
 else
  new.sms_consented_at:=old.sms_consented_at;new.sms_consent_source:=old.sms_consent_source;
  if new.customer_id is distinct from old.customer_id then new.sms_opt_in:=false;new.sms_opted_out:=false;new.sms_consented_at:=null;new.sms_consent_source:=null;end if;
  new.sms_revision:=old.sms_revision+case when (new.start_at,new.end_at,new.status,new.customer_id) is distinct from(old.start_at,old.end_at,old.status,old.customer_id) then 1 else 0 end;
  if new.sms_opt_in and not old.sms_opt_in then new.sms_consented_at:=now();new.sms_consent_source:='booking';end if;
 end if;
 return new;
end $$;
create function public.sms_appointment_after() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='INSERT' then perform public.sms_enqueue(new.id,'confirmation');
 elsif new.sms_revision<>old.sms_revision or (new.sms_opt_in,new.sms_opted_out) is distinct from(old.sms_opt_in,old.sms_opted_out) then
  if new.sms_revision<>old.sms_revision or not public.sms_has_consent(new.id) then
   update public.sms_queue set status='CANCELLED',provider_error='appointment_changed',updated_at=now() where appointment_id=new.id and status='PENDING';
  end if;
  if new.status='cancelled' and old.status<>'cancelled' then perform public.sms_enqueue(new.id,'cancelled');
  elsif new.status='confirmed' then perform public.sms_enqueue(new.id,case when new.start_at<>old.start_at then 'rescheduled' else null end);end if;
 end if;return new;
exception when others then
 -- Notification infrastructure must never roll back an appointment transaction.
 raise warning 'SMS enqueue unavailable (SQLSTATE %)',sqlstate;return new;
end $$;
create trigger sms_appointment_before before insert or update on public.appointments for each row execute function public.sms_appointment_before();
create trigger sms_appointment_after after insert or update on public.appointments for each row execute function public.sms_appointment_after();

create function public.sms_save_settings(p_values jsonb,p_environment text,p_mode text) returns void language plpgsql security definer set search_path='' as $$
declare old public.sms_settings%rowtype;changed boolean;a record;
begin
 select * into old from public.sms_settings where singleton for update;
 changed:=old.environment<>p_environment or old.delivery_mode<>p_mode or (not old.enabled and (p_values->>'enabled')::boolean);
 update public.sms_settings set enabled=(p_values->>'enabled')::boolean,environment=p_environment,delivery_mode=p_mode,
 activated_at=case when changed then now() else activated_at end,
 confirmation=(p_values->>'confirmation')::boolean,reminder=(p_values->>'reminder')::boolean,rescheduled=(p_values->>'rescheduled')::boolean,cancelled=(p_values->>'cancelled')::boolean,
 reminder_minutes=(p_values->>'reminder_minutes')::integer,second_reminder=(p_values->>'second_reminder')::boolean,second_minutes=(p_values->>'second_minutes')::integer,monthly_limit=(p_values->>'monthly_limit')::integer,
 reminder_revision=reminder_revision+1,updated_at=now() where singleton;
 update public.sms_queue set status='CANCELLED',provider_error='settings_changed',updated_at=now() where status='PENDING' and (changed or kind='reminder' or not(p_values->>'enabled')::boolean);
 -- Reconcile only future reminders from this activation. Never backfill confirmations.
 if not changed then for a in select id from public.appointments where status='confirmed' and start_at>now() and created_at>=old.activated_at loop perform public.sms_enqueue(a.id);end loop;end if;
end $$;
create function public.sms_set_customer_preference(p_customer uuid,p_enabled boolean) returns void language plpgsql security definer set search_path='' as $$
begin
 insert into public.sms_customer_preferences(customer_id,enabled,consented_at) values(p_customer,p_enabled,case when p_enabled then now() else null end)
 on conflict(customer_id) do update set enabled=p_enabled,consented_at=case when p_enabled then now() else sms_customer_preferences.consented_at end,updated_at=now();
 if not p_enabled then
  -- Withdrawal timestamp invalidates earlier per-booking consent without
  -- rewriting historical appointments or waking unrelated Calendar triggers.
  update public.sms_queue set status='CANCELLED',provider_error='consent_withdrawn',updated_at=now() where customer_id=p_customer and status='PENDING';
 end if;
end $$;

-- Called only by the trusted booking server after its INSERT is confirmed.
-- Failure is isolated from booking success; explicit consent never grants Auth access.
create function public.sms_record_booking_consent(p_appointment uuid) returns void language plpgsql security definer set search_path='' as $$
begin
 update public.appointments set sms_opt_in=true,sms_opted_out=false where id=p_appointment and status='confirmed' and created_at>now()-interval '5 minutes';
 if found then perform public.sms_enqueue(p_appointment,'confirmation');end if;
end $$;
create function public.sms_claim(p_environment text,p_mode text,p_id uuid default null) returns setof public.sms_queue language plpgsql security definer set search_path='' as $$
begin
 -- A worker crash may have happened after provider acceptance. Never auto-resend.
 update public.sms_queue set status='DELIVERY_UNKNOWN',provider_error='worker_lease_expired',updated_at=now() where status='PROCESSING' and lease_until<now() and environment=p_environment and delivery_mode=p_mode;
 return query with picked as(select q.id from public.sms_queue q join public.sms_settings s on s.singleton where s.enabled and s.environment=p_environment and s.delivery_mode=p_mode and q.environment=p_environment and q.delivery_mode=p_mode and q.created_at>=s.activated_at and q.status='PENDING' and q.scheduled_at<=now() and q.available_at<=now() and (p_id is null or q.id=p_id) order by q.scheduled_at for update of q skip locked limit 3)
 update public.sms_queue q set status='PROCESSING',attempts=q.attempts+1,claim_token=gen_random_uuid(),lease_until=now()+interval '120 seconds',updated_at=now() from picked where q.id=picked.id returning q.*;
end $$;
-- Return current data only; phone and consent are checked again at dispatch.
create function public.sms_current(p_id uuid,p_claim uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare q public.sms_queue%rowtype;a public.appointments%rowtype;s public.sms_settings%rowtype;p text;l text;
begin
 select * into q from public.sms_queue where id=p_id and claim_token=p_claim and status='PROCESSING' and lease_until>now();if not found then return null;end if;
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
create function public.sms_authorize_dispatch(p_id uuid,p_claim uuid,p_phone text,p_segments integer) returns text language plpgsql security definer set search_path='' as $$
declare q public.sms_queue%rowtype;s public.sms_settings%rowtype;n integer;
begin
 -- Shared lock serializes budget reservations across concurrent workers.
 select * into s from public.sms_settings where singleton for update;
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

create function public.sms_finish(p_id uuid,p_claim uuid,p_result jsonb) returns void language plpgsql security definer set search_path='' as $$
declare q public.sms_queue%rowtype;state text;
begin
 select * into q from public.sms_queue where id=p_id and claim_token=p_claim for update;if not found then return;end if;
 -- An authenticated callback can arrive before the send response is persisted.
 if q.status not in('PROCESSING','DELIVERY_UNKNOWN') then return;end if;
 state:=p_result->>'status';
 if state='PENDING' and (q.attempts>=q.max_attempts or q.lease_until<now()) then state:='FAILED';end if;
 update public.sms_queue set status=state,provider_sid=coalesce(p_result->>'sid',provider_sid),provider_error=p_result->>'error',
 actual_segments=(p_result->>'segments')::integer,actual_price=(p_result->>'price')::numeric,price_currency=p_result->>'currency',
 available_at=now()+make_interval(secs=>least(3600,60*power(2,greatest(0,q.attempts-1)))::integer),
 -- Only an explicit no-acceptance rejection may return to PENDING.
 dispatch_at=case when state='PENDING' then null else dispatch_at end,
 processed_at=now(),updated_at=now() where id=p_id;
end $$;
create function public.sms_apply_status(p_id uuid,p_sid text,p_status text,p_error text default null,p_segments integer default null,p_price numeric default null,p_currency text default null) returns boolean language plpgsql security definer set search_path='' as $$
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
 actual_segments=coalesce(p_segments,actual_segments),actual_price=coalesce(p_price,actual_price),price_currency=coalesce(p_currency,price_currency),
 sent_at=case when p_status='SENT' then coalesce(sent_at,now()) else sent_at end,
 delivered_at=case when p_status='DELIVERED' then coalesce(delivered_at,now()) else delivered_at end,updated_at=now() where id=p_id;
 return true;
end $$;
create function public.sms_usage() returns jsonb language sql stable security definer set search_path='' as $$
 with bounds as(select date_trunc('month',now() at time zone 'UTC') at time zone 'UTC' as since), scoped as(select q.* from public.sms_queue q join public.sms_settings s on s.singleton and s.environment=q.environment)
 select jsonb_build_object(
 'sent',count(*) filter(where delivery_mode='live' and provider_sid is not null and dispatch_at>=b.since),
 'delivered',count(*) filter(where delivery_mode='live' and status='DELIVERED' and dispatch_at>=b.since),
 'failed',count(*) filter(where status in('FAILED','UNDELIVERED','DELIVERY_UNKNOWN') and coalesce(processed_at,updated_at)>=b.since),
 'pending',count(*) filter(where status in('PENDING','PROCESSING')),
 'simulated',count(*) filter(where status='SIMULATED' and processed_at>=b.since),
 'reservedSegments',coalesce(sum(estimated_segments) filter(where delivery_mode='live' and dispatch_at>=b.since),0),
 'billableSegments',coalesce(sum(actual_segments) filter(where delivery_mode='live' and dispatch_at>=b.since),0),
 'costs',coalesce((select jsonb_object_agg(price_currency,total) from(select price_currency,sum(actual_price) total from scoped where delivery_mode='live' and actual_price is not null and price_currency is not null and dispatch_at>=b.since group by price_currency)c),'{}'::jsonb))
 from bounds b left join scoped on true group by b.since
$$;
create function public.sms_customer_deleted() returns trigger language plpgsql security definer set search_path='' as $$
begin
 -- Appointment ownership changes clear consent in sms_appointment_before.
 update public.sms_queue set status='CANCELLED',provider_error='customer_deleted',updated_at=now() where customer_id=old.id and status='PENDING';
 return old;
end $$;
create trigger sms_customer_deleted before delete on public.customers for each row execute function public.sms_customer_deleted();
create function public.sms_cleanup() returns void language plpgsql security definer set search_path='' as $$
begin
 update public.sms_queue set phone=null where id in(select id from public.sms_queue where created_at<now()-interval '90 days' and phone is not null and status not in('PENDING','PROCESSING') limit 1000);
 delete from public.sms_queue where id in(select id from public.sms_queue where created_at<now()-interval '365 days' and status not in('PENDING','PROCESSING') limit 1000);
end $$;
-- No public/browser access to helpers, queue claims, statistics or dispatch.
do $$declare r record;begin for r in select p.oid::regprocedure f from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'sms\_%' escape '\' loop
 execute format('revoke all on function %s from public,anon,authenticated',r.f);
 execute format('grant execute on function %s to service_role',r.f);
end loop;end $$;
do $$begin
 if exists(select 1 from information_schema.columns where table_schema='public' and table_name='notification_settings' and column_name='appointment_reminder_whatsapp_enabled') then
  execute 'update public.notification_settings set appointment_reminder_whatsapp_enabled=false where appointment_reminder_whatsapp_enabled=true';
 end if;
end $$;
commit;
