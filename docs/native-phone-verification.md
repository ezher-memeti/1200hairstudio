# Native Supabase phone verification

For new-registration mandatory email + phone onboarding, see [unified-signup.md](unified-signup.md). Existing customers retain optional profile verification. The applied `001` and corrective `002` remain unchanged; onboarding adds a separate `202612130001` migration.

## Application behavior

Email-confirmed, authenticated registered customers request a phone change through `auth.updateUser({ phone })` and verify the six-digit code with `auth.verifyOtp({ phone, token, type: 'phone_change' })`. Supabase Auth generates, sends, expires and verifies the OTP using its **built-in Twilio Programmable SMS provider**. No custom OTP generation, storage, delivery hook, Edge Function, CAPTCHA or Twilio Verify is involved.

The existing EN/DE six-slot UI appears after email confirmation/sign-in in the customer account and supports verification/replacement from the profile. It retains paste, leading zeros, autofill, focus, validation, loading and 60-second resend feedback. Ordinary login, subsequent bookings, guest bookings and administrator-created appointments have no new OTP gates. Account verification is a prompt, not a new login method.

Only server-validated `auth.users.phone` and `phone_confirmed_at` establish verification. Pending `new_phone` does not overwrite the previous verified number. The application checks that verification returns the currently authenticated user before persisting session cookies. A database guard prevents registered customer phone/identity changes through legacy profile RPCs, metadata or direct customer updates; an Auth trigger synchronizes verified numbers. Guest contact numbers are independent. Admins see native verification status; registered identity changes remain customer-controlled.

## Hosted compatibility: what was verified

A read-only check of the configured project's public Auth endpoints on 12 December 2026 returned:

- `/auth/v1/health`: HTTP 200, **v2.199.0**.
- `/auth/v1/settings`: HTTP 200, **`external.phone: true`**, `external.email: true`.

**Phone sign-in is currently enabled on the hosted project. This task did not change it.** Set `external_phone_enabled=false` manually before activation. Hiding phone login UI is insufficient: the public Auth API must reject phone password/OTP login and phone signup.

