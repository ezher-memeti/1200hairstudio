# Administrator Calendar UX simplification

The existing Settings → Calendar Integration page remains at `/en/admin/settings/integrations` and `/de/admin/settings/integrations`, under the same verified administrator authorization and independent administrator interface-language provider.

## Default view

**Studio Calendar** uses compact Google and Apple provider cards based on the customer Profile presentation. Google shows a friendly connection state, the existing dedicated calendar name and verified account email only when supplied by the current API. There are no extra email scopes or fabricated account labels. Disconnected users get the existing direct OAuth Connect link; an authorization problem gets Reconnect. Connected/paused calendars offer Manage and confirmed Disconnect.

**Automatic appointment synchronization** immediately submits only `{enabled: boolean}` to the existing PATCH settings route. It shows the requested switch position while saving, prevents duplicate writes and returns to the last server-confirmed state after a failure/refetch. It does not silently save the separate customer-name or event-language drafts. No settings are written when mounting, loading or merely expanding panels. Existing safe pause/resume epochs, mappings, event retention, queue scans and worker behavior remain unchanged.

Critical authorization, missing-calendar, uncertain creation, ownership or failed-job conditions remain visibly indicated outside Advanced. Recovery opens/focuses the existing recovery controls. Translated sanitized technical explanations remain available inside Advanced. A failed status read has an unavailable/retry state rather than claiming synchronization success.

Apple uses the studio calendar through the connected Google account. **Set up Apple Calendar** expands the existing numbered iPhone/iPad/Mac guide, keyboard-accessible device selector, Google sync-select link, official Apple documentation, troubleshooting and one-way synchronization warning. It starts collapsed, respects reduced motion and never claims device installation/verification. It does not create a customer subscription or request Apple credentials.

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

## Connection/provisioning workflow

Connect → existing administrator OAuth endpoint → existing PKCE/state/session/account validation → existing safe `setupCalendar()` → return to Settings.

The callback already automatically creates or validates/reuses the dedicated calendar. No new provision action, auto-enable effect, additional OAuth scope, replacement calendar creation or authorization flow was added. The existing callback leaves synchronization disabled until the owner explicitly enables the switch. Existing connections are not disconnected or reauthorized by loading the page. Uncertain creation is never retried blindly: manual verified recovery or explicit replacement confirmation remains necessary.

## Small compatible backend addition

The existing status response now includes the already-stored `last_sync_attempt_at` timestamp, and its optional TypeScript field. The schema already has this column and the worker already writes it. This is read-only presentation metadata behind the existing administrator guard. No new queries, tables, SQL migrations, RLS/grant changes, environment variables, Vault entries, schedulers or credentials are introduced. OAuth/provider/worker/database functions remain unchanged.

## Files

- `src/components/admin/integrations/CalendarIntegration.tsx`: provider layout, direct sync toggle, visible attention/recovery, collapsed maintenance and existing compact control.
- `src/components/admin/integrations/AppleCalendarGuide.tsx`: optional provider-card presentation; existing content/interactions retained.
- `src/components/admin/integrations/CustomerCalendarSettings.tsx`: separate customer section, current-value loading, reminder order and collapsed statistics.
- `src/lib/google-calendar/api.ts`, `types.ts`: existing last-attempt timestamp in status response/type.
- `messages/en.json`, `messages/de.json`: `adminCalendarUx` presentation strings; existing event/customer translations preserved.
- `scripts/test-google-calendar.cjs`: protected read-only last-attempt metadata regression.
- `scripts/test-google-calendar-browser.cjs`: real page components/navigation + mock APIs, new view/control/state regressions.
- `scripts/test-customer-calendar-browser.cjs`: adjusted administrator section labels; existing customer controls still tested.
- This document.

## Verification/deployment

Use the existing Google Calendar unit/OAuth, relocation, disposable SQL and customer Calendar suites. Browser tests use real components/production CSS with mocked HTTP, so no Google requests, external event writes, settings changes or actual customer records are involved. They exercise EN/DE, loading/no initial writes, connect/reconnect links, pause/resume partial payloads, failed-write rollback, confirmed disconnect, uncertain recovery/replacement, Apple keyboard/tabs/reduced motion, advanced tools/activity/retry, current customer settings and supported reminder values. Responsive sizes are 320/375/390/430/768/1024/1280/1440. `WEBKIT=1` and `MOBILE=1` select mobile browser emulation; real physical Safari, Android native calendar behavior and installed-PWA OAuth handoff still require manual acceptance checks.

No hosted SQL, deployment, commit, production configuration, live OAuth authorization or real calendar writes are performed. Deploy the reviewed application normally when approved; no database/infrastructure rollout or Google reauthorization is required. Existing admin/customer schedulers and Gmail are not altered.

## Completed local checks

- TypeScript (`npx tsc --noEmit`) and ESLint passed; only three existing unrelated image-element warnings remain.
- Standard `npm run build` passed with lint enabled in an isolated copy using synthetic Supabase configuration and disabled integration flags. The user's development server/configuration was not overwritten.
- Administrator Calendar unit/OAuth, route relocation and protected status metadata tests passed. Disposable PostgreSQL suites passed administrator and customer queue/ownership/lease/provisioning/RLS-grant cases; no hosted SQL was executed.
- Customer Calendar unit/export authorization tests, Profile controls and Overview/Add to Calendar browser regressions passed. Existing email safety and production logging tests passed.
- Production-CSS browser tests passed desktop Chromium, touch/mobile Chromium and mobile WebKit in EN/DE at 320/375/390/430/768/1024/1280/1440. Cases include disconnected/connected/paused/connecting/reconnect/uncertain/missing/error/failed/unconfigured/unavailable states, failed-toggle rollback without losing the visible error, zero initial writes, separate settings payloads, confirmation dialogs, Apple keyboard/device/reduced-motion behavior, advanced tools, customer current-value retention and dropdown sizes/order. APIs/providers are mocked; native device/calendar installation and installed-PWA OAuth handoff are not claimed as verified.
- Translation validation and `git diff --check` passed.

No production appointments, external calendars/events, credentials or settings were changed. No deployment, commit or push was performed. Manual deployment of the reviewed application is sufficient; no SQL, new secrets, environment changes or Google reauthorization is required.
