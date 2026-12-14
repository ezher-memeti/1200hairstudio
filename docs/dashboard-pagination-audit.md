# Dashboard pagination audit and implementation status

The requested follow-up pagination is implemented. No hosted SQL, production records, deployment, credentials or notification provider were modified. The incremental read-function migration below must be applied manually before releasing the updated application.

## Implemented

| Surface | Server paging | Notes |
| --- | --- | --- |
| Admin Appointments → List | 20, 10/20/50 selector | Database range/count within the selected week. Day/week/calendar views remain complete. Date/view navigation resets the page. |
| Admin Appointments → recurring bookings | Independent current/history pages | Database partitions before paging; stable created_at/id ordering. Related names and next bookings limited to selected series. |
| Customer Account → bookings/history | 20, 10/20/50 selector | Customer ownership, upcoming/past/cancelled predicates and sorting apply before range/count. Never serializes encrypted management tokens. |
| Customer Account → recurring bookings | Independent current/history pages | Same shared manager. Selected customer comes from authenticated ownership, not query parameters. |
| Customer Account → receipts | 20, 10/20/50 selector | Receipt query joins the owning appointment; does not download all appointment IDs. |
| Admin Finance → transactions | 20, 10/20/50 selector | Date/method/status/service/type filters run in the database across all matching records. Zurich calendar date boundaries. Includes inactive services in filter choices. |
| Admin Finance → sales | 20, 10/20/50 selector | Bounded related data; selected sale deep link loads independently of the page. |
| Admin Finance → receipts | 20, 10/20/50 selector | Displays total count, not just page length. |
| Admin Finance → saved reports | 20, 10/20/50 selector | Does not change report generation, calculation, PDF/CSV or saved snapshots. |
| Admin Marketing → campaigns/drafts | Independent pages | Counts use database counts, not the displayed page. Both lists remain accessible. |
| Admin Marketing → campaign recipients | 20, 10/20/50 selector | Paginated in the detail panel; status totals are global. No full customer directory download for this panel. |
| Admin Customers → email history | Existing server pagination standardized to 20/10/50 | Shared controls, deterministic timestamp/id order, stale-page correction and joined uncapped name/email search. |
| Admin SMS history | Existing server pagination standardized to 20/10/50 | Existing authorization/environment/phone masking unchanged; stale last pages recover after deletion. |
| Admin notification center | Existing keyset pagination retained | Existing owned cursor pagination is already bounded; no replacement with offset pagination. |

Shared UI: `src/components/shared/Pagination.tsx`. Shared validation/ranges/results: `src/lib/pagination/`. URL navigation preserves unrelated filters, locale and browser history; optional prefixes isolate independent lists. The controlled variant supports panels without replacing the route. Buttons have 44px touch targets, pending/disabled states, accessible names/status and EN/DE labels.

The shared page reader issues one exact-count, limited query; only an out-of-range page with remaining records is retried at the final page. Sales uses a count read before retrieving/enriching its page. Recurring bookings perform a bounded page read followed by enrichment reads; marketing summary counters use separate database counts. Related receipt/customer/service data is limited to displayed rows. No numerical production CPU reduction is claimed: production metrics/query plans were not measured.

Customer overview queries separately fetch the next appointment, three recent appointments and last completed appointment. Those summaries do not change with history pagination. Receipt links for those rows and the displayed appointment page are resolved independently of receipt-list pagination.

Transaction CSV export explicitly retrieves **all matching pages**, only when requested, and retains admin authorization. Finance totals/report calculations continue using their existing complete financial source, never the displayed page. Paging exports is not snapshot isolation; concurrent financial changes can still affect an export, as before.

## Completed follow-up

