> Background-processing upgrade: apply the incremental migrations and rollout in [background-processing.md](./background-processing.md). The updated scheduler scripts require those migrations. Original setup SQL remains historical; do not rerun it on production.

# Automatic transactional SMS — 1200 HAIRSTUDIO

## Scope and readiness

Normal eligible guest, registered and admin-created appointments automatically enqueue SMS confirmations and reminders. Rescheduling and cancellation enqueue their configured notices and cancel obsolete reminders. No appointment workflow, test checkbox, manual worker command or per-message approval is used for customers.

The owner has independently confirmed a real manual Twilio test delivered from `1200HAIR`. **This refactor was verified with mocked transport and synthetic in-memory PostgreSQL, not real production lifecycle delivery.** No hosted SQL, settings/credentials, appointments, notifications, deployment or commit were performed. Production activation requires the manual rollout below.

The direct alphanumeric sender uses an upgraded Twilio account, Account SID and API key/secret. Auth Token verifies callbacks. No purchased number, Messaging Service, incoming SMS or WhatsApp is required. Preview never sends live SMS. Development live transport remains restricted to the existing authenticated admin Test SMS feature, explicit localhost opt-in and allowlisted recipient. Automatic customer SMS is production-only.

## Architecture

- `src/lib/sms/config.ts`: server-only environment gates; live sender pinned to `1200HAIR`.
- `core.ts`: existing `libphonenumber-js/max` normalization, supported destination countries, EN/DE Zurich date/time templates and GSM-7/UCS-2 segment counting.
- `provider.ts`: official Twilio SDK, API-key authentication, explicit alpha sender, 10-second timeout and automatic SDK retries off. Signed canonical status callback in production; no numeric fallback.
- Public booking INSERTs record explicit optional SMS consent in the same transaction. Registered and admin-created appointments also honor existing customer preferences. The existing post-insert consent RPC remains as an idempotent best-effort compatibility path; failure cannot undo a booking.
- Database triggers create durable `sms_queue` rows transactionally. An aborted booking cannot leave an orphan confirmation. **No external send occurs inside that transaction.** SQL enqueue failures are caught with SQLSTATE-only diagnostics, preserving booking success.
- `sms_queue_wake` requests `pg_net` HTTP work, which runs after commit. It calls the bearer-protected `/api/internal/sms`. This is not an unawaited Vercel promise. The minute Cron job recovers missed wake-ups, due reminders and explicitly retryable requests.
- Worker claims up to three due rows using `FOR UPDATE SKIP LOCKED`, random claims and 120-second leases. Concurrent requests cannot claim the same pending job. Eligibility, consent, current phone, status, revision, settings and activation are checked again; SQL serializes monthly/recipient budget reservations before transport.
- Queue rows persist SID, provider status/errors and available price/segments. Acceptance is `QUEUED`, not confirmed delivery. Initial provider `sent` is `SENT`; signed callbacks/status reconciliation establish subsequent states.
- Signed callbacks validate the original canonical URL, Account SID and `X-Twilio-Signature`. SID binding and monotonic statuses prevent wrong-message attachment and downgrade by delayed callbacks. A callback may resolve an accepted message before the send response is persisted.
- Explicit HTTP 429/no-acceptance rejection may retry with bounded exponential backoff (maximum four attempts). Permanent 4xx failures stop. Timeout/network/5xx or expired claims become `DELIVERY_UNKNOWN`, never blindly resent. Provider success followed by persistence failure also must not be retried as a new send.

## SQL: exact manual execution order

Do not rerun an already applied migration. No script is executed automatically by this task.

1. If SMS has not been installed, apply `supabase/migrations/202612070001_twilio_sms.sql` **once**. It adds the existing private queue/settings/preferences, appointment consent/revisions, functions/triggers, disabled/mock initial settings and service-role-only permissions. The private Auth form budget function from `202611250003_auth_form_validation.sql` must already exist; do not rerun unrelated Auth migrations. The base SMS migration disables only the obsolete WhatsApp reminder setting, not email.
2. Apply `supabase/migrations/202612080002_sms_automatic_production.sql` **once**. It works whether or not `202612080001_sms_development_workflows.sql` was previously applied. It restores normal production functions, preserves their signatures/grants, adds a private exclusion check, fails closed when monthly settings are absent and normalizes newly recorded provider expenses to positive values.
3. **Do not apply `202612080001_sms_development_workflows.sql` if it was never applied.** It is retained as immutable migration history because application status cannot be assumed. The new migration disables any previously installed workflows, cancels their pending rows, quarantines processing rows as unknown, removes their active functions/insert trigger, and retains private tables/queue metadata as inert diagnostics and permanent test-ID exclusions. It does not delete records or reenroll old test appointments. No table drop or destructive cleanup is needed.
4. Deploy the updated app with SMS disabled, then install/reapply `supabase/sms-scheduler.sql` as described below. Do not rerun Google Calendar, Auth, push or original database schema migrations.

