# Shared dropdown standardization

## Single implementation

`src/components/admin/AdminSelect.tsx` remains the existing shared implementation.
Its name/import path is retained for backward compatibility; public/customer
forms reuse it with `variant="public"`. No second dropdown component, UI library,
new dependency, database migration or environment variable is introduced by this
UI task. Previously pending SMS work is preserved.

The audit found **eight native select elements in five components**. All eight
were replaced. `src/` now contains no native `<select>` elements; the only listbox
implementation is `AdminSelect`. There was no second standalone custom dropdown
to delete, so no production files were removed.

## Migrated controls

| Component | Selection controls |
|---|---|
| `forms/InternationalPhoneInput.tsx` | Country calling code |
| `admin/SmsSettings.tsx` | Test type, test language, history status, history type |
| `admin/twilio-finance/TwilioFinancePanel.tsx` | Six/twelve months or selected spending period |
| `admin/integrations/CalendarIntegration.tsx` | Studio event language |
| `admin/integrations/CustomerCalendarSettings.tsx` | Customer calendar reminder interval |

The shared phone input is used by admin appointment creation, admin customer
editing, registration, public/guest/registered booking and customer profile
editing. Admin call sites explicitly use the admin theme. The collapsed country
control uses local SVG flags and calling codes; the expanded list shows flags,
localized country names and calling codes, with search by name, calling code or
ISO code. National number presentation and container-responsive stacking are
documented in [international-phone-input.md](international-phone-input.md).
Normalization, allowed SMS countries, default Switzerland behavior, ambiguous
historical-number handling and explicit customer-phone correction remain in the
existing phone/SMS services.

### Existing consumers inheriting the improvements

- AdminAppointmentsView, AdminAvailabilityCalendar, AdminCustomersView
- AdminEmailHistoryView, AdminMarketingView, AdminPromotionsView
- AdminSettingsView, AnnouncementsManager, CheckoutDialog
- FinancialReportsPanel, LoyaltySettingsManager, MarketingAudienceReview
- FinanceOverview, FinanceTransactions, RegisterManager, SalesManager
- RecurringBookingManager (admin/customer flows)

Together with the five migrated components, there are 22 direct consumers of the
same component. Their existing values, option data and onChange handlers remain.
Numeric native-select consumers still explicitly convert strings to numbers.

## Shared capabilities and accessibility

Existing controlled value/onChange, label, placeholder, disabled, error,
searchable and className props remain supported. Additions are optional:

- `defaultValue`, `name`, `required` and native form reset/serialization support.
  A visually hidden validation input participates in native constraint validation;
  there is no hidden native select. Invalid submissions focus the visible trigger
  and announce a localized error.
- Per-option icon, compact selected label and extra search text; disabled options.
- Public/admin theme variants, compact trigger, loading/empty states and optional
  clear selection. Clear is keyboard reachable and unavailable for required fields.
- Labelled combobox/listbox/option roles, expanded/selected/disabled/invalid states,
  active-descendant navigation and error descriptions.
- Arrow keys skip disabled options; Enter/Space select; Escape closes only the
  dropdown and restores trigger focus. Home/End and initial-character selection
  support select-only controls. Search remains editable, including spaces and
  caret Home/End. Tab leaves a portalled search in normal field order.
- Search focus waits for the positioned menu to be visible. Opening visibility is
  immediate while opacity/transform animate, avoiding WebKit rejecting focus on a
  hidden element. Closing still fades, with reduced-motion CSS disabling motion.

Menus portal to document.body, beyond clipping/transform ancestors. Computed
trigger typography is carried into the portal, preserving fonts scoped to the admin
layout. Existing explicit placeholders still pass through the same localization
utility. Their fixed
position is measured from the trigger, clamped to the visual viewport, flipped
above when appropriate, and updated on scroll/resize. Lists are bounded/scrollable;
labels wrap in the menu. Collapsed long labels use the existing ellipsis treatment
with complete text and a title, rather than overflowing neighboring fields. A
menu closes if its anchor scrolls entirely out of its clipped container.