| Surface | Implementation |
| --- | --- |
| Customer directory | Private SQL RPC performs legacy guest merging, administrator exclusions, global search/CRM filters/sorting and aggregate statistics before returning a page. Stable ID tie-breaks, stale-page clamping, URL page/filter state and browser Back support. Deep-linked customers outside the current page are fetched independently. |
| Customer workspace appointments | Independent 20-record upcoming/history pages, fetched only while that tab is open. Existing appointment links and status information remain available. |
| Customer workspace activity | Database-side union of customer creation, appointment booking/status events and recurring-series activity; chronological stable pages instead of a complete browser array. |
| Customer workspace email history | Shared 10/20/50 pager; fixed an effect that could cancel its own initial load. Stable created_at/id ordering and deleted-page correction. |
| Customer workspace recurring bookings | Bounded current/history reads for the selected customer only. Preserves admin actions, selected customer options and refresh after successful actions. |
| Admin customer loyalty cards | One private batch aggregate read for displayed/linked customer IDs; no full visit/reward histories downloaded for progress cards. |
| Customer loyalty | Independent visit/reward pages. Current-cycle progress, eligible totals, earned/redeemed counts and newest usable reward are computed from complete owned data, independent of displayed pages. Overview fetches aggregates without history rows. |
| Register sessions | Global Zurich date, admin-label and discrepancy filters before pagination. The latest closed register used for opening cash stays independent of filters/page. |
| Register activity/movements | Paged, chronological union of opening, completed payments/refunds, movements and closing events. Summary totals are database aggregates; existing close/reconciliation/report code remains complete and unchanged. |
| Admin Calendar sync history | All jobs for the current authorized integration accessible through stable updated_at/id pages and a global status filter. Existing summary counters, provider actions and incremental synchronization are unchanged. |
| Customer Calendar sync history | Collapsible, lazily loaded, owned integration history with status filters and pages. Does not return credentials, private Google IDs, customer information or raw provider payloads. |
| Email search | Private joined email-log/customer-name RPC, with exact full matching count and no 200-customer ID cap or giant IN list. |

All new read functions are service-role-only, have a fixed empty search path and are called only after existing server-side admin or verified customer authorization. Direct browser roles cannot execute them. Customer ownership is resolved through the existing authenticated profile/customer relationship, never from a browser-supplied ownership flag.

Directory aggregates and histories are separate: no CRM status, favorite service, loyalty progress, register balance, filter result or total is derived from only the displayed page. Full histories are not serialized into each directory row. Search is debounced; pending input is retained across slower responses. Customer workspace navigation keeps labels on a single horizontally scrollable line at narrow widths.

## Intentionally not paginated

Calendar day/week/month views, dashboard summary cards, business-hours/notification/configuration lists, service/configuration selectors, customer selection dropdowns and small curated content lists. Notification cursor pagination is already implemented. Complete-source operations used for financial reports/reconciliation, customer exports and marketing eligibility/recipient selection retain their existing semantics; they are not silently restricted to a presentation page. The marketing audience-selection workflow itself was not changed in this follow-up.

## Database / rollout

### Required incremental SQL

Apply **only** `supabase/migrations/202612130005_dashboard_pagination.sql` for this pagination change, after the existing application schema/migrations. Do not rerun base migrations, customer Calendar table DDL or the original Calendar integration migration.

1. Review/backup the existing function definitions and inspect the read-only checks below.
2. Execute the complete incremental file in the Supabase SQL Editor as the database owner. It is transactional and re-runnable: CREATE OR REPLACE read helpers, explicit execution grants and a PostgREST schema reload notification. It creates no tables, modifies no customer/financial rows and changes no existing RLS policies, triggers, schedulers or integration functions.
3. Verify the function signatures and grants below. A browser role must have no EXECUTE privilege on these functions.
4. Release the reviewed application through the normal deployment process **only when authorized**. No environment-variable changes or Google reauthorization are required.
5. Verify real authorized pages against the project after rollout. This work did not execute hosted SQL or validate hosted PostgREST relationships/RLS.

Do not deploy the new readers before the migration: missing functions produce a database/schema-cache error. No unbounded fallback is introduced. PGRST202 means the helper/signature/schema cache must be checked, not that security should be bypassed.

Functions added: `dashboard_customer_source`, `dashboard_customer_directory`, `dashboard_customer_workspace`, `dashboard_email_history`, `dashboard_loyalty`, `dashboard_admin_loyalty`, `dashboard_register_summary`, `dashboard_register_sessions`, `dashboard_register_activity`. They only read existing tables. Legacy optional appointment identity fields are projected through JSON compatibility access; no new appointment columns are required.

Existing PostgREST foreign-key relations are reused. Private helper grants were executed and tested in local PostgreSQL; this is not proof of hosted RLS enforcement.

### Index review

Repository indexes include `register_sessions_opened_at_idx`, `register_movements_session_idx`, `payments_register_session_id_idx`, the admin Calendar integration/status queue index and the customer Calendar queue indexes. They support the existing ownership/session predicates. Legacy matching now builds deterministic email/phone maps once rather than issuing a customer lookup for every legacy appointment.

