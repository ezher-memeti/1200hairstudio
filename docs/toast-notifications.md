# Global action notifications

## Architecture and design

`ToastProvider` is mounted once in `src/app/layout.tsx`, inside the existing next-intl provider. The client-only external store lives outside page and form lifetimes. `useSyncExternalStore` uses stable snapshots and an empty server snapshot; subscriber notifications are batched into a microtask. Effects publish action-state changes; no render or insertion-effect updates are introduced.

The viewport is fixed at the top right, including mobile/PWA safe-area insets, with a responsive maximum width of 380px. It uses existing surface, foreground, border, accent, success/error and font tokens, 3px corner treatment, Lucide icons, no decorative shadows, a close button and subtle five-second countdown. Warning and info tokens alias existing palette values rather than adding colors.

Each toast has a five-second lifetime, followed by a 180ms exit transition. The newest appears first; identical active notifications are deduplicated. Closing dialogs or client-side navigation does not clear the store. Full browser reloads do not persist transient notifications. Reduced-motion preferences disable entry/exit/progress animation. Toasts do not move layout or steal focus.

Native `<dialog>` elements occupy the browser top layer. The single viewport moves into the active modal's DOM subtree to avoid native inertness, and uses a manual Popover API top-layer entry where available. This keeps messages and dismissal controls above both native dialogs and ordinary overlays. Older browsers without the Popover API retain the fixed/z-index fallback; full top-layer behavior requires a modern browser. Dialog open/close observation is DOM-only; no polling or network requests are added.

## API

```tsx
import { toast } from '@/lib/notifications/toast';

// Call only after the corresponding operation has succeeded.
toast.success(translatedMessage);
toast.error(translatedSafeError);
toast.warning(translatedWarning);
toast.info(translatedQueuedStatus);

// Optional title, description, or an explicit deduplication identity.
const id = toast.info(translatedMessage, { title: translatedTitle, id: 'operation-name' });
toast.dismiss(id);
```

Use the existing next-intl translation functions for message content. Titles, region labels and close labels use the bilingual `toast` namespace. Structured action results retain their explicit success/error kind. Legacy untyped feedback uses `actionToastTone` for presentation only; unknown strings remain informational, so an ambiguous message is never assumed successful. Prefer an explicit tone for new integrations. Queued/accepted provider jobs are informational and do not claim final delivery.

`useActionToast` observes a single existing action-state value. `useActionToastMap` observes independent section notices without replaying unchanged sections. This preserves existing state, validation and server-action logic while avoiding modal-specific inline banners. Direct calls after confirmed booking/financial success survive immediate dialog closure.

Known raw SQL/provider diagnostics, credential markers, JWTs and sensitive callback query parameters are suppressed by `safeToastText`; a localized generic title remains. React renders text, never injected HTML. There is no analytics, console logging, local storage, service-role credential access or external notification service in this system.

## Migrated functionality

- Admin business/booking/notification/security settings, loyalty, homepage content, services, selected work, contact settings, announcements and promotions.
- Admin appointment create/edit/remove/status/receipt actions, availability calendar/day/range management, business hours and recurring booking actions.
- Admin marketing templates/campaign actions and recipient-review results via their existing parent result channel.
- Checkout, refunds, register actions, financial reports, finance view errors and receipt email results; Twilio financial action errors.
- Google Calendar actions (including compact appointment controls), customer Calendar settings/actions, SMS settings/tests/preferences and push configuration/testing feedback.
- Notification-center missing-target feedback; language preference action failure.
- Public booking action errors and confirmed-booking success; account and token-based booking rescheduling/cancellation.
- Public/admin login, registration, customer profile and marketing preferences, password-recovery action outcomes.

## Intentionally preserved inline content

- Shared select/date input validation and password-recovery OTP/password field errors, including same-password, weak-password and mismatch errors. Their ARIA descriptions remain connected to the actual fields.
- Password-recovery stage instructions, resend/verification cooldowns and masked email; registration's login/reset links for existing accounts.
- Full booking confirmation/management details and appointment reference information.
- Persistent dirty/saved indicators, connection/permission/provisioning states, processing/loading/empty states and financial balances/history.
- Integration configuration warnings, reconnect/uncertain-provisioning recovery instructions, explicit destructive/charge confirmations, SMS eligibility/consent restrictions and low-balance/FX/reconciliation warnings.
- Initial page/data-load error panels and actionable retry controls (including notification-center load errors and SMS initial configuration failure).
- Read-only historical calendar indicators, notification/delivery history and recorded provider errors in intentional diagnostic views.
- Analytics consent's screen-reader announcement and privacy controls; the standalone unsubscribe confirmation/invalid-link page.

These are persistent context, field validation or safeguards, not duplicated transient action banners. No security, booking, delivery, finance or consent policy was changed.

## Verification

`npm run test:toasts` checks SSR isolation, a single root provider, immutable ordering, active deduplication, subscriptions, dismissal/removal, safe diagnostic suppression, tone fallback and bilingual labels.

`npm run test:toasts-ui` renders the actual provider and hooks under React Strict Mode. Chromium and WebKit cover EN/DE at 320, 375, 390, 430, 768, 1024 and 1440px: appearance, right/top bounds, no page overflow, manual/keyboard dismissal, newest-first stacking, five-second expiry, reduced motion, navigation/scroll persistence, ordinary overlays, native modal interaction and opening another modal while a notification already exists.

