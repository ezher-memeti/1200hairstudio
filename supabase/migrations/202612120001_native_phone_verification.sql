-- OPERATOR APPLIED ONLY. Native Auth owns all OTPs; these rows authorize delivery, never store codes.
begin;
do $$begin if to_regprocedure('public.consume_auth_form_bucket(text,integer)') is null then raise exception 'Apply existing auth form validation migration first';end if;end $$;
create table public.phone_verification_settings (
 singleton boolean primary key default true check(singleton),
 enabled boolean not null default false,
 mk_test_phones text[] not null default '{}',
 messaging_service_sid text check(messaging_service_sid ~ '^MG[a-fA-F0-9]{32}$')
);
insert into public.phone_verification_settings(singleton) values(true);
create table public.phone_verification_requests (
 id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
 phone text not null check(phone ~ '^\+[1-9][0-9]{6,14}$'), created_at timestamptz not null default now(),
 claimed_at timestamptz, provider_message_id text, outcome text not null default 'pending' check(outcome in('pending','accepted','failed','unknown'))
);
create index phone_verification_recent on public.phone_verification_requests(user_id,created_at desc);
alter table public.phone_verification_settings enable row level security;
alter table public.phone_verification_requests enable row level security;
revoke all on public.phone_verification_settings,public.phone_verification_requests from public,anon,authenticated;
grant all on public.phone_verification_settings,public.phone_verification_requests to service_role;

create function public.phone_verification_budget(p_user uuid,p_phone text,p_ip_hash text,p_action text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare wait_seconds integer; last_send timestamptz; request_id uuid; cfg public.phone_verification_settings%rowtype;
begin
 select * into cfg from public.phone_verification_settings where singleton;
 if not cfg.enabled or cfg.messaging_service_sid is null then return jsonb_build_object('code','disabled');end if;
 if p_phone is null or p_phone !~ '^\+[1-9][0-9]{6,14}$' or p_ip_hash is null or p_ip_hash !~ '^[a-f0-9]{64}$' or p_action is null or p_user is null or p_action not in('send','verify') then return jsonb_build_object('code','invalid_request');end if;
 if not exists(select 1 from auth.users u join public.profiles p on p.id=u.id join public.customers c on c.profile_id=p.id where u.id=p_user and u.email_confirmed_at is not null and u.deleted_at is null and p.role='customer' and c.is_registered) then return jsonb_build_object('code','forbidden');end if;
 if p_phone !~ '^\+41[0-9]+$' and not(p_phone=any(cfg.mk_test_phones) and p_phone ~ '^\+389[0-9]+$') then return jsonb_build_object('code','destination');end if;
 -- Consume limits without raising: a rejected result must commit its attempt counters.
 wait_seconds:=public.consume_auth_form_bucket('phone:'||p_action||':global',case when p_action='send' then 30 else 100 end);
 if wait_seconds=0 then wait_seconds:=public.consume_auth_form_bucket('phone:'||p_action||':ip:'||p_ip_hash,case when p_action='send' then 10 else 30 end);end if;
 if wait_seconds=0 then wait_seconds:=public.consume_auth_form_bucket('phone:'||p_action||':user:'||p_user,case when p_action='send' then 3 else 5 end);end if;
 if wait_seconds=0 then wait_seconds:=public.consume_auth_form_bucket('phone:'||p_action||':number:'||md5(p_phone),case when p_action='send' then 3 else 5 end);end if;
 if wait_seconds>0 then return jsonb_build_object('code','rate_limited','retryAfterSeconds',wait_seconds);end if;
 if p_action='send' then
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user::text,121200));
  select max(created_at) into last_send from public.phone_verification_requests where user_id=p_user;
  if last_send>now()-interval '60 seconds' then return jsonb_build_object('code','rate_limited','retryAfterSeconds',greatest(1,ceil(extract(epoch from last_send+interval '60 seconds'-now()))::integer));end if;
  delete from public.phone_verification_requests where id in(select id from public.phone_verification_requests where created_at<now()-interval '30 days' limit 100);
  -- Only one outstanding authorized send per account, even if an earlier upstream call failed.
  update public.phone_verification_requests set outcome='failed' where user_id=p_user and claimed_at is null and outcome='pending';
  insert into public.phone_verification_requests(user_id,phone) values(p_user,p_phone) returning id into request_id;
 end if;
 return jsonb_build_object('code','ok','requestId',request_id);
end $$;

