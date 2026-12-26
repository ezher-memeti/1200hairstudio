> Background-processing upgrade: apply the incremental migrations and rollout in [background-processing.md](./background-processing.md). The updated scheduler scripts require those migrations. Original setup SQL remains historical; do not rerun it on production.

# Google Calendar integration

For direct Apple subscriptions, see [Studio Calendar](admin-calendar-ux.md). Google setup is optional.

> Existing working production installation: for the Settings page relocation, apply **only** `202611290002_calendar_settings_route.sql` and follow [the incremental rollout guide](google-calendar-settings-relocation.md). Do not rerun the original migration, reconnect the account or change the scheduler.

## Implementation and safety boundary

Optional one-way synchronization: Supabase appointments → durable SQL queue → protected Next.js worker → **1200 HAIRSTUDIO — Appointments**, a dedicated secondary Google calendar. Apple Calendar can also display that Google calendar through the owner's account. There is no Apple OAuth, CalDAV, inbound webhook or appointment mutation from calendar data. Gmail and event-driven admin push are unchanged.

**Nothing in this change applies hosted SQL, changes Google Cloud, authorizes an account, deploys the application or creates live events.** Enable only after the manual review and rollout below. When `GOOGLE_CALENDAR_ENABLED` is absent/false, the UI explains configuration and the worker exits without querying integration tables. Bookings never depend on Google being available.

### Architecture and files

- `supabase/migrations/202611290001_google_calendar.sql`: five private RLS tables, lifecycle/display triggers, state consumption, provisioning CAS, coalescing jobs, leased claims, revision/epoch fences, reconciliation, controls and deduplicated action-needed inbox notifications.
- `supabase/google-calendar-scheduler.sql`: a **Calendar-specific** minute schedule calling the protected endpoint through pg_net/Vault with short-lived HMAC signatures and a durable timestamp replay fence. Does not change the push scheduler or add HTTP calls to appointment transactions.
- `src/lib/google-calendar/{config,crypto,events,provider,store,worker,http,oauth,api,types}.ts`: server-only configuration, AES-GCM credentials, minimized event data, official Google SDK/automatic refresh, scoped storage, reconciliation, admin CSRF checks and OAuth.
- `/api/admin/integrations/google-calendar/{connect,callback,status,settings,disconnect,sync,retry,recover,replace}`: authenticated admin APIs. Connect/callback use OAuth state/PKCE; mutations require same-origin JSON plus `x-calendar-admin: 1`.
- `/api/internal/jobs/google-calendar-sync`: HMAC-authenticated worker, max duration 60 seconds. Machine endpoint does not use browser sessions. All other admin authorization is preserved.
- `CalendarIntegration.tsx`, protected Settings → Integrations page/nav, calendar toolbar and existing appointment details: status, last sync, queued/failed counts, settings, bounded recent activity, retry, external event link, confirmation dialogs and Apple instructions. English/Swiss German messages are in existing message files.
- `src/lib/notifications/{types,server}.ts`: action-needed notification type and fixed authenticated settings destination. Does not generate push for ordinary successful synchronization.
- `.env.example`, package test commands, `scripts/test-google-calendar*.{cjs,mjs}` and browser test: documentation and synthetic verification.

### Lifecycle and reconciliation

Appointment insert/update/delete triggers cover customer, guest, admin, recurring and drag/drop paths at their shared authoritative table. Only event-relevant columns enqueue; notes/payment changes do not. Service names and (when opted in) customer display-name changes also enqueue. Linked customers use the current `customers.full_name` ahead of the appointment snapshot, matching existing admin display logic; guest names fall back to appointment snapshots. Workers reread current state: eligible `confirmed`, `completed` and `no_show` records are synchronized; cancellations, temporary/draft statuses and deleted sources remove previously managed events. Completed/no-show events remain. Initial import covers today and future dates in Europe/Zurich, not unlinked historical records. Existing historical mappings can still be updated/deleted by lifecycle jobs.

