> Historical incident report: link/PKCE recovery below is superseded by [native OTP recovery](password-recovery-otp.md). Do not use its old deployment instructions for the current application.

# Follow-up: recovery form invalidated after URL cleanup

The earlier fix introduced a specific mistake: both recovery listeners treated every `SIGNED_IN` notification as a different login. The installed Supabase SDK's `_onVisibilityChanged(false)` calls `_recoverAndRefresh()`, which emits `SIGNED_IN` even for the **same** valid session. The early listener erased the recovery proof; the form listener switched an already verified form to `invalid`. This reproduces a successful code exchange followed by URL cleanup and a disappearing form. The previous unit test even labelled the identical session as a “different sign-in” and incorrectly expected invalidation; that assertion is corrected.

The fix retains recovery proof when `SIGNED_IN` has the same access token as the already verified recovery session. A different session still clears proof and invalidates the form. An ordinary signed-in session never creates proof. A component remount after code removal can reuse only the in-memory proof established by `PASSWORD_RECOVERY`; an authenticated session alone remains insufficient. No second exchange, timer, local-storage permission flag or new callback was added.

There are two existing URL-cleanup operations: the installed Auth SDK's `_getSessionFromURL` removes `code`/`flow_id` with `history.replaceState` after a successful automatic PKCE exchange; the application's `finish` callback invokes `cleanRecoveryUrl` and `history.replaceState` as well. Cleanup does not revoke authorization and must not be used as proof of an invalid link. No application code calls `exchangeCodeForSession`; the default singleton browser client performs the exchange automatically. The reset component's effect has no changing dependencies, and cleanup only unsubscribes; remounting does not erase the shared recovery proof.

Temporary development diagnostics use fixed labels only for code detection, verifier-cookie presence, PKCE HTTP request start/success/failure, recovery event/session, URL cleanup and ready/invalid states. Existing fixed failure diagnostics explain rejection. The fetch observer is installed only in development; it never logs request bodies, headers, URLs, SDK errors or credential values and never initiates a second request. Diagnostics can be removed after the real same-browser retry; they are disabled in production.

Regression coverage includes the formerly failing same-session replay and a remount with a clean URL. The browser regression awaits the **actual installed SDK's registered visibility listener** without exposing its session payload, and asserts that the form remains visible, the URL stays clean and the exchange count remains one. Auth responses in these automated tests are synthetic; they are not real Supabase recovery tests. A real localhost email-link retry remains required to confirm the reported instance. No real account, hosted configuration or email template is modified by these tests.

Follow-up verification passed: counterfactual unit test with the previous unconditional SIGNED_IN invalidation fails (`invalid` instead of `ready`); corrected tests pass. Desktop Chromium and mobile-sized WebKit pass EN/DE in all three production site modes. A separate actual Next development browser run passes EN/DE with Strict Mode and asserts exactly one exchange plus the development `Same recovery session reaffirmed` diagnostic and no invalid state after cleanup. TypeScript, ESLint, authentication-form/recovery/logging regressions and the standard production build pass. The first isolated build had a transient next/font error; an unchanged retry succeeded without font or configuration changes. Real Supabase email-link testing and real iPhone/PWA testing were not performed.

Files changed in this follow-up: `src/lib/auth/recovery.ts`, `src/lib/supabase/client.ts`, `src/components/auth/PublicResetPasswordForm.tsx`, `scripts/test-password-recovery.cjs`, `scripts/test-password-recovery-browser.cjs`, and this document. Middleware, form submission/RPCs, hosted settings and templates were not changed in this follow-up.

Deployment: restart localhost to load the changed client module and request a fresh link in the same browser. Production requires the usual application deployment after review; no SQL, Supabase URL, email-template, SMTP or environment changes are required. Nothing is automatically deployed.

---

# Password recovery investigation — December 2026

## Confirmed defects and scope of evidence

The middleware calls `supabase.auth.getUser()` before rendering the localized reset page. A stale login session can cause the installed `@supabase/auth-js` client to call `_removeSession()`. That method removes **both** the stale session and **all pending PKCE verifiers**. The SSR cookie adapter forwards these deletions to the browser. The application's additional `clearSupabaseAuthCookies` independently deleted every `sb-*` cookie, including verifier cookies. A perfectly fresh recovery email therefore fails when its requesting browser also has an invalid old session: the callback cannot exchange its code after middleware removes the verifier.

The fix filters verifier-cookie **deletions** from the middleware SDK cookie adapter and excludes verifiers from its additional stale-cookie cleanup. Session removal remains enabled. Middleware never exchanges authorization codes; the browser recovery callback still consumes the verifier, and explicit logout still removes it through the ordinary Supabase client. Preserving an independent verifier does not authenticate a user: Supabase must still validate the single-use code, expiry and matching verifier.

