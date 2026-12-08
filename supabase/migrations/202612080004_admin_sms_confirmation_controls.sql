-- OPERATOR-APPLIED ONLY. After 202612080002; no historical enqueue/backfill.
begin;
alter table public.appointments add column sms_confirmation_requested boolean not null default true;
alter table public.appointments add column sms_consent_recorded_by uuid references public.profiles(id) on delete set null;
-- Admin consent is booking-specific and cannot override an explicit customer opt-out.
create or replace function public.sms_has_consent(p_appointment uuid) returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select not a.sms_opted_out and
  not (coalesce(a.sms_consent_source='admin',false) and coalesce(p.enabled=false,false)) and
  (coalesce(p.enabled,false) or (a.sms_opt_in and (p.customer_id is null or a.sms_consented_at>p.updated_at)))
 from public.appointments a left join public.sms_customer_preferences p on p.customer_id=a.customer_id where a.id=p_appointment),false)
$$;
create or replace function public.sms_appointment_before() returns trigger language plpgsql security definer set search_path='' as $$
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
 if tg_op='INSERT' then new.sms_consent_recorded_by:=null;end if;
 if tg_op='INSERT' and new.booking_source='admin' and new.sms_opt_in then
  if not exists(select 1 from public.profiles where id=auth.uid() and role='admin') then raise exception 'admin_consent_unauthorized';end if;
  new.sms_consent_source:='admin';new.sms_consent_recorded_by:=auth.uid();
 end if;
 if tg_op='UPDATE' then
  new.sms_consent_recorded_by:=old.sms_consent_recorded_by;
  if new.customer_id is distinct from old.customer_id then new.sms_consent_recorded_by:=null;end if;
 end if;
 return new;
end $$;
create or replace function public.sms_enqueue(p_id uuid,p_kind text default null) returns void language plpgsql security definer set search_path='' as $$
declare a public.appointments%rowtype;s public.sms_settings%rowtype;l text;minutes integer;slot integer;reason text;
begin
 if public.sms_retired_test(p_id) then return;end if;
 select * into s from public.sms_settings where singleton;
 select * into a from public.appointments where id=p_id;
 if not found or a.created_at<s.activated_at then return;end if;
 reason:=case when not s.enabled or not s.confirmation then 'SMS_DISABLED'
  when not a.sms_confirmation_requested then 'CONFIRMATION_NOT_REQUESTED'
  when not public.sms_has_consent(a.id) then case when exists(select 1 from public.sms_customer_preferences where customer_id=a.customer_id and not enabled) or a.sms_opted_out then 'CUSTOMER_OPTED_OUT' else 'CONSENT_REQUIRED' end else null end;
 select coalesce(c.preferred_locale,a.booking_locale,'de') into l from public.customers c where c.id=a.customer_id;
 l:=coalesce(l,a.booking_locale,'de');if l not in('de','en') then l:='de';end if;
 if p_kind='confirmation' and reason is not null and a.status='confirmed' and a.start_at>now() then
 insert into public.sms_queue(appointment_id,customer_id,kind,locale,environment,delivery_mode,revision,appointment_start,scheduled_at,idempotency_key,status,provider_error,processed_at)
 values(a.id,a.customer_id,'confirmation',l,s.environment,s.delivery_mode,a.sms_revision,a.start_at,now(),concat(s.environment,':',s.delivery_mode,':',extract(epoch from s.activated_at),':',a.id,':',a.sms_revision,':confirmation:skip:',reason),'SKIPPED',reason,now()) on conflict(idempotency_key) do nothing;
 end if;
 if not s.enabled or not public.sms_has_consent(a.id) then return;end if;
 if p_kind in('confirmation','rescheduled','cancelled') and
 ((p_kind='confirmation' and s.confirmation and a.sms_confirmation_requested) or(p_kind='rescheduled' and s.rescheduled) or(p_kind='cancelled' and s.cancelled)) and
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
 (q.kind='confirmation' and (not s.confirmation or not a.sms_confirmation_requested)) or(q.kind='rescheduled' and not s.rescheduled) or(q.kind='cancelled' and not s.cancelled) then return null;end if;
 select case when c.is_registered then c.phone else coalesce(a.customer_phone,a.guest_phone,c.phone) end,coalesce(c.preferred_locale,a.booking_locale,'de') into p,l from public.customers c where c.id=a.customer_id;
 if a.customer_id is null then p:=coalesce(a.customer_phone,a.guest_phone);l:=coalesce(a.booking_locale,'de');end if;
 return jsonb_build_object('phone',p,'start',a.start_at,'locale',l);
end $$;

notify pgrst,'reload schema';
commit;