For a migration tool that insists on replaying every file, reconcile its recorded history with what was actually applied first. Do not mark the old workflow migration as applied without checking or blindly execute it to fill a history gap. Supabase SQL Editor manual execution is supported.

## Production Vercel configuration

Set only in **Production**, preserving existing credential values. Do not expose any of these through `NEXT_PUBLIC_`:

```dotenv
TWILIO_ACCOUNT_SID=<existing-private-value>
TWILIO_AUTH_TOKEN=<existing-private-value>
TWILIO_API_KEY_SID=<existing-private-value>
TWILIO_API_KEY_SECRET=<existing-private-value>
TWILIO_SENDER_ID=1200HAIR
TWILIO_MESSAGING_SERVICE_SID=
SMS_NOTIFICATIONS_ENABLED=true
SMS_DELIVERY_MODE=live
SMS_ALLOWED_COUNTRY_CODES=CH
SMS_LIVE_TEST_ONLY=false
SMS_ALLOW_LOCAL_LIVE_TEST=false
SMS_TEST_RECIPIENTS=
SMS_STATUS_CALLBACK_URL=https://1200hairstudio.ch/api/webhooks/twilio/sms-status
SMS_SIMULATED_FAILURE=
# Reuse the existing private >=32-character ADMIN_PUSH_JOB_SECRET.
```

Start rollout with `SMS_NOTIFICATIONS_ENABLED=false`, or restricted production testing as below. `.env.example` remains disabled/mock/test-only by default. Remove obsolete `SMS_ALLOW_LOCAL_LIVE_APPOINTMENTS` from local/Vercel configuration manually; it is no longer read. Existing `.env.local` and hosted variables were not edited. Do not spoof Vercel environment identifiers. Preview must stay disabled/mock (the code rejects live regardless).

## Supabase automatic scheduler

Enable `pg_net`, `pg_cron` and Supabase Vault in Dashboard. Reuse existing extensions; do not reinstall unrelated infrastructure.

In Vault configure:

- `sms_worker_url`: `https://1200hairstudio.ch/api/internal/sms`
- `admin_push_job_secret`: existing secret matching Vercel `ADMIN_PUSH_JOB_SECRET`, at least 32 characters. Reuse it without rotation; never paste it into SQL files or reports.

Apply `supabase/sms-scheduler.sql`. It installs/replaces only the SMS wake trigger and these named jobs:

- `1200-sms-worker`: every minute, calls `public.sms_wake()` when eligible work/reconciliation exists.
- `1200-sms-retention`: daily 03:15 UTC, bounded SMS retention.

The worker destination is pinned to canonical HTTPS; an arbitrary Vault URL never receives the secret. Existing Calendar, email and admin push jobs remain untouched. Worker requests authenticate with constant-time bearer comparison. Simultaneous wake/cron requests are safe through atomic claims and dispatch fencing. A public tunnel/local CLI is not needed.

Read-only verification SQL (do not select decrypted Vault secrets, HTTP request headers/bodies or raw phone fields):

```sql
select jobid, jobname, schedule, active
from cron.job where jobname in ('1200-sms-worker','1200-sms-retention');

select jobid, status, start_time, end_time
from cron.job_run_details
where jobid in (select jobid from cron.job
 where jobname in ('1200-sms-worker','1200-sms-retention'))
order by start_time desc limit 20;

select t.tgname, pg_get_triggerdef(t.oid)
from pg_trigger t
where t.tgrelid='public.sms_queue'::regclass and not t.tgisinternal;

select name from vault.secrets
where name in ('sms_worker_url','admin_push_job_secret');

select id, status_code, timed_out, created
from net._http_response order by created desc limit 20;

select status, kind, count(*)
from public.sms_queue where environment='production'
group by status, kind order by status, kind;

select enabled, environment, delivery_mode, activated_at, monthly_limit,
 reminder, reminder_minutes, second_reminder, second_minutes
from public.sms_settings where singleton;
```

