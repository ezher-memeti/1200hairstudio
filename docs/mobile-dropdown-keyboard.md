# Searchable dropdowns and the mobile keyboard

The recurring appointment customer field uses the shared AdminSelect. Its previous mobile renderer focused an input in a fixed portal while continuing to measure the trigger against the visual viewport. Opening a software keyboard can shrink and pan that viewport independently of the layout viewport. The document was free to scroll during focus. Holding the menu height steady during filtering and requesting focus with preventScroll still left the menu attached to a moving reference. Earlier synthetic geometry tests did not exercise native keyboard focus scrolling. [VisualViewport](https://developer.mozilla.org/en-US/docs/Web/API/VisualViewport)

## Selection behavior

- A searchable dropdown opens a full-screen selection dialog on a narrow viewport (below 768 CSS pixels) or a coarse primary pointer. The mode is chosen once per opening. Wide fine-pointer screens retain the anchored menu. Standard, non-searchable selectors, including pagination controls, retain anchored behavior at all sizes.
- The native dialog opens in the browser top layer. Before focusing search, the shared component locks the document at its current offset and snapshots scrollable parent containers. Only the dialog follows visual viewport resize and pan events. Its option list scrolls independently. Native modality makes the background inert. [Dialog modality](https://developer.mozilla.org/en-US/docs/Web/API/HTMLDialogElement/showModal)
- The header provides keyboard dismissal and close actions. Selecting a value or closing restores focus and releases the lock. A parent modal retains its prior overflow setting. Selection uses the existing form value, validation, localization and change handler. An equivalent options array recreated by a parent render preserves the active option by value.
- Recurring scheduling, appointment forms, customer management, booking and profile country selectors all share this control. Pagination queries, action menus and date pickers are independent.

## Regression coverage

Run `npm run test:dropdown-keyboard-ui` and `npm run test:dropdowns-ui`. The keyboard suite accepts `BROWSER=webkit`, `BROWSER=firefox` and `PWA=1` for a simulated standalone indicator. The broader form suite accepts `WEBKIT=1`. Fixtures use synthetic customers and actions. Browser-engine tests exercise both languages, a long scrolled page, recurring customer selection, native and transformed parent modals, option-list scrolling, keyboard dismissal, selection and restoration. The keyboard viewport in these tests is simulated.

## Physical-device acceptance

1. In iPhone Safari, the installed iOS PWA and Android Chrome, scroll into the middle of Admin → Appointments → Recurring Appointments. Open customer selection, type, clear, dismiss and reopen the keyboard.
2. With a long list, scroll through options, then tap a customer once. Confirm the intended value, unchanged underlying page position and absence of click-through. Repeat after rotating the device.
3. Repeat inside the new-appointment modal. Close the selector with the header button and confirm the parent modal remains open at its original scroll position.
4. Check public booking and profile phone-country selection, including the safe area at the bottom of the screen.

Real software keyboard timing, Safari chrome and installed-PWA behavior require device verification. There is no database migration or runtime configuration change.