One job per integration/appointment coalesces rapid updates with a monotonic revision. Changes during processing schedule another pass. Up to 32 jobs are claimed per invocation in four-job batches with `FOR UPDATE SKIP LOCKED`; leases last three minutes and expired leases are recovered. Every write checks the integration epoch, lease/token and enabled status. Timeouts and worker deadlines bound outbound work. A source transaction never waits for Google. SQL enqueue errors are caught and logged by SQLSTATE; reconciliation repairs missed future changes.

Every 24 hours by default the scheduled worker starts a bounded keyset scan (200 IDs/pass); subsequent ticks continue a large scan. Queued/exhausted jobs retain their backoff/status. Completed jobs are removed after 30 days in bounded batches; mappings/deletion metadata are retained. Failures use exponential backoff + jitter (up to one hour; honored Retry-After up to one day), max eight attempts; failed jobs require manual retry or a new relevant source update. A deliberate name/language preference change also requeues affected failed future appointments; saving unchanged preferences does not erase retry exhaustion. Use **Retry failed** separately from **Sync now**, including any remaining exhausted jobs after reconnection or calendar replacement. The gated recovery schedule processes up to 32 jobs per invocation within its deadline; monitor capacity before a large import.

Event IDs are deterministic base32hex-compatible hashes of integration + appointment + generation. Mapping is persisted before insert. An ambiguous insert response is retried with the same ID; 409 retrieves and verifies private ownership properties. Known deleted/tombstoned Google events get a new generation. Patches/deletes use ETags where supplied. Only exact application/integration/appointment/schema ownership is managed. An unexpected event at the deterministic ID fails safely. External modifications to managed fields are restored; unrelated events are never touched. Calendar existence/marker is checked before processing a claimed batch; health/refresh errors use the same bounded retries as its jobs, so idle ticks do not continually probe Google.

Google and PostgreSQL cannot share an atomic transaction. A request already in flight can finish just after pause/disconnect or a source change. Fences stop subsequent writes; a newer revision reconciles source changes, and disconnect drains active leases before destroying credentials. Disconnect leaves existing Google events intact. It never revokes the Google grant (revocation can affect other grants in the same Cloud project). These are bounded eventual-consistency guarantees, not distributed exactly-once transactions.

## 1. Google Cloud manual setup

1. Prefer a **separate Google Cloud project** for Calendar; at minimum create a separate **Web application OAuth client** from Gmail. The code rejects the configured Gmail client ID. Do not change Gmail credentials or scopes.
2. Enable Google Calendar API. Configure OAuth consent branding, authorized domain `1200hairstudio.ch`, support/contact, homepage and the existing privacy-policy URL.
3. Request only `https://www.googleapis.com/auth/calendar.app.created` plus `openid`. No full-calendar, CalendarList, profile or email scopes. `openid` supplies a verified Google subject and nonce to reject a wrong-account reconnect and safely preserve a refresh token only for the same account/client. Email can be unavailable; the UI does not require it.
4. Add exact production authorized redirect URI:
   `https://1200hairstudio.ch/api/admin/integrations/google-calendar/callback`
5. For explicit isolated testing only, add a separate permitted callback for localhost or the exact Preview host. Neither `www`, a homepage nor Gmail's `/api/google/callback` is interchangeable with this callback. No wildcard callback.
6. If consent is External/Testing, add the owner as test user. **Testing-mode refresh tokens normally expire after seven days** with Calendar scope. Publish/complete any verification required by Google for long-lived use; a code fix cannot bypass Google's revocation/expiry policies.
7. Authorization uses offline access, consent/account selection, PKCE S256, verified ID-token audience/nonce, and single-use ten-minute DB state bound to the authenticated admin/session/environment. A scoped HttpOnly, Secure-in-HTTPS, SameSite=Lax state cookie must return in the same authenticated browser. An installed iOS PWA may open OAuth in Safari with a separate cookie jar. If so, sign in to the admin dashboard in Safari and begin authorization there; return to the PWA and refresh status afterwards. State/session checks are never bypassed to bridge cookie jars. The UI includes this guidance; physical-device behavior still needs manual verification.

