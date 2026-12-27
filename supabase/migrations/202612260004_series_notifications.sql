begin;

alter table public.recurring_bookings add column notification_revision bigint not null default 0;
alter table public.recurring_bookings drop constraint if exists recurring_bookings_status_check,
 add constraint recurring_bookings_status_check check(status in ('active','paused','completed','cancelled'));
alter table public.recurring_bookings drop constraint if exists recurring_bookings_weekday_check,
 add constraint recurring_bookings_weekday_check check(weekday between 0 and 7);
alter table public.sms_queue add column recurring_booking_id uuid references public.recurring_bookings(id) on delete set null,
 add column series_summary jsonb;
alter table public.admin_push_events add column series_summary jsonb;
alter table public.admin_notifications add column series_summary jsonb;

alter table public.admin_push_events drop constraint admin_push_events_kind_check,
 add check(kind in ('customer_registered','appointment_confirmed','appointment_completed','appointment_rescheduled','appointment_cancelled','series_event','test'));
alter table public.admin_notifications drop constraint admin_notifications_kind_check,
 add check(kind in ('customer_registered','appointment_confirmed','appointment_completed','appointment_rescheduled','appointment_cancelled','series_event','calendar_integration_issue'));

alter function public.admin_push_enabled(text,text) rename to admin_push_enabled_original;
create function public.admin_push_enabled(p_kind text,p_source text default null)
returns boolean language sql security definer set search_path='' as $$
 select public.admin_push_enabled_original(case when p_kind in ('series_event','appointment_rescheduled','appointment_cancelled')
 then 'appointment_confirmed' else p_kind end,p_source)
$$;
revoke all on function public.admin_push_enabled(text,text) from public,anon,authenticated;

-- The original inbox trigger handles its original event kinds.
create function public.series_inbox_created() returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into public.admin_notifications(admin_user_id,event_id,kind,entity_id,starts_at,booking_source)
 select p.id,new.id,new.kind,new.entity_id,new.starts_at,new.booking_source from public.profiles p where p.role='admin'
 on conflict(admin_user_id,event_id) where event_id is not null do nothing;
 return new;
end $$;
create trigger series_inbox_created after insert on public.admin_push_events for each row
when(new.kind in ('series_event','appointment_rescheduled','appointment_cancelled')) execute function public.series_inbox_created();

create function public.occurrence_changed_notification() returns trigger language plpgsql security definer set search_path='' as $$
declare kind text;
begin
 kind:=case when new.status='cancelled' and old.status<>'cancelled' then 'appointment_cancelled'
 when new.status='confirmed' and new.start_at<>old.start_at then 'appointment_rescheduled' end;
 if kind is not null then
 perform public.admin_push_enqueue(concat(kind,':',new.id,':',new.sms_revision),kind,new.id,new.start_at,new.booking_source);
 end if;
 return new;
end $$;
create trigger occurrence_changed_notification after update of status,start_at on public.appointments for each row
when(new.recurring_booking_id is not null and new.recurring_booking_id::text is distinct from current_setting('studio.series_operation',true))
execute function public.occurrence_changed_notification();
revoke all on function public.occurrence_changed_notification(),public.series_inbox_created() from public,anon,authenticated;

-- During bulk operations keep the ordinary reminder scheduler and invalidation.
alter function public.sms_enqueue(uuid,text) rename to sms_enqueue_occurrence;
create function public.sms_enqueue(p_id uuid,p_kind text default null) returns void
language plpgsql security definer set search_path='' as $$
declare series uuid;
begin
 select recurring_booking_id into series from public.appointments where id=p_id;
 if series is not null and (p_kind='confirmation' or current_setting('studio.series_operation',true)=series::text) then
   perform public.sms_enqueue_occurrence(p_id,null);
 else perform public.sms_enqueue_occurrence(p_id,p_kind); end if;
end $$;

drop trigger admin_push_appointment_persisted on public.appointments;
create trigger admin_push_appointment_persisted after insert or update of status on public.appointments
for each row when(new.recurring_booking_id is null or
 (new.status <> 'confirmed' or new.recurring_booking_id::text is distinct from current_setting('studio.series_operation',true)))
execute function public.admin_push_appointment_trigger();