Pointer/outside-focus handlers recognize the portal as part of the control.
Selection restores focus; Escape does not close the parent dialog. Option pointer
down preserves search focus, while native panning remains governed by touch-action
as specified by [W3C Pointer Events](https://www.w3.org/TR/pointerevents/latest/).
No body scroll-lock, modal redesign, polling or external positioning dependency
was added.

## Intentional exceptions

These are not competing dropdowns and were deliberately preserved:

- `LanguageSwitcher`: DE/EN navigation buttons, including locale persistence and
  independent admin language behavior.
- `DateTimePicker` and native date/time inputs: specialized calendar/time controls.
- Public booking service cards, date choices and available-time buttons: existing
  step-based booking interactions.
- Segmented customer filters, tabs, device selectors and notification toggles:
  button/radio/checkbox groups, rather than dropdown menus.
- Navigation, notification-center dialogs and account/action menus: navigation
  or action interfaces, not form selection controls.

## Verification

The real shared component is tested in React Strict Mode in Chromium and WebKit,
English and German, at 320, 390, 768 and 1440 pixels. Tests cover controlled and
default values, required validation, FormData, reset, disabled/loading/empty states,
search/clear, disabled-option skipping, Enter/Space/Arrow/Home/End, focus restoration,
Tab order, outside closing, long labels, portal clipping, flipping, viewport bounds,
scrolling modal alignment, reduced motion and touch selection.

The same browser suite mounts the actual New Appointment component and verifies
customer selection, a Macedonian historical-phone correction, explicit save,
service/time selection and independent email/SMS flags in a mocked create action.
It also mounts the actual registration form, guest/registered booking-details step
and account profile view, verifying country selection and unchanged E.164 output.
Only test-bundle exports expose internal presentation functions; production exports
and application endpoints are unchanged. Profile ancillary widgets are stubbed;
API/action boundaries are synthetic. No customer accounts, appointments or messages
are created by these tests.

Updated existing UI regressions exercise SMS/history filters, financial periods,
Studio Calendar language and Customer Calendar reminder settings using the custom
combobox rather than Playwright's native selectOption API. Existing auth, booking,
SMS, localization and financial-report calculation tests remain applicable.

Commands (using the existing external esbuild/Playwright/PGlite test setup):

```sh
npm run test:dropdowns-ui
npm run test:sms-ui
npm run test:sms-appointments-ui
npm run test:twilio-finance-ui
node scripts/test-google-calendar-browser.cjs
npm run test:customer-calendar-ui
npm run test:i18n
npm run test:auth-forms
npm run test:sms
npm run test:twilio-finance
npm run validate:translations
npx tsc --noEmit
npm run lint
npm run build
```

`WEBKIT=1` selects WebKit in the browser suites. Browser scripts accept their
existing tooling module-path variables. `RECOVERY_BUILD_DIR` points most suites
to production CSS in an isolated build; Calendar suites use `CALENDAR_BUILD_DIR`.
The new suite optionally accepts `DROPDOWN_CSS_PATH` for actual PostCSS-compiled
application CSS and `DROPDOWN_PREVIEW_DIR` for screenshots.

Production build validation uses a separate copy with synthetic Supabase settings
and notification delivery disabled, retaining standard lint/type checks. Existing
image lint warnings are unrelated. Physical iPhone Safari, installed PWA and
screen-reader hardware sessions were not available; WebKit/touch simulation does
not certify those environments. No hosted settings, data, deployment or commit
are changed by this task.

## Files changed for this task

- `src/components/admin/AdminSelect.tsx`
- `src/components/forms/InternationalPhoneInput.tsx`
- `src/components/admin/AdminAppointmentsView.tsx`
- `src/components/admin/AdminCustomersView.tsx`
- `src/components/admin/SmsSettings.tsx`
- `src/components/admin/twilio-finance/TwilioFinancePanel.tsx`
- `src/components/admin/integrations/CalendarIntegration.tsx`
- `src/components/admin/integrations/CustomerCalendarSettings.tsx`
- `messages/en.json`, `messages/de.json`
- `scripts/test-dropdowns-browser.cjs` (new)
- `scripts/test-sms-browser.cjs`
- `scripts/test-sms-appointment-browser.cjs`
- `scripts/test-twilio-finance-browser.cjs`
- `scripts/test-google-calendar-browser.cjs`
- `scripts/test-customer-calendar-browser.cjs`
- `package.json` (test command only)
- `docs/dropdown-standardization.md` (new)

No production file was removed. No SQL, credential, environment configuration,
notification provider, financial calculation or authentication changes are part
of this dropdown refactoring.
