# Native email OTP password recovery

## Architecture

The public `/de/forgot-password` and `/en/forgot-password` pages now contain one three-step journey: email → six-digit recovery OTP → new password. `/de/reset-password` and `/en/reset-password` are legacy entry points that redirect to the corresponding journey without processing any old query credentials. Previously sent recovery links are discontinued; the email step explains this.

1. `POST /api/auth/forgot-password` preserves normalization, private `auth_form_account_exists` lookup and `consume_auth_form_budget`. Guest-only rows never count as Auth accounts. A new private budget adds a 60-second per-email resend reservation. Only provider-accepted requests advance the UI; acceptance is not inbox delivery.
2. A dedicated, stateless server Supabase client calls native `resetPasswordForEmail(email)` with no redirect or PKCE challenge. Its SDK flow option is isolated to OTP recovery; normal browser/signup auth retains PKCE. No custom OTP is generated. The hosted Recovery template must display `{{ .Token }}`.
3. `POST /api/auth/recovery/verify` validates a six-character digit **string**, reserves a shared account/client attempt and calls `verifyOtp({email,token,type:'recovery'})`. The session returned by Supabase never reaches JavaScript, localStorage or normal Supabase browser cookies.
4. The server encrypts the access/refresh pair with AES-256-GCM, stores it with the verified email inside an encrypted envelope in a private recovery-authorization table, and sets an opaque 256-bit random HttpOnly cookie. Only its SHA-256 hash is stored in the table. The authorization is bound to the provider-issued user and `session_id` and expires after ten minutes. The cookie is `__Host-1200-recovery` on HTTPS (`Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=600`, no Domain) and `1200-recovery` on local HTTP.
5. `POST /api/auth/recovery/status` restores the password step after a refresh using server-side authorization, not a UI flag or ordinary authenticated session. The status request also matches the remembered email to the encrypted verified account, preventing a different recovery tab from silently changing the intended account. Session storage keeps only the entered email and UI deadlines; never OTPs, passwords, JWTs or permission flags. Another device can select **I already have a code**, enter the same email and verify its latest code without the original browser.
6. `POST /api/auth/recovery/password` validates both password fields on the server, atomically claims/consumes the authorization, checks that the native `auth.sessions` row still exists for the same user and is not past `not_after`, restores only that encrypted session, revalidates the user/session identity, checks the submitted recovery email matches the verified native account, and calls ordinary `auth.updateUser({password})`. No Admin password-update API is used.
7. A per-user 90-second update lease prevents concurrent mutations across separately verified OTP sessions. A known successful update releases it. An uncertain failure consumes authorization and retains the lease temporarily; no automatic password-update retry is made. The UI requires fresh verification. `POST /api/auth/recovery/cancel` consumes the proof and signs out its isolated recovery session.
Explicit Supabase `same_password` and `weak_password` responses (HTTP 400/422) keep Step 3 available. The server atomically rotates the already claimed nonce, restores only the verified session ciphertext, and releases its lease **only while the original authorization and lease remain valid**. The original database expiry is unchanged, and the old nonce cannot be replayed. Password mismatch and local length validation occur before claiming. Generic validation errors, invalid sessions and uncertain transport/server failures remain fail-closed; they do not restore authorization. No additional SQL migration is required for this refinement.

8. Successful updates clear the cookie, erase the claimed ciphertext and request global sign-out for the **recovered user**. An unrelated logged-in browser user is not overwritten or signed out. The login page allows the existing `?reset=success` destination to show the localized confirmation/login form even when another account is logged in; explicitly signing in then performs the usual account switch.

Supabase owns OTP generation, single use and expiry. There is no `signInWithOtp`, browser `PASSWORD_RECOVERY`/`SIGNED_IN` authorization, automatic browser URL detection or application authorization-code exchange in this recovery flow. Recovery debug instrumentation and `src/lib/auth/recovery.ts` are removed. Generic middleware protection for pending **signup/other** PKCE cookies remains because those flows still require it.