Cron success proves the SQL function ran, **not** that HTTP/SMS succeeded. Correlate recent HTTP status/timeouts, Vercel sanitized logs and masked admin delivery history. HTTP responses contain aggregate results only; do not export request headers/credentials. Inspect extension-version schema differences in Dashboard if those internal response columns differ. Missing/wrong Vault entries, Vercel deployment protection and a mismatched bearer can prevent wake execution. Test these manually without disabling auth. A backlog drains three due jobs per successful worker request; repeated insert wakes help immediate delivery, and minute cron is recovery rather than a guaranteed delivery deadline.

## Safe production rollout and activation

1. Review/apply required SQL above. Keep global environment delivery disabled. Do not change existing credentials or the connected Google accounts.
2. Deploy this code manually with all standard checks enabled. Ensure `/api/internal/sms` and `/api/webhooks/twilio/sms-status` are externally reachable through Vercel protection; the worker retains bearer security and the callback retains signature security.
3. Configure Vault and apply scheduler SQL. Verify registration and HTTP responses without exposing secrets.
4. For controlled production testing set `SMS_LIVE_TEST_ONLY=true`, a single authorized E.164 `SMS_TEST_RECIPIENTS`, `SMS_NOTIFICATIONS_ENABLED=true`, `SMS_DELIVERY_MODE=live`; redeploy with those variables. Country allowlist must explicitly cover that authorized recipient (add MK only if intentionally testing the verified MK number).
5. In Production Admin → Settings → SMS Notifications, enable settings and desired types, primary reminder 1440 minutes, second reminder off, conservative monthly cap. Saving aligns the singleton to production/live and starts a fresh activation. Existing preactivation appointments do not backfill. **Do not enable customer delivery merely to test transport:** admin Test SMS can verify transport using the allowlisted recipient and explicit cost confirmation; no customer consent is bypassed for actual appointments.
6. Manually create only an expressly authorized test booking with genuine SMS consent if verifying the real lifecycle. Inspect provider SID/status, device receipt, reschedule/cancel and future reminder results. No such test was performed by this implementation. Ordinary customers may be skipped by restricted test-only mode; do not use a public test window without coordinating it.
7. Only after acceptance, deliberately set `SMS_LIVE_TEST_ONLY=false`, clear the test allowlist if desired, retain `SMS_ALLOWED_COUNTRY_CODES=CH`, and redeploy. For the cleanest transition, disable database SMS first and reenable after deployment: this creates a fresh activation so restricted-test-window appointments are not unexpectedly enrolled. Older accepted delivery records stay intact. No Google/Twilio reauthorization is required.

Normal eligible appointments now operate without opening admin settings or manually processing messages. Unsupported/invalid/no-consent appointments still book normally and send no SMS. Account preferences are reusable; guest opt-in is optional/unchecked. Admin-created appointments use previously recorded customer consent, with no consent bypass. No marketing SMS is implemented.

## Reminder, consent and historical rules

Default reminder is 1440 elapsed minutes before appointment start. Optional second reminder defaults disabled (120 minutes configured). Timings are UTC instants; displayed date/time is Europe/Zurich, including DST. A reminder must be in the future and more than 15 minutes after booking; short-notice bookings omit it. Reminders over 15 minutes late or for started/cancelled/completed/no-show appointments are skipped. Rescheduling cancels pending old-revision work, sends an enabled updated-time confirmation and schedules replacements. Cancellation cancels reminders and sends the enabled cancellation confirmation.

No activation backfill, historical confirmation replay or conversion of simulations to live messages occurs. Queue keys bind environment, mode, activation, appointment revision and kind/reminder settings revision. Changing active mode/environment or reenabling starts a new activation and cancels pending work. Editing reminder intervals reconciles future appointments only from the current activation; it does not replay confirmations. There is no newly introduced reminder-backfill control.

Account/guest opt-out remains available. “Turn off all appointment SMS” records withdrawal so earlier booking opt-ins cannot override it; enabling again does not replay cancelled work. SMS includes a public localized canonical `/sms` help/preferences URL, never an authentication credential, private manage-booking token, appointment ID, name or notes. EN/DE templates are concise, avoid emojis and use existing GSM/Unicode accounting; longer opt-out/help text can require multiple segments and is estimated before dispatch. Production message links always use `1200hairstudio.ch`, even if a site-origin variable is stale.