Before deployment, review existing indexes and actual query plans on a safe read-only connection. Candidate ordered indexes are `(issued_at DESC,id DESC)` on receipts, `(generated_at DESC,id DESC)` on financial_reports, `(completed_at DESC,id DESC)` on sales, `(paid_at DESC,id DESC)` on payments, `(created_at DESC,id DESC)` on recurring_bookings, `(customer_id,start_at,id)` on appointments and `(campaign_id,created_at,id)` on marketing_campaign_recipients. Do not blindly add duplicates or run blocking index DDL on production.

Read-only index inventory:

```sql
select schemaname, tablename, indexname, indexdef
from pg_indexes
where schemaname = 'public'
  and tablename in ('appointments','recurring_bookings','receipts','financial_reports',
                    'sales','payments','marketing_campaigns',
                    'marketing_campaign_recipients','customer_email_logs','sms_queue')
order by tablename,indexname;

select conrelid::regclass as source_table, conname, pg_get_constraintdef(oid)
from pg_constraint
where contype = 'f'
  and conrelid in ('public.receipts'::regclass,'public.payments'::regclass,
                  'public.marketing_campaign_recipients'::regclass)
order by source_table::text,conname;
```

### Read-only checks before and after SQL

Before: inspect existing functions (normally none of these names before first installation), indexes, record counts and existing policies. After: expect nine stable SECURITY DEFINER read functions, empty search paths, service-role EXECUTE and no anonymous/authenticated EXECUTE; record counts/policies remain unchanged.

```sql
select p.oid::regprocedure as signature, p.prosecdef, p.provolatile, p.proconfig,
       has_function_privilege('anon',p.oid,'EXECUTE') as anon_execute,
       has_function_privilege('authenticated',p.oid,'EXECUTE') as browser_execute,
       has_function_privilege('service_role',p.oid,'EXECUTE') as service_execute
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in
 ('dashboard_customer_source','dashboard_customer_directory','dashboard_customer_workspace',
  'dashboard_email_history','dashboard_loyalty','dashboard_admin_loyalty',
  'dashboard_register_summary','dashboard_register_sessions','dashboard_register_activity')
order by p.proname;

select 'customers' as source,count(*) from public.customers
union all select 'appointments',count(*) from public.appointments
union all select 'loyalty_visits',count(*) from public.loyalty_visits
union all select 'loyalty_rewards',count(*) from public.loyalty_rewards
union all select 'register_sessions',count(*) from public.register_sessions
union all select 'register_movements',count(*) from public.register_movements
union all select 'payments',count(*) from public.payments;

select schemaname,tablename,policyname,roles,cmd,qual,with_check
from pg_policies where schemaname='public'
order by tablename,policyname;
```

Counts can change due to legitimate concurrent business activity; comparisons are meaningful only during an otherwise idle verification window. These queries expose no customer details or credentials.

Rollback: restore the prior application revision first. The new read helpers may safely remain unused. If removal is necessary, revoke their execution and drop only these nine functions, dropping callers before their shared source/loyalty/register-summary helpers; do not use CASCADE and do not drop tables/policies. No data rollback is required.

## Verification

- `npm run test:pagination`: shared paging calculations plus actual server modules with mocked auth/Supabase. Covers ownership before private reads, full filtered financial/marketing counts, UTC/Zurich boundaries, uncapped email search arguments and full CSV paging.
- `npm run test:pagination-db`: executes the actual incremental SQL in isolated PostgreSQL/WASM with synthetic rows. Covers 245 directory identities, legacy matching/admin exclusion/global filters/stable pages, workspace histories, 244 matching email customers, loyalty cycle/reward expiry/independent histories, register totals/activity, comparison to the existing cash calculation, private grants and migration reapplication without customer/financial data changes.
- `npm run test:pagination-ui`: real components with synthetic data/actions/navigation in Chromium, WebKit and Firefox for the shared pager; Chromium/WebKit for complete directory/workspace, loyalty, register and admin/customer Calendar histories. EN/DE, 320/390/768/1440 plus shared 1024px. Exercises page changes, page size, search/reset/Back, off-page customer deep links, modal history paging, keyboard, loading and overflow. Screenshots inspected; no physical iPhone/Android or installed-PWA verification claimed.
- Existing i18n/localization, notification, authentication-form, booking-horizon, SMS, Twilio financial/report and admin/customer Calendar tests (including isolated Calendar SQL and incremental 221-job regression) remain relevant and are run with synthetic/mocked boundaries.
- TypeScript, ESLint and standard production build run normally. Verification uses a larger Node heap where required by this project's size; no checks or rules are disabled. Three existing next/image warnings remain unrelated.
- Hosted-mutation suites (`test:authorization`, `test:security-booking`, `test:pos`) are not run without an isolated Supabase test project. No production appointments, payments, accounts, messages or configuration were changed. Hosted schema compatibility, actual RLS and production query plans need operator verification after applying the SQL.

