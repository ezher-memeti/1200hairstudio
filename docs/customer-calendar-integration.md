> Background-processing upgrade: apply the incremental migrations and rollout in [background-processing.md](./background-processing.md). The updated scheduler scripts require those migrations. Original setup SQL remains historical; do not rerun it on production.

# Customer Calendar integration — manual rollout

This is optional customer functionality, separate from the **administrator** Google Calendar integration. It is disabled by default in both server configuration and database settings. No SQL here is run automatically by Next.js or by a deployment. No existing administrator Calendar, Gmail, payment, booking, email reminder or push scheduler is replaced.

## Files and table mapping

- `supabase/customer-calendar-schema.sql`: reference copy of the owner's authoritative seven-table DDL. **Do not rerun it on an existing project.** It is deliberately outside `supabase/migrations/`.
- `supabase/customer-calendar-functions.sql`: apply manually once the seven tables exist; additive columns, `cc_*` functions and customer-specific triggers, transactional and repeatable. Does not create tables or alter existing policies.
- `supabase/customer-calendar-scheduler.sql`: manually installs only the independent customer schedule.
- `src/lib/customer-calendar/config.ts`, `crypto.ts`, `auth.ts`, `http.ts`, `store.ts`: server-only configuration, encryption, verified customer resolution, request protection and privileged storage.
- `oauth.ts`, `provider.ts`: separate Google OAuth and secondary-calendar provisioning, using the official Google OAuth2 SDK and automatic access-token refresh. Only pure OAuth-client/error utilities are shared with the administrator provider.
- `events.ts`, `worker.ts`: deterministic identities, ownership markers and bounded durable synchronization.
- `ical.ts`, `feed.ts`: token-authorized, dynamically generated private Apple subscription.
- `api.ts`, `client.ts`, `types.ts`: protected controls, shared browser request helper and types.
- `src/components/account/CustomerCalendarSection.tsx` and `AppointmentCalendarAction.tsx`: account controls and the authorized universal individual-appointment calendar action.
- `src/components/admin/integrations/CustomerCalendarSettings.tsx`: independent customer settings below the existing administrator Calendar controls at `/en/admin/settings/integrations` and `/de/admin/settings/integrations`.
- Existing account page/view, booking confirmation and account deletion action contain small integration points; middleware bypasses session authentication **only** for the bearer-protected feed. Next's development request logger ignores private feed paths and customer OAuth callbacks.
- `messages/en.json`, `messages/de.json`: complete customer-facing and administrator English/German strings.

Existing files changed for this feature: `.env.example`, `package.json`, `next.config.mjs`, `src/middleware.ts`, `messages/en.json`, `messages/de.json`, `src/app/account/page.tsx`, `src/app/account/actions.ts`, `src/components/account/CustomerAccountView.tsx`, `src/components/home/BookingSectionClient.tsx` and `src/app/admin/(dashboard)/settings/integrations/page.tsx`. Other pre-existing uncommitted work is preserved.

New test files: `scripts/test-customer-calendar.cjs`, `scripts/test-customer-calendar-flows.cjs`, `scripts/test-customer-calendar-db.mjs`, `scripts/test-customer-calendar-browser.cjs` and `scripts/test-customer-calendar-routing.cjs`. New API files are `src/app` + each route in the API table below + `/route.ts` (with `[token]` as the dynamic directory). This document and the three SQL files complete the new feature files; no runtime dependency was added.