Additional actual-component suites use mocked HTTP/server actions for settings, SMS, push, Calendar and customer Calendar behavior. Existing auth, marketing, i18n, appointment and email-safety tests exercise unchanged business boundaries. No real accounts, appointments, messages, billing operations or hosted writes are used. Physical iOS/Android devices and installed PWAs require manual verification; browser WebKit is not a physical Safari claim.

Browser dependencies may be supplied via `ESBUILD_MODULE_PATH` and `PLAYWRIGHT_MODULE_PATH`; `TOAST_CSS_PATH` points to compiled global CSS, and `TOAST_PREVIEW_DIR` optionally captures screenshots. Existing browser harnesses now mount the real root notification viewport and load its bundled CSS module; their action assertions target the toast layer instead of removed inline banners.

No environment variables, dependencies, database changes or hosted configuration are required. Normal application deployment is required to publish these local changes; no deployment is performed by this task.

## Changed files

- `docs/toast-notifications.md`
- `messages/de.json`
- `messages/en.json`
- `package.json`
- `scripts/test-admin-content-browser.cjs`
- `scripts/test-admin-push-browser.cjs`
- `scripts/test-customer-calendar-browser.cjs`
- `scripts/test-customer-calendar-ux-browser.cjs`
- `scripts/test-google-calendar-browser.cjs`
- `scripts/test-password-recovery-browser.cjs`
- `scripts/test-sms-browser.cjs`
- `scripts/test-toasts-browser.cjs`
- `scripts/test-toasts.cjs`
- `src/app/layout.tsx`
- `src/components/account/AccountBookingActions.tsx`
- `src/components/account/AppointmentCalendarAction.tsx`
- `src/components/account/CustomerAccountView.tsx`
- `src/components/account/CustomerCalendarSection.tsx`
- `src/components/admin/AdminAppointmentsView.tsx`
- `src/components/admin/AdminAvailabilityCalendar.tsx`
- `src/components/admin/AdminCustomersView.tsx`
- `src/components/admin/AdminMarketingView.tsx`
- `src/components/admin/AdminPromotionsView.tsx`
- `src/components/admin/AdminSettingsView.tsx`
- `src/components/admin/AnnouncementsManager.tsx`
- `src/components/admin/BusinessHoursManager.tsx`
- `src/components/admin/CheckoutDialog.tsx`
- `src/components/admin/ContactSettingsManager.tsx`
- `src/components/admin/FinancialReportsPanel.tsx`
- `src/components/admin/HomepageContentManager.tsx`
- `src/components/admin/LoginForm.tsx`
- `src/components/admin/LoyaltySettingsManager.tsx`
- `src/components/admin/SelectedWorkManager.tsx`
- `src/components/admin/SiteSettingsServicesManager.tsx`
- `src/components/admin/SmsSettings.tsx`
- `src/components/admin/finance/FinanceOverview.tsx`
- `src/components/admin/finance/FinanceReceipts.tsx`
- `src/components/admin/finance/RegisterManager.tsx`
- `src/components/admin/finance/SalesManager.tsx`
- `src/components/admin/integrations/CalendarIntegration.tsx`
- `src/components/admin/integrations/CustomerCalendarSettings.tsx`
- `src/components/admin/notifications/NotificationCenter.tsx`
- `src/components/admin/push/PushNotifications.tsx`
- `src/components/admin/twilio-finance/TwilioFinancePanel.tsx`
- `src/components/auth/PasswordRecoveryForm.tsx`
- `src/components/auth/PublicLoginForm.tsx`
- `src/components/auth/PublicRegisterForm.tsx`
- `src/components/booking/BookingManagementView.tsx`
- `src/components/home/BookingSectionClient.tsx`
- `src/components/layout/LanguageSwitcher.tsx`
- `src/components/notifications/ActionFeedback.tsx`
- `src/components/notifications/ToastProvider.module.css`
- `src/components/notifications/ToastProvider.tsx`
- `src/components/recurring-bookings/RecurringBookingManager.tsx`
- `src/components/sms/SmsPreferenceControl.tsx`
- `src/lib/notifications/toast.ts`
- `src/styles/colors.css`

## Completed verification results and limitations

- Passed: TypeScript, ESLint (three existing `no-img-element` warnings), standard production build and all 63 static pages using synthetic Supabase configuration with SMS disabled.
- Passed: toast store, Chromium/WebKit toast UI, SMS settings UI, admin push UI, admin Calendar UI, customer Calendar UI in Chromium/WebKit and customer Calendar UX in Chromium.
- Passed: real Next.js recovery pages against a synthetic local Auth/PostgREST API, EN/DE in live, coming-soon and under-construction modes, including same/weak password errors, update/login and replay/expiry cases. This is not a real Supabase account or email test.
- Passed: i18n, translation validation, auth-form validation, marketing test/campaign mocks, appointment SMS and email-safety regressions.
- The broad admin-content browser harness passed campaign toggle behavior, all six editors across all four UI/content-language combinations, successful/failed save retention, keyboard interaction and independent language persistence. Its later header-at-320px overflow assertion still fails. The same assertion was reproduced with the toast viewport removed, confirming it is independent of this notification layer; unrelated header code was not changed. The remaining broad navigation assertions after that failure were not executed.
- Physical mobile devices and installed PWAs were not tested. No deployment, commit, hosted database/configuration changes or real notifications occurred.

Representative toast screenshots: `/Users/ezhermemeti/.codex/recovery-verification/toast-previews/en-390.png` and `de-320.png`. Detailed test outputs are in `/Users/ezhermemeti/.codex/recovery-verification/toast-results/`.