## Files changed across both pagination passes

- `messages/de.json`
- `messages/en.json`
- `package.json`
- `scripts/test-admin-notifications.cjs`
- `scripts/test-google-calendar.cjs`
- `src/app/account/page.tsx`
- `src/app/actions/customers.ts`
- `src/app/admin/(dashboard)/appointments/page.tsx`
- `src/app/admin/(dashboard)/customers/emails/page.tsx`
- `src/app/admin/(dashboard)/customers/page.tsx`
- `src/app/admin/(dashboard)/finance/receipts/page.tsx`
- `src/app/admin/(dashboard)/finance/register/page.tsx`
- `src/app/admin/(dashboard)/finance/reports/page.tsx`
- `src/app/admin/(dashboard)/finance/sales/page.tsx`
- `src/app/admin/(dashboard)/finance/transactions/page.tsx`
- `src/app/admin/(dashboard)/marketing/actions.ts`
- `src/app/admin/(dashboard)/marketing/page.tsx`
- `src/components/account/CustomerAccountView.tsx`
- `src/components/account/CustomerCalendarSection.tsx`
- `src/components/account/CustomerLoyaltyView.tsx`
- `src/components/admin/AdminAppointmentsView.tsx`
- `src/components/admin/AdminCustomersView.tsx`
- `src/components/admin/AdminEmailHistoryView.tsx`
- `src/components/admin/AdminMarketingView.tsx`
- `src/components/admin/SmsSettings.tsx`
- `src/components/admin/finance/FinanceReceipts.tsx`
- `src/components/admin/finance/FinanceTransactions.tsx`
- `src/components/admin/finance/RegisterManager.tsx`
- `src/components/admin/finance/SalesManager.tsx`
- `src/components/admin/integrations/CalendarIntegration.tsx`
- `src/components/recurring-bookings/RecurringBookingManager.tsx`
- `src/lib/appointments/queries.ts`
- `src/lib/customers/email-logs.ts`
- `src/lib/customers/queries.ts`
- `src/lib/customers/status.ts`
- `src/lib/customers/types.ts`
- `src/lib/finance/queries.ts`
- `src/lib/google-calendar/api.ts`
- `src/lib/loyalty/customer-summary.ts`
- `src/lib/marketing/queries.ts`
- `src/lib/marketing/types.ts`
- `src/lib/receipts/server.ts`
- `src/lib/recurring-bookings/service.ts`
- `src/lib/register/server.ts`
- `src/lib/register/types.ts`
- `src/lib/sales/server.ts`
- `src/lib/sms/admin.ts`
- `src/lib/pagination/index.ts`
- `src/lib/pagination/query.ts`
- `src/components/shared/Pagination.tsx`
- `src/lib/finance/transaction-page.ts`
- `src/app/actions/transaction-export.ts`
- `src/lib/customers/pagination.ts`
- `src/app/actions/customer-workspace.ts`
- `src/components/admin/CustomerWorkspaceHistory.tsx`
- `src/lib/register/pagination.ts`
- `src/app/actions/register-history.ts`
- `src/lib/customer-calendar/history.ts`
- `src/app/api/customer/integrations/calendar/history/route.ts`
- `src/components/account/CustomerCalendarHistory.tsx`
- `supabase/migrations/202612130005_dashboard_pagination.sql`
- `scripts/test-pagination.cjs`
- `scripts/test-pagination-browser.cjs`
- `scripts/test-dashboard-pagination.cjs`
- `scripts/test-dashboard-pagination-db.cjs`
- `scripts/test-dashboard-pagination-browser.cjs`
- `scripts/test-dropdown-keyboard-browser.cjs` (navigation mocks updated for the shared pager; existing assertions retained)
- `docs/dashboard-pagination-audit.md`

Existing uncommitted dropdown/keyboard work is preserved. Nothing is committed or deployed.

Final verification: all 20 safe checks and the standard production build passed. ESLint retains three pre-existing next/image warnings. Browser and SQL coverage is synthetic/local; hosted SQL and physical-device/PWA checks were not performed.