The matching [v2.199.0 user-update source](https://github.com/supabase/auth/blob/v2.199.0/internal/api/user.go) sends authenticated phone-change confirmations independently of `External.Phone.Enabled`. The [SMS provider implementation](https://github.com/supabase/auth/blob/v2.199.0/internal/api/sms_provider/sms_provider.go) selects Twilio independently. The [password login](https://github.com/supabase/auth/blob/v2.199.0/internal/api/token.go) and [phone OTP login](https://github.com/supabase/auth/blob/v2.199.0/internal/api/otp.go) handlers explicitly reject when that flag is false. This supports configuring native phone changes while keeping phone sign-in disabled in this version.

No authenticated Management API access was available, so private provider credentials, native limits and hook settings were not inspected. No hosted configuration was saved and no real phone-change request was made. Source compatibility plus public health/settings is not a completed hosted delivery test. If the Dashboard will not retain Twilio credentials with phone sign-in off, use its approved Management API configuration or resolve it with Supabase; **do not enable phone sign-in as a workaround**. Keep the application feature disabled until an authorized manual smoke test confirms the configuration.

## Exact Supabase configuration — manual

Use Authentication → Sign In / Providers and Rate Limits, or approved [Management API Auth configuration](https://supabase.com/docs/reference/api/v1-update-auth-service-config). Set only the fields below, preserving email/password, email confirmation, SMTP, recovery OTP, URLs, OAuth and unrelated hooks/settings.

| Auth setting | Required value |
| --- | --- |
| `external_phone_enabled` | `false` — phone signup/login disabled |
| `sms_provider` | `"twilio"` — **not** `twilio_verify` |
| `sms_autoconfirm` | `false` — confirmation required |
| `sms_otp_length` | `6` |
| `sms_otp_exp` | `300` seconds |
| `sms_max_frequency` | `60` seconds (Management API integer) |
| `sms_twilio_account_sid` | Existing Twilio AC account SID |
| `sms_twilio_auth_token` | Existing account Auth Token, entered privately in Supabase |
| `sms_twilio_message_service_sid` | Dedicated Programmable Messaging Service **MG** SID |
| `sms_template` | `1200 HAIRSTUDIO: {{ .Code }}. Code expires in 5 minutes. Code gilt 5 Minuten.` |
| `hook_send_sms_enabled` | `false` — remove the former Send SMS hook configuration if present |

Set the template in Supabase's **SMS** template field, not an email template. Do not configure production test OTP mappings, auto-confirm phone numbers, Twilio Verify or WhatsApp. If the removed hook was ever installed, disable/remove only that Send SMS hook, its URL and signing secret; preserve unrelated hooks. Do not rotate the shared Twilio Auth Token merely to remove a hook secret.

Review [native Auth rate limits](https://supabase.com/docs/guides/auth/rate-limits). Keep the native project SMS limit restrictive (start at `rate_limit_sms_sent=30` per hour, lower if appropriate). Preserve native verification and signup/token/IP limits and review their impact on existing email recovery before changing them. The UI cooldown is supplementary; `sms_max_frequency=60` enforces the resend interval in native Auth. A server-hosted Auth call may share an egress IP with other visitors; app-side hashed client-IP budgets are additional controls, not a replacement for native limits.

The repository's `supabase/config.toml` is **local development configuration only**. It keeps SMS signup off, confirmations on, a bilingual native template and `max_frequency="60s"`. Its Twilio sender remains disabled/blank by default. Hosted length/expiry and provider credentials must be configured separately. Do not copy Twilio credentials into tracked TOML or expose them through `NEXT_PUBLIC_` variables. No new application environment variables are required.

## Twilio configuration — manual

1. Reuse the existing Twilio account. Create/reuse a **dedicated Programmable Messaging Service** for authentication SMS (MG SID), not a Verify service.
2. Add only the approved **1200HAIR Alphanumeric Sender ID** to that service's sender pool. Confirm destination/carrier support and any registration requirements for Switzerland and authorized Macedonian tests. Do not purchase a phone number.
3. Enter the AC SID, existing Auth Token and dedicated MG SID in the native Supabase fields above. No application Twilio credential change is necessary.
4. Review Twilio SMS Geo Permissions, available anti-fraud/SMS pumping controls and spending alerts. Prefer Switzerland-only sending where compatible with existing appointment delivery. Country permissions are account-level, **not** a per-recipient or per-Messaging-Service allowlist; do not block legitimate existing appointment destinations. Enabling Macedonia permits that destination country at the provider level, not just your test number.
5. Preserve `TWILIO_SENDER_ID=1200HAIR`, existing appointment Messaging Service settings, callback validation, queue, scheduler and financial configuration. Do not attach Auth SMS status callbacks to the appointment status endpoint: Auth messages have no appointment queue record.

See [Twilio geographic permissions](https://www.twilio.com/docs/messaging/guides/sms-geo-permissions) and [Alphanumeric Sender IDs in Messaging Services](https://www.twilio.com/docs/messaging/services/alphanumeric-sender-ids-in-messaging-services).

## Security boundary and costs

The application still restricts its endpoint to email-confirmed customer sessions, same-origin JSON requests, valid international numbers, CH destinations and exact operator-authorized MK test numbers. Its service-only `phone_verification_budget` reuses the existing rate-limit infrastructure: sends 3/account, 3/number, 10/trusted IP and 30/global per 15 minutes; verification attempts 5/account, 5/number, 30/IP and 100/global per 15 minutes. No OTP is persisted by this application. The private settings row is only an application rollout/allowlist control.

**Direct public Supabase Auth calls bypass those application gates, account/phone/IP budgets, the private rollout flag, role checks and destination allowlist.** Any valid authenticated user allowed by native Auth can attempt a phone change through `/auth/v1/user`; native throttles, expiry, verification and Twilio provider restrictions still apply. No app CAPTCHA remains. Public `/auth/v1/verify` is similarly governed by native Auth controls. There is no claim of a verification-specific exact-recipient allowlist, customer-role restriction or cross-account per-number budget enforced at the native provider boundary. Twilio Geo Permissions can block countries but cannot enforce the application's exact MK test list. Do not enable MK provider permissions unless that broader risk is acceptable. A strict non-bypassable allowlist cannot be achieved by this simple native-provider configuration alone.

Native OTP validation and database ownership protections remain mandatory. No ordinary authenticated session or client flag marks a phone verified. Native phone login must stay disabled even after verification. This deliberately simpler architecture relies on native/project/provider controls for SMS cost protection. Disabling the application settings row alone does **not** disable direct native SMS; remove native SMS credentials/capability if delivery must be stopped globally, without modifying appointment credentials.

Supabase accepting the request is not proof of handset delivery. No automatic application retry/resend is added. A provider/network failure may have an ambiguous billable outcome; users explicitly retry after cooldown. Do not log OTPs, full phone numbers, Auth payloads or raw provider errors. Native provider logs/console access must be restricted.

## SQL history and corrective upgrade

**The original `202612120001_native_phone_verification.sql` has already been applied on the hosted project. Do not rerun it.** The earlier assumption that it was unapplied was incorrect. Its repository contents have been restored from the recorded pre-simplification filesystem read, including its original hook request table, claim function and MG setting. SHA-256 of that recovered file: `dc43876d341702d50bb5390aa7ded9928ca8f0766d914f5f1d7c643270bedc78`. This is recovery of the local historical file, not a newly retrieved hosted schema checksum.

For the existing production database, manually apply **only**:

`supabase/migrations/202612120002_simplify_native_phone_verification.sql`

The corrective migration runs in one transaction and:

- Replaces `phone_verification_budget(uuid,text,text,text)` using `CREATE OR REPLACE FUNCTION`, retaining its identity, private execution and application limits, without issuing/claiming send authorizations.
- Drops the obsolete `claim_phone_verification_sms(uuid,text)` function, then the `phone_verification_requests` table and its local indexes/FK/grants, then the settings column `messaging_service_sid` and its obsolete check constraint.
- Preserves the settings row, its `enabled` value, exact MK test allowlist, private RLS/grants, existing shared rate-limit counters, customer/Auth rows, verified numbers, guard/status functions, triggers, customer policies and unrelated appointment/SMS objects.
- Uses explicit `RESTRICT`, no `CASCADE`, short lock/statement timeouts and checks for missing/disabled phone protections. Unexpected catalog dependencies or identifiable stored-function references abort the upgrade. No new tables, triggers, scheduler, infrastructure or customer-data backfill is introduced.

The removed request table contains obsolete send authorizations and provider audit records. Its removal intentionally discards those records, **not customer or Auth data**. Take the usual database backup first; if those private records are needed for audit, retain them in an access-controlled backup before applying. Do not paste phone numbers/provider payloads into chat or logs. Dynamic/external consumers cannot all be discovered by SQL catalog inspection; retire the old hook before removal.

Fresh isolated installations must apply the existing prerequisites, then original `001`, then corrective `002` in order. They must not run the old hook or activate sends between migrations. Do not rewrite an applied migration again. If production differs from the recovered original, compare the read-only inspection results and resolve the drift before execution.

## Read-only preflight and postflight

Run `supabase/diagnostics/native-phone-verification-state.sql` before and after the upgrade in Supabase SQL Editor as an authorized operator. It is an explicit read-only transaction and returns no phones, emails, OTPs, credentials or customer IDs. It checks objects/columns, safe settings counts, function definition hashes/ACLs, trigger identities, RLS, aggregate verification counts and catalog/stored-function dependencies. Save results privately for comparison. The local upgrade test executes this exact file in both states.

Expected differences:

| Check | Before (original 001) | After (corrective 002) |
| --- | --- | --- |
| Hook request table / claim function | Present | Absent |
| Settings `messaging_service_sid` | Present | Absent |
| Settings `enabled` / MK allowlist count | Existing values | Unchanged |
| Budget references requests / MG | Yes | No |
| Budget execution | Service-role only | Service-role only |
| Guard / sync / status definitions and trigger hashes | Present/enabled | Identical/enabled |
| Customer/settings RLS flags and policies | Existing configuration | Unchanged |
| Existing customer/Auth verification aggregates | Existing counts | Unchanged except legitimate concurrent user activity |

Aggregate counts alone do not prove every live record is unchanged. The migration contains no customer/Auth DML; the local upgrade tests compare complete synthetic rows, function/trigger OIDs, policies, grants and counters. A dependency or timeout failure rolls back earlier changes; inspect the preflight and retry only after resolving the issue. Do not add `CASCADE` to force completion. SQL Editor sessions left in an aborted transaction need `ROLLBACK` before a retry. Hosted Auth configuration is external to these SQL queries.

## Coordinated manual rollout

1. Run the read-only preflight and take a backup. Confirm the original structure and enabled phone guard/sync triggers. Retain any obsolete private audit records needed before their removal.
2. Use a short verification-only maintenance window: pause app phone sends (`phone_verification_settings.enabled=false`, preserving the intended value for later restoration) and let any in-flight old sends finish. This app flag does not block direct Auth requests. For a global Auth SMS pause, native SMS credentials must be unavailable and the old Send SMS hook disabled; preserve email and appointment Twilio settings. Coordinate this external configuration step, rather than deleting a function while an active hook still calls it.
3. Apply **only `202612120002_simplify_native_phone_verification.sql`** on this already-migrated database. It does not change the current rollout flag. Run the read-only postflight and compare results. Do not rerun `001` or unrelated migrations.
4. Release the simplified app through the normal reviewed process and configure the dedicated native Twilio provider above: phone sign-in **off**, auto-confirm **off**, six digits, 300 seconds, 60-second cooldown, restrictive native limits and reviewed provider geo/cost controls. Disable/remove the former Send SMS hook; preserve unrelated hooks. There are no new Vercel variables or Edge deployments.
5. Confirm `/auth/v1/settings` reports `external.phone=false`. Inspect private SMS configuration without sharing credentials. Validate phone password/OTP login and phone signup rejection. Never enable phone login to perform the test.
6. Restore the intended application rollout flag only after those checks pass. For deliberate activation:

   ```sql
   update public.phone_verification_settings set enabled=true where singleton=true;
   ```

   Retain the existing exact MK list; it restricts only the application, not direct Auth calls. No recipients are added automatically.
7. Perform a separately authorized real SMS smoke test of first verification, replacement, expired/wrong codes, native cooldown, EN/DE and physical mobile/PWA. This task performs none of those hosted writes or sends. Remove the obsolete Edge Function/hook-only secrets after confirming nothing uses them; shared account credentials must remain.

Rollback: disable application phone sends and, if needed, native Auth SMS credentials while retaining phone sign-in/auto-confirm off. Do not rerun original `001` to roll back `002`, restore old hook consumers against a dropped request table, or undo customer guards. Recreating discarded audit records would require a reviewed backup restoration. Preserve email and appointment delivery throughout.

## Removed configuration

Remove obsolete values only if you installed them for this discarded design: `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, Edge secrets `PHONE_VERIFICATION_SMS_ENABLED`, `AUTH_SMS_HOOK_SECRET`, `AUTH_SMS_MESSAGING_SERVICE_SID`, and the `auth-phone-sms` function/hook. Do not delete shared Supabase/Twilio secrets or unrelated CAPTCHA configurations. These variables/function are no longer referenced by runtime code or `.env.example`. There were no hook/CAPTCHA-specific package dependencies to remove.

## Finance and reports

Existing account-wide Twilio SMS expenditure already includes native Auth messages on the same account. Finance, historical CHF conversion, PDF and CSV continue using that single normalized expense source. Neither balance/deposits nor application message costs are added again. Appointment counters remain appointment-only. The dedicated MG identifies authentication messages in Twilio logs where available; the aggregate Usage Records do not support a reliable per-service CHF split, so no separate guessed Auth expense is reported. Existing direct appointment SMS functionality is unchanged.

## Files changed by this simplification

- `src/lib/auth/phone/handler.ts`, `src/components/account/PhoneVerification.tsx`
- Historical `supabase/migrations/202612120001_native_phone_verification.sql` restored; new `202612120002_simplify_native_phone_verification.sql`; `supabase/config.toml`
- Removed `supabase/functions/auth-phone-sms/handler.ts` and `index.ts`
- `.env.example`, `messages/en.json`, `messages/de.json` (unused CAPTCHA labels only)
- `scripts/test-native-phone.cjs`, `scripts/test-native-phone-db.cjs`, `scripts/test-native-phone-browser.cjs`
- `supabase/diagnostics/native-phone-verification-state.sql`, `scripts/test-native-phone-upgrade.cjs`, `package.json` (upgrade test included).
- This document. No appointment/financial/provider source changes are needed.

## Verification scope

Tests use mocked native Auth SDK responses, synthetic customers, local PostgreSQL and actual UI components with mocked HTTP. They exercise customer/email authorization, origin/number/budget validation, native update/phone-change verification, ownership before session cookies, invalid/expired/rate failures, Auth-backed status, unchanged guest contacts, profile guards, grants, disabled rollout, no hook authorization objects, six-digit/paste/autofill behavior, resend cooldown, EN/DE and responsive layouts. Native provider delivery is Supabase's responsibility and is not reimplemented/mocked as a custom transport.

No real SMS, hosted SQL, private configuration change, production account mutation, deployment or commit is performed. Public health/settings checks above are actual hosted read-only evidence; regression tests are not evidence of live carrier delivery. Physical iPhone Safari and installed-PWA behavior require manual verification.

Completed after simplification: mocked native phone handler tests; actual incremental SQL on local PostgreSQL; Chromium and WebKit EN/DE phone UI at 320, 375, 390, 430, 768, 1024 and 1440px; the shared form/profile/admin appointment matrix across 12 widths; auth-form handler and local SQL tests; recovery handler/local SQL regressions; phone normalization; localization/translation validation; guest/registered booking and rescheduling/horizon policy tests; SMS provider, worker, API, local-live safety, appointment controls and local SQL suites; email safety; Twilio finance API/model, PDF/CSV, reconciliation and local SQL tests. All passed without real messages or hosted mutations.

`npx tsc --noEmit`, `npm run lint` and the standard `npm run build` passed. ESLint retains three pre-existing image warnings. The production build ran in an isolated copy with synthetic Supabase values and SMS disabled. An initial build hit local disk exhaustion; generated caches from earlier isolated test builds were removed and the normal build then passed. No lint/type checks were disabled. Hosted integration and actual handset delivery remain untested.

Corrective migration verification: the test now applies recovered original `001`, seeds synthetic verified customers, guest contacts, appointments, SMS history, enabled settings and existing limits, then applies `002`. It compares complete rows, retained functions/trigger identities, policies/grants/counters and exercises pending-number preservation, verified synchronization and restricted execution. It also tests repeated corrective execution and atomic rollback on unexpected function/table/column and PL/pgSQL consumers. Both preflight/postflight queries are executed locally. These results are not hosted SQL or hosted RLS evidence.