## Security and limitations

- Apply only the new migration described below. Existing lookup/budget functions and private grants remain intact. The old limiter's table is reused, without changing its functions, for OTP cooldown and attempt rows. The new authorization table is necessary for durable, session-bound, atomic single use across Vercel instances; an in-memory limit or signed cookie alone cannot provide that.
- The existing email request budgets remain 3 per account / 10 per client / 100 global per 15 minutes, independently of the 60-second resend reservation. A resend reservation remains spent if the provider fails, preventing rapid retries.
- Verification allows five attempt reservations per account, across browsers/IPs and resends; the fifth starts a 15-minute lock. Reservations include in-flight and transport-failed attempts conservatively. Successful verification clears that account's failure counter. An independent 20/client and 100/global verification budget also applies. The server uses purpose-separated email/IP HMACs; no plaintext OTP or raw email is stored in rate-limit rows.
- The five-attempt/account lock applies to these protected application endpoints. Supabase's public Auth API has its own rate limits; a public publishable key cannot make that API private. Direct calls to native Auth verification do not pass through the application counter. Preserve/review Supabase-native verification rate limits and anti-abuse settings too. An absolute five-attempt-per-account guarantee at the provider would require provider-level enforcement beyond these endpoints; do not claim the app counter proves that guarantee.
- A valid six-digit code is always verified by Supabase. Supabase commonly reports `otp_expired` for incorrect, expired **and consumed** codes. The UI truthfully uses a combined message rather than pretending to distinguish these cases. Resend must use the newest code; verify older-code invalidation against the actual hosted provider during acceptance testing. Synthetic tests do not prove its behavior.
- Both request and verification endpoints reject cross-site requests and require the existing same-origin JSON/custom-header protection. Cookie possession alone does not permit a cross-site form submission. No token, password, OTP, reset URL or email is included in application logs.
- Existing session cookies are ignored by recovery authorization. Provider session identity is checked again before password mutation. A revoked native session cannot be claimed even if its old access JWT has not expired. The SQL reads `auth.sessions`; it does not alter the Auth schema or policies.
- Verified MFA enrollment fails closed with `mfa_required`, both at OTP verification and before password update. This implementation does **not** bypass MFA and does not implement a competing MFA recovery system. An MFA-enrolled account needs its existing secure recovery/support procedure; additional MFA challenge UX would be separate work.
- Supabase recovery OTP verification creates a native Auth session. App authorization still expires after ten minutes, regardless of native JWT/session lifetime. Cancellation/persistence failure/MFA rejection requests local sign-out; confirmed password success requests global sign-out. Revocation errors are logged safely. Other already-issued Supabase access JWTs can remain usable until expiry in unrelated application flows; this does not change those flows' session architecture.
- Abandoned recovery sessions cannot be guaranteed immediate native revocation without a scheduler. Their tokens remain server-only encrypted and cannot be claimed after ten minutes. Expired authorization rows are opportunistically deleted in bounded batches on successful verifications; ciphertext is erased immediately when claimed. No scheduler, polling service, custom OTP table or new runtime dependency is introduced.
- Loss/rotation of the encryption key invalidates outstanding authorizations. Do not reuse Gmail/Calendar encryption keys or rotate credentials automatically.
- Localhost and production can use the same native Auth account, but should use independent server encryption keys. Nonce cookies are host-only. Cross-device entry works within either application environment without sharing cookies or PKCE verifiers.