| Owner-managed table | Application use / protected SQL |
| --- | --- |
| `customer_calendar_settings` | Environment-scoped enable/provider switches and independent calendar alarm; `cc_admin_settings`, `cc_admin_status`, `cc_wake` |
| `customer_calendar_integrations` | Verified customer/profile, Google subject/client, dedicated secondary calendar, epoch/provisioning and health; `cc_begin_oauth`, `cc_set_calendar`, `cc_control`, `cc_problem` |
| `customer_calendar_credentials` | AES-256-GCM encrypted refresh grant only; `cc_save_credentials`, server worker; deleted on finalized disconnect |
| `customer_calendar_oauth_states` | Hashed random single-use state, encrypted PKCE verifier, session/nonce/customer/user/environment/epoch/return-path binding; `cc_begin_oauth`, `cc_consume_oauth` |
| `customer_calendar_event_mappings` | Stable deterministic event ID/generation, etag, success hash and tombstone; no appointment FK, so hard-delete cleanup remains possible |
| `customer_calendar_sync_jobs` | One coalesced revisioned job per integration/appointment; triggers, `cc_enqueue`, `cc_scan_one`, `cc_reconcile`, `cc_claim`, `cc_job_valid`, `cc_finish` |
| `customer_calendar_subscriptions` | Random 256-bit bearer token hash plus AAD-bound encrypted retrieval copy; `cc_subscription`, `cc_revoke_subscription`, `cc_feed_owner` |

### API routes

| Route | Method / boundary |
| --- | --- |
| `/api/customer/integrations/google-calendar/connect` | GET, verified customer + same-origin navigation, locale-only input |
| `/api/customer/integrations/google-calendar/callback` | GET, verified customer/session + cookie/state/PKCE/nonce validation |
| `/api/customer/integrations/calendar/status` | GET, verified customer, no client IDs |
| `/api/customer/integrations/calendar/apple` | POST, owner subscription creation/retrieval |
| `/api/customer/integrations/calendar/rotate` | POST, explicit owner confirmation |
| `/api/customer/integrations/calendar/revoke` | POST, explicit owner confirmation |
| `/api/customer/integrations/calendar/disconnect` | POST, explicit owner confirmation/drain |
| `/api/customer/integrations/calendar/resume` | POST, owner, existing valid provisioned connection only |
| `/api/customer/integrations/calendar/replace` | POST, explicit owner replacement confirmation, old data retained |
| `/api/customer/integrations/calendar/recover` | POST, explicit owner confirmation + known secondary ID/marker validation |
| `/api/admin/integrations/customer-calendar/status` | GET, existing verified admin role |
| `/api/admin/integrations/customer-calendar/settings` | PATCH, admin + strict settings validation |
| `/api/admin/integrations/customer-calendar/retry` | POST, admin, exhausted jobs only |
| `/api/calendar/customer-feed/[token]` | GET, opaque bearer + current subscription/owner/environment validation, no browser-session middleware |
| `/api/internal/jobs/customer-calendar-sync` | POST, dedicated timestamped HMAC + durable replay guard |

Mutation JSON is limited to 2 KB and exact allowed fields; custom `x-customer-calendar: 1` and same-origin checks are required except for the independently authenticated scheduler. Native Apple confirmation is still necessary after URL creation. No customer ID is accepted in these browser actions.

All privileged RPCs are service-role only. Internal trigger helpers are not granted to browser roles. Browser code never reads these tables directly. `service_role` is used only after verifying the authenticated customer/admin or scheduler signature, or validating a private feed token.

### Justified additive schema metadata

The supplied DDL is preserved. The incremental script adds:

- `integrations.bound_profile_id` and `subscriptions.bound_profile_id`: bind an authorization to the original verified profile. Reassigning a customer row must **not** transfer the old owner's Google grant or subscription to the new owner. Nullable FK to profiles; existing unbound records fail closed and require reconnection/rotation. Do not blindly backfill grants to current profile owners.
- `settings.epoch`: fences work after global/provider/reminder changes.
- `settings.last_wake_seconds`: durable monotonic scheduler replay protection.
- `integrations.action_window/action_count`: distributed control rate limit, ten actions/minute.
- `integrations.last_claimed_at`: fair bounded queue claiming across customers.
- `subscriptions.revision`: monotonic feed-wide SEQUENCE, including lifecycle/display changes; combined with settings epoch. Accesses alone do not change semantic last-modified timestamps. A feed fails safely if the RFC integer range is ever exhausted rather than emitting invalid data.

