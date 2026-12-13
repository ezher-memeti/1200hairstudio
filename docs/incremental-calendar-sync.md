# Incremental Sync Now

## Confirmed cause

The admin `sync` handler called `gc_control(..., 'sync')`, which reset `last_scan_at` and `scan_cursor`, then `gc_scan(..., p_force=true)`. The scan deliberately excludes pending/processing/failed jobs, but **not completed jobs**. Its call to `gc_enqueue` therefore increments their revision, resets attempts and changes completed to pending. A 200-row scan plus its worker continuation explains all 221 completed appointments becoming pending. This is external consistency verification, not an incremental Sync Now operation.

The customer API's resume path similarly called `cc_control('resume')` (incrementing epoch/resetting scan metadata even on an already-connected integration), then forced `cc_scan_one`. There was no separate customer Sync Now route. Connected customers now have an explicit incremental Sync Now button; an already-connected legacy resume request uses the same incremental handler. A genuinely paused connection still uses its existing secure resume behavior.

## New execution path

Both authenticated endpoints call the shared `src/lib/background/incremental-calendar.ts` service. It reads server-only source/mapping/job snapshots in UUID-keyset pages of 200 and computes the **exact existing managed payload hash** using the same event builders as the workers. Customer display construction is shared with the worker, including locale, address, reminder settings and description.

Only missing mappings, changed payloads, known missing/deleted eligible mappings, unsynchronized mapping states, required deletions and eligible failed jobs are submitted. Completed/synced records with matching hashes are never enqueued. Pending and processing jobs retain their revision, attempt count and retry schedule. Retryable exhausted failures (`network`, `provider`, `rate_limited`, `conflict`, `lease_expired`, `stopped`) can be retried by this explicit action; authorization, ownership, configuration and malformed-data failures are not blindly reset. Remaining blocked failures produce an attention message rather than an incorrect up-to-date claim.

The private SQL apply function rechecks authentication/ownership, integration epoch, lease token and the observed mapping hash/state/calendar. A concurrent newer result or pending job is not reset. No mapping, hash, event ID, generation, OAuth credential or appointment is written by this service. The existing queue/worker remains the only writer of external events. Existing pending jobs from an earlier full scan are preserved and drain normally; the migration does not delete or retrospectively label them.

A 60-second lease coalesces concurrent requests; completed checks are coalesced for 30 seconds within the same integration epoch. Coalesced responses inspect current pending/failed counts. Source changes still enqueue immediately through existing lifecycle triggers. If a manual check fails or exceeds its 45-second processing deadline, it returns a failure (never a truncated "up to date"); the lease expires automatically. Already-enqueued valid work is durable. No recurring polling or additional schedule is introduced.

Responses distinguish `upToDate`, `syncQueued`, `syncChecking` and `syncAttention`, with EN/DE notifications. Up-to-date means the **known application source and saved mappings agree**; it does not assert that Google was contacted. Unknown external edits/deletions are deliberately checked by the daily verification or explicit full verification, not by a no-op incremental action.

If there are no actionable updates and no pending work, Sync Now returns "Calendar is up to date" and does not call `gc_control('sync')`, forced scans, Google or the worker wake helper. Only newly queued work or already-ready pending jobs can request a wake, reusing the existing 55-second channel gate, post-commit pg_net dispatch, signed endpoints and bounded workers. A scheduled daily verification can independently run at the same time; it is not a Sync Now wake.

## Explicit external verification and event recreation

Both settings interfaces offer **Verify Google Calendar events**, with a confirmation explaining extra Google requests and external repair. It uses separate POST `/api/admin/integrations/google-calendar/verify` and `/api/customer/integrations/calendar/verify` routes with `{ "confirm": true }` and the existing CSRF headers, authorization and action budgets. It deliberately runs the existing bounded full scan; daily verification remains unchanged.

The new migration also corrects `cc_scan_one` to set `verify_external=true` for its scan-created jobs. The earlier background optimization set that flag for admin scans but omitted it from customer scans, allowing unchanged customer hashes to skip the intended external check.

Enqueueing itself never deletes/recreates events. Workers GET existing events and patch changed managed fields in place, preserving valid IDs. They remove an owned event when the appointment is cancelled/deleted or loses eligibility/ownership. When Google reports a formerly synced event missing/cancelled, a worker can increment its generation and insert a replacement deterministic ID. This is intentional external-deletion repair, not mass recreation of valid events. Existing provider tests cover patching, generation recovery, ambiguous insert/idempotency and ownership fences.

