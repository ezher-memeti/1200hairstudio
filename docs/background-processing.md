> Sync Now uses the separate incremental path in [incremental-calendar-sync.md](./incremental-calendar-sync.md), requiring migration `202612130004_incremental_calendar_sync.sql`. Sync Now no longer invokes full verification; daily checks and a separately confirmed verification action remain available.

# Background processing and Vercel usage

## Findings in the repository

This investigation used repository code and synthetic local PostgreSQL/provider tests. It did not query production customer data, change Vault, invoke production workers, send messages or measure production Vercel CPU. The production counts in the task are operator-provided observations.

- The former `gc_scheduled_wake` and `cc_scheduled_wake` always enqueued HTTP once a minute, regardless of integrations, queues or retry readiness.
- Appointment lifecycle and display-change triggers already exist. `gc_enqueue` / `cc_enqueue` intentionally invalidate completed jobs on real source changes; the expensive repetition came from the 15-minute scans treating completed jobs as new scan candidates, not from appointment updates alone.
- Each invocation claimed four jobs. Every job fetched its Google event even when the desired payload hash matched its last successfully stored hash. The customer worker recreated/decrypted a provider and validated the calendar for every job.
- Deleted mapping candidates could be scanned again. Scans must still verify future eligible events periodically, because a saved application hash cannot reveal an external edit/deletion.
- SMS scheduler readiness included any recent missing price. The worker read the oldest unpriced SID without a retry clock/lease, so a missing price or persistent provider failure could keep the minute wake active.
- Recurring bookings already use `appointments.recurring_booking_id`; generation intentionally inserts individual occurrences (with independent conflict checks/credentials), and cancellation updates the series' eligible occurrences. This remains unchanged. A shared channel wake gate groups these existing batches, including separate insertion transactions, without introducing a second series identifier or replacing individual events.

## Implementation

Both Calendar minute recovery jobs remain installed. Their SQL checks connected, sync-enabled production integrations, customer ownership/provider settings, ready pending jobs, due retries, expired processing leases, due daily verification and incomplete scan cursors **before** enqueueing HTTP. Empty/disconnected customer integrations cause zero customer HTTP requests. Paused/connecting/uncertain provisioning is never automatically retried: existing explicit setup/recovery and uncertain-calendar protection remain in place.

Queue INSERT/UPDATE triggers request asynchronous, signed pg_net wakes. HTTP starts only after commit; no Google call happens in an appointment transaction. A private two-row `calendar_worker_dispatch` table coalesces requests for 55 seconds per channel, across statements/transactions. This separate gate avoids locking integration rows in the opposite order from worker claims. Try-advisory locks and atomic gate updates serialize competing wakes; exceptions are caught and do not fail appointment changes. Rollback cancels both the request and gate update. A wake lost to pg_net/HTTP failure is recoverable by the existing minute schedule after the gate expires. A change just after a worker's final claim may wait for that recovery tick. Same-second signed replay prevention, row leases, revision/epoch fences and deterministic event identities remain intact. Claim safety remains essential even if a delayed HTTP request overlaps a later worker.

Workers process at most eight four-job claims (32 jobs), maintaining four-way concurrency and a 40-second processing deadline. No further claim starts with less than 12 seconds of deadline headroom. Every provider operation keeps its existing eight-second timeout and job validity checks; unfinished queues continue on the next gated recovery tick. Customer providers/health validation are reused per integration+epoch within one invocation, including rejected health results. No self-invoking HTTP loop is introduced.

New appointment/display-driven jobs have `verify_external=false`. If the latest desired hash matches a synced mapping, their processing finishes without reading/patching Google. Already-deleted mappings do not cause repeated deletion calls. Existing pending/processing/completed rows default to `verify_external=true` on upgrade, so an existing backlog is checked rather than blindly dismissed. No appointment, mapping, credential or valid Google event is deleted/recreated by the migration.

