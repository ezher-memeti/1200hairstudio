# Customer Calendar UX and individual appointment export

This extends the deployed customer integration. It does not create another OAuth client, subscription system, scheduler, notification channel or environment variable.

## Behavior

Overview contains a compact **Your Calendar / Dein Kalender** card. It uses the same authenticated status API as Profile, shows Google/Apple readiness, owner-configured calendar reminder timing and friendly attention states, and opens/focuses the existing Profile Calendar section. Profile remains the only provider configuration interface. Loading/errors have accessible messages and retry controls; no internal queue data or provider errors are exposed.

One **Add to Calendar / Zum Kalender hinzufügen** action replaces the old Google-only dashboard link. It appears below booking confirmation details, on the upcoming appointment card, in appointment details and on the guest management/rescheduling summary. It downloads a standard `.ics` file on a deliberate click; there is no provider menu or automatic save claim. The receiving app may download, import or ask for confirmation.

The action first asks the server for authorized appointment eligibility and current automatic-calendar usability. No manual button appears while the result is unknown. It is hidden for non-confirmed, started/expired, cancelled, completed or no-show appointments. Google automatic status requires the enabled server feature/global/provider configuration, dedicated client configuration, stored credential existence, ready secondary calendar, connected status, synchronization enabled and no recorded error. No extra Google API health request is made: previously unseen external revocation becomes visible when the existing worker records it. Wording says **will be added**, not that an event already exists.

An Apple token alone never hides the manual action. The owner must explicitly click **I have confirmed the subscription in my calendar app** after device setup. The private server-side subscription timestamp records that acknowledgment, not verified device installation. The status API returns only a boolean, never a token, subscription ID or private URL to Overview/export controls. Automatic Apple usability additionally requires feature/global/provider availability and an active owner-bound subscription. Rotation creates an unconfirmed subscription; revocation restores the manual action. Global disable, pauses, reconnect-required/error states and unavailable automatic configuration also restore manual exports. Overview, Profile and mounted appointment controls refresh after successful setup/revoke/rotate/connection controls; there is no polling or localStorage authority.

A manual import is **one-time**. Rescheduling/cancellation does not automatically update it. The UI explains this and that calendar alerts depend on the app/device settings. Clicking export after rescheduling always rereads the current source; the file contains the updated time.

## Authorization and privacy

`POST /api/calendar/appointment` accepts a strict JSON body:

- `action`: `status` or `export`;
- `locale`: `en` or `de` (presentation fallback only);
- exactly one of `appointmentId` or `managementToken`.

It reuses existing same-origin/custom-header checks (`x-customer-calendar: 1`) and 2 KB body limits. No customer ID is accepted. Registered-ID access requires verified Supabase Auth, role customer, an unambiguous registered `customers.profile_id` relationship, `cc_owner` and appointment `customer_id` equality. A UUID/reference alone never authorizes a guest export. Guest management tokens are validated by the existing hashed-token resolver; tokens are carried in POST JSON, never new query strings or filenames. If a token points to a registered customer's appointment, the corresponding verified customer must also be signed in. Ownership changes cannot use a former guest token to bypass the new registered owner's boundary.

Export repeats eligibility and automatic-state checks at click time. If an automatic integration became usable, it declines the duplicate manual export and the control refreshes. Source appointments, payments, queues and notification records are never changed by a status/export request. No emails, WhatsApp messages or push sends occur.

ICS responses are `text/calendar; charset=utf-8`, attachment filename `1200-hairstudio-appointment.ics`, private/no-store, no-referrer, noindex, nosniff and restrictive CSP. Errors contain only sanitized codes. Description includes the localized public service name and booking reference, never customer contact details, notes, prices/payments, administrative links or management/subscription tokens.

## RFC 5545 details

`individualAppointmentCalendar` reuses the existing TEXT escaping, UTF-8 75-octet folding, CRLF and UTC serialization utilities. It emits exactly one VEVENT with the same stable `<appointment UUID>@customer-calendar.1200hairstudio.ch` UID convention as subscriptions. It includes DTSTAMP, LAST-MODIFIED, DTSTART/DTEND, private visibility, confirmed status, brand/service summary and centrally configured business location. Booking locale is used for guests; a registered customer's saved preferred locale takes precedence, with the interface locale only as fallback.

SEQUENCE uses whole seconds since 2020 from the source's updated_at while within the RFC integer range; it is omitted outside that range rather than overflowing. Changes within one second can share a sequence, and client import/update behavior is not guaranteed. Subscription-wide sequence behavior remains unchanged.

Calendar reminders read `customer_calendar_settings.reminder_minutes` in the current production/test namespace, independently of email notification settings and automatic-provider enablement. 1440 emits `TRIGGER:-PT24H`; zero omits VALARM. Missing settings yield no alarm, not an invented reminder. Invalid/missing automatic OAuth configuration does not disable an otherwise authorized manual export. Preview/development do not fall back to production settings namespaces. There are no new reminder records.

## One additive manual SQL step

Apply **only `supabase/customer-calendar-ux.sql`**, before deploying the updated code, against the existing seven-table installation. Do not execute the reference table DDL or reinstall the original customer/admin functions/schedulers.

It adds one nullable `customer_calendar_subscriptions.setup_confirmed_at timestamptz` column. Existing columns record token availability/access/revocation, none can accurately record the owner's acknowledgment. Reusing `active` or `last_accessed_at` would falsely treat URL creation/prefetch as installed setup. No new table/function/RLS policy, grants, scheduler, Vault secret, Google client or environment variable is needed. Table-level server-only permissions remain intact. The acknowledgment is setup metadata and does not change subscription event content or enqueue synchronization. Existing subscriptions deliberately start unconfirmed; do not backfill confirmation from access timestamps. New/rotated rows default to NULL; existing encrypted tokens and subscriptions remain valid and unchanged.