No existing uniqueness constraint is removed. The repository schema baseline contains `customers_profile_id_key UNIQUE(profile_id)` and CASCADE ownership FKs; actual hosted constraints must still be verified below. The application and `cc_owner` reject ambiguous associations even without that unique index. No email/phone matching is used.

## 1. Read-only preflight in Supabase

Use SQL Editor, review output privately; these queries deliberately omit identities, addresses and credentials:

```sql
-- Expect seven existing owner-managed tables, RLS true.
SELECT tablename, rowsecurity FROM pg_tables
WHERE schemaname='public' AND tablename LIKE 'customer_calendar_%' ORDER BY tablename;
SELECT count(*) AS ambiguous_profile_associations FROM (
 SELECT profile_id FROM public.customers WHERE profile_id IS NOT NULL
 GROUP BY profile_id HAVING count(*) > 1
) x;
SELECT count(*) AS registered_without_profile FROM public.customers
WHERE is_registered AND profile_id IS NULL;
SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint
WHERE conrelid IN ('public.customers'::regclass,'public.profiles'::regclass,
 'public.customer_calendar_integrations'::regclass,'public.customer_calendar_subscriptions'::regclass);
SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='public'
AND tablename IN ('customers','customer_calendar_integrations','customer_calendar_subscriptions');
```

Resolve unexpected ownership/cascade differences before enabling. Do not automatically add uniqueness against unknown existing data.

## 2. Apply incremental functions before deploying the code

Back up/review the seven tables' schema and encrypted metadata using existing operator procedures. Apply **only `supabase/customer-calendar-functions.sql`** manually. Do not execute the reference DDL again or the original administrator Calendar migration.

**This SQL is a prerequisite even when the feature flag remains false:** the existing account-deletion action now calls `cc_prepare_account_delete` before deleting the Auth user. Missing SQL causes deletion to fail closed instead of bypassing the fence. Deploying code first would temporarily prevent account deletion.

Initial production settings are deliberately separate from the reference DDL. If the row does not exist, seed only that row without overwriting any existing configuration:

```sql
INSERT INTO public.customer_calendar_settings
(environment,enabled,google_enabled,apple_enabled,reminder_minutes)
VALUES ('production',false,true,true,1440)
ON CONFLICT (environment) DO NOTHING;
```

The admin settings Save action can create an environment row with the same defaults. Do not enable existing settings as part of installation.

Check permissions after applying:

```sql
SELECT has_table_privilege('anon','public.customer_calendar_credentials','SELECT') AS anon_credentials,
 has_table_privilege('authenticated','public.customer_calendar_credentials','SELECT') AS browser_credentials;
SELECT p.proname,
 has_function_privilege('anon',p.oid,'EXECUTE') AS anon_execute,
 has_function_privilege('authenticated',p.oid,'EXECUTE') AS browser_execute
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname='public' AND p.proname LIKE 'cc\_%' ESCAPE '\';
```

Both browser privilege columns should be false. These read-only operator queries are not a substitute for a separate hosted RLS/role audit.

## 3. Google Cloud: separate customer consent

Create a separate **Web application** OAuth client named **1200 Hairstudio Customer Calendar**, preferably in a separate customer-specific Google Cloud project. Enable Google Calendar API. Keep all existing Gmail/admin Calendar client IDs, secrets, callbacks and grants unchanged. Do not reuse their client IDs or encryption keys; configuration rejects active reuse.

Exact production authorized redirect URI:

`https://1200hairstudio.ch/api/customer/integrations/google-calendar/callback`

The administrator callback stays `/api/admin/integrations/google-calendar/callback`.

Scopes: `openid` and `https://www.googleapis.com/auth/calendar.app.created`. The latter limits event access to app-created calendars; no general personal-calendar listing or CalendarList access is requested. Setup uses account selection, explicit consent, offline access, S256 PKCE and verified ID-token audience/nonce. Existing grants without a new refresh token are reused only for the same verified Google subject, OAuth client, customer and integration.