Consistency scans are a separate daily verification purpose: `verify_external=true`. They still GET Google to repair external edits/deletion, including unchanged application hashes. They enqueue completed eligible events **once per completed daily scan**, not on every minute or appointment wake. Existing 200-item cursors continue immediately on subsequent recovery ticks. Ready pending/processing/exhausted failed jobs are not reset by scans. Real future changes can always invalidate completed/failed jobs; explicit retry/reconnect/settings operations retain their existing behavior. Deleted ineligible mappings no longer become scan candidates. Retention and invalid customer ownership cleanup run in bounded SQL without needing an idle Vercel invocation.

SMS pricing adds only independent queue columns/index/RPCs. Claims persist a five-minute exponential retry delay (5, 10, 20, 40, 80, 160, 320, 640, 1,280, then at most 1,440 minutes) **before** contacting Twilio and use a two-minute token lease. Process crashes, missing prices and provider errors therefore back off. Only real dispatched `SM...` SIDs in the current enabled live activation and original seven-day window qualify. Financial costs remain unknown until the provider returns them; they are never converted into zero. Pricing never requeues or resends a message, never changes consent/segments/budgets and runs after normal delivery. Signed status callbacks still update immediately and priced rows cease qualifying. SMS database retention and its dedicated cron job are unchanged.

## Remaining background audit

- Admin push is already event-driven without a recurring job (`admin-push-scheduler.sql`); delivery idempotency/device cleanup retained. No new polling/schedule added.
- Notification Center refreshes on navigation/open/focus/visibility and already shares an in-flight count request; no interval polling found. UI countdowns are local state timers, not server polling.
- Twilio finance is on-demand, with a persistent `twilio_financial_cache` claim lease, five-minute current-data/24-hour historical cache, a 60-second forced refresh cooldown and request budgets. Reports reuse normalized snapshots. No financial scheduler to remove and no financial logic changed.
- Middleware previously constructed the browser Supabase client and called `getUser` for machine requests. The five exact internal worker paths now bypass that redundant session work; every endpoint retains its own HMAC/bearer authentication and all other paths retain existing session/security behavior. Middleware does not start workers. Existing site-mode exemptions are unchanged. No new public worker route or dependency was introduced.

## Manual rollout (not executed)

1. Back up the definitions of changed `gc_*`, `cc_*`, `sms_wake` functions and inspect the read-only queries below. Confirm both existing Calendar schemas/functions and the current SMS production migrations are already installed. **Do not replay original Calendar/schema SQL.** Ensure pg_net, Vault and pgcrypto in `extensions` remain enabled.
2. Apply **`supabase/migrations/202612130002_background_calendar_processing.sql`**.
3. Apply **`supabase/migrations/202612130003_sms_pricing_backoff.sql`**.
4. Deploy the matching application code after both migrations. The database additions are compatible with the old application during rollout; old workers still drain four jobs until deployment. Existing pending rows and existing Google authorizations remain valid. Reauthorization/full synchronization is unnecessary.
5. Apply **`supabase/google-calendar-scheduler.sql`**, then **`supabase/customer-calendar-scheduler.sql`**, then **`supabase/sms-scheduler.sql`**. These replace only their named schedules; the SMS retention job keeps its original SQL/time. Updated scheduler installers must not be run against the old schema. The first migration already replaces existing Calendar wake functions, so an installed minute job gains gating immediately.
6. Observe aggregate ready counts, dispatch times, HTTP status codes, Vercel aggregate worker results and existing integration status. Do not export pg_net request headers, secrets, recipient rows or Google credentials. Wait for natural backlog drainage; do not reset completed jobs, reconnect accounts or recreate calendars.

No new environment variables, secrets or paid services. Existing exact canonical Vault targets and independent Calendar HMAC secrets remain required. No configuration change has been made automatically.

