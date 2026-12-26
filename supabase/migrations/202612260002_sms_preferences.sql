begin;
-- Keep one account row per customer. Additional phone-only rows cover guests
-- and preserve withdrawals when another appointment uses the same number.
alter table public.sms_customer_preferences drop constraint sms_customer_preferences_pkey,
  alter column customer_id drop not null,
  add column id uuid primary key default gen_random_uuid(),
  add column phone text,
  add unique(customer_id), add unique(phone),
  add check (num_nonnulls(customer_id,phone)=1),
  add check (phone ~ '^\+[1-9][0-9]{6,14}$');
alter table public.sms_queue add column preference_hash text unique;

create function public.sms_phone_key(raw text) returns text language sql immutable as $$
  select case when n ~ '^00[1-9][0-9]{6,14}$' then '+'||substr(n,3)
    when n ~ '^0[1-9][0-9]{8}$' then '+41'||substr(n,2)
    when n ~ '^\+[1-9][0-9]{6,14}$' then n end
  from (select regexp_replace(raw,'[[:space:]()./-]','','g') n) s
$$;
create function public.sms_recipient(a public.appointments) returns text language sql stable set search_path='' as $$
 select public.sms_phone_key(case when c.is_registered then c.phone else coalesce(a.customer_phone,a.guest_phone,c.phone) end)
 from (select 1) s left join public.customers c on c.id=a.customer_id
$$;
create function public.sms_preference_state(cid uuid, num text) returns boolean language sql stable set search_path='' as $$
 select bool_and(enabled) from public.sms_customer_preferences where customer_id=cid or phone=num
$$;

create or replace function public.sms_has_consent(p_appointment uuid) returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select not a.sms_opted_out and coalesce(public.sms_preference_state(a.customer_id,public.sms_recipient(a)),a.sms_opt_in) from public.appointments a where id=p_appointment),false)
$$;

create function public.sms_apply_preference(cid uuid,num text,choice boolean) returns boolean language plpgsql security definer set search_path='' as $$
begin
 if choice is not null then
  -- Same lock order as final dispatch authorization.
  perform 1 from public.sms_settings where singleton for update;
  if cid is not null then
   insert into public.sms_customer_preferences(customer_id,enabled,consented_at) values(cid,choice,case when choice then now() end)
   on conflict(customer_id) do update set enabled=choice,updated_at=now(),consented_at=excluded.consented_at;
  end if;
  if num is not null then
   insert into public.sms_customer_preferences(phone,enabled,consented_at) values(num,choice,case when choice then now() end)
   on conflict(phone) do update set enabled=choice,updated_at=now(),consented_at=excluded.consented_at;
  end if;
  if not choice then
   update public.sms_queue q set status='CANCELLED',provider_error='consent_withdrawn',updated_at=now()
   where not q.is_test and q.status='PENDING' and (q.customer_id=cid or q.phone=num or exists
    (select 1 from public.appointments a where a.id=q.appointment_id and public.sms_recipient(a)=num));
  end if;
 end if;
 return coalesce(public.sms_preference_state(cid,num),false);
end $$;

create or replace function public.sms_set_customer_preference(p_customer uuid,p_enabled boolean) returns void language sql security definer set search_path='' as $$
 select public.sms_apply_preference(p_customer,public.sms_phone_key(c.phone),p_enabled) from public.customers c where c.id=p_customer
$$;

-- Existing withdrawals win. Import evidence of consent without enqueueing history.
insert into public.sms_customer_preferences(customer_id,enabled)
 select distinct customer_id,false from public.appointments where sms_opted_out and customer_id is not null
 on conflict(customer_id) do nothing;
insert into public.sms_customer_preferences(phone,enabled)
 select distinct num,false from (
 select public.sms_recipient(a) num from public.appointments a where a.sms_opted_out
 union select public.sms_phone_key(c.phone) from public.customers c join public.sms_customer_preferences p on c.id=p.customer_id where not p.enabled
 ) s where num is not null on conflict(phone) do nothing;
insert into public.sms_customer_preferences(customer_id,enabled,consented_at,source)
 select customer_id,true,max(sms_consented_at),'booking' from public.appointments a where sms_consent_source is distinct from 'admin' and customer_id is not null and sms_opt_in and not sms_opted_out and public.sms_has_consent(a.id) group by customer_id on conflict do nothing;