Configure the consent screen, authorized domain, privacy/support URLs and appropriate audience. Testing mode permits only configured Google test users; refresh tokens for external apps in Testing can expire after seven days when Calendar scopes are requested. Before public customer rollout, review Google's current publishing, scope classification, verification and user-limit requirements in Cloud Console; do not assume an admin-only tested app is ready for public customer access. No Apple developer account is required.

Official references: [Calendar scopes](https://developers.google.com/workspace/calendar/api/auth), [OAuth production readiness](https://developers.google.com/identity/protocols/oauth2/production-readiness/policy-compliance), [refresh-token expiration](https://developers.google.com/identity/protocols/oauth2#expiration), [event reminders](https://developers.google.com/workspace/calendar/api/v3/reference/events).

## 4. Vercel server environment

Set placeholders in the appropriate scope using Vercel's secret UI; never put values in chat, source, screenshots or shell history:

| Variable | Value / purpose |
| --- | --- |
| `CUSTOMER_CALENDAR_ENABLED` | `false` during rollout; `true` exposes configured optional controls, while database enabled remains independent |
| `CUSTOMER_CALENDAR_GOOGLE_CLIENT_ID` | Dedicated customer Web OAuth client ID |
| `CUSTOMER_CALENDAR_GOOGLE_CLIENT_SECRET` | Its dedicated secret |
| `CUSTOMER_CALENDAR_GOOGLE_REDIRECT_URI` | Exact canonical production callback above |
| `CUSTOMER_CALENDAR_TOKEN_ENCRYPTION_KEY` | Independent cryptographically random 32-byte key encoded as standard base64 (44 characters); store securely/back up separately |
| `CUSTOMER_CALENDAR_KEY_VERSION` | `v1` initially |
| `CUSTOMER_CALENDAR_PREVIOUS_ENCRYPTION_KEYS` | Optional JSON object of old version → old base64 key, server-only |
| `CUSTOMER_CALENDAR_JOB_SECRET` | Independent random secret, at least 32 characters; never reuse administrator Calendar/push scheduler secrets |
| `CUSTOMER_CALENDAR_ALLOW_NONPRODUCTION` | `false` in Production |

Existing service-role/Supabase configuration is reused securely server-side. No `NEXT_PUBLIC_` customer secret exists. Apple-only installations can omit Google client ID/secret, but still require the dedicated origin/key configuration. Do not change email reminder settings; supported calendar alarms are 0, 60, 120, 720, 1440, 2880 minutes, default 1440.

Key rotation: back up the current version securely, add it to `PREVIOUS_ENCRYPTION_KEYS`, set a new version and random active key, then deploy. Existing ciphertext remains decryptable with its embedded version/AAD, and new writes use the new version. **Do not remove old keys until all associated grants and subscription ciphertext have been safely reauthorized/rotated or otherwise reencrypted by a reviewed process.** There is no automatic credential rotation or token printing.

## 5. Independent scheduler and Vault

Enable/reuse Supabase `pg_cron`, `pg_net`, `pgcrypto` and Vault extensions using the dashboard. Verify `pgcrypto` is in `extensions`; scheduler calls `extensions.hmac`. Existing administrator/push/email cron jobs are not edited.

In Vault's secure interface create exactly:

- `customer_calendar_job_url`: `https://1200hairstudio.ch/api/internal/jobs/customer-calendar-sync`
- `customer_calendar_job_secret`: same independent secret as Vercel `CUSTOMER_CALENDAR_JOB_SECRET`.

Then manually apply **`supabase/customer-calendar-scheduler.sql`**. It schedules only `1200-customer-calendar-sync`, once per minute. The SQL's production URL allowlist is intentional. It queues only timestamp + HMAC signature, **never the master secret**. Endpoint signs `POST\n/api/internal/jobs/customer-calendar-sync\n<unix-seconds>`, enforces a 90-second window and durable settings-row replay CAS. Database clock and Vercel clock must be reasonably synchronized. Public custom domain must be reachable without Vercel deployment authentication; do not weaken unrelated authentication.

```sql
-- Names/schedule only: do not query Vault decrypted secrets or dump HTTP headers.
SELECT jobname,schedule,active FROM cron.job WHERE jobname='1200-customer-calendar-sync';
SELECT environment,enabled,google_enabled,apple_enabled,reminder_minutes
FROM public.customer_calendar_settings;
SELECT status,count(*) FROM public.customer_calendar_sync_jobs GROUP BY status;
SELECT last_error_code,count(*) FROM public.customer_calendar_integrations
WHERE last_error_code IS NOT NULL GROUP BY last_error_code;
```

The scheduler does no Google requests when no claimable jobs exist. Apple feeds are dynamic and require no Google worker. Google initially enqueues up to 200 upcoming/mapped appointments after consent; bounded reconciliation fills additional pages. Up to up to 32 jobs per invocation, four concurrently run with eight-second provider timeouts, a 40-second work budget, three-minute leases, fair integration claiming and backoff/jitter. Periodic scans revisit each connected integration approximately every 24 hours by default, subject to queue throughput. Pending/processing/failed jobs are not blindly re-enqueued by scans, preserving backoff and exhausted-job diagnostics. Exhausted failures require explicit admin Retry or relevant source/config/reconnect changes. Capacity must be monitored; no instant-delivery guarantee is made.

## Behavior and security boundaries

- Only verified registered role-customer users with an unambiguous profile-owned customer record can connect. Client-supplied customer IDs are rejected. OAuth state is HttpOnly, Lax, Secure on HTTPS, scoped to the customer callback and expires after ten minutes. State is consumed atomically and bound to session, profile, customer, environment, connection epoch and exact localized account return path.
- Secondary calendar creation first persists `uncertain`. A timeout may mean Google created the calendar even though no ID was saved. Reconnect never automatically creates another while uncertain. The owner may recover the existing calendar using its known secondary ID through the protected `recover` API (`{confirm:true,calendarId:...}`); the provider verifies the app/customer/integration description marker. No unrelated calendar list is requested. If recovery is impossible, explicit **Replace calendar** confirmation authorizes a new calendar and event generation. Old calendars/events remain; remove unwanted old copies in Google manually. Known calendars are reused on reconnect.
- Source appointments remain authoritative; external edits are restored on reconciliation. New, admin-created owned, rescheduled, service-changed, cancelled, hard-deleted and recurring-instance appointments use the same queue. No external recurring rule is created. Null/unverified guest ownership is never synchronized. Existing mapped completed/no-show history is retained without future reminders; initial import starts from the current Zurich day.
- Ownership changes enqueue cleanup for the old owner's mapping plus eligible creation for the new owner. Mappings/jobs survive hard deletion. Before writes the worker verifies current source ownership, job revision/lease/token, global epoch and connection epoch; external markers and etags prevent editing unrelated events. Deterministic IDs plus retrieval after conflict handle uncertain insert outcomes.
- Cross-system writes cannot be one atomic transaction: a source change/disconnect may occur in the tiny interval after the final database fence and an already-issued Google request. Such in-flight operations are bounded and followed by reconciliation; finalized disconnect/account deletion waits for live leases to drain before removing credentials/records. Never claim zero possible transient in-flight writes.
- Google disconnect stops synchronization and deletes stored refresh credentials after draining; it deliberately leaves external calendars and events intact. It does not revoke other OAuth clients' grants. Account deletion first fences all linked customer integrations and revokes feeds; if an active lease exists it asks the customer to retry shortly. Auth deletion then cascades local records. If Auth deletion fails, the calendar stays paused and can be resumed; a revoked Apple subscription must be recreated. Local CASCADE does **not** delete Google events.
- Reassigning `customers.profile_id`, removing registration eligibility or losing verified ownership fails closed. A new owner cannot inherit credentials or feed URLs. Reconciliation retires invalid bindings and cleans their credentials. Direct Auth deletion outside the application's deletion flow cannot run its pre-delete drain; use the existing application workflow for controlled deletion.
- Feature/provider disable fences jobs and pauses availability without deleting remote data. Reenable resets scans and reconciles missed changes. Apple feed is unavailable while disabled and resumes only with a valid active owner token. All mutations remain server-authorized, JSON-only, same-origin and custom-header protected; action rotation and OAuth initiation are database rate-limited.

### Apple Calendar

A deliberate Connect Apple Calendar click retrieves/creates an owner-bound token and opens `webcal:`. The customer must confirm a **subscription** in Apple Calendar. A copyable HTTPS URL is supplied for manual subscription setup; downloading a static ICS file is not connection success. Status says **Subscription ready**, never claims the website can verify device installation.

The bearer URL is private: possession grants read access to this customer's eligible appointment feed. Tokens are 32 random bytes, stored hashed plus AES-GCM retrieval copy; revocation/rotation clears old encrypted copies and invalidates old URLs. Responses use private/no-store, no-referrer, noindex, nosniff and restrictive CSP. Middleware does not attach a user session to the feed. No analytics data attributes or service-worker caching are used for private URLs. Feed read is revalidated after source data collection; concurrent change yields a safe retry rather than mixed-owner data.

Feed uses stable UIDs, CRLF, UTF-8 75-octet folding, escaped TEXT, UTC instants (Zurich appointment source), LAST-MODIFIED, monotonic SEQUENCE and optional DISPLAY VALARM. It includes upcoming and the last 90 days of eligible history; cancellations disappear on refresh. Completed/no-show entries carry no future alarms. More than 5,000 eligible entries returns safe 503 rather than silently truncating. Clients may retain removed/cached events until refreshed or subscription removal. Apple controls polling frequency, alarm support and notification permissions. Avoid subscribing both through Google in Apple Calendar and the private feed if that would display duplicate copies.

**Logging limitation:** application code does not log subscription URLs/tokens, callback codes, raw provider errors, customer identities or credentials. Next's local incoming-request logger ignores `/api/calendar/customer-feed/` and the customer Google OAuth callback (which carries a code in its query). Vercel/CDN/proxy access logs can still contain secret URL paths or callback query strings; their retention/redaction was not verified here. Before enabling, review access controls, retention/export integrations and path redaction on your hosting/logging products. Never export raw feed request paths to analytics/error monitoring. Token rotation is the recovery action after suspected URL exposure. No assertion is made that the hosting platform automatically redacts bearer paths.

## Isolated local / Preview verification

No production customer grant, appointment or calendar may be used. Mocked suites below run with no `.env` and never contact hosted Supabase/Google. For any deliberate later nonproduction integration test use only explicitly created synthetic accounts/appointments and a test Google account with separate credentials.

Set `CUSTOMER_CALENDAR_ALLOW_NONPRODUCTION=true`, a local callback on the actual `http://localhost:<port>` (or 127.0.0.1) and `CUSTOMER_CALENDAR_TEST_NAMESPACE=synthetic`. The environment becomes `development:synthetic`. For Preview, callback must exactly match `VERCEL_URL` or `VERCEL_BRANCH_URL`; data is isolated by a hash of the deployment host, and production callback is rejected. Register each intended test callback in the dedicated test Google OAuth client. Do not point Preview to production grants.

Set explicit comma-separated `CUSTOMER_CALENDAR_TEST_CUSTOMER_IDS` (max 10 synthetic UUIDs) **and** `CUSTOMER_CALENDAR_TEST_APPOINTMENT_IDS` (max 20). Empty allowlists allow no customer access/Google writes/feed data. Nonproduction SQL settings are independent. Production lifecycle triggers intentionally enqueue only production integrations; local/Preview synthetic changes are picked up by an explicit owner resume or namespace reconciliation. Do not edit the production scheduler URL allowlist to test Preview: issue a deliberate HMAC-signed request using your test secret and namespace (same signature format), without logging the secret or using production appointments.

### Automated commands

```sh
npm run test:customer-calendar
npx tsc --noEmit
npm run lint
npm run test:google-calendar
npm run test:auth-forms
npm run test:analytics
npm run test:site-mode
npm run test:i18n
npm run validate:translations
npm run build
```

The database suite uses an optional **temporary** PGlite installation, following the existing admin Calendar test convention. It does not connect to Supabase, and does not add an application runtime dependency:

```sh
npm install --prefix /tmp/1200-customer-test-tools @electric-sql/pglite ical.js esbuild playwright
PGLITE_MODULE=/tmp/1200-customer-test-tools/node_modules/@electric-sql/pglite npm run test:customer-calendar-db
ICAL_MODULE=/tmp/1200-customer-test-tools/node_modules/ical.js npm run test:customer-calendar
ESBUILD_MODULE_PATH=/tmp/1200-customer-test-tools/node_modules/esbuild \
PLAYWRIGHT_MODULE_PATH=/tmp/1200-customer-test-tools/node_modules/playwright \
CALENDAR_BUILD_DIR=/absolute/path/to/isolated/production-build npm run test:customer-calendar-ui
CALENDAR_BUILD_DIR=/absolute/path/to/isolated/production-build npm run test:customer-calendar-routing
# Optional mobile WebKit engine: WEBKIT=1 with the same variables.
```

Install Playwright's Chromium/WebKit test browsers if absent. Browser harness uses real components and production CSS with mocked HTTP responses; it does not launch the OS Calendar app. Its emulated WebKit results are not physical iPhone/iPad/PWA verification. Database suite exercises supplied DDL and actual incremental SQL against synthetic disposable PostgreSQL, including role grants and fail-closed ownership. PGlite serializes connections: repeated claim/lease tests do not prove real multi-session PostgreSQL lock contention or hosted RLS enforcement. A separate operator-controlled staging concurrency/RLS audit remains recommended.

## Manual rollout and acceptance checklist

1. Inspect preflight and backups; manually apply only incremental functions and default-disabled seed as needed. Verify grants and existing admin integration coexistence.
2. Prepare independent customer Google OAuth client and secure key/Vercel/Vault values. Keep all customer feature/database switches disabled.
3. Review private-feed infrastructure log handling and URL exposure risks. Confirm existing service worker has no feed cache/Analytics has no account/API route tracking.
4. Deploy the reviewed code manually, then apply only customer scheduler SQL once the endpoint and Vault are ready. No deployment is performed by this implementation.
5. In a test namespace with synthetic data, verify EN/DE verified-owner access, wrong-user denial, one-time OAuth and correct account selection, initial import, reschedule/service/cancel/delete/ownership changes, recurring instances, lease/retry/backoff and independent email reminders. Google writes require explicit test authorization; none were made automatically.
6. Test Apple subscription on real iPhone/iPad and Mac: confirm subscription, refresh after changes, alarms/permissions, private HTTPS copy, rotation/revocation, cached-event behavior, installed PWA and Safari external-protocol behavior. Test Google-in-Apple as an alternative without double subscription.
7. Inspect admin aggregate counts, failed retry, disabled/re-enabled reconciliation and reminder changes. Use no real customers during validation. Inspect production logs privately without exporting tokens/paths.
8. Only after owner approval and successful live/device checks, set server flag true and use admin Customer Calendar switches to enable production. Google Publishing/verification must be ready first. Monitor pending/failed aggregates and queue age/worker health; expected synchronization is asynchronous, not guaranteed instantly.

## Rollback

Turn customer DB switches off through the admin settings first, allow active leases to drain, then disable `CUSTOMER_CALENDAR_ENABLED` in the relevant deployment. Keep keys/records for diagnostics and possible reconnection. Unschedule **only** the new customer job:

```sql
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname='1200-customer-calendar-sync';
```

Do not unschedule admin Calendar/push/email jobs, rerun original schema migrations, drop tables, delete mappings, reset the database or alter shared OAuth credentials. Leave additive SQL installed while the account-deletion fence calls it. To remove the feature code entirely, first coordinate the deletion-action dependency and drain all workers in a separate reviewed rollback. External Google calendars/events remain unless their owner deliberately removes them; revoked Apple feeds do not immediately erase device caches. No destructive rollback SQL is supplied.

## Verification record

See the implementation report for commands and outcomes from this working tree. Hosted SQL execution, production enablement/deployment, real Google consent/calendar writes, physical Apple subscription/alarms, Vercel infrastructure path redaction and distributed hosted lock/RLS tests are **not** claimed as completed by local mocked/disposable tests.

### Local verification completed (2026-11-29 working tree)

| Check | Result / scope |
| --- | --- |
| `npm run test:customer-calendar` | Passed synthetic unit and mocked OAuth/API/worker flows: encryption/key rotation/AAD, tokens, safe errors/CSRF, state/session/nonce/account/refresh grant/provisioning, deterministic events/ownership/ETags/deleted generations, source changes, idle worker, signed scheduler and deletion-action fence |
| Independent `ical.js` parse | Passed with temporary test installation; UTF-8 folding/escaping/injection, stable UID/sequence, CRLF, alarms and Zurich spring/autumn DST instants in both languages |
| `npm run test:customer-calendar-db` with PGlite | Passed actual supplied reference DDL + incremental SQL, private grants/RLS flags, ambiguity and profile reassignment, OAuth expiry/replay/account binding, provisioning CAS, lifecycle/ownership/hard deletion, subscription reuse/rotation/revocation/versioning, reminder/global fences, replay guard, fair exclusive claims, stale leases/exhaustion/retry, deletion CASCADE, nonproduction allowlists |
| TypeScript | `npx tsc --noEmit` passed |
| ESLint | Passed; three existing `no-img-element` warnings in unrelated admin content components remain |
| Standard `npm run build` | Passed with lint enabled in isolated copy, synthetic Supabase configuration and customer flag false; no source development server/build cache overwritten |
| Customer UI | Chromium and WebKit engines passed real components + production CSS with mocked API, EN/DE at 320/375/390/430/768/1024/1440; no page overflow/browser errors, default-collapsed guides/diagnostics, links, native dialogs/Escape, one mutation per action, private URL retrieval/rotation/revocation, settings/retry, no polling. Native `window.open` was mocked deliberately |
| Actual production Next route tests | Passed locally in `live`, `coming_soon`, `under_construction`: EN/DE account protection, private feed bypass/404/no-cookie/no-store, customer action/OAuth and scheduler unauthorized rejection. Synthetic local backend; not a production deployment |
| Administrator Calendar | Existing Google Calendar unit/OAuth, SQL PGlite and relocation/navigation tests passed |
| Existing notifications | Gmail OAuth mock, email safety (including reminder duplicate prevention), marketing-test-email mock and production logging suites passed; no real sends |
| Existing auth/localization/Analytics/site modes | Auth-form, i18n, translation validator, Analytics consent and site-mode suites passed; includes mocked registered/guest/recurring booking and reschedule/cancellation behavior |
| Whitespace | `git diff --check` passed |

No production customer/account/appointment/payment data was modified, and no real email, WhatsApp or Google Calendar write was sent. Hosted SQL, deployment and configuration were not executed. Database-backed POS/booking/authorization tests requiring an isolated Supabase test project were not run; the booking script refused before constructing a test client because isolated credentials were absent. No production credentials were substituted. Their coverage here is mocked application behavior plus synthetic Calendar SQL, not proof of hosted RLS or full production payment processing. Physical iOS/macOS/PWA subscription and alarms, live customer Google OAuth/refresh/write, true multi-session worker contention and infrastructure log redaction remain manual acceptance items.

Customer Calendar UX extension: see [customer-calendar-ux.md](customer-calendar-ux.md). Apply its additive setup-confirmation SQL before deploying the updated status API. The original schema/functions/scheduler must not be rerun for that extension.