create function public.claim_phone_verification_sms(p_user uuid,p_phone text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.phone_verification_requests%rowtype; cfg public.phone_verification_settings%rowtype;
begin
 select * into cfg from public.phone_verification_settings where singleton;
 if not cfg.enabled or cfg.messaging_service_sid is null then return null;end if;
 if p_phone !~ '^\+41[0-9]+$' and not(p_phone=any(cfg.mk_test_phones) and p_phone ~ '^\+389[0-9]+$') then return null;end if;
 if not exists(select 1 from auth.users u join public.profiles p on p.id=u.id where u.id=p_user and u.email_confirmed_at is not null and u.deleted_at is null and p.role='customer') then return null;end if;
 select * into r from public.phone_verification_requests where user_id=p_user and phone=p_phone and claimed_at is null and outcome='pending' and created_at>now()-interval '60 seconds' order by created_at desc limit 1 for update skip locked;
 if not found then return null;end if;
 update public.phone_verification_requests set claimed_at=now(),outcome='unknown' where id=r.id;
 return jsonb_build_object('id',r.id,'messagingServiceSid',cfg.messaging_service_sid);
end $$;

-- Enforce at the table boundary: covers old RPCs, metadata, direct writes and administrative correction paths.
create function public.guard_registered_customer_phone() returns trigger language plpgsql security definer set search_path='' as $$
declare verified text;
begin
 if tg_op='UPDATE' and old.is_registered and old.profile_id is not null and exists(select 1 from auth.users where id=old.profile_id and deleted_at is null) and (not new.is_registered or new.profile_id is distinct from old.profile_id) then
  raise exception using errcode='42501',message='Registered account identity cannot be replaced';
 end if;
 if new.is_registered and new.profile_id is not null then
  select case when u.phone_confirmed_at is not null and nullif(u.phone,'') is not null then '+'||ltrim(u.phone,'+') end into verified from auth.users u where u.id=new.profile_id;
  if tg_op='INSERT' then
   new.phone:=verified;
  elsif old.profile_id is null and new.profile_id is not null then
   new.phone:=coalesce(verified,old.phone);
  elsif new.phone is distinct from old.phone or new.profile_id is distinct from old.profile_id then
   if new.phone is distinct from verified then raise exception using errcode='42501',message='Registered account phone requires verification';end if;
  end if;
 end if;
 return new;
end $$;
create trigger registered_customer_phone_guard before insert or update of phone,profile_id,is_registered on public.customers for each row execute function public.guard_registered_customer_phone();
create function public.sync_verified_auth_phone() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.deleted_at is null and new.phone_confirmed_at is not null and new.phone ~ '^\+?[1-9][0-9]{6,14}$' and exists(select 1 from public.profiles p where p.id=new.id and p.role='customer') then
  update public.customers set phone='+'||ltrim(new.phone,'+'),updated_at=now() where profile_id=new.id and is_registered and phone is distinct from '+'||ltrim(new.phone,'+');
 end if;
 return new;
end $$;
create trigger sync_verified_customer_phone after update of phone,phone_confirmed_at on auth.users for each row execute function public.sync_verified_auth_phone();

-- Safe status exposes no OTP/token state. Never authorize from editable metadata.
create function public.my_verified_phone_status() returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('phone',case when u.phone_confirmed_at is not null and nullif(u.phone,'') is not null then '+'||ltrim(u.phone,'+') end,'confirmedAt',u.phone_confirmed_at)
 from auth.users u where u.id=auth.uid() and exists(select 1 from public.profiles p where p.id=u.id and p.role='customer');
$$;
-- Admin status is resolved against Auth, not a customer-editable flag.
create function public.admin_customer_phone_status(p_customer uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not exists(select 1 from public.profiles where id=auth.uid() and role='admin') then raise exception using errcode='42501',message='Forbidden';end if;
 return(select jsonb_build_object('phone',case when u.phone_confirmed_at is not null and nullif(u.phone,'') is not null then '+'||ltrim(u.phone,'+') end,'confirmedAt',u.phone_confirmed_at) from public.customers c join auth.users u on u.id=c.profile_id where c.id=p_customer and c.is_registered);
end $$;
revoke all on function public.phone_verification_budget(uuid,text,text,text), public.claim_phone_verification_sms(uuid,text), public.guard_registered_customer_phone(),public.sync_verified_auth_phone(),public.my_verified_phone_status(),public.admin_customer_phone_status(uuid) from public,anon,authenticated;
grant execute on function public.phone_verification_budget(uuid,text,text,text), public.claim_phone_verification_sms(uuid,text) to service_role;
grant execute on function public.my_verified_phone_status(),public.admin_customer_phone_status(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