alter function public.sms_current(uuid,uuid) rename to sms_current_occurrence;
create function public.sms_current(p_id uuid,p_claim uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare q public.sms_queue; c public.customers; r public.recurring_bookings; s public.sms_settings;
begin
 select * into q from public.sms_queue where id=p_id;
 if q.series_summary is null then return public.sms_current_occurrence(p_id,p_claim);end if;
 select * into r from public.recurring_bookings where id=q.recurring_booking_id;
 select * into c from public.customers where id=r.customer_id;
 select * into s from public.sms_settings where singleton;
 if q.status='PROCESSING' and q.claim_token=p_claim and q.lease_until>now() and q.created_at>=s.activated_at
 and q.created_at>now()-interval '24 hours' and r.notification_revision=q.revision and c.id=q.customer_id
 and s.enabled and s.environment=q.environment and s.delivery_mode=q.delivery_mode
 and (case q.kind when 'confirmation' then s.confirmation when 'rescheduled' then s.rescheduled else s.cancelled end)
 and q.phone=public.sms_phone_key(c.phone) and public.sms_preference_state(c.id,q.phone) is true then
 return jsonb_build_object('phone',q.phone,'locale',q.locale,'start',q.appointment_start,'series',q.series_summary);
 end if;
 return null;
end $$;

create function public.series_notify(p_series uuid,p_action text,p_count integer,p_source text)
returns void language plpgsql security definer set search_path='' as $$
declare r public.recurring_bookings; c public.customers; s public.sms_settings; summary jsonb; v_event_key text; push_id uuid; kind text;
begin
 update public.recurring_bookings set notification_revision=notification_revision+1 where id=p_series returning * into strict r;
 select * into strict c from public.customers where id=r.customer_id;
 summary:=jsonb_build_object('action',p_action,'frequency',r.frequency,'weekday',r.weekday,'time',to_char(r.start_time,'HH24:MI'),
 'first',r.starts_on,'last',coalesce(r.ends_on,(select max(recurring_occurrence_date) from public.appointments where recurring_booking_id=p_series),r.starts_on),'count',p_count);
 v_event_key:=concat('series:',r.id,':',r.notification_revision);
 perform public.admin_push_enqueue(v_event_key,'series_event',r.id,null,p_source);
 select e.id into strict push_id from public.admin_push_events e where e.event_key=v_event_key;
 update public.admin_push_events set series_summary=summary||jsonb_build_object('name',c.full_name) where id=push_id;
 update public.admin_notifications set series_summary=summary||jsonb_build_object('name',c.full_name) where event_id=push_id;
 kind:=case p_action when 'created' then 'confirmation' when 'paused' then 'cancelled' when 'cancelled' then 'cancelled' else 'rescheduled' end;
 select * into s from public.sms_settings where singleton;
 if p_count>0 and s.enabled and (case kind when 'confirmation' then s.confirmation when 'cancelled' then s.cancelled else s.rescheduled end)
 and public.sms_preference_state(c.id,public.sms_phone_key(c.phone)) is true then
 insert into public.sms_queue(customer_id,recurring_booking_id,series_summary,kind,phone,locale,environment,delivery_mode,revision,appointment_start,scheduled_at,idempotency_key)
 values(c.id,r.id,summary,kind,public.sms_phone_key(c.phone),case when c.preferred_locale='en' then 'en' else 'de' end,s.environment,s.delivery_mode,r.notification_revision,
 coalesce((r.starts_on+r.start_time) at time zone 'Europe/Zurich',now()),now(),v_event_key) on conflict(idempotency_key) do nothing;
 end if;
end $$;

-- Serialize operations on a series. Conflict subtransactions preserve other available slots.
create function public.series_apply(p_id uuid,p_action text,p_source text,p_template jsonb,p_slots jsonb)
returns public.recurring_bookings language plpgsql security definer set search_path='' as $$
declare r public.recurring_bookings; c public.customers; v public.services; x jsonb; d date; reason text; n integer:=0; booked integer;
begin
 if p_action not in ('created','resumed','paused','cancelled','rescheduled') or p_source not in ('admin','customer') then raise exception 'invalid series operation';end if;
 if p_action='created' then
 insert into public.recurring_bookings(id,customer_id,service_id,frequency,weekday,start_time,starts_on,ends_on,total_occurrences)
 values(p_id,(p_template->>'customer_id')::uuid,(p_template->>'service_id')::uuid,p_template->>'frequency',(p_template->>'weekday')::int,
 (p_template->>'start_time')::time,(p_template->>'starts_on')::date,(p_template->>'ends_on')::date,0)
 on conflict(id) do nothing;
 if not found then select * into strict r from public.recurring_bookings where id=p_id and customer_id=(p_template->>'customer_id')::uuid and service_id=(p_template->>'service_id')::uuid;return r;end if;
 end if;
 select * into strict r from public.recurring_bookings where id=p_id for update;
 if (p_action='resumed' and r.status<>'paused') or (p_action='paused' and r.status<>'active') or r.status='cancelled' then return r;end if;
 perform set_config('studio.series_operation',p_id::text,true);
 if p_action in ('paused','cancelled') then
 update public.appointments set status='cancelled',cancelled_at=now(),updated_at=now()
 where recurring_booking_id=p_id and status='confirmed' and start_at>now();
 get diagnostics n=row_count;
 if p_action='cancelled' and r.status='paused' and n=0 then
 select count(*) into n from public.appointments where recurring_booking_id=p_id and start_at>now() and cancelled_at=r.paused_at;
 end if;
 update public.recurring_bookings set status=p_action,is_active=false,paused_at=case when p_action='paused' then now() else paused_at end,
 cancelled_at=case when p_action='cancelled' then now() end,updated_at=now() where id=p_id;
 else
 select * into strict c from public.customers where id=r.customer_id;
 select * into strict v from public.services where id=r.service_id and is_active;
 if p_action='rescheduled' then
 if r.status<>'active' or r.start_time=(p_template->>'start_time')::time then return r;end if;
 update public.recurring_bookings set start_time=(p_template->>'start_time')::time where id=p_id;
 end if;
 for x in select value from jsonb_array_elements(p_slots) loop
 d:=(x->>'occurrenceDate')::date; reason:=x->>'reason';
 if reason is null then
 begin
 if p_action='rescheduled' then
 update public.appointments set start_at=(x->>'startAt')::timestamptz,end_at=(x->>'endAt')::timestamptz,updated_at=now()
 where recurring_booking_id=p_id and recurring_occurrence_date=d and status='confirmed' and start_at>now() and start_at=(x->>'previousStart')::timestamptz;
 if not found then raise exception 'Series changed during preview';end if;
 elsif p_action='resumed' and exists(select from public.appointments where recurring_booking_id=p_id and recurring_occurrence_date=d) then
 update public.appointments set start_at=(x->>'startAt')::timestamptz,end_at=(x->>'endAt')::timestamptz,status='confirmed',cancelled_at=null,updated_at=now()
 where recurring_booking_id=p_id and recurring_occurrence_date=d and status='cancelled'
 and (r.paused_at is null or cancelled_at=r.paused_at);
 else
 insert into public.appointments(customer_id,service_id,booking_source,customer_name,customer_email,customer_phone,booking_locale,start_at,end_at,status,original_price,discount_amount,final_price,booking_reference,manage_token_hash,encrypted_manage_token,recurring_booking_id,recurring_occurrence_date,sms_confirmation_requested)
 values(c.id,v.id,p_source,c.full_name,c.email,c.phone,p_template->>'locale',(x->>'startAt')::timestamptz,(x->>'endAt')::timestamptz,'confirmed',v.price,0,v.price,
 x->>'reference',x->>'hash',x->>'encrypted',p_id,d,false);
 end if;
 if found then n:=n+1;end if;
 exception when exclusion_violation then reason:='Time unavailable due to a concurrent booking';
 end;
 end if;
 if reason is not null then
 if p_action='rescheduled' then raise exception 'Time unavailable for one or more occurrences';end if;
 insert into public.recurring_booking_conflicts(recurring_booking_id,occurrence_date,reason,status) values(p_id,d,reason,'unresolved')
 on conflict(recurring_booking_id,occurrence_date) do update set reason=excluded.reason,status='unresolved';
 end if;
 end loop;
 if p_action='rescheduled' and n<>(select count(*) from public.appointments where recurring_booking_id=p_id and status='confirmed' and start_at>now()) then
 raise exception 'Series changed during preview';end if;
 select count(*) into booked from public.appointments where recurring_booking_id=p_id and status<>'cancelled';
 update public.recurring_bookings set status='active',is_active=true,paused_at=null,total_occurrences=booked,updated_at=now() where id=p_id;
 end if;
 perform public.series_notify(p_id,p_action,n,p_source);
 select * into r from public.recurring_bookings where id=p_id;
 return r;
end $$;
revoke all on function public.series_apply(uuid,text,text,jsonb,jsonb),public.series_notify(uuid,text,integer,text),public.sms_enqueue(uuid,text),public.sms_current(uuid,uuid) from public,anon,authenticated;
grant execute on function public.series_apply(uuid,text,text,jsonb,jsonb),public.sms_current(uuid,uuid) to service_role;
alter function public.admin_push_claim(integer,uuid) rename to admin_push_claim_deliveries;
create function public.admin_push_claim(p_limit integer default 8,p_delivery uuid default null)
returns table(id uuid,claim_token uuid,attempts integer,event_id uuid,kind text,starts_at timestamptz,locale text,endpoint text,p256dh text,auth_key text,vapid_public_key text,series_summary jsonb)
language sql security definer set search_path='' as $$
 select d.*,e.series_summary from public.admin_push_claim_deliveries(p_limit,p_delivery) d
 join public.admin_push_events e on e.id=d.event_id
$$;
revoke all on function public.admin_push_claim(integer,uuid) from public,anon,authenticated;
grant execute on function public.admin_push_claim(integer,uuid) to service_role;
notify pgrst,'reload schema';
commit;