insert into public.sms_customer_preferences(phone,enabled,consented_at,source)
 select public.sms_recipient(a),true,max(sms_consented_at),'booking' from public.appointments a where sms_consent_source is distinct from 'admin' and customer_id is null and sms_opt_in and not sms_opted_out and public.sms_recipient(a) is not null group by public.sms_recipient(a) on conflict do nothing;

update public.sms_queue q set status='CANCELLED',provider_error='consent_withdrawn',updated_at=now()
from public.appointments a where q.appointment_id=a.id and not q.is_test and q.status='PENDING'
and public.sms_preference_state(a.customer_id,public.sms_recipient(a)) is false;

create function public.sms_keep_booking_consent() returns trigger language plpgsql security definer set search_path='' as $$
declare num text:=public.sms_recipient(new);
begin
 perform 1 from public.sms_settings where singleton for share;
 if not new.sms_opt_in or new.sms_opted_out or public.sms_preference_state(new.customer_id,num) is false then return new;end if;
 if new.customer_id is not null then
  insert into public.sms_customer_preferences(customer_id,enabled,consented_at,source) values(new.customer_id,true,now(),new.sms_consent_source) on conflict do nothing;
 elsif num is not null then
  insert into public.sms_customer_preferences(phone,enabled,consented_at,source) values(num,true,now(),new.sms_consent_source) on conflict do nothing;
 end if;
 return new;
end $$;
create trigger sms_accept_booking_consent after insert on public.appointments for each row
 execute function public.sms_keep_booking_consent();

create or replace function public.sms_record_booking_consent(p_appointment uuid) returns void language sql security definer set search_path='' as $$
 select public.sms_enqueue(a.id,'confirmation') from public.appointments a where a.id=p_appointment and a.sms_opt_in and not a.sms_opted_out and a.created_at>now()-interval '5 minutes'
$$;

create function public.sms_dispatch_with_preference(p_id uuid,p_claim uuid,p_phone text,p_segments integer,p_hash text) returns text language plpgsql security definer set search_path='' as $$
declare result text;
begin
 perform 1 from public.sms_settings where singleton for update;
 if p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then return 'invalid_request';end if;
 if exists(select 1 from public.sms_customer_preferences where phone=p_phone and not enabled) then return 'consent_withdrawn';end if;
 if public.sms_phone_key(public.sms_current(p_id,p_claim)->>'phone') is distinct from p_phone then return 'ineligible';end if;
 result:=public.sms_authorize_dispatch(p_id,p_claim,p_phone,p_segments);
 if result='authorized' then update public.sms_queue set preference_hash=p_hash where id=p_id;end if;
 return result;
end $$;

create function public.sms_link_preference(p_hash text,p_enabled boolean default null) returns boolean language plpgsql security definer set search_path='' as $$
declare job public.sms_queue;
begin
 select * into job from public.sms_queue where preference_hash=p_hash and not is_test and phone is not null and dispatch_at is not null and dispatch_at>now()-interval '90 days';
 if not found then return null;end if;
 -- A previously delivered link cannot enable SMS for a replacement phone.
 if p_enabled and job.customer_id is not null and exists(
   select 1 from public.customers c where c.id=job.customer_id and c.is_registered
   and public.sms_phone_key(c.phone) is distinct from job.phone
 ) then return null;end if;
 if p_enabled is null then
  return coalesce(public.sms_preference_state(job.customer_id,job.phone),true);
 end if;
 return public.sms_apply_preference(job.customer_id,job.phone,p_enabled);
end $$;
create function public.sms_stop_managed_appointment(p_id uuid) returns void language sql security definer set search_path='' as $$
 select public.sms_apply_preference(a.customer_id,public.sms_recipient(a),false) from public.appointments a where a.id=p_id
$$;
do $$declare f regprocedure;begin foreach f in array array[
 'public.sms_stop_managed_appointment(uuid)'::regprocedure, 'public.sms_phone_key(text)'::regprocedure,'public.sms_recipient(public.appointments)'::regprocedure,
 'public.sms_preference_state(uuid,text)'::regprocedure,'public.sms_apply_preference(uuid,text,boolean)'::regprocedure,
 'public.sms_keep_booking_consent()'::regprocedure,'public.sms_dispatch_with_preference(uuid,uuid,text,integer,text)'::regprocedure,
 'public.sms_link_preference(text,boolean)'::regprocedure] loop
 execute format('revoke all on function %s from public,anon,authenticated',f);
 execute format('grant execute on function %s to service_role',f);
 end loop;end $$;
notify pgrst,'reload schema';
commit;