The reset observer also relied solely on receiving a transient `PASSWORD_RECOVERY` event after component subscription. A browser singleton that completed initialization earlier could have a valid recovery session that the observer nevertheless rejected. The browser client now installs one early, synchronous recovery-event observer. The reset component accepts only a matching recovery-event session, never an ordinary `SIGNED_IN` or persisted login session. The early observer keeps proof only in memory, clears it on a different sign-in or sign-out, while retaining it for a same-session SIGNED_IN replay, and never persists or logs token material. No extra authorization-code exchange was added.

These are reproduced application failure paths, not proof that either caused a particular private production link to fail. No real production recovery link, account or Auth log was available for this investigation. Do not call the production incident resolved until an authorized fresh recovery attempt passes after deployment.

## Lifecycle

1. The localized forgot-password form submits email/locale to `/api/auth/forgot-password` using the existing same-origin request protection.
2. Server validation normalizes the email. `consume_auth_form_budget` runs before `auth_form_account_exists`. Both remain private, service-role-only RPCs. Guest/customer records are not substituted for Auth accounts.
3. A known account invokes `resetPasswordForEmail` on the existing SSR cookie-backed client. Its verifier is written through Next's route-handler cookie store. Accepted requests and outcomes remain unchanged; acceptance is not inbox-delivery confirmation.
4. The hosted recovery template must use `{{ .ConfirmationURL }}` for the current PKCE implementation. Supabase verifies the email token and redirects to the requested localized reset page with a single-use authorization code.
5. Middleware performs session maintenance, now preserving pending verifier cookies. Locale rewrites retain query parameters, and the reset route remains accessible in live, coming-soon and under-construction modes.
6. The existing browser singleton automatically exchanges the code once against Supabase. There is no competing callback endpoint or manual second exchange. Initialization errors are retained for diagnostics instead of being discarded by a session-only lookup.
7. A verified recovery session displays the existing form. Submission is guarded against invalid states and simultaneous duplicate submissions. `auth.updateUser({password})` updates the password; successful completion signs out and opens the localized login page. Callback parameters are removed from the address bar.

## Cookies and domain

The SSR SDK's verifier cookies are browser-readable by design (the existing browser callback exchanges the code), host-only, `Path=/`, `SameSite=Lax`, with the installed SDK's default 400-day maximum age. Supabase's short-lived, single-use recovery code remains independently enforced; a verifier cookie is never sufficient authorization. This code does not explicitly set the Secure flag, and that flag was not verified on a real production recovery response. They are not HttpOnly session-proof cookies. No cookie-domain expansion, PKCE disabling, expiry extension or security-policy changes were introduced. The integration test checks that the real Next route response stores an unexpired verifier cookie with the expected path/host/SameSite attributes. It uses local HTTP, so it cannot establish production Secure-cookie flags or the production response's Set-Cookie behavior. Those require a fresh authorized browser request on the deployed site; inspect **attributes and cookie presence only**, never copy values.

Read-only public production HTTP checks on December 6, 2026: both `/en/reset-password` and `/de/reset-password` return 200 on `https://1200hairstudio.ch`; corresponding www URLs return 308 directly to the canonical localized path. No recovery codes were used. These checks do not validate hosted Supabase redirect configuration or email contents. Authenticated Management API access was not available, so hosted settings were not independently inspected or modified.

## Safe diagnostics

Browser warnings contain fixed labels only:

- `Password recovery: expired or consumed link` — Supabase reports an expired/missing flow or expired OTP. Supabase does not reliably distinguish expiration from an already consumed link; do not invent that distinction.
- `Password recovery: missing PKCE verifier` — callback code exists but no verified recovery session was established and the SDK did not perform a valid exchange.
- `Password recovery: code exchange failed` — initialization/exchange failed for another reason.
- `Password recovery: missing recovery session` — no valid recovery evidence.
- `Password recovery: invalid link` — provider callback error.

Vercel middleware logs `Session cleanup: preserved pending PKCE verifier` when the SDK attempts to delete verifier cookies during session maintenance. No tokens, codes, URLs, email addresses, passwords, SDK messages, stacks or cookie values are logged. Existing server form diagnostics still distinguish budget/RPC failures and provider acceptance/failure.

## Deployment and manual Supabase checks

No SQL migration, environment change, SMTP change, Google reauthorization or new callback is required for these fixes. Review and deploy the application normally; nothing in this task deploys automatically.

In Supabase Dashboard → Authentication → URL Configuration, verify manually:

- Site URL: `https://1200hairstudio.ch`.
- Redirect URLs: `https://1200hairstudio.ch/en/reset-password` and `https://1200hairstudio.ch/de/reset-password`.
- Keep existing approved login/signup redirects. Retain only intentionally supported local/preview origins; their exact origin must match the browser requesting recovery. Do not replace all configuration or introduce broad wildcards.

