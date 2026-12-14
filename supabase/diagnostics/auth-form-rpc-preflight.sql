-- READ ONLY: run in the production project's Supabase SQL Editor.
-- Does not invoke Auth, send emails, read account rows or consume rate-limit budgets.
BEGIN READ ONLY;

-- 1. Required objects. Expect three non-NULL function identities and a non-NULL table.
SELECT to_regclass('public.auth_form_limits') AS rate_limit_table,
 to_regprocedure('public.consume_auth_form_budget(text,text,text)') AS budget_rpc,
 to_regprocedure('public.auth_form_account_exists(text)') AS account_lookup_rpc,
 to_regprocedure('public.consume_auth_form_bucket(text,integer)') AS private_bucket_helper;

-- 2. Every matching name in every schema: reveals wrong schemas, argument names/types and overloads.
SELECT n.nspname AS schema_name, p.proname AS function_name,
 pg_get_function_identity_arguments(p.oid) AS named_arguments,
 oidvectortypes(p.proargtypes) AS argument_types,
 p.proargnames AS parameter_names,
 pg_get_function_result(p.oid) AS return_type,
 p.prokind AS object_kind, p.prosecdef AS security_definer,
 p.provolatile AS volatility,
 has_function_privilege('service_role',p.oid,'EXECUTE') AS service_role_execute,
 has_function_privilege('anon',p.oid,'EXECUTE') AS anon_execute,
 has_function_privilege('authenticated',p.oid,'EXECUTE') AS authenticated_execute
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE p.proname IN ('consume_auth_form_budget','auth_form_account_exists','consume_auth_form_bucket')
ORDER BY n.nspname,p.proname,argument_types;

-- 3. Table security and the Auth-schema prerequisite. Does not read Auth user records.
SELECT n.nspname AS schema_name,c.relname AS table_name,c.relrowsecurity AS rls_enabled,
 has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE') AS anon_any_crud,
 has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE') AS authenticated_any_crud,
 has_table_privilege('service_role',c.oid,'SELECT,INSERT,UPDATE,DELETE') AS service_role_any_crud
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relname='auth_form_limits';
SELECT has_schema_privilege('service_role','public','USAGE') AS service_role_public_usage,
 EXISTS(SELECT 1 FROM information_schema.columns
 WHERE table_schema='auth' AND table_name='users' AND column_name='deleted_at') AS auth_soft_delete_column_present;

-- 4. History availability only. Run the optional history SELECT in the report if non-NULL.
SELECT to_regclass('supabase_migrations.schema_migrations') AS migration_history_table;
COMMIT;
