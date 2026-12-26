# Transactional SMS templates and existing appointment management

## Management link repair and manual recovery

Apply `supabase/migrations/202612260003_sms_management_recovery.sql` after the preferences migration and before releasing the application. The migration adds two hash columns to the existing SMS queue, limits link creation and recovery to service callers, and suppresses pending per-occurrence confirmations. It does not enqueue historical deliveries.

The worker reuses the original booking URL when it can recover the encrypted credential. For active bookings with a valid primary hash, it can instead issue a random management link bound to the appointment, original hash and claimed delivery. The independently generated unsubscribe credential grants access only to SMS preferences. Replacing the appointment hash revokes its SMS management links. The alias also expires when the delivery record is removed by ordinary queue retention. Keep the existing server-side booking encryption key stable to preserve original URL reuse.

A temporary database lookup or binding failure uses the queue’s existing exponential backoff and attempt limit. Look for `SMS MANAGEMENT LINK` and `SMS MANAGEMENT PREPARATION RETRY` with appointment or job ID and reason. A missing primary hash requires investigation before recovery.

After release, review the full queue ID, appointment, consent and age. To authorize an ordinary send for **one** eligible skipped confirmation, run the following as a privileged database operator, replacing the placeholder with the verified queue UUID.

```sql
select public.sms_recover_confirmation('<verified-queue-uuid>'::uuid);
```

A true result makes the original job eligible for the existing worker. A false result leaves it untouched. Recovery requires an undispatched, unaccepted confirmation for the current revision of a future, confirmed, non-recurring appointment, with both booking and queue record less than 24 hours old. The normal consent, quota and dispatch checks apply again. Never reset queue state or replay a provider request manually.

## Appointment SMS preferences and rollout

Apply `supabase/migrations/202612260002_sms_preferences.sql` to the database before releasing the application. This incremental migration extends the existing preferences table to support customer and normalized phone records, preserves withdrawals, imports documented booking consent and suppresses pending deliveries for withdrawn recipients. It also adds a hashed preference credential to each appointment SMS delivery. Historical admin consent explicitly limited to one booking stays with that booking. Existing Twilio settings, credentials and the scheduler are sufficient.

Customers can consent during booking, or staff can record consent during appointment creation. Later appointments, including recurring appointments, inherit established preferences. Opening the localized SMS link displays the current preference. Changing the checkbox explicitly disables or enables appointment SMS. Withdrawal applies to the customer and destination number, including guest bookings. Already authorized provider submissions can still arrive.

Every new appointment message includes a preference link in addition to its booking action. The 22-character secret is carried in the URL fragment and submitted in a same-origin POST. The link works for up to 90 days while the recipient is retained by the existing delivery history. Use a recent message or the signed-in profile for subsequent changes. SMS pricing and monthly quota reservations use the segment count of the complete message.

For manual acceptance, use mock delivery with a consenting guest and a registered customer. Check confirmation, both reminders, rescheduling and cancellation in each language. Open a link while signed out, disable SMS, create another booking using the same number in a different format, and check the queue. Explicitly enable SMS and verify the next eligible booking. Use the existing email flow independently.

## Earlier management-link rollout

The examples below describe the previous message format.

## What is reused

`createBookingCredentials()` still generates one random 32-byte/base64url token
and its SHA-256 hash. `getBookingManagementUrl()` still constructs the localized
canonical `/en/booking/manage/{token}` or `/de/booking/manage/{token}` URL. Email
confirmation links, guest authorization, registered-customer authorization,
rescheduling/cancellation policy and calendar actions are unchanged. Update,
cancellation and reminder email CTAs that currently use the account page remain
unchanged; this work does not redesign email templates.

The management page already includes `SmsPreferenceControl`. Following its URL
only resolves/displays the booking; explicit authenticated/token-authorized POST
or server actions are required to opt out, reschedule or cancel. SMS opt-out does
not cancel the appointment. Cancelled/past appointments retain their existing
read-only restrictions. The token mechanism has no new TTL or authorization
bypass; its existing hash lookup, replacement/revocation and booking policy apply.

## Why one column and one key are required

Before this change only `manage_token_hash` survived appointment creation. A hash
cannot reconstruct the URL needed by a delayed worker. Generating another token
or replacing the stored hash would invalidate existing email links and is not
performed.

