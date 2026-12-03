# Direct Google review call-to-action — no API integration

The homepage now shows a compact bilingual invitation to share an experience on Google, followed by an ordinary external **Add a Review / Leave a Review** link. There are no displayed reviews, stars, ratings, counts, avatars, loading placeholders, API requests, retries, polling or response caches. The former cards, marquee, provider, data types and API attribution asset have been removed. Existing announcement animations and non-Places location maps are unchanged. The CTA retains the former section's transparent background, section position and scroll reveal/close relationship to Section 2.

Default public link:

`https://search.google.com/local/writereview?placeid=ChIJ68IqBQX9mkcRyFR3XC5Yq9s`

This uses the exact business identifier previously configured for the studio, not a fabricated identifier. A public Place ID in a normal link is not an API credential. Clicking opens Google's review-submission interface in a new tab (`noopener noreferrer`); Google may require the visitor to sign in. There is no Google Cloud API key, billing or subscription requirement for this website link.

## Configuration retained

Admin → Site Settings → Contact retains its existing review enable toggle, English/German CTA labels and editable direct review URL. Both the homepage CTA and Contact action honor the enable settings. Valid HTTPS `search.google.com/local/writereview?placeid=...` and `g.page/r/.../review` submission links are supported; credentials, unrelated hosts and search-results URLs are not accepted as configured submission links. Extra tracking parameters are discarded. Blank/missing/legacy search-results values resolve to the verified studio default in memory; existing database rows are not automatically rewritten. The admin form displays the normalized link and can save it through its existing authorized flow. Existing `contact_clicked` Analytics attributes (`contact_action=review`) are preserved, subject to existing consent rules. No second Analytics implementation was added.

`src/lib/reviews/link.ts` is the centralized public-link utility. `ReviewCallToAction.tsx` and its small CSS module render the CTA with the existing scroll-animation context. Contact renders directly without the old API loader.

## Manual production cleanup

Remove **only** `GOOGLE_PLACES_API_KEY` and `GOOGLE_PLACE_ID` from Vercel Production, Preview and Development environment scopes. Remove any separately configured duplicates of these retired settings in CI/hosting. They are no longer read by application code; no replacement variable is required. Restart local development after cleanup and deploy the reviewed code to each intended environment through the normal approval process. Do not remove shared Google OAuth, Gmail, Google Calendar, Analytics, Supabase or Mapbox variables. No Google OAuth reauthorization is needed. The shared `googleapis` package remains because Gmail/Calendar use it; the old provider used native fetch and had no exclusive SDK dependency.

No dedicated API route, Supabase function, scheduler, database cache or integration table was used by the old provider. Therefore **no database cleanup SQL or original migration rerun is required**. Keep `contact_section_settings.google_reviews_enabled` and `google_leave_review_url`: they now control ordinary review links. The schema baseline also documents an unused legacy `google_reviews_url` column, but this removal does not assume it is safe to drop an externally managed column. No hosted schema/data changes were executed.

The repository's local retired variables were removed without displaying their values or modifying shared credentials. The already deployed application will continue running its previous code until an owner-approved deployment; do not claim that live production traffic has changed before that deployment.

## Verification

`npm run test:google-reviews` now tests direct-link construction/validation, the original configured identifier, localized CTA and Contact rendering, enable switches, retained Analytics attributes and absence of runtime API references. It fails on any network attempt while rendering these components. The browser regression uses real components and production CSS with synthetic Contact settings in English and German, desktop/mobile layouts, safe new-tab links and request interception. Existing i18n, Analytics, admin-content, production-logging, TypeScript, ESLint and standard build checks remain applicable. These tests do not send reviews, customer notifications, Google OAuth requests or mutate hosted records.

Places-related text retained only in this removal guide and negative regression assertions describes what was removed; it does not enable an API integration. Google SDK files under dependencies may still contain provider definitions shared with the required Gmail/Calendar library; no Places client or request is used by the application.

