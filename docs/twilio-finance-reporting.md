# Twilio balance, usage and financial reporting

## Implementation and accounting policy

One server-only service in `src/lib/twilio-finance/` supplies the dashboard, SMS settings, Finance, report previews and exports. No page has its own Twilio SDK/client or financial aggregation. There is no new runtime dependency, messaging provider, expense transaction ledger or cron job.

The existing Finance model has sales/payments, not a complete operating-expense ledger. Existing gross/net sales, tax, payments and comparison metrics retain their definitions. New **known operating expenses (SMS)**, **operating result after known SMS expense** and margin are separate, explicitly limited to this expense category. They must not be presented as complete business profit. The new Finance result uses the existing financial-report net-sales calculation; the existing payment-based Finance comparison cards stay unchanged. Previous-period SMS comparisons receive the existing comparison's exact date bounds rather than inventing different comparison periods.

Authoritative expense: **Twilio Usage Records, category `sms`, once**. This aggregate includes account SMS inside and outside the application, inbound and outbound. Do not add `sms-outbound`, longcode/shortcode children, application message prices or `totalprice` again. `totalprice` is an independent all-product account total, not an SMS expense or sum of displayed categories. Separately billed carrier fees, registration fees, taxes and other products are not asserted to be included in `sms`; the model explicitly discloses this scope rather than guessing another amount. Provider usage is not a final invoice.

