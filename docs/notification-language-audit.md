# Notification language and post-visit SMS rollout

## Languages and resolution

Customer notifications support English (`en`) and German (`de`). German is the fallback. `src/i18n/config.ts` owns locale validation and `notificationLocale`. Transactional emails use `src/i18n/notifications.ts` to resolve the saved customer preference, then appointment booking language, then German. Public booking language is captured when the customer books.

| Notification | Resolution |
| --- | --- |
| SMS confirmation, reminders, rescheduling, cancellation | Current customer preference, appointment booking language, German, rechecked when dispatching |
| Recurring SMS creation, pause, resume, move, cancellation | Current customer preference, recorded series message locale, German |
| Post-visit thank-you SMS | Current customer preference, booking language, German |
| Booking confirmation/update/cancellation email | `getNotificationLocale`, saved preference then appointment language then German |
| Reminder email | Same shared resolver |
| Recurring confirmation/pause/resume/removal email | Saved customer preference, German. These series records have no independent booking-language column |
| Receipt email | Saved customer preference then receipt appointment language then German |
| Marketing email | Saved preference then German for footer and unsubscribe URL. Campaign subject/body remain the authored campaign content |
| Admin booking email | Existing shared booking/customer resolver. This addresses the studio rather than the customer |
| Authentication/recovery/verification | Explicit validated onboarding or recovery request locale, with German defaults. These precede a booking and retain their existing authentication-specific language handling |

The audit found recurring creation prioritizing the request header over the customer preference, and recurring SMS retaining the queue locale even after a customer changed preference. Creation now uses the saved preference and dispatch now refreshes it. Admin-created appointments explicitly save the customer's preference or German, independent of the admin interface. Guests retain the public booking language when no saved preference exists. Existing appointment booking languages are retained.

## Review request consent and operation

Apply `202612270001_unified_sms.sql`, then `202612270002_post_visit_sms.sql`, after the preceding series notification migrations. Release the application after migrations. The thank-you setting defaults to disabled. Configure an HTTPS Google review URL in SMS settings and enable the feature after confirming that review-request consent has been established for the intended recipients. Ordinary booking SMS consent is still checked, and staff must also confirm the review-request consent described beside the optional completion checkbox. The requesting admin is retained in `sms_queue.created_by`. This feature does not automatically obtain new review-request consent.

Completion commits before requesting the SMS job. Queue or provider failures leave the visit completed. A unique `thank_you:{appointment-id}` key prevents replays across status toggles. Staff can complete without selecting the checkbox. The usual normalized recipient, opt-out, country, quota, sender, retry and dispatch checks apply. No new scheduler is required. History, callbacks and cost reports use the existing queue and provider fields. A thank-you `/s/` link displays a review button and SMS preferences for 90 days. Existing preference links remain supported.

## Segment measurements

Values use `https://1200hairstudio.ch/s/` plus a 22-character token and Zurich appointment times. Individual before values use the former two-link format. Recurring before values use the preceding expanded series summary, which contained Unicode punctuation.

| SMS type | Before EN/DE segments | After EN/DE GSM-7 units | After segments |
| --- | --- | --- | --- |
| Confirmation | 2 / 2 | 96 / 95 | 1 |
| Reminder | 2 / 2 | 99 / 94 | 1 |
| Rescheduling | 2 / 2 | 98 / 95 | 1 |
| Cancellation | 2 / 2 | 96 / 94 | 1 |
| Series creation | 3 / 3 | 120 / 125 | 1 |
| Series pause | 3 / 3 | 117 / 123 | 1 |
| Series resume | 3 / 3 | 118 / 126 | 1 |
| Series cancellation | 3 / 3 | 120 / 124 | 1 |
| Series rescheduling | 3 / 3 | 122 / 125 | 1 |
| Thank-you/review | New | 123 / 125 | 1 |

The series fixture has 100 biweekly visits. Compact fallback templates remove secondary details while retaining the action and link. A final encoding/length check rejects any message that still exceeds one GSM-7 segment before provider authorization. Arbitrarily long configured site URLs cannot be shortened safely by truncation.

## Verification

`test:sms`, `test:sms-management`, `test-unified-sms.cjs`, `test-unified-sms-db.cjs`, localization and SMS browser tests use synthetic records and mocked transport. Browser coverage exercises both popup choices, verifies no opt-out write before confirmation, re-enables SMS, and checks English/German layouts at the existing twelve widths. The unified database test checks malformed/expired tokens, primary-token revocation, cancelled access, independent preferences, pending suppression, admin authorization, thank-you replay and actual worker delivery through a mocked provider. No live SMS is sent by these tests.

Verification completed with TypeScript, ESLint (existing hook/image warnings), the production build using a 6 GB Node heap, SMS unit/API/worker/database/appointment suites, the expanded management suite, localization, and Chromium/WebKit browser tests. Tests use mock providers. Both modal choices and persisted preferences passed on both engines. The completion modal uses the existing admin controls and was verified through its server action tests. A physical device/provider delivery test was not performed.
