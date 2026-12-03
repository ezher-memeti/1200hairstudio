# Production password-reset RPC investigation — 2026-12-03

Historical incident report: the outcome-specific recovery feedback update described in `auth-account-validation.md` supersedes the neutral frontend/provider-response behavior below. The RPC-resolution diagnosis and preflight remain applicable to PGRST202; this report does not assert the project remains uncorrected after the operator applies SQL.

## Finding and evidence boundary

The reported `[AUTH] Form request failed {code: "PGRST202"}` identifies a **pre-Auth PostgREST function-resolution failure**, not an email delivery or recovery-redirect error. The repository has one producer of this label, `src/lib/auth/form-handler.ts`. Its recovery provider call is inside a separate try/catch which logs `Password reset request was not accepted` and returns the neutral success response. A PGRST202 in the outer catch aborts before that call.

A read-only authenticated `GET /rest/v1/` OpenAPI check against the locally configured Supabase project found:

- Local project URL matches `supabase/.temp/project-ref`.
- 56 RPC metadata paths are advertised; existing `gc_begin_oauth` and `cc_owner` are present as positive controls.
- Neither `consume_auth_form_budget` nor `auth_form_account_exists` is advertised.
- The private `auth_form_limits` table is not advertised either.

This strongly supports an unapplied auth-validation migration. OpenAPI alone cannot distinguish absent SQL objects from stale PostgREST cache/privilege metadata. Vercel's deployed project URL/credentials were **not** inspected or changed, so the local linked-project check is not independent proof of the production deployment's exact target. Run the catalog queries below in the project actually selected by Vercel's Production Supabase URL before applying anything.

No production form submission, Auth recovery request, rate-limit RPC, account lookup RPC or email send was used for this investigation. Only API schema metadata was requested; no Auth user rows were read.

## Complete request flow

1. `PublicForgotPasswordForm` trims/lowercases the email and calls `submitAuthForm("forgot-password", {email,locale})`.
2. `form-client.ts` posts JSON to `/api/auth/forgot-password`, with same-origin credentials and `x-auth-form: 1`.
3. Middleware retains the API URL and existing session handling. It does not call the auth-validation RPCs; the route delegates to `handleAuthForm`.
4. The handler validates same-origin/JSON/header/body limits, allowed fields, locale and email.
5. It obtains the existing server-only service-role client (default **public** schema), computes HMAC email/client identifiers, then calls **`consume_auth_form_budget` first**.
6. On a valid zero retry count it calls **`auth_form_account_exists` second**. Missing accounts return the neutral success response with no recovery request.
7. Only after both RPCs succeed and the account exists does the existing SSR client call `auth.resetPasswordForEmail(email,{redirectTo})`. This is the GoTrue recovery operation that can generate a Supabase Auth log/email. It retains the PKCE cookies and existing `/en/reset-password` or `/de/reset-password` redirect helper.
8. A preflight RPC failure returns HTTP 503 `{success:false,code:"unavailable"}`. The frontend intentionally maps this to its generic localized request failure. Internal diagnostics remain server-only.

Marketing tests use the separate Gmail API sender; their success does not exercise these RPCs or prove the state of Supabase Auth SMTP. No Gmail, SMTP or OAuth configuration change is indicated by this error.

## RPC/signature comparison

All repository calls match their SQL definitions in `supabase/migrations/202611250003_auth_form_validation.sql`:

| Order | Function | JSON argument names | SQL parameter types | Return |
| --- | --- | --- | --- | --- |
| 1 | `public.consume_auth_form_budget` | `p_action`, `p_client_hash`, `p_email_hash` | `text,text,text` | `integer` |
| Internal only | `public.consume_auth_form_bucket` | Not a separate REST request; called by budget with key/limit | `p_key text,p_limit integer` | `integer` |
| 2 | `public.auth_form_account_exists` | `p_email` | `text` | `boolean` |

The limiter calls its bucket helper for global (100), client (10) and email (3) limits in a 15-minute window, short-circuiting when a limit is exceeded. It performs bounded expired-row cleanup. **Do not call it to diagnose function existence**: a successful call writes counters. A missing internal helper/table would normally raise PostgreSQL runtime errors such as 42883/42P01, rather than a direct PGRST202 function-resolution response.

PGRST202 can originate from either REST RPC. Because the first RPC is absent from the checked schema metadata, **`public.consume_auth_form_budget` is the first failing boundary on that project**; account lookup is also missing from that metadata and would be the next blocker. Production's original code-only log cannot identify which of the two failed without the catalog/deployment checks or new operation-aware diagnostics.

The auth-validation migration and matching handler were introduced in repository commit `a1b68039` dated 2026-11-25. `docs/auth-account-validation.md` explicitly requires applying the migration before deploying these routes. `npm run build` runs `next build`; it does not apply Supabase migrations. A successful Vercel build/deployment therefore does not establish that this SQL was installed.

## Exact read-only production verification

Run `supabase/diagnostics/auth-form-rpc-preflight.sql` in Supabase SQL Editor. It wraps catalog-only SELECTs in `BEGIN READ ONLY` and never invokes the limiter or Auth. It reports:

- object existence;
- all schemas/overloads, exact named arguments/types/return types;
- function definer/volatility and service/browser execution privileges;
- limiter table RLS/browser privileges;
- presence of `auth.users.deleted_at`, required by the existing lookup definition;
- whether Supabase migration history is available.

Expected function signatures:

```text
public.consume_auth_form_budget(p_action text, p_client_hash text, p_email_hash text) -> integer
public.auth_form_account_exists(p_email text) -> boolean
public.consume_auth_form_bucket(p_key text, p_limit integer) -> integer
```

Expect SECURITY DEFINER on all three, stable (`s`) on account lookup and volatile (`v`) on the two budget functions. The service role can execute the two REST entrypoints; anon/authenticated cannot. The internal bucket helper is deliberately not granted to service_role/browser roles because it is called within the budget SECURITY DEFINER context. RLS is enabled and browser roles have no limiter CRUD privileges.

If `migration_history_table` is non-NULL, this additional SELECT is read-only:

```sql
SELECT version
FROM supabase_migrations.schema_migrations
WHERE version='202611250003';
```

No history row alone is not proof of absent objects: SQL may have been applied manually without recording migration history. Catalog existence/signatures/grants are authoritative. Do not dump `auth.users`, rate-limit rows, Vault, JWT settings, provider errors or credentials. Compare Vercel Production's non-secret Supabase project URL with the selected Supabase dashboard project; never paste service-role keys into chat/logs.

## Exact corrective action, conditional on catalog results

**A. Table and all three functions absent:** manually review/apply the **existing** migration `supabase/migrations/202611250003_auth_form_validation.sql` once in the verified target project using the project's normal migration workflow. It is the required corrective SQL; there is no application argument/signature bug to patch and no second duplicate migration to invent. It creates the private limiter table/index, all three correctly named functions, RLS and restricted grants. Do not remove or bypass the limiter/account check. The lookup uses real `auth.users`, including unconfirmed accounts and excluding soft-deleted users.

**B. Exact functions/table/grants exist but REST metadata still cannot resolve them:** an operator may reload PostgREST's schema cache:

```sql
NOTIFY pgrst, 'reload schema';
```

This is an administrative notification, **not part of the read-only verification script**, and was not executed here. Recheck metadata afterward. If schema exposure/role grants differ, compare them with the migration's exact `REVOKE`/`GRANT` statements; do not grant browser access or broadly expose schemas.

**C. Partial objects, wrong schema, differing parameter names/types or conflicting overloads:** do not blindly rerun this migration—it uses `CREATE TABLE`/`CREATE FUNCTION`, not a partial-install repair. Use catalog output to prepare a targeted reviewed repair using the existing definitions and grants. PostgreSQL cannot rename existing input parameter names through a simple CREATE OR REPLACE; do not drop functions/objects speculatively. No repair of this category is justified until the output identifies the exact discrepancy.

**D. Vercel targets a different Supabase project:** verify deployment configuration first. Do not apply migrations to another database just to silence the error. No environment changes were performed by this investigation.

No production data write, cache reload, migration execution, deployment, email request, SMTP/OAuth change or security bypass was performed.

## Diagnostic-only code changes

`form-handler.ts` now tracks the failing RPC name, without changing execution order, arguments, rate limits, account checks, provider behavior, redirects or frontend responses. New `form-diagnostics.ts` logs form operation, exact public RPC and parameter **names only**, plus the machine error code and message/details/hint when they match strictly allowlisted structural PGRST202 grammar. Unknown/provider/SQL text is redacted, not dumped. No parameter values, emails, passwords, IPs/hashes, tokens, cookies, stack traces, client config or response payloads are logged. The global `safeLogDetails` sanitizer and independently deployed Deno logging contract remain unchanged.

The production-logging regression permits this one sanitizer only at this exact Auth failure call site; it does not allow arbitrary raw diagnostics. Tests exercise both RPC failures, prove that lookup/provider calls are skipped appropriately, keep generic HTTP 503 responses, verify structural fields and redact hostile/unrecognized text. The migration is also tested against disposable PostgreSQL; hosted SQL and delivery are not tested by those mocks.

## Local verification results

- `npx tsc --noEmit`: passed.
- `npm run lint`: passed with three existing unrelated image-element warnings.
- `node scripts/test-auth-form-validation.cjs`: passed, including injected PGRST202 at each RPC, exact failing-operation diagnostics, generic responses, no downstream recovery send, and sensitive-text redaction.
- `node scripts/test-production-logging.cjs`: six groups passed; the shared sanitizer/Deno contract is unchanged and broad raw-message logging is still rejected.
- Disposable PGlite `test-auth-form-validation-db.cjs`: passed the original migration, exact PostgREST parameter names/return types, permissions and rate budgets. Also executed the read-only preflight before/after installing the migration in disposable PostgreSQL, proving the queries distinguish missing and present objects without invoking write-producing RPCs.
- `git diff --check`: passed.

No production build/deployment or live password-reset submission was used to diagnose this incident. A production SQL-catalog check remains required to distinguish actual missing objects from stale/hidden REST metadata and verify Vercel's target project before choosing the corrective action.
