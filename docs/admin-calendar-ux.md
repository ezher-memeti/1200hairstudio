# Studio Calendar integrations

The existing Settings → Calendar Integration page remains at `/en/admin/settings/integrations` and `/de/admin/settings/integrations`, under the same verified administrator authorization and independent administrator interface-language provider.

## Default view

**Studio Calendar** uses compact Google and Apple provider cards based on the customer Profile presentation. Google shows a friendly connection state, the existing dedicated calendar name and verified account email only when supplied by the current API. There are no extra email scopes or fabricated account labels. Disconnected users get the existing direct OAuth Connect link; an authorization problem gets Reconnect. Connected/paused calendars offer Manage and confirmed Disconnect.

**Automatic appointment synchronization** immediately submits only `{enabled: boolean}` to the existing PATCH settings route. It shows the requested switch position while saving, prevents duplicate writes and returns to the last server-confirmed state after a failure/refetch. It does not silently save the separate customer-name or event-language drafts. No settings are written when mounting, loading or merely expanding panels. Existing safe pause/resume epochs, mappings, event retention, queue scans and worker behavior remain unchanged.

Critical authorization, missing-calendar, uncertain creation, ownership or failed-job conditions remain visibly indicated outside Advanced. Recovery opens/focuses the existing recovery controls. Translated sanitized technical explanations remain available inside Advanced. A failed status read has an unavailable/retry state rather than claiming synchronization success.

Apple Calendar uses the same subscription card, native handoff, private HTTPS fallback, confirmation dialogs and localized notifications as the customer dashboard. **Connect Apple Calendar** opens a private webcal link. **Copy subscription link** retrieves the equivalent HTTPS URL without opening an application. Both actions reuse the current administrator’s link. Confirm setup after subscribing in Apple Calendar. Confirmation records the administrator’s acknowledgement and cannot verify installation.

**Regenerate link** invalidates the old URL and resets confirmation. Subscribe again and remove the old entry on the device. **Disconnect** revokes the URL immediately. Apple may keep previously downloaded events until the calendar is removed. Google synchronization and the customer settings section are independent. If the studio Google calendar already appears in Apple Calendar, showing both calendars can duplicate appointments.

## Advanced settings & diagnostics

Collapsed by default. Preserves:

- Detailed status, last successful synchronization, last synchronization attempt, pending/failed counts.
- Manual refresh, synchronize now and bulk/per-appointment retry.
- Customer-name privacy preference and event language with explicit Save.
- Existing verified calendar-ID recovery and confirmed replacement controls, with the same backend drain/provisioning/ownership safeguards.
- Existing bounded latest-20 synchronization activity/reference/error rows; no unbounded history query or polling.
- Same-browser/PWA OAuth guidance and environment/configuration guidance.

The compact per-appointment control remains available and links to the existing Settings route.

## Customer Calendars

A separate section retains the existing protected customer settings API and current server values. It exposes the customer integration, Google availability and Apple availability toggles, the reminder selector and explicit Save. Options are 0/2880/1440/720/120/60 minutes, labeled Disabled/48/24/12/2/1 hours before. This only reorders/relables options; values and reminder behavior are unchanged. Email reminder settings remain independent.

**Integration statistics** starts collapsed and retains Google connection count, active private Apple subscription count (not verified device installations), pending/failed jobs and the existing failed-job retry. A concise warning is visible if customer jobs need attention. Loading never writes defaults over production settings, and a failed refresh is not reported as a successful save.

## Google connection workflow

Google Connect → existing administrator OAuth endpoint → existing PKCE/state/session/account validation → existing safe `setupCalendar()` → return to Settings.

The callback already automatically creates or validates/reuses the dedicated calendar. No new provision action, auto-enable effect, additional OAuth scope, replacement calendar creation or authorization flow was added. The existing callback leaves synchronization disabled until the owner explicitly enables the switch. Existing connections are not disconnected or reauthorized by loading the page. Uncertain creation is never retried blindly: manual verified recovery or explicit replacement confirmation remains necessary.

## Direct Apple feed

The admin API at `/api/admin/integrations/apple-calendar/[action]` accepts GET for status and same-origin JSON POST with `x-calendar-admin: 1` for apple, confirm-apple, rotate and revoke. The server obtains the administrator ID from the session. Each administrator has one link per environment. Confirmation, rotation and revocation require the current subscription ID so a stale tab cannot change a newer link. Status never returns the bearer URL.

An independent table is needed because customer subscriptions require a customer record and a bound customer profile. The migration restricts access to service-role functions and removes links on demotion or profile deletion. The admin link uses the existing 32-byte random token generator, SHA-256 lookup and versioned AES-GCM encryption, with admin-specific authenticated context. Feed reads check the hash, environment, current role and account status. Customer and admin tokens are looked up in different tables.

Apple reads `/api/calendar/admin-feed/[token]` without a browser session. Each request returns a private, uncached snapshot of all confirmed, completed and no-show studio appointments, including guest bookings and history. The studio has one dashboard-wide admin role. The event uses the service name in the language selected at link creation, booking reference when available, status and UTC times. Names, notes, contact data, payment details and management tokens are omitted. New bookings appear on refresh, rescheduling keeps the same UID, and cancelled or deleted appointments disappear from the snapshot. Apple determines refresh timing. No worker, scheduler, Google account, Apple credentials or customer feature flag is required.

## Manual rollout

1. Apply [202612260001_admin_apple_calendar.sql](../supabase/migrations/202612260001_admin_apple_calendar.sql) once through the normal Supabase migration process before releasing the app. It adds one table, service functions and a profile role-change trigger. Leave all Google and customer migrations, schedules, settings and credentials in place.
2. Verify the server-only `CUSTOMER_CALENDAR_TOKEN_ENCRYPTION_KEY` is present. Keep the existing value. For a first installation without a key, generate 32 random bytes encoded as base64, for example with `openssl rand -base64 32`. Preserve `CUSTOMER_CALENDAR_KEY_VERSION` and any previous keys needed to reopen existing links. Keep this key separate from Google and VAPID keys. Existing Supabase server credentials are required.
3. Suppress or redact both private feed paths in hosting, proxy, tracing and analytics logs. Keep both endpoints out of caches. The app suppresses local Next request logging for these paths. Anyone holding an active link can read its appointments.
4. Release the reviewed application manually. Production links use https://1200hairstudio.ch. No OAuth reauthorization or background job changes are needed. For local or preview testing set `ADMIN_CALENDAR_TEST_NAMESPACE` and `ADMIN_CALENDAR_TEST_APPOINTMENT_IDS` to synthetic IDs only. An empty allowlist returns no events. Use a loopback origin locally or the exact HTTPS Vercel deployment origin in preview.
5. In Settings → Calendar Integration, test with a dedicated administrator and synthetic bookings. On an Apple device, subscribe, confirm, then refresh after creating, moving and cancelling a booking. Check that the previous URL returns 404 after replacement and after disconnect. Check that the existing Google connection and customer calendar still work.

## Local verification

Run `node scripts/test-admin-apple-calendar.cjs` with `@electric-sql/pglite` available through `NODE_PATH` or `PGLITE_MODULE`. This runs the SQL and handlers against disposable PostgreSQL with synthetic sessions. Run the Google and customer calendar browser scripts with Playwright, esbuild and production CSS available. Use `WEBKIT=1` for mobile WebKit. The browser tests mock HTTP and native calendar handoff. The routing suite needs `CALENDAR_BUILD_DIR` pointing to an isolated production build made with synthetic Supabase URL and publishable key and no environment files.