Official semantics: [Twilio Usage Records](https://www.twilio.com/docs/usage/api/usage-record). Count/usage units for SMS are documented as messages. The service preserves those units and **does not label them billable segments**. Application `actual_segments` are a separate operational measure. The Finance expense does not depend on application delivery counts or message prices.

Balance is fetched from `GET /2010-04-01/Accounts/{AccountSid}/Balance.json`. It is a prepaid asset/balance, not hairstudio revenue or an expense, and is never computed from a presumed deposit. Top-ups are not imported or charged again. Signed Usage Records prices/credits are preserved; only the existing Message Resource negative-charge convention uses absolute charge values in the independent SMS delivery integration. No blanket `abs()` is applied to financial usage or balance.

### Reporting dates

Twilio Usage Records are GMT/UTC daily accounting aggregates. They cannot reconstruct exact Europe/Zurich midnight boundaries for account-wide expenditure. **SMS expense dates are provider UTC accounting dates; revenue retains existing Europe/Zurich dates.** The chosen calendar date filters are unchanged and this accounting-date distinction is printed in the UI/reports. No invented intra-day proration or claim of exact Zurich transaction-time attribution is made. Finance and report outputs use the same convention and snapshot. For strict local-time invoice reconciliation, use the provider invoice/accounting process rather than treating Usage Records as a finalized bank/tax ledger.

## APIs and explicit credentials

All external financial calls are bounded, read-only HTTP **GET**, canonical host paths, no redirect following, ten-second timeouts, no provider-side mutations. Raw responses, account IDs, keys, phone numbers and SMS bodies are not exposed through financial DTOs or logs.

- Balance endpoint above, normalized decimal amount and original ISO currency.
- `Usage/Records/Daily.json`: exactly three category queries (`sms`, `sms-outbound`, `totalprice`), inclusive StartDate/EndDate, bounded pagination. Duplicate identical date/currency rows are deduplicated; conflicting duplicates fail closed. Provider-supplied next URLs are not followed with credentials.
- `Usage/Records/AllTime.json`: lifetime category totals, loaded by detailed settings only. Lifetime is not converted at today's rate or added to period expense.
- Recent dashboard/settings/Finance requests reuse one rolling twelve-calendar-month daily resource. Older custom ranges query their own period; valid custom ranges up to ten years are supported. Longer report ranges retain ordinary sales reporting with explicitly incomplete SMS metadata instead of guessed expense.

Existing Standard API key SID/secret are used for Usage and attempted for Balance. [Twilio documents Standard keys exclude Accounts/Keys resources](https://www.twilio.com/docs/iam/api-keys); Accounts/Balance may return permission denied. **Actual account permissions were not probed.** A denied Balance request does not silently retry with the more privileged Auth Token and does not hide otherwise available usage data.

If the owner intentionally authorizes Accounts/Balance access using the existing Auth Token, set the explicit `TWILIO_FINANCIAL_BALANCE_AUTH_TOKEN_ENABLED=true`. It affects only the fixed Balance GET, not Usage, SMS sending or any account/billing operation. The default is false. No key is created, rotated or changed automatically. Alternatively, leave it false and display balance unavailable until the owner supplies appropriate permissions through their chosen credential-management process. Do not paste credentials into chat or SQL.

## Configuration

`.env.example` has safe defaults. `.env.local` and hosted values were not edited.

```dotenv
TWILIO_FINANCIAL_DATA_ENABLED=false
TWILIO_FINANCIAL_BALANCE_AUTH_TOKEN_ENABLED=false
TWILIO_LOW_BALANCE_USD=10
TWILIO_CRITICAL_BALANCE_USD=5
# Reuse existing private credentials unchanged:
# TWILIO_ACCOUNT_SID, TWILIO_API_KEY_SID, TWILIO_API_KEY_SECRET
# TWILIO_AUTH_TOKEN only for explicitly authorized Balance authentication above.
```

Set financial data enabled to **true** only deliberately, in Production or genuine local development, and restart/redeploy for environment changes. Preview financial transport is blocked. This capability is independent from `SMS_NOTIFICATIONS_ENABLED`, `SMS_DELIVERY_MODE` and all delivery flags. Local read-only finance can be enabled while SMS remains disabled/mock. The mock/test SMS provider still never contacts Twilio. This change does not restore the retired development appointment workflow; restricted local live admin Test SMS is preserved.

USD balance warnings: normal >=10, low >=5 and <10, critical <5. Thresholds are configurable server-side decimal strings; invalid ordering/negative thresholds or non-USD accounts do not receive invented warning thresholds. Warnings are displayed on all three admin surfaces. No push alerts, recharge or billing-setting changes are implemented.

## CHF conversion and exact arithmetic

Source: historical **ECB reference rates via Frankfurter v2**, explicitly selecting the ECB provider rather than blended current rates:

`GET https://api.frankfurter.dev/v2/providers/ecb/rates?base=usd&quotes=chf&from=YYYY-MM-DD&to=YYYY-MM-DD`

[Frankfurter documentation](https://frankfurter.dev/) describes provider-scoped historical time series, free access and rate persistence. No API key or paid subscription is required. A small seven-day lookback uses the latest actual publication on/before each UTC usage date for weekends/holidays. It never uses a later date or substitutes today's rate. CHF has identity rate 1. Unsupported/missing rates retain original currency and mark CHF totals/results incomplete; USD is never added directly to CHF.

Arithmetic uses fixed twelve-place `BigInt` decimal values, never floating-point accumulation. Each daily signed provider charge is multiplied by its historical rate, summed once, then rounded to CHF cents. UI formatting uses localized money/currency codes; raw original amounts and exact rate strings remain in the snapshot. Rates are reference-rate conversions, not necessarily settlement/bank rates or Swiss tax-authority rates.

Every saved report stores original amount/currency, daily converted values, source, rate and rate date. Later changes to a rate cache/provider response cannot change that report's exports. Regenerating a report intentionally creates a new snapshot with the then-retrieved historical/provider values, not an overwrite of the previous one.

## Persistence, cache and concurrency

Required incremental SQL: `supabase/migrations/202612080003_twilio_financial_cache.sql`.

It adds one private `twilio_financial_cache` table, an expiry index, two service-only fenced cache functions and a read-only aggregate function over `sms_queue`. RLS enabled, all PUBLIC/anon/authenticated table/function privileges revoked, service-role only. It changes no existing RLS policy, booking, customer, payment or SMS queue data. It must not be executed automatically.

Cache scope hashes environment/account; previews also hash the issuing admin. Payloads contain normalized aggregates/snapshot values, never credentials or customer records. In-process single-flight plus SQL row locks/90-second leases prevent duplicate cross-instance provider fetches. Fenced completion prevents a stale worker overwriting a newer response. Cache writes upsert one scope/key, not another financial expense.

- Current balance/usage: five minutes.
- Historical ranges older than seven days and historical FX: twenty-four hours.
- Provider failure: thirty-second shared retry cooldown, preserve last successful payload/time, mark it stale. Force refresh cannot bypass failure cooldown or the one-minute successful-refresh cooldown.
- Manual refresh: three/admin/15 minutes. GETs: sixty/admin/15 minutes using the existing private form-budget RPC. All financial requests verify authenticated admin role first; POST uses existing same-origin bounded JSON handling.
- On a cold concurrent cross-instance cache lease, another instance can return unavailable until synchronization finishes rather than issue duplicate provider requests. Refresh after the cooldown if needed.
- Expired resource/preview cache rows older than 45 days are pruned in bounded batches when claiming new resources. Actual saved reports stay in the existing `financial_reports.snapshot` under its existing retention model.

No new scheduler is needed. Views/reports synchronize on demand, provider historical endpoints fill requested history, persisted successful resources support outage fallback, and saved reports permanently retain their chosen financial snapshot. Data never retrieved before an outage cannot be fabricated; it remains unavailable. Existing SMS/push/Calendar scheduler configuration is untouched.

Provider `as_of` and successful retrieval time are distinct. Current/recent data is provisional; historical refreshed data is labelled reconciled but can still receive provider adjustments. Stale/incomplete CHF information is not finalized as zero. A partially unavailable Balance does not invalidate complete SMS expense data. Lifetime and account-wide amounts remain separate original-currency information.

## UI and operational measures

- Main dashboard: compact balance, selected/current-month SMS usage expenditure, provider message units, balance status, synchronization time and links/refresh.
- SMS settings: selected custom period; today/current month/previous month/lifetime SMS; separate total account usage; account balance/warnings; application accepted/delivered/failed, actual/estimated segments, unpriced messages, simulations and admin tests. Six/twelve-month or selected-period CHF charts reuse the existing Finance bar component.
- Finance: selected-period original and CHF SMS expense, separate current provider balance, exact existing previous-period bounds, absolute/percentage expense comparison, known operating expenses/result/margin and disclosure of the existing sales-report basis. Other expenses are not invented, so a share of complete business operating expenses is not asserted.
- Preview/PDF/CSV: the same normalized expense and operating result, source/dates/freshness, original currency, rate audit and balance explicitly at retrieval time rather than historical report-period balance.

Operational totals use notification creation dates in UTC and private aggregate SQL. Customer metrics exclude admin tests/simulations; test SMS still contributes to provider account usage. Actual recorded app message costs are reconciliation only, not added to expenses. Delivered success rate uses delivered / (delivered + definitive failed/undelivered) outcomes, excluding pending/unknown. Average cost per segment is shown only for a currency's priced rows with known segment counts. The existing estimated segment budget is not an estimated money price. Messages sent directly in Console appear in provider usage but not application counters. These populations are intentionally labelled, not forced to match.

## Reports and snapshot consistency

Existing `financial_reports.snapshot` JSON is extended additively with `communicationExpense` and `operating`. No second expense row/transaction is created. Legacy snapshots keep their original exports and do not receive invented Twilio history.

New expense formula: financial-report net sales minus the **single** CHF SMS expense, where complete; percentage margin only with positive revenue. No balance/top-up/account-wide total/application prices are deducted. Missing/stale conversion yields null/incomplete expenses and operating result, not zero. Other operating expenses are not modeled; the new labels make this limitation explicit.

The existing `pdf-lib` generator adds a matching branded expense page and daily FX audit rows, paginating long periods. The existing CSV retains its original sales/payments/redemptions columns and appends a labelled expense summary/audit section. Automated imports expecting only the original rectangular sales rows must select that original section; no original columns changed. New section fields include date, category, original amount/currency, CHF, rate/date/source, designation and sync time. No phones, message bodies, credentials or unnecessary provider IDs are exported.

With financial access enabled, preview calculation stores an owner/period-bound private 15-minute snapshot in the same cache table. Unsaved PDF/CSV links and Generate & Save use that exact snapshot. An expired, mismatched or another-admin preview is rejected; regenerate preview rather than silently changing figures. Saved exports use their existing immutable report record and never refetch Twilio or exchange rates. With financial capability disabled, pre-existing preview behavior remains available without the new cache.

## Manual rollout / SQL order

1. Preserve all existing credentials/production data. Keep `TWILIO_FINANCIAL_DATA_ENABLED=false` initially.
2. Existing prerequisite SMS schema `202612070001_twilio_sms.sql` must already be installed, plus normal-production migration `202612080002_sms_automatic_production.sql` from the preceding task where applicable. Do not rerun applied files. Skip retired `202612080001` if never applied; this task does not require it.
3. Review/apply **only the new `202612080003_twilio_financial_cache.sql` once** in Supabase SQL Editor. No seed data, original-schema replay, scheduler update or finance/payment migration is required.
4. Deploy the updated application manually. Existing SMS flags/credentials remain unchanged; financial flags still off.
5. Set `TWILIO_FINANCIAL_DATA_ENABLED=true` in Production and redeploy. Check private admin views. If Balance permission is denied, leave it unavailable or explicitly approve/configure the separate Auth Token balance capability; do not change keys automatically.
6. Compare a selected UTC period/category with Twilio Console, verify original currency, historical FX metadata and report preview/export consistency. Check low-balance thresholds only as read-only display, without adding funds or changing provider settings.
7. Optional local read-only check: same SQL installed in the intended database, existing private credentials, financial flag true, genuine `next dev`, admin sign-in, SMS left disabled/mock. Use API GET or admin panel Refresh; no send operation exists in this financial capability.

Read-only verification SQL (no payloads/phones/secrets):

```sql
select relrowsecurity from pg_class
where oid='public.twilio_financial_cache'::regclass;
select has_table_privilege('anon','public.twilio_financial_cache','select') as anon_access,
 has_table_privilege('authenticated','public.twilio_financial_cache','select') as browser_access;
select count(*) as cache_rows, max(fetched_at) as last_success
from public.twilio_financial_cache;
```

Rollback: set financial access false and redeploy; leave SMS delivery settings untouched. Existing reports retain financial snapshots/exports, provider calls stop, schema can stay private/inert. Do not drop saved reports, payments or cache/schema automatically. No Twilio or external billing rollback is needed because no provider resource is modified.

## Local verification

```sh
npm run test:twilio-finance
PGLITE_MODULE=/absolute/path/to/@electric-sql/pglite npm run test:twilio-finance-db
ESBUILD_MODULE_PATH=/absolute/path/to/esbuild PLAYWRIGHT_MODULE_PATH=/absolute/path/to/playwright RECOVERY_BUILD_DIR=/absolute/path/to/synthetic-build npm run test:twilio-finance-ui
# Repeat with WEBKIT=1 for WebKit.
npx tsc --noEmit
npm run lint
npm run validate:translations
npm run build
```

Automated tests use synthetic data and mocked provider HTTP, never real SMS or Twilio account operations. PGlite validates SQL/grants/concurrency locally, not actual hosted RLS. Browser fixtures use real React/next-intl in Chromium/WebKit, not a physical iPhone or installed PWA. PDF previews are generated by the existing engine and visually rendered. A production build must use a scratch copy without real environment files, synthetic Supabase credentials and financial/SMS access disabled.

Known manual checks: actual deployed key permissions, real balance/usage freshness, provider account reconciliation, FX endpoint availability, hosted migration/RLS and physical Safari/PWA. A reference-rate usage report is not a certified invoice or complete profit statement. Hosted booking/POS mutation tests requiring an isolated project are intentionally not run against production.

## File inventory

Added:
- `src/lib/twilio-finance/model.ts`, `provider.ts`, `service.ts`, `http.ts`, `reporting.ts`, `report-snapshots.ts`
- `src/app/api/admin/twilio-finance/route.ts`
- `src/components/admin/twilio-finance/TwilioFinancePanel.tsx`, `ExpenseSummary.tsx`
- `src/components/admin/finance/SingleBars.tsx` (extracted existing chart renderer)
- `supabase/migrations/202612080003_twilio_financial_cache.sql`
- `scripts/test-twilio-finance.cjs`, `test-twilio-finance-db.cjs`, `test-twilio-finance-reports.cjs`, `test-twilio-finance-browser.cjs`
- `docs/twilio-finance-reporting.md`

Modified:
- `.env.example`, `package.json`, `messages/en.json`, `messages/de.json`
- `src/components/admin/AdminDashboardView.tsx`, `SmsSettings.tsx`, `FinancialReportsPanel.tsx`, `finance/FinanceOverview.tsx`
- `src/lib/finance/report-types.ts`, `src/lib/finance/reports.ts`
- `src/app/actions/financial-reports.ts`, `src/app/api/admin/financial-reports/temporary/route.ts`
- `scripts/test-sms-browser.cjs` (mocked disabled financial response)
- `docs/twilio-sms-integration.md`

No files deleted; no runtime dependency added. The prior uncommitted SMS implementation remains in the workspace. Gmail, Calendar, booking/consent/lifecycle/provider/callback/worker, Auth/recovery, Analytics, push and PWA implementations are unchanged by this finance extension.

## Verification recorded 2026-12-08

Passed: `test:twilio-finance` (mocked provider/cache/admin security plus existing report engine/snapshot tests), `test:twilio-finance-db` (in-memory PostgreSQL), Chromium and WebKit finance UI suites for EN/DE at 320/390/768/1280/1440, and existing SMS UI regression. PDFs in both languages were generated by pdf-lib; the appended expense/audit pages were rendered with Poppler for visual review. These are synthetic examples, not real account statements.

Passed `npx tsc --noEmit`, ESLint, translation validation and `git diff --check`. The standard production build passed with lint/type checks enabled in a scratch copy containing no environment files, synthetic Supabase configuration and disabled financial/SMS access; a 6 GB Node heap was used. Three existing image warnings remain; no rule was disabled.

Passed existing SMS provider/worker/API/local-live and SQL lifecycle suites; email safety; production logging; localization; administrator/customer Calendar; Analytics; admin push; Auth forms; password recovery; site-mode regression tests. No actual SMS, Twilio finance/FX request, hosted SQL or customer record was used by automated tests. Existing hosted-project booking/POS/authorization mutation suites were skipped to avoid production writes. No deployment, commit, environment edit or external billing modification was performed. Real credentials/permissions/data and physical device/PWA checks remain manual.

## Provider-data and overview refinement (2026-12-08)

Confirmed by read-only inspection of the configured project's normalized cache:

- `sms` had numeric usage/count 1 but a null unit; outbound explicitly reported `segments`. The old `units()` required a unit and discarded the aggregate quantity. Numeric quantities now survive as unspecified reported units. The main summary prefers the separately labelled outbound quantity, without inferring that an unspecified SMS unit means segments.
- The FX resource had `financial_fx_unavailable` without a successful payload. A public ECB/Frankfurter request from 2025-12-25 returned a carry-in publication dated 2025-12-24. The old parser rejected any row before `from`, so a successful time series became an error. The repaired parser accepts a bounded carry-in while each expense still requires a publication on/before its date and at most seven days old. A direct public FX check using the repaired implementation succeeded; no Twilio send/billing API operation was used.
- An empty successful prior-month slice produced an empty currency map, which the UI displayed as unavailable despite a computed zero. Confirmed empty/zero-price data now produces zero expense in a known account currency, without requiring an exchange rate. Missing prices/currencies on nonzero charges and failed provider retrieval remain unavailable, not zero.
- Zero-price rows previously required FX too; they no longer do. A current period with a future end date is provisional through the current UTC day, not marked incomplete just because its requested end is later. An entirely future period remains unavailable.

The repaired FX parser uses `fx:v2:...` keys. Existing failed parser cache entries do not need manual deletion, and the existing private cache/grants/leases are retained. Manual Refresh also refreshes FX within existing cooldown/rate limits. No SQL migration, new dependency, credential change or new environment variable is required. Restart/reload the local app, or deploy the code manually when authorized, then Refresh. Do not reset rate-limit or cache tables to force a refresh.

Primary SMS expenditure is independent of optional outbound/account-total retrieval and application operational counters. Optional failures are shown in Advanced Details, not added to financial incompleteness. Unknown optional amounts are not represented as confirmed zero. Missing genuine conversion data still prevents inclusion in CHF expenses/results. The provider SMS aggregate remains the single expense source; balances, top-ups, account totals and app message prices are never deducted again.

The main financial panel now prioritizes balance, current/lifetime/selected spending, reported SMS usage, warnings, chart and localized synchronization time. Display amounts use exactly two decimals; normalized provider amounts and saved snapshots retain twelve-place decimal precision. Technical definitions, precise amounts, reconciliation counters, separate timestamps and diagnostics are collapsed by default in a native keyboard-accessible Advanced Details disclosure. Synchronization timestamps use localized Europe/Zurich formatting. Report exports retain machine-readable audit timestamps and their frozen source values.

Existing saved reports are immutable: an old incomplete report is not silently rewritten with new rates. After refreshing, generate a new preview/report to obtain the repaired CHF expense; Finance, PDF and CSV continue using the same normalized snapshot and rate audit.

Refinement files: `src/lib/twilio-finance/{provider,model,service,reporting}.ts`, `src/components/admin/twilio-finance/{TwilioFinancePanel,ExpenseSummary}.tsx`, `messages/en.json`, `messages/de.json`, the existing finance API/report/browser test scripts, this documentation and the SMS integration documentation. No schema or provider-delivery code changed.

## December financial-report completion

The original `1200-financial-summary-2026-12-01-to-2026-12-31.pdf` was located in Downloads and inspected read-only. Its SMS page confirmed unavailable CHF/rates even for the zero row, no aggregate quantity despite an outbound segment, raw timestamps and pipe-separated audit rows. The original file was not modified.

Further corrections:
- `throughDate` records the provider data cutoff rather than treating the selected future month-end as missing data. Current-period usage is provisional. An entirely future/no-data period remains unavailable. Historical/legacy report cutoff presentation derives from its stored successful synchronization if no explicit cutoff exists, without fetching new provider data.
- Operating results retain the exact existing report net-sales basis and deduct SMS once. Net sales are retained in the new JSON snapshot metadata. Margin stays mathematically null for non-positive revenue and is displayed as **Not applicable** for zero revenue, not as zero or a missing expense.
- The PDF section is now **Operating Expenses — SMS Notifications**, using the existing pdf-lib document/fonts/branding. It has concise original/CHF spending, balance, quantity, net sales, SMS-adjusted result, margin, status and cutoff fields. Daily rows are aligned into separate date, original amount, currency, CHF, rate and rate-date columns, sorted chronologically and paginated. Higher precision is retained for individual SMS costs/rates; main summary amounts use two decimals. Short footnotes replace the implementation paragraphs. Temporary/saved status and saved report number are explicit.
- CSV keeps its original sales columns and exact numeric audit values, adds the same financial completeness/cutoff metadata, sorts daily expense rows consistently, and marks FX as **Not required** for a confirmed zero-cost row. It does not add a second expense or convert prepaid funds into expenditure.
- Report preview and Finance summaries use the same monetary model; extended diagnostics are collapsed. Existing saved financial values/rates are not refreshed or rewritten. Newly generated temporary/saved reports use the repaired normalized expense snapshot.
- Fixed, sanitized operational diagnostics distinguish financial HTTP/JSON failures, FX HTTP/network/invalid-response failures, missing historical rates and cache RPC persistence/claim failures. Existing safe logging strips secrets/raw payloads. Genuine nonzero conversion failures remain incomplete.

New files for this completion: `src/lib/twilio-finance/pdf.ts` (page renderer within the existing generator, not another PDF engine) and `scripts/test-twilio-finance-december.cjs`. Additional modified files: `src/lib/finance/reports.ts`, `src/lib/finance/report-types.ts`, `package.json`; the financial service/model/reporting/UI/translations/tests listed above. No SQL or environment update is required.

The acceptance suite freezes time at December 8, 2026, uses USD 19.7988 balance, USD 0.2012 spending, one explicitly reported outbound segment, December 7 zero expense, December 8 nonzero expense, zero CHF net sales and a December 1–31 period. With the explicitly mocked 0.80 CHF/USD reference rate published December 7 (current-day delay), it yields CHF 0.16 expense, CHF -0.16 operating result, provisional December 8 cutoff and a not-applicable margin. **0.80 is a test fixture, not a live exchange-rate claim.** Finance calculation and both exports consume the same snapshot and never independently refetch during export.

Verified: financial/API/cache/report suites, the exact December suite, in-memory SQL/grants/cache fencing, SMS and email safety regressions, localization and sanitized logging; TypeScript, ESLint, translation validator, standard production build with checks enabled, and Chromium/WebKit EN/DE layouts at 320/390/768/1280/1440. The build uses a scratch copy without real environment files and disabled financial/SMS transport; three existing image warnings remain. New PDF pages were rendered and visually inspected in both languages; Poppler text bounding boxes stay within page bounds. Physical iPhone/PWA and a newly generated production report after deployment remain manual checks. Read-only normalized cache inspection and public FX endpoint checks were performed, but no SQL migration, real SMS, Twilio billing change, production deployment or commit was performed.

Synthetic acceptance PDFs are explicitly labelled `SYNTHETIC TEST - MOCK FX` in the business header to avoid confusing the mocked rate with an actual account statement. The browser acceptance suite also verifies a zero-sales Finance view displays the negative SMS-adjusted result and a not-applicable margin. The original downloaded PDF remains untouched.
