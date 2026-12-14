-- OPERATOR APPLIED ONLY. Upgrade the already-applied 202612120001 migration.
-- Preserve customer/Auth data, phone protections and existing rate-limit counters.
-- Only obsolete hook send authorizations and their provider configuration are removed.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Fail closed on missing prerequisites; do not recreate customer protections here.
do $$
begin
 if to_regclass('public.phone_verification_settings') is null
    or to_regprocedure('public.consume_auth_form_bucket(text,integer)') is null
    or to_regprocedure('public.phone_verification_budget(uuid,text,text,text)') is null
    or to_regprocedure('public.guard_registered_customer_phone()') is null
    or to_regprocedure('public.sync_verified_auth_phone()') is null
    or to_regprocedure('public.my_verified_phone_status()') is null
    or to_regprocedure('public.admin_customer_phone_status(uuid)') is null then
  raise exception 'Required native phone verification migration is missing; inspect the read-only preflight';
 end if;
 if not exists(select 1 from pg_catalog.pg_trigger where tgrelid='public.customers'::regclass and tgname='registered_customer_phone_guard' and not tgisinternal and tgenabled='O' and tgfoid='public.guard_registered_customer_phone()'::regprocedure)
    or not exists(select 1 from pg_catalog.pg_trigger where tgrelid='auth.users'::regclass and tgname='sync_verified_customer_phone' and not tgisinternal and tgenabled='O' and tgfoid='public.sync_verified_auth_phone()'::regprocedure) then
  raise exception 'Required customer phone protections are missing or disabled; inspect before upgrading';
 end if;
 -- PL/pgSQL text references are not always tracked by pg_depend. Refuse known unknown consumers.
 if exists(select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
   where n.nspname not in ('pg_catalog','information_schema') and p.prokind='f'
   and p.oid is distinct from to_regprocedure('public.phone_verification_budget(uuid,text,text,text)')
   and p.oid is distinct from to_regprocedure('public.claim_phone_verification_sms(uuid,text)')
   and (position('phone_verification_requests' in p.prosrc)>0
        or position('claim_phone_verification_sms' in p.prosrc)>0
        or (position('phone_verification_settings' in p.prosrc)>0 and position('messaging_service_sid' in p.prosrc)>0))) then
  raise exception 'Unexpected stored function references obsolete phone hook objects; inspect the read-only preflight';
 end if;
end $$;

-- Replace before removing objects referenced by the old body; preserve signature and OID.
-- Limits govern the application endpoint only; native Auth/Twilio govern direct calls.
create or replace function public.phone_verification_budget(p_user uuid,p_phone text,p_ip_hash text,p_action text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare wait_seconds integer; cfg public.phone_verification_settings%rowtype;
begin
 select * into cfg from public.phone_verification_settings where singleton;
 if not coalesce(cfg.enabled,false) then return jsonb_build_object('code','disabled');end if;
 if p_phone is null or p_phone !~ '^\+[1-9][0-9]{6,14}$' or p_ip_hash is null or p_ip_hash !~ '^[a-f0-9]{64}$' or p_action is null or p_user is null or p_action not in('send','verify') then return jsonb_build_object('code','invalid_request');end if;
 if not exists(select 1 from auth.users u join public.profiles p on p.id=u.id join public.customers c on c.profile_id=p.id where u.id=p_user and u.email_confirmed_at is not null and u.deleted_at is null and p.role='customer' and c.is_registered) then return jsonb_build_object('code','forbidden');end if;
 if p_phone !~ '^\+41[0-9]+$' and not(p_phone=any(cfg.mk_test_phones) and p_phone ~ '^\+389[0-9]+$') then return jsonb_build_object('code','destination');end if;
 -- Consume limits without raising: a rejected result must commit its attempt counters.
 wait_seconds:=public.consume_auth_form_bucket('phone:'||p_action||':global',case when p_action='send' then 30 else 100 end);
 if wait_seconds=0 then wait_seconds:=public.consume_auth_form_bucket('phone:'||p_action||':ip:'||p_ip_hash,case when p_action='send' then 10 else 30 end);end if;
 if wait_seconds=0 then wait_seconds:=public.consume_auth_form_bucket('phone:'||p_action||':user:'||p_user,case when p_action='send' then 3 else 5 end);end if;
 if wait_seconds=0 then wait_seconds:=public.consume_auth_form_bucket('phone:'||p_action||':number:'||md5(p_phone),case when p_action='send' then 3 else 5 end);end if;
 if wait_seconds>0 then return jsonb_build_object('code','rate_limited','retryAfterSeconds',wait_seconds);end if;
 return jsonb_build_object('code','ok');
end $$;

revoke all on function public.phone_verification_budget(uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.phone_verification_budget(uuid,text,text,text) to service_role;

-- Dependency order is intentional. RESTRICT aborts on unexpected consumers.
-- No CASCADE, no customer/Auth updates, no new triggers and no reset of budgets.
drop function if exists public.claim_phone_verification_sms(uuid,text) restrict;
drop table if exists public.phone_verification_requests restrict;
alter table public.phone_verification_settings drop column if exists messaging_service_sid restrict;

notify pgrst,'reload schema';
commit;