Automatic customer transport is not available locally. **Local writes to a shared production database are real production bookings and can trigger its hosted workers regardless of local transport flags.** Use only synthetic/mocked tests here; never create local test bookings against shared production records without explicit operational authorization.

## Manual admin testing retained

For a deliberately authorized local admin test only:

```dotenv
SMS_NOTIFICATIONS_ENABLED=true
SMS_DELIVERY_MODE=live
SMS_ALLOW_LOCAL_LIVE_TEST=true
SMS_LIVE_TEST_ONLY=true
SMS_TEST_RECIPIENTS=<authorized-E.164-phone>
SMS_ALLOWED_COUNTRY_CODES=<explicitly-authorized-country-codes>
TWILIO_SENDER_ID=1200HAIR
TWILIO_MESSAGING_SERVICE_SID=
SMS_STATUS_CALLBACK_URL=
```

Preserve private credentials; restart genuine `next dev` on loopback, sign in as admin, use Test SMS with explicit cost confirmation. Local settings cannot overwrite a singleton marked production. No automatic local appointment worker or workflow exists. This test requires applicable development/live database settings; if the shared singleton is production, use the controlled Production admin test or an isolated database rather than switching shared settings. The admin-only, rate-limited status refresh reads the stored SID of the issuer's test, never accepts arbitrary SIDs, and never resends. Three test operations/admin/15 minutes, ten status reads/15 minutes and segment/recipient caps apply.

## Status, costs and limits

Masked paginated history includes type, appointment link, schedule/sent time, current status, errors, estimates, actual segments and available price/currency. Mock/test rows are `SIMULATED` and excluded from paid totals. Twilio accepted/sending states normalize to `QUEUED`; `SENT` does not mean device delivery. `DELIVERED`, `FAILED`, `UNDELIVERED` and `DELIVERY_UNKNOWN` remain distinct.

Worker reconciliation claims up to four due unpriced accepted SIDs per run for up to seven days without sending again. Persistent pricing retries start at five minutes, double to at most 24 hours, and have independent two-minute leases; missing prices no longer trigger minute-by-minute HTTP wakes. Delivery callbacks can still fill prices immediately. Twilio prices/segments can arrive later or remain unavailable; negative charge representations are stored as positive expenses. Usage sums each queue row once and separates currencies. The separate, explicitly enabled read-only financial extension now adds provider balance, account usage, historical CHF SMS expenses and consistent Finance/PDF/CSV snapshots. See [Twilio finance and reporting](twilio-finance-reporting.md) for its accounting source, migration, key permissions, caching and limitations. Application message prices remain reconciliation data, never a second expense.

Default cap is 100 reserved live segments per UTC month (admin configurable 1–10000), plus ten dispatches per normalized phone/24h. Displayed remaining allowance uses reserved estimates, not an invoice. Unknown/permanent failures retain reservations conservatively. Actual cost can differ; Twilio account spending alerts remain an external control. Disabling SMS stops subsequent dispatches, not a message already accepted by Twilio.

## Emergency disable, diagnostics and rollback

Set `SMS_NOTIFICATIONS_ENABLED=false` and redeploy; also disable SMS in admin (cancels pending). Do not blindly resend `DELIVERY_UNKNOWN`. Keep signed callbacks enabled for late status resolution. If needed, manually stop only the worker cron:

```sql
select cron.unschedule(jobid) from cron.job where jobname='1200-sms-worker';
```

The insert wake still exists; keep deployment/database gates disabled. For complete wake removal, manually `drop trigger if exists sms_queue_wake on public.sms_queue;`. Retention may remain active; stop it separately only if intended. Reapply scheduler SQL to restore these names. Do not touch other jobs or secrets. Without wake/cron, due/pending work may remain indefinitely; automatic retries are not guaranteed.

Rollback application only with SMS gates disabled. Keep additive schema/history/exclusion tombstones; do not drop private tables, reset data, reenable old development functions or rerun the retired migration. Messages already accepted cannot be recalled. Investigate `settings_inactive`, `invalid_recipient`, `monthly_limit`, `recipient_limit`, provider codes and canonical callback mismatch using sanitized logs/masked history; never log raw payloads, phones, message bodies or secrets.

## Verification commands and boundaries