`encrypted_manage_token` retains the **original** token using AES-256-GCM, a random
96-bit nonce and the token hash as authenticated context. Authorization still
uses `manage_token_hash`. It is saved atomically with new admin, public, guest,
registered and recurring appointments. The service-only worker decrypts it,
validates token format, verifies the hash and uses the existing URL builder. The
worker rechecks queue eligibility/caps before sending. Ciphertext is removed from
appointment presentation queries. Neither token, ciphertext nor message body is
added to SMS history or diagnostics.

**Legacy limitation:** existing hashes cannot be reversed. Existing email links
are not rotated or invalidated and there is no historical backfill. If an active
appointment lacks retained credentials (including appointments created without
the key), confirmation/reminder/rescheduling SMS is recorded as SKIPPED with
`management_link_unavailable`, rather than sending a fabricated/unauthorized URL.
Cancellation SMS needs no management credential and still links to booking again.
This limitation also applies to already pending legacy reminders at rollout.
There is no automatic resend or token rotation. Normal appointment creation and
email continue if the key is absent/invalid; delivery diagnostics show the missing
link. Configure the key before enabling the new application in production.

## Templates

Dates/times use Europe/Zurich, English month names and German numeric dates.
The same reminder formatter handles both reminder slots without saying tomorrow.
The main link for active appointments also provides SMS opt-out; one-way messages
never request a STOP reply. Cancellation includes the existing localized SMS-help
URL separately from the booking-again URL.

### English confirmation

```text
1200 HAIRSTUDIO

Your appointment is confirmed.

07 Jan 2027 | 18:00

Manage appointment / SMS opt-out:
{existingManagementUrl}
```

### German confirmation

```text
1200 HAIRSTUDIO

Dein Termin ist bestätigt.

07.01.2027 | 18:00

Termin verwalten / SMS abbestellen:
{existingManagementUrl}
```

### English reminder (both reminder slots)

```text
1200 HAIRSTUDIO

A friendly reminder of your upcoming appointment.

07 Jan 2027 | 18:00

Manage appointment / SMS opt-out:
{existingManagementUrl}
```

### German reminder (both reminder slots)

```text
1200 HAIRSTUDIO

Wir erinnern dich an deinen bevorstehenden Termin.

07.01.2027 | 18:00

Termin verwalten / SMS abbestellen:
{existingManagementUrl}
```

### English rescheduling

```text
1200 HAIRSTUDIO

Your appointment has been rescheduled.

07 Jan 2027 | 18:00

Manage appointment / SMS opt-out:
{existingManagementUrl}
```

### German rescheduling

```text
1200 HAIRSTUDIO

Dein Termin wurde verschoben.

07.01.2027 | 18:00

Termin verwalten / SMS abbestellen:
{existingManagementUrl}
```

### English cancellation

```text
1200 HAIRSTUDIO

Your appointment on 07 Jan 2027 at 18:00 has been cancelled.

Book again:
https://1200hairstudio.ch/en/#booking

SMS opt-out: https://1200hairstudio.ch/en/sms
```

### German cancellation

```text
1200 HAIRSTUDIO

Dein Termin am 07.01.2027 um 18:00 Uhr wurde storniert.

Neuen Termin buchen:
https://1200hairstudio.ch/de/#booking

SMS abbestellen: https://1200hairstudio.ch/de/sms
```

## Complete segment estimates

Representative URL uses the production domain, localized `/booking/manage/`
path and 43-character base64url token. The safe preview token deliberately
contains a period, so it has the same length but fails existing token validation.
Line breaks, full HTTPS URLs, business name and opt-out wording are included.
`|` costs two GSM-7 units. German umlauts used here remain GSM-7. Other input
characters retain the existing UCS-2 calculation; there is no Unicode/transliteration
shortcut. Estimates are calculated again from the complete outgoing body before
budget reservation. Provider-reported actual segments remain authoritative.

| Language | Kind | Characters | GSM-7 units | Segments |
|---|---|---:|---:|---:|
| EN | Confirmation | 191 | 192 | 2 |
| EN | Reminder / second reminder | 210 | 211 | 2 |
| EN | Rescheduled | 199 | 200 | 2 |
| EN | Cancelled | 175 | 175 | 2 |
| DE | Confirmation | 188 | 189 | 2 |
| DE | Reminder / second reminder | 212 | 213 | 2 |
| DE | Rescheduled | 191 | 192 | 2 |
| DE | Cancelled | 183 | 183 | 2 |

