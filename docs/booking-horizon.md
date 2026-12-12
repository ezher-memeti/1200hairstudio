# Customer booking horizon

## Confirmed causes

The admin save action validates 1–730 days, then `updateAdminSetting("booking", input)` upserts `public.admin_settings`, keyed by `settings_key = 'booking'`. The serialized JSON field is `settings_value.maximum_booking_horizon_days`. The runtime normalizer maps this to `maximumHorizonDays`.

The date generator stops at whichever limit comes first: its `count` or `horizonDays`. Homepage availability passed `count: 10`; account and token-based guest rescheduling passed `count: 14`. Thus changing the database horizon to 60 could not expose the full permitted date range. Customer backend policy already enforced the saved horizon; the UI generation caps were the conflicting restrictions.

The save action previously invalidated only `/admin/settings`. It now also invalidates the root layout so cached public/localized views are invalidated after a successful save. Runtime settings use React request memoization, not a persistent cross-request settings cache.

A read-only check of the project configured in local `.env.local` returned **25** days during this investigation. This does not establish the current value in another deployment's project, or whether an earlier save to 60 occurred. Hosted settings were not changed. Persistence and refresh behavior were verified using the actual save/serialization/runtime code with an in-memory Supabase boundary.

## Behavior and propagation

`admin_settings` → `normalizeAdminSetting` / `getRuntimeSettings` → `getBookingSettings` → shared `booking/horizon.ts` → homepage availability and account/guest rescheduling date lists. `validateCustomerBookingTime` uses the same inclusive last-date helper for booking and customer rescheduling mutations.

The horizon is today plus the saved number of calendar days in **Europe/Zurich**, inclusive. A value of 60 supplies up to 61 dates, including today. DST and browser timezone do not shift the boundary. Dates after that boundary are not offered, and direct customer requests beyond it remain rejected by the existing server policy.

The homepage date strip starts at the first date with actual service availability. Earlier closed, fully booked, or minimum-notice-blocked dates are omitted. Unavailable dates after the first available date remain disabled, preserving chronological context. If there are no slots in the entire permitted window, the existing no-availability state is shown. Skipping leading dates never extends the final horizon date.

Availability still uses the existing per-date slot implementation, preserving hours, exceptions, conflicts, duration and notice rules. At most eight slot requests run concurrently; no new SQL/RPC is introduced. Large configured horizons require proportionally more existing slot requests.

Existing appointments are not updated or invalidated when the horizon decreases. Existing staff override behavior and recurring booking policy are unchanged. Already open pages may need refresh/reopening of availability to display newly saved settings; server-side validation always reads settings for the new request.

## Changed files

- `src/lib/booking/horizon.ts` — shared inclusive Zurich date helpers.
- `src/lib/booking/policy.ts` — reuse shared last-date boundary, preserving existing policy.
- `src/app/actions/booking-availability.ts` — full configured range, bounded concurrency, first available date.
- `src/app/account/page.tsx` — full horizon and localized rescheduling dates.
- `src/app/booking/manage/[token]/page.tsx` — same for guest management.
- `src/app/admin/(dashboard)/settings/actions.ts` — public layout invalidation after successful save.
- `scripts/test-booking-horizon.cjs` — persistence, availability, policy and mutation regression tests.
- `scripts/test-booking-horizon-browser.cjs` — actual public and rescheduling selectors with mocked actions.
- `package.json` — horizon test commands.
- `docs/booking-horizon.md` — this report.

## Verification

`npm run test:booking-horizon` covers 7, 30, 60 and 90 days, increases/decreases, save/refresh/runtime propagation, exact inclusive and prohibited boundaries, Zurich midnight, month/year changes and both DST transitions. It exercises actual slot-policy and booking mutation validation with mocked Supabase, guest/authenticated callers, existing appointments after a reduction, rescheduling and staff override. Additional cases cover leading unavailable days and a fully unavailable horizon.

`npm run test:booking-horizon-ui` renders the actual DateTimeStep, AccountBookingActions and BookingManagementView. EN/DE, 7/30/60/90 days at 320/390/768/1440px: navigation to the last date, selecting a slot, submitting through mocked actions, and no page overflow. Run with `WEBKIT=1` for WebKit. All browser tests are synthetic; no real bookings or notifications. Physical devices and installed PWAs were not tested.

Browser runners use `ESBUILD_MODULE_PATH` / `PLAYWRIGHT_MODULE_PATH` when these tools are installed outside the project and `HORIZON_CSS_PATH` for compiled global CSS (default `/tmp/horizon-ui.css`).

## Supabase and deployment

No SQL, migrations, tables, credentials or environment changes are required. Apply the application changes using the normal deployment process after normal review; then save the intended horizon in Admin Settings and refresh the public booking flow. This work does not deploy or change hosted settings.

Optional read-only verification:

```sql
select settings_value ->> 'maximum_booking_horizon_days' as maximum_horizon_days
from public.admin_settings
where settings_key = 'booking';
```

## Build verification

The standard production build passed, including lint, TypeScript and all 63 static pages, in an isolated checkout with synthetic Supabase configuration and SMS disabled. Initial attempts failed in the existing Next.js Manrope font loader when Google returned URLs without file extensions; the final retry succeeded without font, dependency or configuration changes.

Other passed checks: TypeScript, ESLint (three existing `no-img-element` warnings), horizon unit/integration mocks, Chromium and WebKit selector tests including leading unavailable dates, 18 i18n tests, translation validation, authentication form regressions, appointment SMS/email-safety tests and site-mode regressions. No real bookings, customer notifications or hosted writes were performed. Physical mobile devices, installed PWA behavior and a hosted save to 60 remain unverified.
