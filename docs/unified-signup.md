# Unified email and phone signup — manual rollout

## Before and after

Previously: account details → confirmation email link → sign in → optional profile phone verification. With unified signup enabled: account details → native six-digit **signup email OTP** → authenticated native phone-change OTP → account or `/book`. All steps use the registration page, the existing segmented input and shared design. Returning customers do not receive login OTPs. Guest/admin-created appointments retain contact-format validation only.

The server uses Supabase `signUp`, `resend({type:'signup',email})` and `verifyOtp({email,token,type:'signup'})`. Signup email OTP uses a stateless SDK client, so it does not depend on PKCE verifiers or link callbacks. Only after validating the returned user/session and email confirmation does the SSR client persist Auth cookies. Phone verification reuses `updateUser({phone})` and `verifyOtp({phone,token,type:'phone_change'})`. Supabase owns every code and its expiration. No OTP or password is stored by the application, and no delivery hook, CAPTCHA, Edge Function or Twilio Verify is added.

## State and authorization

`signup_onboarding` is a private, RLS-enabled service-role table. A native Auth-user insertion trigger enrolls **new Auth accounts only while rollout is enabled**, including direct public Auth signups that omit or falsify application metadata. Existing users are not backfilled or locked out. There is no email-null exemption that could let an unintended direct phone-only/anonymous identity access customer records; phone sign-in and anonymous sign-in must remain disabled, and the app creates only email/password accounts. Metadata can supply a candidate phone/locale and a restricted return path, never verification/completion flags. The email-entry query hint and “already have a code” control only open a form; they do not establish or waive any verification. Completion is stamped by trusted Auth updates only after `email_confirmed_at`, `phone_confirmed_at` and the actual phone are present. Editing metadata cannot waive onboarding. Admin roles are exempt.

Before email confirmation an opaque random, HttpOnly, SameSite=Lax cookie resumes the email step for seven days, including browser closure. Only its hash is stored, never an OTP/password. Secure `__Host-` cookies are used on HTTPS; localhost uses a host-only development cookie. This cookie is a resume locator, not account authorization. A fresh browser can choose “I already have an email code” and verify it natively; a native `email_not_confirmed` login result opens the email-code step without sending a message or putting the address/password in the URL. After email confirmation, ordinary password login resumes the mandatory phone step. Neither passwords nor OTPs use local/session storage.

Account pages/actions use a server-side pending check. Customer API middleware fails closed for pending users while leaving the phone completion endpoint accessible. Account SMS preferences have the same handler check; bearer-token guest opt-outs remain independent. Direct database access is additionally covered by restrictive customer-domain RLS policies, pending-user mutation triggers, and pending checks in `current_customer_id` / `get_my_customer`. Existing phone ownership guards and synchronization are unchanged. Existing authenticated profile metadata access remains available to Supabase, but cannot alter private onboarding state. Calendar ownership resolution also checks pending onboarding independently of middleware; no Calendar provider logic changes.

The server atomically claims the first **automatic** SMS attempt once per onboarding row, only after email confirmation. This is a duplicate-send marker, not an OTP or transport system. React remounts, refreshes and login do not automatically send another message. A failed/ambiguous first attempt stays claimed; the customer must explicitly retry. Pending native `new_phone` is shown as an enter-code state on resume without resending. The UI conservatively starts a fresh 60-second countdown on pending-phone resume; native Auth remains authoritative for resend eligibility.

Changing the phone is an explicit supported native phone change. The existing verified number stays active until replacement succeeds. Correcting the email means signing out locally and starting a new registration with the correct address, or signing in to resume the existing one. No account is silently deleted or renamed, and no email-change feature is introduced. If the same address already exists, use login or the existing-code option instead of creating a duplicate account. The abandoned unconfirmed account is retained; any eventual cleanup must be a separately reviewed administrative action.