Public link check: the review URL returned HTTP 200 after redirecting to `accounts.google.com`, as expected for a signed-out reviewer. The authenticated business review dialog was not inspected and no review was submitted. The public business identifier was reused from the prior configured integration; no new identifier was guessed.


## Verification results and file inventory

Passed: TypeScript, ESLint (three pre-existing image warnings), normal production build with lint enabled in an isolated synthetic configuration/8GB Node heap, direct-link SSR/URL/source guard tests, bilingual UI tests in Chromium and WebKit mobile emulation at 320/375/390/430/768/1024/1440px, and an actual local Next production server with synthetic Supabase data at 320/390/1440px. The production-server test guards outgoing server fetches and browser requests against the retired provider and checks server logs. Actual hosted production traffic was not changed or tested after deployment, because deployment was not performed. Physical iPhone testing was not performed.

Existing Gmail OAuth, Google Calendar OAuth/provider/worker, Analytics/consent, i18n, admin-content, SEO, site-mode and sanitized-logging regression suites passed. No live customer account, appointment, notification, Calendar/OAuth credential or hosted database record was modified. A read-only public Contact settings lookup was used to inspect the existing business review configuration.

Changed/added for this removal (earlier Calendar relocation/UI work is preserved separately):

```text
.env.example
.env.local (ignored; only retired settings/comments removed, values never reported)
docs/admin-content-editing.md
docs/google-reviews.md
docs/internationalization.md
docs/localhost-redirect-audit.md
messages/en.json
messages/de.json
scripts/test-google-reviews.cjs
scripts/test-google-reviews-browser.cjs
scripts/test-google-reviews-production-browser.cjs (new)
scripts/test-production-logging.cjs
src/app/page.tsx
src/app/admin/(dashboard)/site-settings/contact/actions.ts
src/components/admin/ContactSettingsManager.tsx
src/components/home/ContactSection.tsx
src/components/home/ReviewCallToAction.tsx (new)
src/components/home/review-call-to-action.module.css (new)
src/lib/contact-section/settings.ts
src/lib/contact-section/types.ts
src/lib/reviews/link.ts (new)
```

Deleted:

```text
src/lib/google-reviews/server.ts
src/lib/google-reviews/types.ts
src/components/home/GoogleReviewsSection.tsx
src/components/home/ContactSectionLoader.tsx
src/components/home/google-reviews/GoogleReviewsClient.tsx
src/components/home/google-reviews/GoogleReviewsReveal.tsx
src/components/home/google-reviews/google-reviews.module.css
public/images/attribution/google-maps-white.svg
```

No Places-specific HTTP endpoint existed to remove: the old code called the external provider directly from server components. No dependency/lockfile change is needed because no dedicated Places package was installed. Existing server-side Contact settings queries/caching remain for ordinary business settings, not Google data.

Reproduce the optional browser checks after building production CSS using external test tooling already documented elsewhere in this repository:

```sh
REVIEWS_BUILD_DIR=/path/to/isolated/build ESBUILD_MODULE_PATH=/tmp/1200-calendar-test-tools/node_modules/esbuild PLAYWRIGHT_MODULE_PATH=/tmp/1200-calendar-test-tools/node_modules/playwright node scripts/test-google-reviews-browser.cjs
BROWSER_ENGINE=webkit REVIEWS_BUILD_DIR=/path/to/isolated/build ESBUILD_MODULE_PATH=/tmp/1200-calendar-test-tools/node_modules/esbuild PLAYWRIGHT_MODULE_PATH=/tmp/1200-calendar-test-tools/node_modules/playwright node scripts/test-google-reviews-browser.cjs
# Requires an isolated build whose public Supabase URL is http://127.0.0.1:3998:
REVIEWS_BUILD_DIR=/path/to/isolated/build PLAYWRIGHT_MODULE_PATH=/tmp/1200-calendar-test-tools/node_modules/playwright node scripts/test-google-reviews-production-browser.cjs
```