The requested readable wording plus secure URL exceeds one segment. Compact
surrounding text already stays within two segments. No shortener, reduced token
entropy or new authorization mechanism is introduced.

## Manual rollout (no hosted changes performed)

1. Apply **only** `supabase/migrations/202612080005_sms_management_links.sql`
   after the existing SMS migrations. It adds one nullable column and does not
   update existing appointments, queue jobs, RLS, grants or tokens.
2. Generate a dedicated 32-byte base64 key securely (e.g. `openssl rand -base64 32`)
   and save it as server-only `BOOKING_MANAGEMENT_ENCRYPTION_KEY` in the appropriate
   application environment. Do not paste it into chat, source control, logs or a
   `NEXT_PUBLIC_` variable. Keep a protected backup and use the same stable key
   across deployments accessing those appointments. Do not substitute Calendar,
   Gmail or Auth keys. Changing this key without a deliberate re-encryption plan
   makes retained credentials unreadable; it does not revoke original email links.
3. Deploy the matching application revision. SQL must precede enabling retention.
   No scheduler, Twilio, sender, callback, finance or existing notification-setting
   change is required. Sender remains `1200HAIR`, no Messaging Service required.
4. Standalone Test SMS/preview uses invalid synthetic management URLs, with sender,
   selected language and complete segment estimate. It never generates real
   appointment access credentials. Authorized local live tests retain canonical
   production example URLs, not localhost links. A real appointment-management
   link is verified only using an authorized actual appointment after rollout;
   automated tests do not send messages or create hosted records.
5. Optional safe read-only rollout check (no secrets returned):

   ```sql
   select count(*) filter (where encrypted_manage_token is not null) as retained,
          count(*) filter (where encrypted_manage_token is null) as legacy_or_unretained
   from public.appointments where created_at > now()-interval '24 hours';
   select status, provider_error, count(*) from public.sms_queue
   where created_at > now()-interval '24 hours'
   group by status, provider_error;
   ```

Existing scheduler recovery, lease/idempotency guards, rate/segment/monthly limits,
consent and opt-out checks, signed callbacks and financial reconciliation remain.
Rollback the application revision if needed; leave the nullable column and key
intact. Do not delete/rotate credentials or replay accepted jobs.

## Privacy and verification boundaries

Management paths are excluded by the existing GA4 public-route allowlist. Next.js
local incoming-request logs now ignore bearer management paths. Both localized
and unlocalized management responses set `Referrer-Policy: no-referrer` and
`Cache-Control: private, no-store`. Hosting/access-log capture outside the app must
be controlled by the operator; do not export full bearer URLs to diagnostics.

Tests: `npm run test:sms-management` (same isolated PGlite dependency as existing
DB tests), `test:sms`, `test:sms-db`, `test:sms-appointments`, `test:sms-ui`, email
safety, i18n, logging, financial reports, TypeScript, ESLint and standard build.
Browser tests render real React previews/opt-out controls with mocked HTTP in
English/German on Chromium/WebKit. They are not real SMS, real Supabase access or
physical iPhone/PWA verification.

## Files in this change

- `.env.example`
- `docs/sms-appointment-management.md`
- `docs/twilio-sms-integration.md`
- `messages/de.json`
- `messages/en.json`
- `next.config.mjs`
- `package.json`
- `scripts/test-sms-api.cjs`
- `scripts/test-sms-browser.cjs`
- `scripts/test-sms-db.cjs`
- `scripts/test-sms-local-live.cjs`
- `scripts/test-sms-management-links.cjs`
- `scripts/test-sms-management-pipeline.cjs`
- `scripts/test-sms-production.cjs`
- `scripts/test-sms-worker.cjs`
- `scripts/test-sms.cjs`
- `src/app/actions/appointments.ts`
- `src/components/admin/SmsSettings.tsx`
- `src/lib/appointments/management-secret.ts`
- `src/lib/appointments/management.ts`
- `src/lib/appointments/mutations.ts`
- `src/lib/appointments/queries.ts`
- `src/lib/recurring-bookings/service.ts`
- `src/lib/sms/admin.ts`
- `src/lib/sms/core.ts`
- `src/lib/sms/links.ts`
- `src/lib/sms/worker.ts`
- `supabase/migrations/202612080005_sms_management_links.sql`