Sources: [Supabase email templates](https://supabase.com/docs/guides/auth/auth-email-templates), [verifyOtp](https://supabase.com/docs/reference/javascript/auth-verifyotp), [email OTP expiry and shared flows](https://supabase.com/docs/guides/auth/auth-email-passwordless), [native sessions and revocation](https://supabase.com/docs/guides/auth/sessions).

## Exact manual setup and coordinated deployment

Nothing below is automatically applied to hosted Supabase or Vercel.

1. Save the current hosted Recovery HTML/subject and Email OTP expiry/length settings privately for rollback. Do not copy a generated personal recovery URL or code into a report.
2. In the existing Supabase project's SQL Editor, inspect then run `supabase/migrations/202612060001_recovery_otp.sql`, followed by `supabase/migrations/202612060002_recovery_otp_lease_cleanup.sql`. If you already applied the first file, run **only the second**; do not rerun table creation. The second file replaces only the authorization-storage function so opportunistic cleanup cannot erase an active update lease at the expiry boundary. It depends on the already installed `202611250003_auth_form_validation.sql`; do not rerun the original migration. It creates one private table and three private functions, reusing `auth_form_limits`, and grants execution only to `service_role`. It does not modify customer records, Auth users, RLS policies on existing tables or other integrations.
3. Configure server-only `AUTH_RECOVERY_ENCRYPTION_KEY` as exactly 32 cryptographically random bytes encoded in base64. Generate it privately with your password manager or a local Node script that writes directly to `.env.local`; never print or paste the key in chat/logs. Use the same value across instances of a given environment. The existing Supabase URL, publishable key and server service-role key remain unchanged.
   Example private local key generation (writes directly to the ignored file; refuses to overwrite an existing key):

   ```sh
   node --input-type=module -e 'import fs from "node:fs"; import crypto from "node:crypto"; const p=".env.local"; const s=fs.existsSync(p)?fs.readFileSync(p,"utf8"):""; if(/^\s*(?:export\s+)?AUTH_RECOVERY_ENCRYPTION_KEY\s*=/m.test(s))throw Error("Key already configured; leave it unchanged"); fs.appendFileSync(p,"\nAUTH_RECOVERY_ENCRYPTION_KEY="+crypto.randomBytes(32).toString("base64")+"\n");'
   ```

4. Set `AUTH_RECOVERY_OTP_ENABLED=false` initially and deploy the OTP-capable application. This safety gate rejects sending until the matching hosted template/settings are ready. Signup, login, booking and other integrations remain available. Local `.env.local` is already ignored; no existing environment values were edited by this task.
5. Supabase Dashboard → Authentication → Email Templates → **Reset Password**: paste the complete contents of `supabase/templates/auth/reset-password.html`. Set Subject to:

   ```text
   {{ if eq .Data.preferred_locale "en" }}Your recovery code | 1200 Hairstudio{{ else }}Dein Bestätigungscode | 1200 Hairstudio{{ end }}
   ```

   The HTML includes `{{ .Token }}` once, no recovery CTA or confirmation URL, and the existing dark/gold brand tables/footer. Only the business footer is a normal link. Do not change Confirm Signup or SMTP. The bilingual strategy remains the account's `preferred_locale` metadata; changing the form locale does not mutate account metadata.
6. Authentication → Email provider/settings: set **Email OTP length = 6** and **Email OTP expiration = 600 seconds**. Keep Supabase's email frequency limit at least 60 seconds and retain its anti-abuse safeguards. Local `supabase/config.toml` reflects these values but does not configure hosted Supabase.

   **Important:** Email OTP expiration is shared with other email authentication tokens/links, including signup confirmation. A 600-second setting shortens those other flows too. Review/approve that impact before changing it. No JWT lifetime, MFA, RLS, SMTP or Google settings should change.
7. Set `AUTH_RECOVERY_OTP_ENABLED=true` on localhost (or an approved preview) first and restart it for the dedicated real test; keep Production disabled. Allow hosted template changes to propagate. If a test still arrives with an old link, do not follow it or enable Production: wait for propagation and retry only after the cooldown. After the actual code email, verification and password/login test pass, enable the flag in Production and redeploy the OTP-capable application with the same production key. This is the coordinated activation step: do not enable requests before SQL/template/settings are installed. During staging with the gate off, recovery requests fail safely rather than sending incompatible link emails.
8. Recovery no longer depends on redirect allowlists, `redirectTo`, PKCE cookies, URL codes or device-local auth events. Keep existing Site URL/canonical configuration and signup/OAuth allowlists; do not remove other auth flow configuration.

For localhost, perform the same manual SQL/template steps in the configured project, add the two new variables to the existing ignored `.env.local` without overwriting anything else, and restart `npm run dev`. No additional Supabase project is required. The hosted template affects every environment using that project; coordinate production application activation as above rather than testing a template-only change against the old production UI.

## Read-only rollout checks

Run these in Supabase SQL Editor before activation. No customer data is selected:

```sql
select to_regclass('public.auth_recovery_authorizations') as authorization_table,
       to_regprocedure('public.recovery_otp_budget(text,text,text)') as budget_rpc,
       to_regprocedure('public.store_recovery_authorization(text,uuid,uuid,text,text)') as store_rpc,
       to_regprocedure('public.claim_recovery_authorization(text)') as claim_rpc;
select column_name from information_schema.columns
where table_schema='auth' and table_name='sessions'
  and column_name in ('id','user_id','not_after');
select c.relrowsecurity from pg_class c
where c.oid='public.auth_recovery_authorizations'::regclass;
select role_name,
  has_function_privilege(role_name,'public.recovery_otp_budget(text,text,text)','EXECUTE') as can_budget,
  has_function_privilege(role_name,'public.claim_recovery_authorization(text)','EXECUTE') as can_claim
from (values ('anon'),('authenticated'),('service_role')) as roles(role_name);
```

Expected: all objects exist, RLS enabled, anon/authenticated cannot execute, service_role can. The SQL file contains three new functions (budget, store, claim); session cleanup uses direct service-role table access, not an extra RPC.

## Testing and real acceptance checklist

Automated tests use synthetic accounts, OTPs and isolated in-memory Postgres; no production records, emails or real passwords are touched. Run:

```sh
npm run test:auth-forms
node scripts/test-password-recovery.cjs
PGLITE_MODULE=/path/to/test-tools/node_modules/@electric-sql/pglite node scripts/test-recovery-otp-db.cjs
node scripts/validate-auth-email-templates.mjs --preview-dir /absolute/outside/repository
npx tsc --noEmit
npm run lint
npm run build
```

The browser script uses an isolated synthetic-config build and local fake Auth API (`127.0.0.1:3099`), plus Next on `127.0.0.1:3059`; `RECOVERY_BUILD_DIR` and `PLAYWRIGHT_MODULE_PATH` select those test tools. `RECOVERY_BROWSER=webkit RECOVERY_MOBILE=1` runs mobile-sized WebKit. `RECOVERY_DEVELOPMENT=1` runs a separate dev copy. These are **not real Supabase delivery tests** or real iPhone/PWA evidence.

After authorized manual setup, use only the explicitly authorized dedicated test account:

- Request email in EN and DE; confirm the actual branded code email arrives. A provider-accepted request alone is insufficient.
- Enter a leading-zero code if Supabase happens to generate one; do not generate/replace production OTPs. Native code generation is random.
- On a different device/browser, enter the email and select **I already have a code**. Enter the newest code privately in the browser, never in chat or logs.
- Verify successful password update, localized login confirmation, new-password login and old-password rejection. Never change a real customer's password.
- Verify wrong, expired and consumed codes. Check old-code rejection after resending; Supabase may coalesce requests inside its resend window, so use the latest email after the cooldown.
- Try five wrong codes, then refresh/change browser/resend; the server must retain lockout. Do not perform deliberate abuse testing against other accounts.
- Check existing authenticated session for another account stays separate, unauthorized password POSTs fail, expiry requires fresh verification, refresh restores the code/password step appropriately, and duplicate submissions update once.
- Check iPhone Safari, Android and installed PWA manually. Mobile WebKit automation does not prove real-device integration or native OTP autofill.

Real-test status (2026-12-06): one actual localhost recovery request was accepted by Supabase (`email_sent`), without a PKCE verifier cookie. The authorized recipient reported receiving the old reset-button email, not an OTP. A subsequent read-only CLI configuration comparison against the project configured in `.env.local` confirmed hosted Email OTP length **8**, expiry **3600 seconds**, and a Recovery subject different from the prepared local subject. The local settings are 6 and 600. Hosted HTML was not independently retrieved; the recipient's report confirms the received message still used a link. These results indicate incomplete or mismatched hosted configuration; local template files do not update hosted templates. No hosted settings were changed by this investigation. Actual OTP verification, password update, old-password rejection and new-password login remain **not verified**. Check the correct project's Recovery template/settings before another controlled request; do not enable Production on the basis of mocked tests or request acceptance.

## Rollback

1. Set `AUTH_RECOVERY_OTP_ENABLED=false` and redeploy/restart the current application to stop new recovery requests safely.
2. Restore the privately saved Recovery HTML/subject and shared OTP settings only with approval. Coordinate restoring the previously approved link-based application revision afterward; never leave a link UI paired with code-only emails or vice versa. In-flight codes/links may require customers to request again.
3. Keep the new table/functions inert initially. Do not reset the database, rerun original migrations, delete user accounts or alter other settings. Outstanding application authorizations expire after ten minutes. A later reviewed migration can remove unused recovery objects after rollback acceptance; no destructive rollback SQL is automatically executed.

## Changed files

Application/configuration:

- `.env.example` — the server encryption key and coordinated activation gate.
- `src/lib/auth/form-handler.ts`, `form-diagnostics.ts`, `url.ts` — preserve signup, account lookup and original budgets; send native OTP without redirect/PKCE, add cooldown and remove the obsolete reset redirect helper.
- `src/lib/auth/recovery-session.ts`, `recovery-handler.ts` — isolated native client, encrypted custody, HttpOnly proof, verification/status/password/cancel handlers and session/user/email binding.
- `src/app/api/auth/recovery/{verify,password,status,cancel}/route.ts` — four protected server endpoints.
- `src/components/auth/PasswordRecoveryForm.tsx`, `PasswordRecoveryForm.module.css`, `PublicForgotPasswordForm.tsx` — bilingual three-step UI and reduced-motion transitions.
- Deleted `src/components/auth/PublicResetPasswordForm.tsx` and `src/lib/auth/recovery.ts` — obsolete event/URL-based recovery.
- `src/lib/supabase/client.ts` — removes recovery event monitoring/temporary diagnostics; normal PKCE remains.
- `src/lib/supabase/middleware.ts` — retains generic pending-signup PKCE protection, removing recovery-specific diagnostics/comments.
- `src/app/reset-password/page.tsx`, `src/app/login/page.tsx` — safe legacy entry redirect and success/login screen without overwriting a different logged-in account.
- `messages/en.json`, `messages/de.json` — complete step, outcome, countdown and security/error copy.
- `supabase/config.toml`, `supabase/templates/auth/reset-password.html`, `supabase/templates/auth/README.md` — native OTP email/settings documentation; signup HTML unchanged.
- `supabase/migrations/202612060001_recovery_otp.sql`, `202612060002_recovery_otp_lease_cleanup.sql` — incremental private authorization/budget functions and lease-preserving expiry cleanup. Both are required in order.

Tests/documentation:

- `scripts/test-password-recovery.cjs`, `test-password-recovery-browser.cjs`, `test-forgot-password-feedback-browser.cjs`, `test-recovery-otp-db.cjs` — backend/SQL/browser/security/feedback regression coverage.
- `scripts/test-auth-form-validation.cjs`, `test-site-urls.cjs`, `test-production-recovery-redirect.cjs`, `validate-auth-email-templates.mjs` — adapt existing tests to the OTP architecture. The production script is for the new deployed UI and is not evidence that this work has already been deployed.
- This document; historical `docs/password-recovery-investigation.md` and `docs/auth-account-validation.md` now point to this current flow.

No Gmail, SMTP credentials, Google/Apple Calendar, booking, payment or notification implementation was changed. No runtime dependency was added. Test tools are outside the repository.
