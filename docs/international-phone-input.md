# International phone input presentation

The shared `InternationalPhoneInput` uses the existing `AdminSelect`; it does not add a second dropdown or change server validation, SMS eligibility, consent, or persistence rules.

## Causes and changes

The previous country trigger showed ISO text, while its adjacent input displayed the complete E.164 value again. A fixed-width selector and nested two-column email/phone grid squeezed the national number inside the New Appointment customer column. Viewport breakpoints did not account for narrow columns on large screens.

The updated control displays a local SVG flag and calling code. `phone-presentation.ts` formats the national portion without a duplicated calling code, stripping formatting-only trunk prefixes while retaining significant zeros (for example Italy). `parseContactPhone` remains authoritative and now explicitly checks possibility, numbering-plan validity and the E.164 15-digit ceiling. Invalid drafts show localized blur feedback; registration and sends validate again server-side. Valid values passed to `onChange` and the optional hidden named form field remain E.164; invalid or ambiguous drafts remain available for existing validation/correction. Formatting occurs on blur or international paste, so normal typing does not fight the caret.

A CSS container query stacks the country selector above the number below 320px of available control width. Wider controls share one row and a subtle separator. The editable number uses 16px text to avoid iOS input-focus zoom. Country names and calling codes remain available to assistive technology, with decorative flags hidden from screen readers. The dropdown retains its existing portalled, searchable, keyboard-accessible behavior.

## Consumer audit

- Admin New Appointment: name, email and phone each occupy the full customer column. Existing appointment editing does not expose an editable phone field, so no new editing functionality was added.
- Public booking: the same details step serves guest and registered customers; phone and email span the form width.
- Registration: existing full-width phone placement retained; multi-control wrapper is no longer an implicit HTML label.
- Customer account/profile editing: account phone identity is read-only in the name editor; the native verification panel uses this full-width shared control for verified replacements. See [native-phone-verification.md](native-phone-verification.md).
- Admin customer editing: shared control retained in its existing vertical form; registered identity numbers are read-only and show Auth-derived verification status. Guest correction remains editable. Customer creation through New Appointment uses the same control.
- Admin SMS test recipient: uses the same phone control and retains its localized recipient label and E.164 request payload.

No customer data is corrected automatically. Existing explicit phone-correction and SMS controls remain unchanged.

## Assets

`public/flags/` contains the 245 supported countries from flag-icons 7.6.0, MIT licensed. See its README and LICENSE. AC and TA map to the upstream `sh-ac` and `sh-ta` assets. No runtime CDN, flag API, dependency installation, or emoji is used. Next Image serves these unoptimized SVGs directly, preserving their 4:3 view boxes; decorative images load lazily.

## Local verification

- `node scripts/test-phone-presentation.cjs`: Swiss, Macedonian, German, Austrian, Italian and US formatting; E.164 round trips; domestic prefixes; significant zeros; ambiguous/invalid input; complete SVG inventory and unsafe-content checks.
- `npm run test:dropdowns-ui`: actual shared control and actual registration, public booking details, account editing and AdminAppointmentsView components. Server actions/HTTP are synthetic. EN/DE at 320, 360, 375, 390, 414, 480, 640, 768, 1024, 1280, 1440 and 1920px. Additional phone fixtures exercise 180–480px containers inside a desktop viewport, international paste, national editing/deletion, flags, significant zeros, full-number visibility and E.164 FormData.
- Run the same browser suite with `WEBKIT=1` for Playwright WebKit.
- `npm run test:sms`, `npm run test:sms-appointments`, `npm run test:sms-ui`, `npm run test:sms-appointments-ui` preserve mocked/local test boundaries. They never send messages or write hosted records.
- `npx tsc --noEmit`, `npm run lint`, `npm run build`.

Browser test dependencies may be supplied through `ESBUILD_MODULE_PATH` and `PLAYWRIGHT_MODULE_PATH`. `RECOVERY_BUILD_DIR` supplies compiled application CSS; `DROPDOWN_CSS_PATH` may instead point to freshly compiled global CSS. Harnesses also serve the component's bundled CSS module and local SVG assets. `DROPDOWN_PREVIEW_DIR` enables screenshots.

Browser automation does not establish physical iOS/Android device or installed-PWA verification. No environment, schema, hosted configuration or deployment changes are required.

## Modified / added files for this UI task

- `src/components/forms/InternationalPhoneInput.tsx`
- `src/components/forms/InternationalPhoneInput.module.css` (new)
- `src/lib/phone-presentation.ts` (new)
- `src/components/admin/AdminSelect.tsx` (integrated trigger style and external description support)
- `src/components/admin/AdminAppointmentsView.tsx`
- `src/components/admin/AdminCustomersView.tsx`
- `src/components/admin/SmsSettings.tsx`
- `src/components/auth/PublicRegisterForm.tsx`
- `src/components/home/BookingSectionClient.tsx`
- `src/components/account/CustomerAccountView.tsx`
- `public/flags/*.svg`, `public/flags/LICENSE`, `public/flags/README.md` (new local assets)
- `scripts/test-phone-presentation.cjs` (new)
- `scripts/test-dropdowns-browser.cjs`
- `scripts/test-sms-browser.cjs`
- `scripts/test-sms-appointment-browser.cjs`
- `package.json` (`test:phone`)
- `docs/international-phone-input.md` (new)
- `docs/dropdown-standardization.md` (country presentation description)

Existing uncommitted changes from earlier tasks are preserved; the list above describes this task rather than every dirty file in the checkout.

Representative screenshots are stored outside the repository in `/Users/ezhermemeti/.codex/recovery-verification/phone-input-previews/`: `before/en-320.png`, `before/en-1440.png`, `after/en-320.png`, `after/en-1440.png`. Before images preserve the earlier full-page captures; after images focus on the viewport and scroll the modal back to its customer details. All values are synthetic.

### Verification result

Completed successfully: phone presentation/assets; SMS provider/worker/API/local-live mocked regressions; appointment SMS and email-safety regressions; i18n and translation validation; authentication form regressions; EN/DE shared/public/account/appointment form matrix in Chromium and WebKit; separate actual admin customer editing matrix in both engines; SMS settings and appointment SMS controls at all 12 widths in both engines; TypeScript; ESLint; standard production build.

ESLint retains three pre-existing `@next/next/no-img-element` warnings in SelectedWorkManager and SiteSettingsServicesManager. The production build ran in an isolated checkout with synthetic Supabase configuration and SMS disabled, leaving the existing local development server and real credentials untouched. Expected unavailable-settings messages during prerendering reflect that synthetic configuration. No physical mobile devices or installed PWA were tested. No messages, appointments or hosted writes were performed.