```sh
npm run test:sms
PGLITE_MODULE=/absolute/path/to/@electric-sql/pglite npm run test:sms-db
ESBUILD_MODULE_PATH=/absolute/path/to/esbuild PLAYWRIGHT_MODULE_PATH=/absolute/path/to/playwright RECOVERY_BUILD_DIR=/absolute/path/to/synthetic-build npm run test:sms-ui
# Repeat the UI command with WEBKIT=1 for mobile-sized WebKit.
npx tsc --noEmit
npm run lint
npm run validate:translations
npm run build
```

DB tests apply the new migration both after the base schema alone and after the retired development schema. They execute production triggers/queue/worker/provider with mocked Twilio, historical/mode isolation, consent, concurrency, reminders, lifecycle updates, status/expense rules, limits and booking failure isolation. Scheduler extension APIs are stubbed; this does not verify hosted pg_net/Cron or actual Supabase RLS. UI tests use mocked HTTP and real React/next-intl at 320/390/768/1280 in EN/DE; WebKit is not a physical iPhone/PWA test. Production builds use an environment-file-free scratch copy and synthetic credentials. Database-mutating booking/POS/authorization tests needing an isolated hosted project must not run on production.

## Change inventory

Added: `supabase/migrations/202612080002_sms_automatic_production.sql`, production/retirement SQL regression suites. Preserved the base migration, retired migration history and scheduler; active scheduling behavior remains normal production infrastructure.

Modified: SMS configuration/worker/admin history/status; public/admin/managed appointment actions and public/admin booking forms (removed workflow coupling); SMS settings UI; EN/DE translations; `.env.example`; package scripts; SMS browser/API/database regression fixtures and email-safety fixture; this document.

Removed active files: `src/lib/sms/development.ts`, `development-api.ts`; `src/app/api/admin/sms/development/route.ts`, `src/app/api/sms/development/context/route.ts`, `src/app/api/internal/sms/development/route.ts`; `SmsDevelopmentWorkflows.tsx`, `SmsDevelopmentMarker.tsx`; `scripts/sms-local-worker.mjs`. Obsolete development suites were replaced by production/retirement coverage. No dependencies were added/removed by this refactor.

Gmail, Google/Apple Calendar, Auth/recovery, Analytics, PWA and Finance implementations are unchanged by this refactor. Existing independent SMS preferences/guest opt-out remain. Prior uncommitted SMS implementation changes in other files were preserved.

### Exact current-refactor file list

Created:
- `supabase/migrations/202612080002_sms_automatic_production.sql`
- `scripts/test-sms-production.cjs` (replaces obsolete workflow HTTP suite)
- `scripts/test-sms-retirement-db.cjs` (replaces obsolete workflow SQL suite)

Modified relative to the preceding workflow implementation:
- `.env.example`, `package.json`, `messages/en.json`, `messages/de.json`
- `src/lib/sms/config.ts`, `src/lib/sms/worker.ts`, `src/lib/sms/admin.ts`
- `src/lib/appointments/mutations.ts`, `src/lib/appointments/managed-mutations.ts`, `src/app/actions/appointments.ts`
- `src/components/home/BookingSectionClient.tsx`, `src/components/admin/AdminAppointmentsView.tsx`, `src/components/admin/SmsSettings.tsx`
- `scripts/test-sms-api.cjs`, `scripts/test-sms-browser.cjs`, `scripts/test-sms-db.cjs`, `scripts/test-email-safety.cjs`
- `docs/twilio-sms-integration.md`

Removed:
- `src/lib/sms/development.ts`, `src/lib/sms/development-api.ts`
- `src/app/api/admin/sms/development/route.ts`
- `src/app/api/sms/development/context/route.ts`
- `src/app/api/internal/sms/development/route.ts`
- `src/components/admin/SmsDevelopmentWorkflows.tsx`
- `src/components/sms/SmsDevelopmentMarker.tsx`
- `scripts/sms-local-worker.mjs`
- Superseded tests: `scripts/test-sms-development.cjs`, `scripts/test-sms-development-db.cjs`

Some files return to their pre-workflow content and therefore no longer appear in Git's dirty-file list. Other earlier uncommitted SMS changes remain; this inventory distinguishes the current refactor from that existing work.

## Verification recorded 2026-12-08