Optional operator adjustment of daily consistency interval: `reconcile_interval_seconds` is stored on each existing Calendar integration (default 86400, constrained 3600–604800). Update only the intended integration/environment after review; do not bulk reset cursors/epochs or force full scans. Both scheduler eligibility and scanner eligibility use that same value.

### Read-only verification SQL

```sql
-- No secrets, account addresses, tokens or appointment identifiers in these aggregate queries.
select jobname,schedule,command from cron.job
where jobname in ('1200-google-calendar-sync','1200-customer-calendar-sync','1200-sms-worker','1200-sms-retention');

select 'admin' as channel,environment,status,sync_enabled,count(*)
from public.google_calendar_integrations group by environment,status,sync_enabled
union all
select 'customer',environment,status,sync_enabled,count(*)
from public.customer_calendar_integrations group by environment,status,sync_enabled;

select 'admin' as channel,status,verify_external,count(*)
from public.google_calendar_sync_jobs group by status,verify_external
union all
select 'customer',status,verify_external,count(*)
from public.customer_calendar_sync_jobs group by status,verify_external;

select channel,last_requested_at,dispatch_until from public.calendar_worker_dispatch;
select 'admin' as channel,reconcile_interval_seconds,last_scan_at,scan_cursor is not null as scanning
from public.google_calendar_integrations where environment='production' and status='connected'
union all
select 'customer',reconcile_interval_seconds,last_scan_at,scan_cursor is not null
from public.customer_calendar_integrations where environment='production' and status='connected';

select count(*) filter(where status='PENDING' and available_at<=now() and scheduled_at<=now()) as due_delivery,
 count(*) filter(where delivery_mode='live' and actual_price is null and provider_sid is not null) as unpriced,
 count(*) filter(where delivery_mode='live' and actual_price is null and provider_sid is not null
   and pricing_next_attempt_at<=now() and (pricing_lease_until is null or pricing_lease_until<now())
   and created_at>now()-interval '7 days') as potentially_due_pricing,
 min(pricing_next_attempt_at) filter(where actual_price is null and provider_sid is not null) as next_pricing
from public.sms_queue;
-- Actual readiness additionally applies enabled settings/current environment/activation/valid SID/dispatch.
select pricing_attempts,pricing_error,count(*) from public.sms_queue
where delivery_mode='live' and actual_price is null and provider_sid is not null
 group by pricing_attempts,pricing_error order by pricing_attempts;

select p.proname,has_function_privilege('anon',p.oid,'EXECUTE') as anon_execute,
 has_function_privilege('authenticated',p.oid,'EXECUTE') as authenticated_execute
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in
 ('calendar_request_wake','calendar_queue_wake','calendar_sql_maintenance','sms_claim_pricing','sms_finish_pricing');
```

Before migration, inspect definitions without querying new columns:

```sql
select p.proname,pg_get_functiondef(p.oid) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in
 ('gc_scheduled_wake','cc_scheduled_wake','gc_scan','cc_scan_one','cc_reconcile','gc_enqueue','cc_enqueue','sms_wake');
select table_name,column_name,data_type from information_schema.columns
where table_schema='public' and table_name in
 ('google_calendar_integrations','customer_calendar_integrations','google_calendar_sync_jobs','customer_calendar_sync_jobs','sms_queue')
order by table_name,ordinal_position;
```

### Rollback

Roll application code back **first**, then apply `supabase/rollback/20261213_background_processing.sql` manually after comparing saved production definitions. It restores the former enqueue/15-minute scans/unconditional Calendar wake and former SMS readiness functions, and removes only the new queue-wake triggers. It deliberately retains all records, mappings, private gate rows and added columns/RPCs for diagnostics; no table/record is dropped. Minute jobs and SMS retention stay installed. Rollback restores the previous higher invocation rate. Do not rerun original migrations or disconnect integrations.

## Tests and expected impact