Official references: [scope selection](https://developers.google.com/workspace/calendar/api/auth), [calendar creation](https://developers.google.com/workspace/calendar/api/v3/reference/calendars/insert), [CalendarList scope requirements](https://developers.google.com/workspace/calendar/api/v3/reference/calendarList/list), [event IDs/properties](https://developers.google.com/workspace/calendar/api/v3/reference/events), [OAuth refresh-token expiration](https://developers.google.com/identity/protocols/oauth2).

### Interrupted calendar creation

`calendars.insert` has no application-chosen calendar ID or idempotency key. The app durably marks provisioning **uncertain before the call**. If the response/storage fails, it will **not silently make another calendar**. CalendarList discovery requires a broader scope, so it is intentionally not used.

Open Google Calendar settings in the authorized account, identify **1200 HAIRSTUDIO — Appointments**, copy its Calendar ID from Integrate calendar, and use **Recover calendar**. Recovery checks the unique integration/environment marker in its description through `calendars.get`. A calendar from another app/integration is rejected. If it truly was not created or has been deleted, explicitly confirm **Create replacement calendar**. Replacement preserves any old external events and increments event generations. Reconnect normally reuses the stored calendar; the application never adopts the primary calendar.

## 2. Supabase SQL (manual, non-destructive)

Review a backup and the actual schema first. Existing `profiles`, `appointments`, `services`, `customers` and `admin_notifications` must exist. This migration extends the existing notification-kind CHECK; verify its existing values match the three supported kinds before applying. No existing RLS policy or appointment/customer data is modified.

1. Apply **only** `supabase/migrations/202611290001_google_calendar.sql` through the normal reviewed migration process/SQL Editor, once. It is transactional, not a repeatable seed.
2. Run the read-only verification queries below.
3. Enable pg_cron, pg_net, pgcrypto (in `extensions`) and Supabase Vault if unavailable, using Supabase's supported extension setup. Grant the SQL operator access to those extension schemas. Do not expose Vault to browser roles.
4. Through the secure Vault interface create `google_calendar_job_url` and `google_calendar_job_secret` as described below. Never paste actual secrets into a committed SQL file, chat or logs.
5. Apply **only** `supabase/google-calendar-scheduler.sql`, after Vault values exist. Its minute schedule is dedicated to Calendar. Existing admin push SQL/jobs remain untouched.

Read-only verification:

```sql
select tablename, rowsecurity from pg_tables
where schemaname='public' and tablename like 'google_calendar_%';
select tablename, policyname, roles from pg_policies
where schemaname='public' and tablename like 'google_calendar_%'; -- intentionally no browser policies
select table_name, grantee, privilege_type from information_schema.role_table_grants
where table_schema='public' and table_name like 'google_calendar_%'
order by table_name,grantee; -- service_role only (plus owner grants)
select p.oid::regprocedure, has_function_privilege('anon',p.oid,'execute') as anon,
 has_function_privilege('authenticated',p.oid,'execute') as authenticated
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname like 'gc\_%' escape '\'; -- both false
select tgname, pg_get_triggerdef(oid) from pg_trigger
where not tgisinternal and tgname like 'google_calendar_%';
select indexname,indexdef from pg_indexes where schemaname='public'
and tablename like 'google_calendar_%';
select e.extname,n.nspname from pg_extension e join pg_namespace n on n.oid=e.extnamespace
where e.extname in ('pg_cron','pg_net','pgcrypto'); -- pgcrypto must expose extensions.hmac
select jobid,jobname,schedule,active from cron.job where jobname='1200-google-calendar-sync';
select environment,status,sync_enabled,provision_state,last_successful_sync_at,last_error_code
from public.google_calendar_integrations; -- never select credentials/state
select j.status,count(*) from public.google_calendar_sync_jobs j
join public.google_calendar_integrations i on i.id=j.integration_id
where i.environment='production' group by j.status;
```

These checks inspect configuration/counts only. Do not query/decode refresh tokens or state contents for troubleshooting. Unknown calendar/provider error messages are never stored verbatim.

## 3. Server environment and key handling

Set in **Vercel Production**, without modifying existing values:

| Variable | Value/purpose |
| --- | --- |
| `GOOGLE_CALENDAR_ENABLED` | `true` only after rollout review; default absent/false |
| `GOOGLE_CALENDAR_CLIENT_ID` | New Calendar Web OAuth client |
| `GOOGLE_CALENDAR_CLIENT_SECRET` | Matching server secret |
| `GOOGLE_CALENDAR_REDIRECT_URI` | Exact production callback above |
| `GOOGLE_CALENDAR_TOKEN_ENCRYPTION_KEY` | Independent random **32-byte base64** AES-256 key |
| `GOOGLE_CALENDAR_KEY_VERSION` | `v1` initially |
| `GOOGLE_CALENDAR_PREVIOUS_ENCRYPTION_KEYS` | Optional JSON map old version → old base64 key during rotation |
| `GOOGLE_CALENDAR_JOB_SECRET` | Independent random HMAC signing secret, at least 32 characters |

Existing Supabase server/service-role variables are reused; they are never public. No Calendar secret uses `NEXT_PUBLIC_`. `.env.local` remains ignored. Generate encryption material in a trusted operator terminal (`openssl rand -base64 32`) and store securely; generate an independent job secret similarly. Never reuse Gmail/VAPID keys. Back up key versions securely with encrypted credential backups; losing keys requires Google reauthorization.

Tokens use versioned AES-256-GCM with random IV, authentication tag and integration/environment AAD. Plaintext access tokens stay only inside Google's server OAuth client, which refreshes automatically. Only encrypted refresh tokens/verifiers are persisted. Integration metadata and credentials are separate private tables.

**Rotation:** retain the previous key in `GOOGLE_CALENDAR_PREVIOUS_ENCRYPTION_KEYS`, set a new active key/version, and redeploy. Old envelopes remain readable; newly authorized credentials/state use the new version. Reconnect each configured integration to re-encrypt its token with the active key, then verify its stored `encryption_key_version` (not its ciphertext) and allow all ten-minute OAuth states to expire before removing old keys. Keep backup/key retention aligned. There is no automatic key/token rotation or mass destructive rewrite.

### Preview/local isolation

Default is disabled. Explicit testing additionally requires:

- `GOOGLE_CALENDAR_ALLOW_NONPRODUCTION=true`;
- local: `GOOGLE_CALENDAR_TEST_NAMESPACE` (safe distinct lowercase label) and callback `http://localhost:3000/api/admin/integrations/google-calendar/callback` (actual local port supported);
- Preview: exact `https://<VERCEL_URL or VERCEL_BRANCH_URL>/api/admin/integrations/google-calendar/callback`; environment namespace hashes the immutable deployment URL;
- `GOOGLE_CALENDAR_TEST_APPOINTMENT_IDS`: comma-separated, at most 20 **explicit synthetic** UUIDs approved for testing.

There is no production-origin fallback in nonproduction. Preview/development jobs/credentials/calendars are environment-scoped, never production jobs. Shared DB lifecycle triggers enqueue **production only**; nonproduction uses explicit **Sync now**/allowlisted scanning. An empty allowlist sends no appointment events. Never put real customer UUIDs in this list or copy Production Calendar credentials/secret into Preview. Do not create a second Supabase project just for these automated tests.

## 4. Scheduler and admin operation

Vault `google_calendar_job_url` must equal:
`https://1200hairstudio.ch/api/internal/jobs/google-calendar-sync`

Vault `google_calendar_job_secret` must equal Vercel Production `GOOGLE_CALENDAR_JOB_SECRET`. The endpoint accepts POST only, constant-time verifies HMAC-SHA256 over `POST\n/api/internal/jobs/google-calendar-sync\n<unix-seconds>`, rejects timestamps outside 90 seconds, and consumes each timestamp once per active environment in PostgreSQL. Synchronize server clocks. Only the timestamp and signature enter pg_net, never the master secret. [Supabase documents why static credentials must not be queued in pg_net headers](https://supabase.com/kb/troubleshooting/database-roles-can-read-request-headers-queued-by-pg_net-ad6357). Preview Protection must not be disabled for this integration; the provided production schedule intentionally does not target Preview. For synthetic local testing, run the signing helper below from a trusted operator terminal. It reads the existing server-side secret without printing it, signs a current timestamp and posts only to localhost. Do not run it with production credentials or production appointment IDs. The scheduler function checks its exact production destination; it never reads client-controlled URLs.

```sh
# .env.local: explicit nonproduction opt-in and synthetic UUID allowlist only.
node --env-file=.env.local --input-type=module <<'JS'
import {createHmac} from 'node:crypto';
const secret=process.env.GOOGLE_CALENDAR_JOB_SECRET?.trim();
if(!secret || secret.length<32) throw new Error('Missing Calendar scheduler signing configuration');
const stamp=String(Math.floor(Date.now()/1000));
const signature=createHmac('sha256',secret).update(`POST\n/api/internal/jobs/google-calendar-sync\n${stamp}`).digest('hex');
const response=await fetch('http://localhost:3000/api/internal/jobs/google-calendar-sync',{
 method:'POST',headers:{'x-calendar-timestamp':stamp,'x-calendar-signature':signature,'Content-Type':'application/json'},body:'{}'
});
console.log(response.status,await response.json()); // sanitized counts/codes only
JS
```


Connect from **Admin → Settings → Integrations** using the owner's intended Google account. Confirm the dedicated calendar appears, inspect privacy settings, then enable synchronization and Save. Initial OAuth does **not** enable synchronization. German is the default event language; customer-name inclusion is off. Opt-in names contain first name and last initial only; contact details, notes, payment information and invitations are excluded. Event description includes service/status/booking reference and an authenticated admin deep link. Booking reference/appointment mapping are business identifiers: limit calendar sharing appropriately.

Use **Refresh** to refresh status (no UI polling), **Sync now** to enqueue reconciliation, and **Retry failed**/individual retry for failures. A connected account with disabled sync is Paused. Counts and bounded activity remain visible; failed/pending work never displays as up-to-date. Appointment details show status/last sync/open in Google/retry, using the existing modal/deep-link behavior. Calendar authorizations, missing calendar and repeated failures generate deduplicated action-needed admin inbox notices, not routine success pushes.

Disconnect requires confirmation, disables/fences new work, drains leases, then deletes only that integration's encrypted credential. If draining, wait and confirm again. Existing Google events/calendar and historical mappings remain; no remote deletion or grant revocation occurs. To remove the external calendar yourself, open Google Calendar → Settings → select the dedicated calendar → Remove calendar → Delete, after disconnecting and confirming that its events are no longer needed. This does not delete Supabase appointments.

## 5. Optional display of the Google calendar on Apple devices

On current iPhone/iPad: **Settings → Apps → Calendar → Calendar Accounts → Add Account → Google**, sign in to the **same** Google account, enable **Calendars**. In Apple Calendar → Calendars, select **1200 HAIRSTUDIO — Appointments**. Menu wording differs on older iOS (Settings → Calendar → Accounts).

On Mac: **System Settings → Internet Accounts → Add Account → Google → Calendars**, then enable the dedicated calendar in Calendar's sidebar. If the calendar does not appear, check the correct Google account, Google Calendar web visibility and [Google calendar sync selection](https://calendar.google.com/calendar/syncselect), then refresh/reopen Calendar. Apple fetch/sync timing can delay changes; this integration does not deliver iOS push. Changes made in Apple/Google do not update Supabase and managed fields may be restored. Do not treat the external calendar as the booking system.

Official instructions: [Google → Apple Calendar](https://support.google.com/calendar/answer/99358), [Apple calendar account setup](https://support.apple.com/guide/iphone/set-up-multiple-calendars-iph3d1110d4/ios). No live iPhone or account authorization has been performed by this implementation.

## 6. Safe tests and validation

The Calendar automated tests do not read `.env.local`, modify production rows, contact real Google Calendar/OAuth APIs, send messages or authorize a real account.

```sh
npm run test:google-calendar
# Actual migration/functions against disposable in-memory PostgreSQL (no hosted Supabase):
npm install --prefix /tmp/1200-calendar-test-tools --no-audit --no-fund @electric-sql/pglite@0.3.14
PGLITE_MODULE=/tmp/1200-calendar-test-tools/node_modules/@electric-sql/pglite npm run test:google-calendar-db
# Optional browser tooling stays outside project dependencies:
npm install --prefix /tmp/1200-calendar-test-tools --no-audit --no-fund esbuild@0.25.12 playwright@1.65.1
/tmp/1200-calendar-test-tools/node_modules/.bin/playwright install chromium webkit
# Run after production CSS has been built; no live API calls are made:
ESBUILD_MODULE_PATH=/tmp/1200-calendar-test-tools/node_modules/esbuild PLAYWRIGHT_MODULE_PATH=/tmp/1200-calendar-test-tools/node_modules/playwright node scripts/test-google-calendar-browser.cjs
BROWSER_ENGINE=webkit ESBUILD_MODULE_PATH=/tmp/1200-calendar-test-tools/node_modules/esbuild PLAYWRIGHT_MODULE_PATH=/tmp/1200-calendar-test-tools/node_modules/playwright node scripts/test-google-calendar-browser.cjs
npx tsc --noEmit
npm run lint
# If the local Node heap is too small for the existing SDK/type graph:
NODE_OPTIONS=--max-old-space-size=8192 npm run build
```

The SQL test checks actual private table grants/RLS-enabled flags, triggers, OAuth single-use/session/env/expiry, leases, coalescing, source deletion, retry backoff, isolation and notification deduplication against synthetic tables. It is **not proof of existing hosted RLS policies or real distributed concurrency**; PGlite serializes connections. Apply the verification queries to the actual deployment after the migration. Mocked tests verify event construction/privacy, OAuth and API auth, deterministic retry/ownership and provider failure handling. Browser tests use the real component with production CSS and mocked status/action responses in Chromium and WebKit mobile emulation. They cover EN/DE states, settings/actions, disconnect dialog/Escape, per-appointment retry, external links, no polling and 320/390/768/1440px overflow. Physical iPhone/PWA installation, actual Google grants and provider/API delivery remain manual.

## 7. Rollout checklist

1. Review migration and backup/key retention; confirm existing schema and notification kinds.
2. Configure separate Google Cloud client, consent/scopes/callback; do not alter Gmail.
3. Manually apply migration; verify tables/functions/triggers/indexes/private grants.
4. Add server variables to Production; initially leave flag false.
5. Set Vault values and apply Calendar scheduler SQL; a disabled worker is a no-op.
6. Deploy through the owner's normal approval process; enable Calendar flag and redeploy only when ready.
7. Authorized owner connects account; inspect exactly one dedicated secondary calendar.
8. Enable sync only after privacy review; monitor initial counts/activity.
9. During a separately authorized test window use disposable synthetic appointments only: create/reschedule/cancel/hard-delete, guest/admin/recurring, completed/no-show; verify Google output. Do not generate customer notifications without explicit permission.
10. Verify external edit restoration/deletion recreation, provider revocation/reconnect, correct owner account, pending/retry behavior and Apple device visibility.
11. Monitor `cron.job_run_details`, pg_net response metadata (do not dump queued headers/payloads), pending age/failed counts and Vercel fixed-label error diagnostics. A scheduler invocation accepted by pg_net is not proof that Google synchronized.

## 8. Rollback and limitations

Pause via admin and wait for active jobs/leases, then set `GOOGLE_CALENDAR_ENABLED=false` and redeploy through the normal process. Unschedule **only** Calendar:

```sql
select cron.unschedule(jobid) from cron.job where jobname='1200-google-calendar-sync';
```

Keep mappings/tombstones/credentials encrypted and their keys backed up for diagnosis/recovery. To stop enqueueing entirely, a reviewed rollback can disable only `google_calendar_appointment_changed`, `google_calendar_service_changed` and `google_calendar_customer_changed`; do not disable other triggers or reset the database. No automatic SQL drops or remote calendar deletion. Reenable those triggers when rolling forward, then reconcile. Disconnect can delete the encrypted credential after draining while preserving external events; reauthorization will be required.

Known limits: changing the bound Google account/client requires reviewed operator remediation (the UI rejects silent account switching); no two-way sync, no instant Apple fetch guarantee, no distributed atomic transaction with Google, bounded worker throughput, no broad CalendarList discovery, no automated removal of old replacement-calendar events. Scans repair missed future changes; historical missed changes depend on retained jobs/manual targeted retry. Permanent Google grant/Testing expiry and missing encryption keys require operator action. All live OAuth, real provider event writes, production SQL, scheduler operation and physical iPhone/PWA verification require the rollout steps above; they have not been silently executed.


### Local verification record

- TypeScript and ESLint pass; ESLint retains three pre-existing `no-img-element` warnings in SelectedWorkManager/SiteSettingsServicesManager.
- Standard `npm run build` with lint enabled passes in an isolated copy with synthetic loopback Supabase responses, Calendar disabled and `NODE_OPTIONS=--max-old-space-size=8192`. An initial Google Fonts loader failure resolved on retry; the default Node build heap also proved too small for the existing SDK/type graph. No source lint/build checks were disabled and no environment values were changed.
- Calendar unit/worker/API/OAuth mocks and actual migration/functions in synthetic PGlite pass. Scheduler SQL runs against synthetic Vault/pg_net/cron/HMAC stubs; real extension privileges, pgcrypto and hosted cron remain rollout checks.
- Existing notification, push, Gmail OAuth, calendar-history, production-logging, admin-content, i18n, translation, SEO and site-mode regressions pass without hosted writes or notifications.
- No live Google OAuth/calendar writes, hosted migration/scheduler, deployment, commit or physical iPhone verification was performed.


### Complete change inventory

```text
.env.example
docs/google-calendar-integration.md
messages/de.json
messages/en.json
package.json
scripts/test-google-calendar-browser.cjs
scripts/test-google-calendar-db.mjs
scripts/test-google-calendar-oauth.cjs
scripts/test-google-calendar.cjs
src/app/admin/(dashboard)/site-settings/integrations/page.tsx
src/app/api/admin/integrations/google-calendar/callback/route.ts
src/app/api/admin/integrations/google-calendar/connect/route.ts
src/app/api/admin/integrations/google-calendar/disconnect/route.ts
src/app/api/admin/integrations/google-calendar/recover/route.ts
src/app/api/admin/integrations/google-calendar/replace/route.ts
src/app/api/admin/integrations/google-calendar/retry/route.ts
src/app/api/admin/integrations/google-calendar/settings/route.ts
src/app/api/admin/integrations/google-calendar/status/route.ts
src/app/api/admin/integrations/google-calendar/sync/route.ts
src/app/api/internal/jobs/google-calendar-sync/route.ts
src/components/admin/AdminAppointmentsView.tsx
src/components/admin/AdminAvailabilityCalendar.tsx
src/components/admin/SiteSettingsNav.tsx
src/components/admin/integrations/CalendarIntegration.tsx
src/lib/google-calendar/api.ts
src/lib/google-calendar/config.ts
src/lib/google-calendar/crypto.ts
src/lib/google-calendar/events.ts
src/lib/google-calendar/http.ts
src/lib/google-calendar/oauth.ts
src/lib/google-calendar/provider.ts
src/lib/google-calendar/store.ts
src/lib/google-calendar/types.ts
src/lib/google-calendar/worker.ts
src/lib/notifications/server.ts
src/lib/notifications/types.ts
supabase/google-calendar-scheduler.sql
supabase/migrations/202611290001_google_calendar.sql
```


## Existing production installation: page relocation

The integration now lives at `/de/admin/settings/integrations` and `/en/admin/settings/integrations`. Old localized Site Settings URLs redirect with safe Calendar outcome messages. Existing installations must apply only `202611290002_calendar_settings_route.sql` before deploying this relocation. **Do not rerun the original migration, reconnect, or change the scheduler.** See [the incremental rollout guide](google-calendar-settings-relocation.md).
