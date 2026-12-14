-- OPERATOR APPLIED ONLY. Apply after native phone migrations 001 and 002.
begin;
set local lock_timeout='5s';
do $$begin
 if to_regprocedure('public.signup_state(uuid)') is not null then raise exception 'Signup migration already installed';end if;
 if to_regprocedure('public.current_customer_id()') is null or to_regprocedure('public.get_my_customer()') is null then raise exception 'Existing customer authorization RPCs are required';end if;
 if not exists(select 1 from pg_catalog.pg_class where oid=to_regclass('public.customers') and relrowsecurity) or not exists(select 1 from pg_catalog.pg_class where oid=to_regclass('public.appointments') and relrowsecurity) then raise exception 'Existing customer and appointment RLS protections are required';end if;
 if to_regprocedure('public.phone_verification_budget(uuid,text,text,text)') is null or exists(select 1 from information_schema.columns where table_schema='public' and table_name='phone_verification_settings' and column_name='messaging_service_sid') then raise exception 'Apply native phone verification 001 then corrective 002 first';end if;
end $$;
alter table public.phone_verification_settings add column signup_otp_enabled boolean not null default false,
 add column signup_paused boolean not null default false;
create table public.signup_onboarding (
 user_id uuid primary key references auth.users(id) on delete cascade,
 candidate_phone text not null default '', locale text not null default 'de' check(locale in('de','en')),
 return_path text not null default '/account' check(return_path in('/account','/book')),
 resume_hash text unique, resume_expires_at timestamptz,
 initial_sms_claimed_at timestamptz, completed_at timestamptz, created_at timestamptz not null default now()
);
alter table public.signup_onboarding enable row level security;
revoke all on public.signup_onboarding from public,anon,authenticated;
grant all on public.signup_onboarding to service_role;
create function public.enroll_signup_onboarding() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if exists(select 1 from public.phone_verification_settings where singleton and signup_otp_enabled) then
  insert into public.signup_onboarding(user_id,candidate_phone,locale,return_path,completed_at)
  values(new.id,coalesce(new.raw_user_meta_data->>'phone',''),case when new.raw_user_meta_data->>'preferred_locale'='en' then 'en' else 'de' end,
   case when new.raw_user_meta_data->>'signup_return_path'='/book' then '/book' else '/account' end,
   case when new.email_confirmed_at is not null and new.phone_confirmed_at is not null and new.phone ~ '^\+?[1-9][0-9]{6,14}$' then now() end);
 end if;
 return new;
end $$;
create trigger enroll_signup_onboarding after insert on auth.users for each row execute function public.enroll_signup_onboarding();
create function public.complete_signup_onboarding() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.email_confirmed_at is not null and new.phone_confirmed_at is not null and new.phone ~ '^\+?[1-9][0-9]{6,14}$' then
  update public.signup_onboarding set completed_at=coalesce(completed_at,now()),resume_hash=null,resume_expires_at=null where user_id=new.id;
 end if;
 return new;