## Manual rollout (not executed)

1. Confirm `202612130002_background_calendar_processing.sql` was already applied. Do not rerun original Calendar/schema migrations.
2. Apply **`supabase/migrations/202612130004_incremental_calendar_sync.sql`**. It adds private per-integration coalescing fields and service-role-only RPCs; existing data and RLS policies remain intact. No backfill, queue reset or remote change occurs.
3. Deploy the matching application/API/UI changes. During the gap, avoid the old application's Sync Now because it still performs a full scan. No Google reauthorization, scheduler reinstallation, new environment variable or credential change is necessary.
4. On a healthy integration, record the aggregate queries below, press Sync Now, and verify completed counts/mapping signatures stay unchanged and an up-to-date notification appears. Repeat immediately: it should coalesce. Test legitimate changes with authorized disposable fixtures only; do not create production appointments for automated checks.

Read-only SQL after migration (no tokens, recipients or individual event IDs):

```sql
select 'admin' as kind,status,count(*) from public.google_calendar_sync_jobs group by status
union all
select 'customer',status,count(*) from public.customer_calendar_sync_jobs group by status;

select 'admin' as kind,count(*) as mappings,
 md5(string_agg(google_event_id||':'||coalesce(last_synced_payload_hash,''),'|' order by id)) as mapping_signature
from public.google_calendar_event_mappings
union all
select 'customer',count(*),md5(string_agg(google_event_id||':'||coalesce(last_synced_payload_hash,''),'|' order by id))
from public.customer_calendar_event_mappings;

select channel,last_requested_at,dispatch_until from public.calendar_worker_dispatch;
select 'admin' as kind,last_scan_at,scan_cursor is not null as daily_scan_active,last_incremental_at,incremental_until
from public.google_calendar_integrations where environment='production' and status='connected'
union all
select 'customer',last_scan_at,scan_cursor is not null,last_incremental_at,incremental_until
from public.customer_calendar_integrations where environment='production' and status='connected';

select p.proname,has_function_privilege('anon',p.oid,'EXECUTE') as anon_execute,
 has_function_privilege('authenticated',p.oid,'EXECUTE') as authenticated_execute
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname like 'calendar_sync_%';
```

Rollback: roll application code back first; the added fields/private functions can remain without affecting old code. The corrected customer daily `verify_external` flag can remain. Restoring old code restores the old full-scan Sync Now behavior, so avoid that action until corrected code is deployed again. Do not reset integrations, remove mappings or rerun original migrations.

## Local verification

`npm run test:calendar-incremental` executes real SQL + the real TypeScript service/payload builders against synthetic in-memory PostgreSQL (PGlite). Fixtures include 221 recurring appointments across three customers, existing completed jobs/hashes/IDs, repeated/no-op checks with zero recorded HTTP wakes, missed source changes, missing mappings, eligible/noneligible failures, pending revisions, ownership/grants and separate 221-item daily/full verification. Extension HTTP is stubbed; no Google call or hosted mutation occurs.

Existing Calendar/OAuth/provider regressions check valid-event ID preservation, external patch/delete/recreation and safety fences. Browser regressions verify localized up-to-date notifications on both interfaces with mocked HTTP. Production Google transport, hosted pg_net delivery and production database concurrency must be observed after manual rollout, not inferred from local mocks.

Changed feature files: the incremental SQL above; shared incremental service; customer display helper/worker; both Calendar API modules; admin sync/verify and customer sync/verify routes; both integration components; EN/DE messages; incremental/API/browser tests and package test command. The previously pending customer mobile-navigation changes are preserved and are unrelated to this fix.

Completed checks: targeted 221-job SQL/TypeScript suite; existing admin/customer Calendar, OAuth, provider and database suites; EN/DE Chromium UI regressions at 320–1440px including both up-to-date notifications; translation validation; production logging checks; TypeScript; ESLint; `git diff --check`; standard production build with lint/type checks. Three existing `no-img-element` warnings remain. Build used an isolated copy and synthetic localhost Supabase settings, with messaging disabled. No hosted SQL, production event verification, real Google requests, deployment or commit was performed.