Passed `npm run test:sms`, `npm run test:sms-db` with scratch PGlite (base-only and previously-applied-workflow upgrade paths), Chromium and WebKit mocked UI at all documented widths in EN/DE, `npx tsc --noEmit`, ESLint, translation validation and `git diff --check`. The standard production build passed with lint/type checks enabled in a scratch copy containing no environment files, using synthetic Supabase endpoints/keys and disabled mock SMS. A 6 GB Node heap was used; no checks were bypassed. Three existing image-optimization warnings remain.

Passed regressions: email safety, sanitized production logging, admin/customer Calendar, Auth forms, localization, Analytics, admin push, password recovery and all site modes. No real provider requests or hosted writes were used. No financial implementation changed; positive SMS usage/cost and monotonic callback regression checks passed. Isolated-hosted-project booking/POS/authorization mutation suites were intentionally not run. Hosted RLS/pg_net/Cron, real production lifecycle delivery, final carrier costs and physical iPhone/PWA acceptance remain unverified manual checks.

## Centralized financial extension

See [Twilio balance, usage and financial reporting](twilio-finance-reporting.md). This is independent of SMS sending activation. New read-only financial flags default off; no provider or hosted configuration was changed automatically. Apply only the documented incremental financial cache migration after existing SMS prerequisites.