The existing booking sign-in action now carries `/book` through login → signup; returning completed users go back to booking, while pending registrations resume verification. Return destinations are only `/account` and `/book`; arbitrary origins, nested query redirects and protocol-relative paths are rejected. Locale is stored with onboarding and native email metadata; active EN/DE route localization is preserved by the existing router. Returning to `/book` does not create or reserve an appointment, and does not persist a previously selected appointment slot.

## Phone validation

The existing `libphonenumber-js/max` numbering plan validates both possibility and actual validity, country-specific lengths, E.164 normalization and the 15-digit maximum. Letters, extra plus signs, unsupported characters, incomplete and overly long numbers are rejected. Standard spaces, parentheses, hyphens, domestic prefixes, `00` prefixes and pasted international numbers remain supported. The shared input detects the country from valid international paste, presents the national portion without duplicating the calling code, and provides localized invalid-state feedback on blur. Registration and native phone sends validate again before requesting a code. Guest/admin contact edits get format validation without OTP gates; existing registered identity edits remain protected by verification.

The app keeps CH destinations plus the exact operator-authorized MK test list. **Application-only restrictions, per-account/phone/IP budgets, rollout flags and automatic-send markers can be bypassed by authenticated callers using public Supabase Auth endpoints directly.** Native limits and Twilio geographic/spending controls remain the provider boundary. The default native configuration cannot enforce a verification-specific exact MK allowlist or customer role at that boundary. See `docs/native-phone-verification.md`; no contrary claim is made by the signup UI. Native phone login must remain disabled.

## Migration history

Do not rewrite or rerun the already-applied `202612120001_native_phone_verification.sql`. Preserve `202612120002_simplify_native_phone_verification.sql` and apply it if not yet applied. Then manually review/apply the new:

`supabase/migrations/202612130001_unified_signup.sql`

It adds private onboarding state, enrollment/completion/initial-claim helpers, signup email budgets, restrictive policies and mutation guards. It updates the existing two customer identity/read RPCs without changing their signatures. Customer/profile creation is still performed by the existing Auth trigger; no duplicate profile system is added. There is no customer-data backfill, migration of existing users to mandatory onboarding, scheduler or new environment variable. Shared rate counters are reused. The settings columns default to `signup_otp_enabled=false` and `signup_paused=false`. The OTP UI now explicitly requires unified mode and fails closed before signup when activation is off; older clients without an explicit flow retain their legacy API contract. Existing migrations remain byte-for-byte unchanged.

Production prerequisites include the existing profile/customer creation trigger, customer/appointment RLS and native phone guards. Review schema drift and policies before applying; use a normal backup. Newly added restrictive policies do not grant any access. SQL changes run transactionally and use a short lock timeout; resolve lock/dependency errors instead of forcing them. No SQL was executed against hosted Supabase in this task.

## Exact hosted settings and template

Keep `external_email_enabled=true`, `mailer_autoconfirm=false` (email confirmation required) and `mailer_allow_unverified_email_sign_ins=false`. Preserve email/password signup. Keep Phone sign-in `external_phone_enabled=false`; do not turn it on to configure SMS. Configure native Twilio Programmable Messaging with the existing account and a dedicated MG service containing `1200HAIR`, not Twilio Verify. Preserve all appointment Twilio settings and SMTP credentials.

Email OTP length and expiry are **shared by signup and password recovery**. Preserve the existing values:

- Management API `mailer_otp_length=6`, `mailer_otp_exp=600`; local TOML `[auth.email] otp_length=6`, `otp_expiry=600`.
- Email resend frequency at least 60 seconds; preserve native email/IP/verification limits and current SMTP.
- SMS: `sms_otp_length=6`, `sms_otp_exp=300`, `sms_max_frequency=60`, `sms_autoconfirm=false`, `sms_provider='twilio'`.
- Do not set email expiry to 300 when setting the phone expiry. Recovery remains six digits/ten minutes and its template is unchanged.

Copy the **entire** `supabase/templates/auth/confirm-signup.html` into Supabase Authentication → Email Templates → **Confirm signup**. This exact self-contained, bilingual premium HTML uses `{{ .Token }}` exactly once, a ten-minute expiration notice and only a business-footer link (`{{ .SiteURL }}`). There is no `ConfirmationURL`, private URL or new template type. Set the matching subject:

```text
{{ if eq .Data.preferred_locale "en" }}Your verification code | 1200 Hairstudio{{ else }}Dein Bestätigungscode | 1200 Hairstudio{{ end }}
```

Do not replace Recovery, SMTP, email-change or invitation settings. Supabase's Site URL stays canonical `https://1200hairstudio.ch`; existing recovery/Google OAuth redirect allowlists remain unchanged. Signup OTP itself needs no email redirect URL or PKCE verifier. The legacy link callback is preserved for previously issued confirmation links.

References: [Supabase email templates](https://supabase.com/docs/guides/auth/auth-email-templates), [native verifyOtp](https://supabase.com/docs/reference/javascript/auth-verifyotp), [native updateUser](https://supabase.com/docs/reference/javascript/auth-updateuser). The existing native-phone guide records the previous read-only hosted check; this task has not changed or reverified hosted settings.

## Coordinated deployment — do not change the template alone

1. Review and manually apply the required incremental migrations in order (`002` if outstanding, then `202612130001`). Leave the new signup flags false. Verify existing customer login, recovery and phone protections. No old customer is enrolled.
2. Deploy the compatible app through the normal approved process while unified signup remains disabled. The OTP UI deliberately rejects new signup while unified mode is off; plan a short registration-only activation window. Legacy clients and previously issued confirmation links retain their existing handling. This task does not deploy.
3. Pause **new app registrations only** before swapping the hosted template:
   ```sql
   update public.phone_verification_settings set signup_paused=true where singleton=true;
   ```
   Login, existing pending verification, guest booking, admin actions and recovery are not paused. This app flag cannot block direct native Auth requests; restrict traffic operationally if a fully quiet native signup window is required.
4. Validate native Twilio configuration, phone login disabled, phone auto-confirm off, six/300 SMS and six/600 email OTP settings. Keep phone verification `enabled=true` before accepting unified signups. Review Twilio geographic/cost controls. No real message is automatically sent by applying these SQL settings.
5. Save only Confirm signup's HTML and subject above. Wait for hosted template caching to settle, then separately authorize a test if desired. Previously issued link emails still use the preserved callback/login flow; accounts created before enrollment activation remain grandfathered. Do not claim the live template changed until it has actually been saved and verified.
6. Enable the new enrollment flow and resume registrations atomically:
   ```sql
   update public.phone_verification_settings
   set signup_otp_enabled=true,signup_paused=false
   where singleton=true;
   ```
7. With separately approved test recipients, manually validate delivery, both verifications, existing account access and phone-login rejection. No live tests are included here. Do not relax verification to work around provider failure; users can resume and explicitly retry later.

Rollback: pause new app registrations, review pending enrollments, restore compatible application/template behavior together, then resume only when tested. Turning enrollment off does not waive verification for already-enrolled users. Retain their private rows and guards; do not force completion or delete accounts. A full rollback of additional policies/functions requires a separately reviewed migration, not rerunning older SQL.

## Files and test scope

New runtime: `src/lib/auth/signup-state.ts`, `signup-progress.ts`, `signup-handler.ts`, `/api/auth/signup/route.ts`. Existing registration/form handler, login email-confirmation handling, register page, account authorization, customer API middleware, account SMS preference handler, phone verification panel/handler, shared phone validator/input and guest/admin phone-edit validation are updated. New text is in `messages/en.json` and `messages/de.json`. Only the local signup confirmation HTML, subject and template validator change; the recovery template remains untouched.

Tests: `test-unified-signup.cjs` (mocked email/SMS SDKs), `test-unified-signup-db.cjs` (actual migrations on isolated PostgreSQL), `test-unified-signup-access.cjs` (mocked route/account guards), `test-unified-signup-browser.cjs` (actual UI with synthetic HTTP). Existing native phone and auth-form fixtures are updated for the new boundaries/valid numbering plans, without dropping scenarios. Existing localization, guest/admin bookings, password recovery, SMS and financial suites are retained.

Browser checks cover EN/DE at 320, 375, 390, 430, 768, 1024 and 1440px in Chromium/WebKit. Synthetic HTML previews are generated by `node scripts/validate-auth-email-templates.mjs --preview-dir /absolute/path/outside/repository`. Local SQL tests exercise enrollment, grandfathering, guest association, metadata resistance, read/write/RPC restrictions, claim concurrency/replay, verified-number sync and deletion. These tests are not proof of hosted RLS configuration or live delivery. Physical iPhone/PWA and real inbox/carrier delivery require manual verification. No actual OTP messages, appointments, hosted settings or accounts were changed.

### File inventory for this task

Runtime/UI modified:

- `src/app/register/page.tsx`, `src/app/login/page.tsx`, `src/app/api/sms/preferences/route.ts`
- `src/components/home/BookingSectionClient.tsx` (sign-in return URL only)
- `src/components/auth/PublicRegisterForm.tsx`, `src/components/auth/PublicLoginForm.tsx`
- `src/components/account/PhoneVerification.tsx`, `src/components/forms/InternationalPhoneInput.tsx`
- `src/lib/auth/form-handler.ts`, `src/lib/auth/form-client.ts`, `src/lib/auth/customer.ts`, `src/lib/auth/phone/handler.ts`
- `src/lib/supabase/middleware.ts`, `src/lib/phone.ts`, `src/lib/customer-calendar/store.ts`
- `src/lib/appointments/mutations.ts`, `src/app/actions/appointments.ts`, `src/app/actions/customers.ts` (format validation only for booking/admin contact changes)
- `messages/en.json`, `messages/de.json`

Runtime/SQL added:

- `src/lib/auth/signup-state.ts`, `src/lib/auth/signup-progress.ts`, `src/lib/auth/signup-handler.ts`
- `src/app/api/auth/signup/route.ts`
- `supabase/migrations/202612130001_unified_signup.sql`

Templates/config/documentation:

- `supabase/templates/auth/confirm-signup.html`, `supabase/templates/auth/README.md`, `supabase/config.toml` (confirmation subject)
- `scripts/validate-auth-email-templates.mjs`, `package.json` (test commands only)
- `docs/unified-signup.md`, `docs/native-phone-verification.md`, `docs/international-phone-input.md`

Tests added: the four `scripts/test-unified-signup*.cjs` files. Existing fixture updates: `test-native-phone.cjs`, `test-auth-form-validation.cjs`, `test-i18n.cjs`, `test-sms-api.cjs`, `test-email-safety.cjs`, `test-customer-calendar.cjs`, `test-customer-calendar-flows.cjs`, `test-customer-calendar-ux.cjs`. Invalid dummy phones in unrelated success-path fixtures now use valid synthetic numbering-plan examples; validation scenarios were retained. Pre-existing uncommitted toast/UI work is preserved and is not part of this task's inventory.

### Test runner setup

The new scripts follow the existing native-phone SQL/browser harness conventions. Use the already-installed test tools via `PGLITE_MODULE` (path to `@electric-sql/pglite`), `ESBUILD_MODULE_PATH`, `PLAYWRIGHT_MODULE_PATH` and `PHONE_CSS_PATH` (compiled application CSS). These are test-runner paths, **not new application or Vercel settings**. No new package dependency was added.

```sh
PGLITE_MODULE=/absolute/path/to/@electric-sql/pglite npm run test:signup
# With existing browser tool paths and compiled CSS configured:
npm run test:signup-ui
WEBKIT=1 npm run test:signup-ui
```

Current verification passed: new mocked signup/access tests; actual incremental SQL against local PostgreSQL, including the existing phone budget with extended settings columns; email/recovery/auth-form and phone validation regressions; EN/DE localization; guest/registered bookings and horizon/rescheduling; existing SMS API/provider/worker/appointment controls and email-failure isolation; Twilio finance/reconciliation/PDF/CSV; customer/admin Google Calendar OAuth and Apple/Google UX; all three site modes. The shared input/form/admin appointment browser matrix passed across 12 widths. Signup UI passed in Chromium and WebKit at seven widths per locale, including long masked email addresses, invalid phones before network submission, phone correction, explicit resend, fresh-browser email-code entry, interrupted registration and one automatic initial send.

TypeScript, ESLint and standard production build passed. ESLint retains three existing image warnings. Build validation used an isolated source copy, synthetic Supabase configuration and SMS disabled, never production credentials or customer records. Template validation and EN/DE HTML browser rendering at 320/375/390/768/1440 passed; recovery HTML was not modified. No warnings were suppressed. Live Supabase OTP delivery, actual inbox rendering, physical iPhone keyboard/autofill and installed-PWA behavior remain manual checks.

The existing optional profile phone UI also passed Chromium/WebKit regression checks across the same seven widths, preserving old-number retention, manual resend and no automatic sends outside signup.


## Step 1 transition investigation and correction

Read-only checks during the investigation found `enabled=true`, `signup_otp_enabled=false`, `signup_paused=false`; anonymous localhost `/api/auth/signup` also returned `unified:false`. The configured project's onboarding table contained zero rows. Supabase public Auth settings reported `mailer_autoconfirm=false` and `external.phone=true`. These checks did not create accounts, request codes, change records or expose recipient/credential data.

The disabled activation flag selected the legacy server branch, returning accepted signup with `hasSession:false` and `unified:false`. The old frontend's email-step transition required `unified:true`; its legacy fallback only displayed “check your email”, leaving Account Details visible. The OTP email body is configured independently in hosted Auth, so receiving a code did not prove that enrollment was enabled. A null native signup session is expected with email confirmation required, not an error.

The corrected OTP form sends `flow:'unified'`. The server checks activation before invoking native signup; a disabled rollout returns `signup_unavailable` without creating an account or requesting an email. Successful unified signup persists its resume locator and returns `nextStep:'email'` with `hasSession:false`. The UI transitions on the explicit next step, not an authenticated session, and no longer silently takes the legacy link fallback or navigates into an account based on a signup-session flag. Native email verification remains the only point where the new flow establishes the session. Existing pending progress/verification endpoints and the atomic first-SMS claim are unchanged.

Diagnostics use fixed, credential-free messages: activation disabled; unexpected authenticated signup session; accepted email verification with no session and progress saved; unexpected frontend next-step response. No form values, email/phone addresses, codes, cookies, provider payloads or session credentials are logged. The existing production logging regression still rejects arbitrary debug/payload logging.

No additional migration is required when `202612130001` is already applied. After verifying the template, shared six-digit/600-second email OTP settings, six-digit/300-second native SMS settings, cooldown and provider readiness, an operator can activate future registrations:

```sql
-- Read-only before changing anything:
select enabled,signup_otp_enabled,signup_paused
from public.phone_verification_settings where singleton=true;

-- Operator-applied configuration only; does not send a message itself:
update public.phone_verification_settings
set signup_otp_enabled=true,signup_paused=false
where singleton=true and enabled=true;
```

Also disable **phone sign-in** through approved Supabase Auth configuration (`external_phone_enabled=false`) while retaining native Twilio credentials. Its observed enabled state was pre-existing and was not changed by this fix. Do not enable phone login to make verification work.

Accounts already created while enrollment was off are existing legacy accounts, not resumable mandatory-onboarding registrations. Do not repeat signup to create duplicates or blanket-backfill existing customers. Use the existing-code/login flow and profile phone verification; any targeted reclassification of particular incomplete test accounts requires deliberate review. This task does not delete or reclassify hosted accounts.

The regression now exercises native `session:null`, explicit `nextStep:'email'` with no reliance on the old boolean, disabled activation before any signup call, repeated submission, email/phone resumption and exactly one initial SMS in both Chromium and WebKit. All delivery remains mocked.
