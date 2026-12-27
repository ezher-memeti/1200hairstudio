# Recurring appointment rollout

Apply `supabase/migrations/202612260004_series_notifications.sql` after the SMS management recovery migration. Release the application together with the database change during a quiet booking window. Old application instances still create occurrences individually. There are no new provider credentials, workers, scheduled jobs, or historical sends.

The existing `appointments.recurring_booking_id` foreign key identifies the series. Its occurrence-date index prevents duplicate dates. Existing rows require no backfill. Series operations now commit their appointment changes, reminder scheduling and summary events in one database transaction. A create request carries a stable UUID through retries. Each changed series revision has one event key. The existing push settings determine which devices receive it, and each admin has one inbox entry. A recipient must have established SMS consent. The worker rechecks their preference, current number, series revision and normal dispatch limits. A series time change preserves occurrence IDs and financial records and rolls back if any remaining slot is unavailable.

## Historical queue review

Inspect the pending jobs first. The following query matches ordinary occurrence **creation** push events recorded in the appointment creation transaction. A later individual restoration can also produce a confirmation event, so keep the timestamp and event-key conditions.

```sql
select a.recurring_booking_id, d.id as delivery_id, d.status, d.attempts
from public.admin_push_deliveries d
join public.admin_push_events e on e.id = d.event_id
join public.appointments a on a.id = e.entity_id
where a.recurring_booking_id is not null and e.kind = 'appointment_confirmed'
  and e.event_key = 'appointment_confirmed:' || a.id
  and e.created_at = a.created_at and d.status = 'PENDING'
  and d.attempts = 0 and d.accepted_at is null and d.claim_token is null;
```

For manually reviewed delivery IDs, mark only still-pending, never-attempted rows as skipped in a transaction. Recheck the same joins and predicates at update time. Leave processing, retried, unknown and accepted deliveries for ordinary reconciliation. Historical inbox entries and appointment records can be retained.

For SMS, review `sms_queue` joined to appointments by `appointment_id`, filtering to linked series, real confirmation messages, `status='PENDING'`, zero attempts and null provider SID, claim and dispatch timestamp. Cancel only individually approved IDs still satisfying those conditions. Series summaries have a separate series ID on the queue and no occurrence appointment ID. Preserve reminder jobs. Do not backfill or replay summaries for historical bookings.

## Payment reporting

Outstanding service principal is the positive remainder on a completed appointment after discounts, completed payments, and refunds, excluding tips. Confirmed reservations keep their quoted price for forecasting. The current schema has no independently assessed cancellation or no-show fee. A cancellation or no-show alone therefore creates no receivable. Historical saved report snapshots retain their original values.

## Verification and files

Local verification passed TypeScript, ESLint (existing hook and image warnings), production build with `NODE_OPTIONS=--max-old-space-size=6144`, SMS unit/worker/API/database/appointment suites, admin inbox/push unit and database suites, localization and financial report regression suites. The expanded `scripts/test-sms-management-pipeline.cjs` executes the new SQL in isolated PostgreSQL with a mocked provider. It covers 100 occurrences, one consolidated confirmation and inbox/push event, 200 reminders, existing series, request replay, individual edits, series changes, rollback on conflict, consent withdrawal and outstanding balances. Browser/device delivery was not exercised for this change.

A read-only audit found 318 linked appointments in six series and 318 retained occurrence creation events, with no pending occurrence confirmation SMS or pending/retry push deliveries. No hosted records were changed.

Modified application areas include `src/lib/recurring-bookings/{service,types,notification}.ts`, recurring server actions and manager, `src/lib/sms/worker.ts`, push worker and destination, inbox server/types and NotificationCenter, finance queries/comparison/reports/outstanding helper, dashboard/payment/customer views, customer pagination/types, English/German messages, and the SMS pipeline, push and localization regression scripts. This document and migration complete the rollout artifacts.
