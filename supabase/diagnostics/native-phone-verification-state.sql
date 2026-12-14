-- READ ONLY. Run before AND after 202612120002 as an authorized SQL operator.
-- No phones, emails, credentials, OTPs, request payloads or customer IDs are returned.
begin transaction read only;

-- Before: all present. After: requests/claim absent; settings/protections/budget present.
select to_regclass('public.phone_verification_settings') is not null as settings_present,
       to_regclass('public.phone_verification_requests') is not null as hook_requests_present,
       to_regprocedure('public.claim_phone_verification_sms(uuid,text)') is not null as hook_claim_present;
select column_name, data_type
from information_schema.columns
where table_schema='public' and table_name='phone_verification_settings'
order by ordinal_position;

-- Rollout/allowlist must remain unchanged. Never return the actual MK allowlist or MG SID.
select singleton, enabled, cardinality(mk_test_phones) as authorized_mk_test_count
from public.phone_verification_settings;

-- Compare guard/status definition hashes and ACLs before/after; only the budget body changes.
with expected(signature) as (values
 ('public.phone_verification_budget(uuid,text,text,text)'),
 ('public.guard_registered_customer_phone()'),
 ('public.sync_verified_auth_phone()'),
 ('public.my_verified_phone_status()'),
 ('public.admin_customer_phone_status(uuid)'))
select e.signature, p.oid is not null as present, p.prosecdef as security_definer,
       p.proconfig as function_config, p.proacl as execution_acl,
       md5(pg_get_functiondef(p.oid)) as definition_hash,
       case when p.oid is not null then has_function_privilege('anon',p.oid,'EXECUTE') end as anon_execute,
       case when p.oid is not null then has_function_privilege('authenticated',p.oid,'EXECUTE') end as authenticated_execute,
       case when p.oid is not null then has_function_privilege('service_role',p.oid,'EXECUTE') end as service_execute,
       case when e.signature like 'public.phone_verification_budget%' then
         position('phone_verification_requests' in p.prosrc)>0 or position('messaging_service_sid' in p.prosrc)>0
       end as budget_references_hook_objects
from expected e left join pg_proc p on p.oid=to_regprocedure(e.signature)
order by e.signature;

select n.nspname as schema_name,c.relname,t.tgname,t.tgenabled,
       p.proname as function_name,md5(pg_get_triggerdef(t.oid)) as definition_hash
from pg_trigger t join pg_class c on c.oid=t.tgrelid
join pg_namespace n on n.oid=c.relnamespace join pg_proc p on p.oid=t.tgfoid
where not t.tgisinternal and ((n.nspname='public' and c.relname='customers' and t.tgname='registered_customer_phone_guard')
 or (n.nspname='auth' and c.relname='users' and t.tgname='sync_verified_customer_phone'))
order by n.nspname,c.relname,t.tgname;

-- Existing customer/settings RLS flags and policies must not change.
select c.relname,c.relrowsecurity,c.relforcerowsecurity,c.relacl
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relname in('customers','phone_verification_settings')
order by c.relname;
select schemaname,tablename,policyname,roles,cmd,qual,with_check
from pg_policies where schemaname='public' and tablename in('customers','phone_verification_settings')
order by tablename,policyname;

-- Aggregate comparison only. Legitimate concurrent registrations/changes can alter counts.
select count(*) as auth_accounts,
       count(*) filter(where phone_confirmed_at is not null and nullif(phone,'') is not null) as verified_phone_accounts
from auth.users;
select count(*) as customers,count(*) filter(where is_registered) as registered_customers
from public.customers;
select count(*) as linked_verified_customers,
       count(*) filter(where c.phone is distinct from '+'||ltrim(u.phone,'+')) as mismatched_verified_contacts
from public.customers c join auth.users u on u.id=c.profile_id
where c.is_registered and u.phone_confirmed_at is not null and nullif(u.phone,'') is not null;

-- Inspect unexpected normal dependencies before applying. No CASCADE is used by the migration.
-- PL/pgSQL body references are not necessarily catalog dependencies: inspect known custom code too.
with targets as (
 select 'pg_proc'::regclass as classid,to_regprocedure('public.claim_phone_verification_sms(uuid,text)')::oid as objid,0 as objsubid
 union all
 select 'pg_class'::regclass,to_regclass('public.phone_verification_requests')::oid,0
 union all
 select 'pg_class'::regclass,c.oid,a.attnum::integer
 from pg_class c join pg_namespace n on n.oid=c.relnamespace join pg_attribute a on a.attrelid=c.oid
 where n.nspname='public' and c.relname='phone_verification_settings' and a.attname='messaging_service_sid' and not a.attisdropped
)
select pg_describe_object(t.classid,t.objid,t.objsubid) as removal_target,
       pg_describe_object(d.classid,d.objid,d.objsubid) as dependent_object,d.deptype
from targets t join pg_depend d on d.refclassid=t.classid and d.refobjid=t.objid
 and (t.objsubid=0 or d.refobjsubid=t.objsubid)
where t.objid is not null and d.deptype='n'
order by removal_target,dependent_object;

-- Review known PL/pgSQL/SQL function references. Before: old budget + claim; after: none.
select n.nspname,p.proname,pg_get_function_identity_arguments(p.oid) as arguments
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname not in ('pg_catalog','information_schema') and p.prokind='f'
 and (position('phone_verification_requests' in p.prosrc)>0
      or position('claim_phone_verification_sms' in p.prosrc)>0
      or (position('phone_verification_settings' in p.prosrc)>0 and position('messaging_service_sid' in p.prosrc)>0))
order by n.nspname,p.proname;
commit;
