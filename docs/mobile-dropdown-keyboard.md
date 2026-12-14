# Shared dropdown keyboard fix

## Evidence and root causes

The screen recording was not accessible to this session: no video attachment pointer or accessible MP4/MOV/WebM file was present. Findings below come from the application code and reproducible browser tests, not claimed observation of the recording or a physical iPhone.

The reported recurring appointment customer control renders the same `AdminSelect` used throughout the application (`RecurringBookingManager.tsx`, first setup step). The original shared implementation had coupled behaviors:

1. Every initial/changed active option called `scrollIntoView({block:"nearest"})`. That API can scroll all ancestor scroll containers, including the document/modal, rather than just the option list. A late selected customer therefore introduced page/viewport movement during autofocus and filtering.
2. The menu measured its constrained own height and repeatedly chose above/below placement on all scroll/resize events, including option-list scrolling. In an above-opening searchable menu, filtering down to one result also moved the search input downward as the menu shrank. That interacted badly with a keyboard-driven visual viewport change.
3. The menu closed whenever the trigger left the visible/clipped viewport, even while the user was editing the portalled search. iOS keyboard panning can hide that trigger while the search must remain usable. Closing then hides/blurs the search, producing further keyboard/viewport changes.
4. Every option cancelled pointer-down, but committed only through a later click. There was no explicit tap-versus-drag handling, no commit before keyboard-dismissal side effects and no compatibility-click deduplication.
5. A body-only portal is outside a native modal dialog's interactive subtree. A high z-index does not make that subtree interactive; native-dialog search/options need an owning dialog host.
6. `sm:text-sm` reduced search inputs to 14px at wider mobile/landscape sizes. The shared search now stays at 16px on coarse-pointer devices to avoid iOS focus zoom; ordinary fine-pointer desktop search keeps its existing 14px style.

Two baseline checks fail against the original committed component: it invokes ancestor-scrolling for the initial late option, and a simulated keyboard viewport shrink closes the searchable menu. Both checks pass with the fix.

## Implementation

- `AdminSelect` remains the single public/customer/admin select implementation, with the existing controlled/default values, hidden form value, validation/reset, disabled/loading, keyboard navigation, clear, localized labels and styling.
- Active-option reveal changes **only `list.scrollTop`**. It never calls `scrollIntoView` on an option.
- The pure shared positioning helper uses layout coordinates plus visual viewport size/offsets and safe-area bounds. It clamps both axes, permits a focused menu to remain visible when its anchor is hidden by the keyboard, and retains its chosen side unless that side becomes unusable.
- Searchable menus retain their opening footprint while filtering. This keeps the focused search stationary in an above-opening menu. The footprint remains bounded by the available viewport; it may grow for asynchronous options, but does not collapse as results narrow.
- Resize/scroll/observer measurements are coalesced into animation frames and cancelled on close/unmount. Option-list scrolls do not reposition the outer menu. No arbitrary timers, body-position locks, global scroll restoration or polling were added.
- Placement is held stable during an active tap. Touch/pen selection commits on a non-drag pointer-up, verifies the hit target, and suppresses a duplicate compatibility click. Pointer movement/cancellation preserves native list panning rather than selecting an option. Touch selection blurs the search without focusing an offscreen trigger; keyboard selection/Escape retain focus restoration. Search autofocus still uses `preventScroll`.
- Native dialog controls portal into their nearest open native dialog. Custom role-dialog/transform/overflow wrappers retain the body portal, escaping their clipping. This follows the application's existing distinction between native modal and ordinary overlay hosts; no popover library/dependency was added.
- Colors, borders, icons, typography families, trigger layout, selected labels and existing open/close styling are unchanged. The new CSS only controls mobile search size, list scrolling and safe-area values. Search autocomplete/capitalization/correction is disabled so browser suggestions do not rewrite customer-name queries.

## Application audit

There are 22 direct consuming components and no native `<select>` elements or competing `role=combobox/listbox` implementations in application source. The shared fix covers:

- Recurring booking customer/service/weekday selection (admin and customer contexts).
- Admin appointments, availability, customers, marketing/audiences, promotions, email history, settings, announcements, loyalty, checkout, financial pages/reports, SMS settings and Calendar settings.
- `InternationalPhoneInput` country selection, reused by registration, public booking, guest/registered booking details, native phone verification, customer profile and admin customer/appointment forms.

Button-only language/action menus and the separate date/time picker are not searchable select lists and do not use this autofocus/active-option/viewport feedback path. Their behavior was left unchanged. No booking/account mutation, backend endpoint, database, credentials or notification functionality changed.

## Verification

- `npm run test:dropdown-keyboard-ui`: pure geometry plus actual `AdminSelect` and actual recurring-booking UI with synthetic server actions. EN/DE at 320, 375, 390, 430 and 768px; keyboard viewport resize/pan; late selected customer; filtering without moving the search; first-tap exactly once; click-through prevention; drag rejection; frozen active tap target; native/custom transformed modal contexts; value retention; closed standard typeahead; no horizontal overflow or browser runtime errors.
- Chromium runs use a Pixel mobile profile, WebKit an iPhone profile. A separate WebKit run supplies a simulated standalone indicator. Firefox runs exercise the same DOM/geometry behavior. These are engine/device-profile tests with **simulated OS-keyboard viewport changes**, not physical Android/iOS tests or an installed PWA.
- Chromium also passes native browser touch-panning via CDP touch gestures: the list scrolls, the page does not, and dragging does not select a customer.
- Existing `npm run test:dropdowns-ui` covers actual shared controls and consumer components in Chromium/WebKit at 320, 360, 375, 390, 414, 480, 640, 768, 1024, 1280, 1440 and 1920px: registration/booking/profile/admin customer contexts, new appointment, country correction, required forms, disabled states, reset, keyboard, filtering, clear, clipping modals, dismissal, selected values and one callback. HTTP/server actions are mocked; no records or notifications are created.
- TypeScript, ESLint, production logging checks, `git diff --check` and the standard production build passed. Three existing image lint warnings are unrelated. Build uses an isolated copy without environment files, synthetic localhost Supabase values and messaging disabled.

Physical iPhone Safari, installed iOS PWA and Android Chrome were **not** available. Native keyboard animation, browser chrome, actual safe-area insets, input-assistance behavior and OS focus restoration still need the manual checks below. Do not describe emulated tests as physical-device verification.

## Manual device acceptance

1. On iPhone Safari and the installed PWA, open Admin → Appointments → Recurring Appointments → Set Up. Start mid-page and select/search a customer near the end of a long list.
2. Open the customer selector, type/filter, clear/retype and dismiss/reopen the keyboard. The search stays inside the visible viewport, and the option list alone scrolls.
3. Drag the options without selecting. Then tap an option once: the intended name remains displayed, the menu closes once and no underlying action fires. Repeat after opening/closing the keyboard and after changing orientation.
4. Repeat in the new-appointment modal, another admin searchable service field, public registration/booking country selectors and customer phone verification. Include a native dialog and a custom scrolling overlay where available.
5. Repeat on Android Chrome and desktop keyboard/mouse: Arrow/Home/End/typeahead/Enter/Escape/Tab, clear, required validation and form reset. Ensure unrelated booking, SMS and email toggles retain their values.

No runtime environment change, database migration or hosted configuration is required. Deploy only through the usual approved application rollout; none was performed here.

## Files

- `src/components/admin/AdminSelect.tsx`
- `src/components/admin/AdminSelect.module.css`
- `src/lib/ui/select-position.ts`
- `scripts/test-dropdown-keyboard-browser.cjs`
- `scripts/test-select-position.cjs`
- `package.json` (`test:dropdown-keyboard-ui`)
- This document.

References: [scrollIntoView ancestor scrolling](https://developer.mozilla.org/en-US/docs/Web/API/Element/scrollIntoView), [visual versus layout viewport](https://developer.mozilla.org/en-US/docs/Web/API/VisualViewport), [native dialog modality](https://developer.chrome.com/docs/modern-web-guidance/guides/ui-components/dialog).