Authentication → Email Templates → Reset Password: verify the existing branded CTA uses `{{ .ConfirmationURL }}`. Do not replace it with `.SiteURL`, strip the verification parameters, or manually paste a private generated link. Confirm Signup is unrelated and should not change. Hosted settings/templates were **not** changed here.

After deployment, an authorized owner should request a fresh link in each language and open it in the requesting browser. Also test a browser with a stale login cookie. Confirm the form, password update, logout and subsequent login with the updated password. Use a disposable authorized account; do not change a real customer's credentials. Report only fixed diagnostic labels/outcomes, never links or tokens.

## Cross-device recovery and link scanners

PKCE fundamentally needs the requesting browser's verifier. A separate browser, Gmail in-app browser, Safari versus an installed PWA, or a device with isolated cookie storage cannot complete this flow. A second-browser test should reject the link; it is not evidence of full cross-device support. The existing same-browser email instruction remains accurate. Clearing cookies, changing hostnames, overwriting pending verifier state with another flow, and opening an old/consumed email can also invalidate recovery.

For genuine cross-device support, Supabase documents a supported **token-hash verification** alternative: an application-owned recovery landing URL containing `{{ .TokenHash }}` and `type=recovery`, followed by `verifyOtp({token_hash, type:'recovery'})`. This is a different email-token proof, not an instruction to disable PKCE globally. A secure implementation should keep a fixed/allowlisted localized destination, verify only the recovery type, establish the receiving browser's session through the SSR cookie adapter, and reject ordinary login sessions as reset proof.

Email scanners can consume the current direct Supabase single-use verification URL before the user opens it. There is no evidence that this occurred in the reported incident. For a token-hash rollout, an application GET should render a confirmation screen **without consuming the token**; an explicit user POST should verify it. Keep tokens out of logs, Analytics, referrers and cached HTML, and rate-limit verification. This reduces GET-prefetch consumption but cannot promise protection from scanners that actively submit forms.

**Do not change the hosted template to TokenHash yet:** this task evaluates that alternative but does not add its verification endpoint. A template-only change would break recovery. Implement and test the explicit verification step first, then obtain approval for the coordinated hosted-template change. See [Supabase PKCE flow](https://supabase.com/docs/guides/auth/sessions/pkce-flow), [password recovery](https://supabase.com/docs/guides/auth/passwords) and [email templates/prefetching](https://supabase.com/docs/guides/auth/auth-email-templates).

## Verification boundaries

Automated tests use synthetic accounts, credentials, recovery codes and a local mock Auth API. They never contact hosted Supabase, send email or modify production data. The actual SDK and a standard Next production build exercise cookies, S256 exchange, middleware stale-session handling, both locales and all three site modes. Tests cover missing verifiers in a fresh browser, invalid/expired/used-link responses, ordinary-session rejection, password mismatch, password update/sign-out and mocked login with the updated password.

Desktop Chromium and WebKit browser automation can verify application behavior, but WebKit is not a real iPhone Safari or installed iOS PWA. Real Gmail link opening, scanner behavior, real expired/consumed Supabase tokens, actual password changes/login and iPhone/PWA cookie isolation require authorized manual verification. No production success is claimed on the strength of mocked tests.

## Results for this change

- `npm run test:auth-forms`, `node scripts/test-password-recovery.cjs`, `node scripts/test-production-logging.cjs`, `node scripts/test-site-mode.cjs`, `node scripts/test-site-urls.cjs` and the Auth HTML template validator passed.
- `npx tsc --noEmit`, `npm run lint` and the standard `npm run build` passed. Lint/build retain three pre-existing image-optimization warnings in unrelated admin components.
- `scripts/test-password-recovery-browser.cjs` passed all six locale/site-mode combinations in desktop Chromium and all six in mobile-sized WebKit. Supabase responses are synthetic. Login uses the actual login form and SDK against the fake Auth service; its account landing page is stubbed because no real customer profile is created.
- `scripts/test-production-recovery-redirect.cjs` passed both languages against the deployed public site with every remote mutation blocked. It now tests the current server form endpoint rather than the obsolete direct-browser `/recover` assumption. The form response is fulfilled locally; only public routing and deployed UI were checked against production.
- The original middleware was separately reproduced deleting a synthetic verifier on a stale-session error. The new regression preserves fixed, chunked and per-flow verifier cookie names, including SDK-requested deletions.
- No real recovery email, production password update/login, iPhone Safari or installed PWA test was performed. Cross-browser PKCE rejection is expected and was explicitly tested.

Changed files for this investigation: the browser Supabase client, Supabase middleware, recovery observer and reset form; the password recovery unit/browser tests, read-only production recovery test, URL-test fixture; this document. The URL-test fixture now supplies synthetic email/phone fields required by existing branding code; no Gmail implementation changed. Pre-existing Calendar UX edits in the worktree were left intact.