Financial overview refinement: missing aggregate units no longer discard quantities, and ECB time-series carry-in rows no longer invalidate CHF conversion. Confirmed zero usage is distinguished from unavailable data. The overview now uses two-decimal money, localized times and collapsed Advanced Details. See [the investigation and update instructions](twilio-finance-reporting.md#provider-data-and-overview-refinement-2026-12-08). No new SQL, credentials or delivery configuration is required.

The financial PDF now uses an Operating Expenses — SMS Notifications summary and aligned daily table. Current-period cutoffs and zero-revenue N/A margins are shared with Finance/CSV snapshots. The exact December acceptance test and full file/configuration details are documented in [December financial-report completion](twilio-finance-reporting.md#december-financial-report-completion); no new SQL or environment configuration is needed.

## Appointment confirmation controls (incremental rollout)

The admin modal previously supplied only the email option. It did not record SMS
consent; the database intentionally did not enqueue unconsented notifications.
Manual Test SMS uses a separate, authorized test-recipient path and therefore
cannot demonstrate appointment eligibility. An ambiguous historical national
number also cannot be delivered without a verified country correction.

### Apply and deploy

1. Back up the current function definitions in the usual operator workflow.
2. If the base SMS schema and automatic-production migration are already applied,
   apply **only** `supabase/migrations/202612080004_admin_sms_confirmation_controls.sql`
   in the Supabase SQL editor. It requires `202612080002_sms_automatic_production.sql`.
   Do not rerun the base table-creation migration. No settings, historical jobs,
   customer preferences, phone values or financial records are rewritten.
3. Deploy the matching application revision. Deploy SQL first: old app/public
   inserts retain `sms_confirmation_requested=true` by default. No historical
   confirmation backfill is performed. Confirm all functions remain private.
4. Verify the existing scheduler with the read-only queries below. If not installed,
   follow the existing Vault setup and apply `supabase/sms-scheduler.sql` once. Its
   `sms_worker_url` must be the canonical internal SMS endpoint and its shared
   secret must match `ADMIN_PUSH_JOB_SECRET`. Never display decrypted Vault values.
5. No new environment variables. To allow Macedonian recipients, explicitly add
   `MK` to `SMS_ALLOWED_COUNTRY_CODES` alongside `CH` and redeploy. This does not
   grant consent or bypass `SMS_LIVE_TEST_ONLY` / `SMS_TEST_RECIPIENTS`.

```sql
-- Read-only; no phone numbers, credentials or request bodies.
select column_name, data_type from information_schema.columns
where table_schema='public' and table_name='appointments'
  and column_name in ('sms_confirmation_requested','sms_consent_recorded_by');
select enabled, environment, delivery_mode, confirmation, reminder,
       reminder_minutes, second_reminder, second_minutes, monthly_limit
from public.sms_settings;
select jobname, schedule, active from cron.job
where jobname in ('1200-sms-worker','1200-sms-retention');
select tgname, tgenabled from pg_trigger
where tgrelid='public.sms_queue'::regclass and not tgisinternal;
select name from vault.secrets where name in ('sms_worker_url','admin_push_job_secret');
select status, provider_error, count(*) from public.sms_queue
where created_at > now()-interval '24 hours' group by status,provider_error;
select count(*) as overdue_pending from public.sms_queue
where status='PENDING' and scheduled_at<now()-interval '5 minutes';
```

### Semantics and diagnostics

Email and immediate SMS choices are independent. SMS is preselected only after a
server-side eligibility check finds valid allowed phone, active matching settings
and an enabled customer SMS preference. New booking-specific consent is unchecked
and must reflect the customer's actual agreement. It is timestamped with source
`admin` and the authenticated administrator's profile ID. An explicit customer
opt-out cannot be overridden here; the customer must change their own preference.
No global preference is changed by creating an appointment.

The immediate checkbox does not disable eligible reminders. Existing reminder
intervals, withdrawal checks, caps, leases, callbacks and retired-test exclusions
remain in force. Only explicitly approved phone corrections are saved to an
existing customer, after server validation. Bare ambiguous historical values are
preserved until corrected; selecting North Macedonia converts `71777020` to
`+38971777020`. New empty inputs default to Switzerland. An unsupported SMS country
can still be stored as a valid contact number but cannot receive an SMS.

Queue insertion remains in the appointment transaction. `next/server.after()`
processes only due jobs for that newly committed appointment, after the response.
Registration/appointment success does not depend on provider success. The existing
pg_net post-commit wake and minute scheduler recover pending jobs and handle
reminders; no detached promises are used. Local/preview live customer dispatch is
blocked, including when local admin Test SMS is enabled. Test SMS stays separate.

SMS history records skipped confirmation decisions (`SMS_DISABLED`,
`CONFIRMATION_NOT_REQUESTED`, `CONSENT_REQUIRED`, `CUSTOMER_OPTED_OUT`). Invalid and
unsupported numbers are classified at dispatch as `INVALID_PHONE_NUMBER` /
`UNSUPPORTED_COUNTRY`; restricted recipients, monthly/recipient caps and provider
errors retain the existing worker codes. A queue infrastructure failure is logged
with fixed sanitized labels. If PostgreSQL queue insertion itself fails, its
existing exception handler preserves the booking and logs SQLSTATE; there may be
no history row, so inspect those warnings and the scheduler rather than assuming
an SMS was sent. Provider acceptance is not proof of delivery: only the signed
callback/provider reconciliation can confirm DELIVERED. Ambiguous provider
outcomes are never blindly resent.

Verification is synthetic/local (isolated PostgreSQL, mocked Twilio and browser
HTTP). Hosted scheduler registration, real SMS delivery, physical iPhone and
installed PWA must be checked by the operator after rollout. Do not create real
customer notifications just to run the automated suite.

### Files in this change

- `docs/twilio-sms-integration.md`
- `messages/de.json`
- `messages/en.json`
- `package.json`
- `scripts/test-email-safety.cjs`
- `scripts/test-sms-appointment-browser.cjs`
- `scripts/test-sms-appointment-controls.cjs`
- `src/app/account/actions.ts`
- `src/app/actions/appointments.ts`
- `src/app/actions/customers.ts`
- `src/app/api/admin/sms/appointment-eligibility/route.ts`
- `src/components/account/CustomerAccountView.tsx`
- `src/components/admin/AdminAppointmentsView.tsx`
- `src/components/admin/AdminCustomersView.tsx`
- `src/components/auth/PublicRegisterForm.tsx`
- `src/components/forms/InternationalPhoneInput.tsx`
- `src/components/home/BookingSectionClient.tsx`
- `src/components/sms/AdminAppointmentSmsControls.tsx`
- `src/lib/appointments/mutations.ts`
- `src/lib/auth/form-handler.ts`
- `src/lib/customers/mutations.ts`
- `src/lib/phone.ts`
- `src/lib/sms/appointment.ts`
- `src/lib/sms/booking.ts`
- `src/lib/sms/core.ts`
- `src/lib/sms/worker.ts`
- `supabase/migrations/202612080004_admin_sms_confirmation_controls.sql`

## Secure management links and new message formatting

See [SMS appointment management](sms-appointment-management.md) for the complete
EN/DE templates, measured two-segment bodies, required incremental migration
`202612080005_sms_management_links.sql`, dedicated encryption-key configuration,
legacy-token limitation and coordinated rollout. Apply that migration and configure
the server-only key before deploying these template changes; no Twilio/scheduler
configuration change is required.