`npm run test:background` uses in-memory PostgreSQL (PGlite) with transactionally recorded HTTP/cron stubs, plus the real bounded drain helper. Existing Calendar/OAuth/SMS/financial regressions use synthetic/mocked providers. This proves SQL semantics under the local engine; it does not prove hosted pg_net transport, real concurrent Postgres connections, Google delivery or production Vercel CPU. Staged observation with existing queues is still required.

Baseline estimate from the former unconditional schedules: **2,880 Calendar HTTP invocations/day** (2 × 1,440), even with no customer integrations. With no customer integrations, customer Calendar HTTP becomes zero. A healthy idle admin integration with 160 eligible events needs roughly five 32-job invocations per daily verification if deadlines permit; actual slow provider calls may require more. Ordinary event-driven batches add their own necessary work. The synthetic drain test processes 160 jobs in five invocations instead of forty four-job invocations (87.5% fewer for that batch, excluding scan/transport overhead). External consistency scans fall from up to 96/day to one/day. These are modeled counts, **not measured production savings or a CPU percentage guarantee**. Fluid Active CPU excludes I/O wait, so HTTP-count savings do not translate linearly into CPU savings. Compare endpoint invocation count and Active CPU before/after over comparable days.

References: [pg_net post-commit dispatch](https://supabase.com/docs/guides/database/extensions/pg_net), [Vercel Fluid compute pricing](https://vercel.com/docs/functions/usage-and-pricing).

## Changed files

- Workers/types: `src/lib/background/drain.ts`, `src/lib/google-calendar/worker.ts`, `src/lib/google-calendar/types.ts`, `src/lib/customer-calendar/worker.ts`, `src/lib/customer-calendar/types.ts`, `src/lib/sms/worker.ts`, `src/middleware.ts`.
- SQL: the two incremental migrations above, `supabase/rollback/20261213_background_processing.sql`, and the three existing Calendar/SMS scheduler installers above. Original applied migrations/schema files are unchanged.
- Tests: `scripts/test-background-processing.mjs`, `scripts/test-background-drain.cjs`, `scripts/test-google-calendar.cjs`, `scripts/test-google-calendar-db.mjs`, `scripts/test-customer-calendar-flows.cjs`, `scripts/test-sms-worker.cjs`, `scripts/test-sms-db.cjs`, `scripts/test-sms-production.cjs`, `scripts/test-site-mode.cjs`; `package.json` adds `test:background`. Existing fixtures now load the new schema/claim contract rather than pretending pricing uses an unleased table read.
- Documentation: this guide, `docs/google-calendar-integration.md`, `docs/customer-calendar-integration.md`, `docs/twilio-sms-integration.md`.

### Completed local verification

- Passed `npm run test:background`: original-structure upgrade with existing pending/completed/hash fixtures; 160 appointments across three customers; bulk and separate-transaction wake coalescing; creation/update/cancellation; no-op updates; retry/lease/revision handling; >200-item cursors; HTTP-failure/rollback isolation; private RPC permissions; SMS pricing backoff and scheduler readiness; non-destructive SQL rollback.
- Passed Google Calendar/OAuth and database suites, customer Calendar/API/UX and database suites, SMS/provider/admin/local-live and database/production/retirement suites, Twilio financial calculations/API/CSV/PDF suites, admin push and production logging suites. All providers synthetic/mocked.
- Passed all ten site-mode groups and the exact middleware/authentication boundary tests.
- Passed `npx tsc --noEmit`, `npm run lint`, `git diff --check` and standard `npm run build` (including lint/type checks). Lint retains three pre-existing `no-img-element` warnings in SelectedWorkManager/SiteSettingsServicesManager. Build ran in an isolated copy with synthetic localhost Supabase values and messaging disabled; expected unavailable-settings fallback logs do not constitute a live database/provider check.
- Not executed: hosted SQL, real pg_net/cron delivery, real Google Calendar/Twilio calls, live SMS, multi-connection hosted concurrency benchmarks, production deployment or Vercel CPU measurement. Existing customer/appointment/integration records were not touched.