The database still cannot verify Apple device settings. A confirmed timestamp is only a customer assertion, clearly described in the UI.

Read-only operator verification (no tokens/customer identities):

```sql
SELECT column_name,data_type,is_nullable FROM information_schema.columns
WHERE table_schema='public' AND table_name='customer_calendar_subscriptions'
AND column_name='setup_confirmed_at';
SELECT count(*) FILTER (WHERE active) AS active_subscriptions,
 count(*) FILTER (WHERE active AND setup_confirmed_at IS NOT NULL) AS owner_confirmed_setups
FROM public.customer_calendar_subscriptions;
```

No hosted SQL was executed by this change. The updated status API requires the new column; deploy SQL first to avoid unavailable connection-state responses.

## Changed files

New:

- `src/lib/customer-calendar/status.ts`: shared server-authoritative readiness and environment-safe read context.
- `src/lib/customer-calendar/appointment-export.ts` and `src/app/api/calendar/appointment/route.ts`: authorized status/export endpoint.
- `src/app/api/customer/integrations/calendar/confirm-apple/route.ts`: owner-only explicit setup acknowledgment using the existing Calendar API handler.
- `src/components/account/AppointmentCalendarAction.tsx`: universal action, loading/download/error states and management-link capability extraction.
- `src/components/account/CustomerCalendarOverview.tsx`: compact status card.
- `supabase/customer-calendar-ux.sql`: additive timestamp only.
- `scripts/test-customer-calendar-ux.cjs`, `scripts/test-customer-calendar-ux-browser.cjs` and this document.

Modified:

- `src/lib/customer-calendar/api.ts`, `client.ts`, `ical.ts`.
- `src/components/account/CustomerAccountView.tsx`, `CustomerCalendarSection.tsx`.
- `src/components/home/BookingSectionClient.tsx`, `src/app/actions/homepage-user-state.ts` (registered persisted-confirmation appointment ID only).
- `src/components/booking/BookingManagementView.tsx` (also covers the updated rescheduling summary).
- `messages/en.json`, `messages/de.json`, `package.json`.
- `scripts/test-customer-calendar-db.mjs`, `scripts/test-customer-calendar-browser.cjs`, `scripts/test-customer-calendar-routing.cjs`, `docs/customer-calendar-integration.md`.

Removed: unused `src/components/account/CustomerCalendarBookingHint.tsx`; the universal authorized action now handles both manual and automatic confirmation states. The provider/OAuth/worker/scheduler, Gmail, booking mutations, finance, reminder settings and PWA implementation are unchanged.

## Verification and device limits

Run `npm run test:customer-calendar` (now includes UX tests), the existing PGlite suite, and `npm run test:customer-calendar-ux-ui`. The optional independent RFC parser and temporary browser/database packages follow the existing setup in customer-calendar-integration.md. For UI tests set `CALENDAR_BUILD_DIR` to an isolated production build, and `NODE_PATH` or the existing ESBUILD/PLAYWRIGHT module variables. `WEBKIT=1` selects mobile WebKit emulation; `MOBILE=1` selects touch/mobile Chromium emulation.

Synthetic tests cover registered/guest authorization, ID/reference/CSRF rejection, one-event parsing, reminders/zero alarms, privacy/injection, rescheduling, all ineligible statuses, server-derived automatic readiness, unused/confirmed/revoked Apple links and disabled/reconnect states. Disposable PostgreSQL verifies nullable defaults, confirmation reuse and reset after token rotation without hosted writes. Real components use production CSS and mocked API responses in EN/DE at 320/375/390/430/768/1024/1440, including loading without manual-button flash, file download and cross-component state refresh.

Browser engine/emulation tests do not prove native iPhone/iPad/macOS Calendar or Android application installation/import behavior. The actual receiving calendar, file handling, notification permissions, alarm delivery and installed PWA should be manually checked on physical devices after the reviewed deployment, using only authorized synthetic appointments. No real messages, calendar writes, production data or settings are changed automatically. No deployment/commit/push was performed.

Rollback: deploy the previous reviewed application revision if needed; the nullable column can safely remain. Do not drop tables, alter encrypted tokens, revert unrelated production data or reset subscriptions. No destructive rollback SQL is necessary.

### Verification record

- TypeScript and ESLint pass; three existing image-element warnings remain in unrelated admin content components.
- Customer Calendar unit/OAuth/worker and new UX authorization/export tests pass with mocked providers and synthetic fixtures, including an independent `ical.js` parse.
- Actual incremental SQL passes in disposable PGlite together with the existing customer schema/functions. Setup starts NULL, acknowledgment survives retrieval, rotation resets it, and existing grants remain private. This is not proof of hosted RLS or distributed PostgreSQL contention.
- Existing administrator Calendar/OAuth, auth forms, i18n/translation, Analytics, Gmail OAuth mock, email safety/reminder duplicate prevention and production logging regressions pass. No real notifications are sent.
- Chromium desktop, touch/mobile Chromium and mobile WebKit component tests pass across both languages and 320/375/390/430/768/1024/1440 widths. The actual dashboard Overview-to-Profile navigation/focus is exercised with unrelated business widgets stubbed, alongside real Calendar components. Mock HTTP isolates all data. Native installation, physical Apple/Android apps and installed-PWA handling are not claimed as verified.
- Standard `npm run build` passed with lint enabled in an isolated copy with synthetic environment configuration, preserving the user's development server. Actual local production Next route checks passed in live, coming_soon and under_construction modes, including unauthorized rejection on the new export and Apple confirmation endpoints.
- `git diff --check` passes. No hosted SQL, credentials/settings changes, production records, deploy, commit or push were performed.