end $$;
create trigger complete_signup_onboarding after update of email_confirmed_at,phone,phone_confirmed_at on auth.users for each row execute function public.complete_signup_onboarding();
create function public.signup_pending(p_user uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.signup_onboarding o join public.profiles p on p.id=o.user_id where o.user_id=p_user and o.completed_at is null and p.role='customer');
$$;
create function public.signup_pending_self() returns boolean language sql stable security definer set search_path='' as $$ select public.signup_pending(auth.uid()); $$;
create function public.signup_state(p_user uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce((select jsonb_build_object('required',public.signup_pending(p_user),'phone',o.candidate_phone,'locale',o.locale,'returnPath',o.return_path,'initialClaimed',o.initial_sms_claimed_at is not null)
 from public.signup_onboarding o where o.user_id=p_user),jsonb_build_object('required',false));
$$;
create function public.signup_claim_initial_sms(p_user uuid) returns boolean language plpgsql security definer set search_path='' as $$
begin
 update public.signup_onboarding o set initial_sms_claimed_at=now()
 where o.user_id=p_user and o.initial_sms_claimed_at is null and o.completed_at is null
 and exists(select 1 from auth.users u join public.profiles p on p.id=u.id where u.id=p_user and u.email_confirmed_at is not null and u.phone_confirmed_at is null and p.role='customer');
 return found;
end $$;
create function public.signup_email_budget(p_client text,p_email text,p_action text) returns integer language plpgsql security definer set search_path='' as $$
declare wait_seconds integer;
begin
 if p_client is null or p_client !~ '^[a-f0-9]{64}$' or p_email is null or p_email !~ '^[a-f0-9]{64}$' or p_action is null or p_action not in('send','verify') then raise exception 'invalid_budget';end if;
 wait_seconds:=public.consume_auth_form_bucket('signup:'||p_action||':global',case when p_action='send' then 30 else 100 end);
 if wait_seconds=0 then wait_seconds:=public.consume_auth_form_bucket('signup:'||p_action||':client:'||p_client,case when p_action='send' then 10 else 30 end);end if;
 if wait_seconds=0 then wait_seconds:=public.consume_auth_form_bucket('signup:'||p_action||':email:'||p_email,case when p_action='send' then 3 else 10 end);end if;
 return wait_seconds;
end $$;
-- Table-boundary mutations and restrictive RLS protect calls outside the Next.js UI.
create function public.guard_pending_signup_mutation() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if public.signup_pending(auth.uid()) then raise exception using errcode='42501',message='Complete signup verification first';end if;
 if tg_op='DELETE' then return old;end if;return new;
end $$;
do $$declare tab text;begin
 foreach tab in array array['customers','appointments','recurring_bookings','loyalty_rewards','loyalty_visits','receipts','sms_customer_preferences'] loop
  if to_regclass('public.'||tab) is not null then
   execute format('create trigger signup_mutation_guard before insert or update or delete on public.%I for each row execute function public.guard_pending_signup_mutation()',tab);
   execute format('create policy signup_requires_completion on public.%I as restrictive to authenticated using (not public.signup_pending_self()) with check (not public.signup_pending_self())',tab);
  end if;
 end loop;
end $$;
create or replace function public.current_customer_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select c.id
  from public.customers c
  join public.profiles p on p.id = c.profile_id
  where c.profile_id = auth.uid() and p.role = 'customer' and not public.signup_pending(auth.uid())
  limit 1
$$;

revoke all on function public.current_customer_id() from public, anon;
grant execute on function public.current_customer_id() to authenticated, service_role;

create or replace function public.get_my_customer()
returns table (
  id uuid, profile_id uuid, full_name text, email text, phone text,
  created_at timestamptz, updated_at timestamptz, is_registered boolean,
  marketing_email_consent boolean, marketing_email_consented_at timestamptz,
  marketing_email_unsubscribed_at timestamptz, marketing_email_consent_source text
)
language sql
stable
security definer
set search_path = public
as $$
  select c.id, c.profile_id, c.full_name, c.email, c.phone,
         c.created_at, c.updated_at, c.is_registered,
         c.marketing_email_consent, c.marketing_email_consented_at,
         c.marketing_email_unsubscribed_at, c.marketing_email_consent_source
  from public.customers c
  join public.profiles p on p.id = c.profile_id
  where c.profile_id = auth.uid() and p.role = 'customer' and not public.signup_pending(auth.uid())
  limit 1
$$;

revoke all on function public.enroll_signup_onboarding(),public.complete_signup_onboarding(),public.signup_pending(uuid),public.signup_pending_self(),public.signup_state(uuid),public.signup_claim_initial_sms(uuid),public.signup_email_budget(text,text,text),public.guard_pending_signup_mutation() from public,anon,authenticated;
grant execute on function public.signup_pending_self() to authenticated;
grant execute on function public.signup_state(uuid),public.signup_pending(uuid),public.signup_claim_initial_sms(uuid),public.signup_email_budget(text,text,text) to service_role;
notify pgrst,'reload schema';
commit;
