# Calendar Integration page relocation (existing production installation)

New routes: `/de/admin/settings/integrations`, `/en/admin/settings/integrations`.

Calendar Integration now appears in the existing Settings navigation: vertical on desktop, horizontal/scrollable on smaller screens. Existing Settings tabs retain local draft/state behavior; returning from Integrations uses an allowlisted `?section=` to open the selected Settings section. Both navigation variants reuse existing English/Swiss German translations and the current interface locale. The Calendar component's controls/styling are unchanged.

Old `/de/admin/site-settings/integrations` and `/en/admin/site-settings/integrations` remain administrator-protected redirects. Only known `calendar` outcome codes are forwarded; raw OAuth codes, state, tokens, arbitrary redirect parameters and repeated values are dropped. Locale comes from the existing localized request architecture. Old stored OAuth return paths are strictly validated and normalized to the new path, including errors and reconnect returns. New authorizations store the new path.

## Manual rollout — no reauthorization

1. Review **only** `supabase/migrations/202611290002_calendar_settings_route.sql`. Compare the existing hosted `gc_begin_oauth` definition/security metadata with the repository version if the hosted function has been independently customized. This incremental migration uses `CREATE OR REPLACE FUNCTION` with the same identity, body/security checks, `SECURITY DEFINER`, empty `search_path` and existing privileges. Only its exact return-path allowlist expands from two to four entries. No records are updated, deleted or inserted by the migration.
2. Manually apply that incremental file in Supabase SQL Editor or the normal reviewed migration process **before deploying the new application**. Do not rerun `202611290001_google_calendar.sql`, reapply scheduler SQL or rerun the original integration rollout.
3. Verify the definition/grants with the read-only query below. The allowlist must include `/de/admin/settings/integrations`, `/en/admin/settings/integrations` and both corresponding legacy `/site-settings/integrations` paths. Retaining legacy paths lets the currently deployed application and in-flight states continue during rollout.
4. Deploy the application through the normal manual approval process. No environment variable, Google Cloud setting, OAuth callback URI, encryption key, token or scheduler change is required. The callback remains `/api/admin/integrations/google-calendar/callback`.
5. Open the new page in German and English, confirm the existing connected account/calendar and settings are shown, and check that Settings is active in the admin navigation. Visit each legacy localized URL with `?calendar=connected` and confirm the language and safe notice survive the redirect. Check toolbar, appointment details and existing Calendar-issue notification links. These checks require only normal page/status reads.
6. **Do not click Connect, Reconnect, Sync now or Save merely to validate relocation.** No new Google calendar, full reconciliation or account authorization is needed. Existing encrypted credentials, states, queues, mappings and scheduled synchronization continue unchanged.

```sql
select p.oid::regprocedure as function_identity,
       p.proowner::regrole as owner,
       p.prosecdef as security_definer,
       p.proconfig as configuration,
       p.proacl as privileges,
       has_function_privilege('anon',p.oid,'execute') as anon_execute,
       has_function_privilege('authenticated',p.oid,'execute') as authenticated_execute,
       has_function_privilege('service_role',p.oid,'execute') as service_execute,
       pg_get_functiondef(p.oid) as definition
from pg_proc p
where p.oid='public.gc_begin_oauth(text,uuid,text,text,text,text)'::regprocedure;
-- anon/authenticated false, service_role true; owner/ACL unchanged.
```

Rollback: redeploy the preceding application if necessary; the expanded function is backward-compatible, so leave the migration in place. Do not roll back credentials, records or the scheduler. A newly initiated OAuth attempt in flight during an application rollback may need restarting because the old application only recognizes legacy return paths; existing authorized synchronization is unaffected.

## Verification and files

- `npx tsc --noEmit`, `npm run lint`, standard production build with lint enabled.
- `node scripts/test-google-calendar-relocation.cjs`: strict old/new paths, safe query forwarding, legacy auth protection, notification target and navigation placement.
- `npm run test:google-calendar`: existing provider/worker/security tests plus new OAuth destinations and legacy state normalization.
- `PGLITE_MODULE=/tmp/1200-calendar-test-tools/node_modules/@electric-sql/pglite npm run test:google-calendar-db`: both migrations in disposable in-memory PostgreSQL, preserving function OID/owner/ACL; old/new localized allowlists and rejection of unsafe returns. Existing integration/queue tests remain synthetic.
- `scripts/test-google-calendar-browser.cjs`: real shared Settings header/navigation and unchanged Calendar component with mocked API responses in EN/DE, active integration navigation, compact links and responsive widths.
- Existing notification, localization, site-mode and admin-content regression tests. No live SQL, customer changes, Calendar API writes, email or push sends are needed.

Changed application files:

- New `src/app/admin/(dashboard)/settings/integrations/page.tsx`.
- Legacy `src/app/admin/(dashboard)/site-settings/integrations/page.tsx` redirect.
- `src/app/admin/(dashboard)/settings/page.tsx` allowlisted initial section.
- New `src/components/admin/AdminSettingsNavigation.tsx` shared existing Settings header/navigation.
- `src/components/admin/AdminSettingsView.tsx` reuses that navigation/header.
- `src/components/admin/SiteSettingsNav.tsx` removes the old tab.
- `src/components/admin/integrations/CalendarIntegration.tsx` changes only the compact Settings link.
- New `src/lib/google-calendar/routes.ts` strictly validates page destinations and safe legacy query values.
- `src/lib/google-calendar/oauth.ts` changes page destinations/allowlists only.
- `src/lib/notifications/server.ts` changes the Calendar-issue destination.
- New incremental SQL migration named above; original migration is unchanged.
- Calendar OAuth/database/browser tests, new relocation test and these two documentation files.

No API route, scheduler, credential configuration, service/provider/worker, event mapping logic, Gmail or booking implementation changes are part of this relocation.

## Exact change inventory

```text
docs/google-calendar-integration.md
docs/google-calendar-settings-relocation.md
scripts/test-google-calendar-browser.cjs
scripts/test-google-calendar-db.mjs
scripts/test-google-calendar-oauth.cjs
scripts/test-google-calendar-relocation.cjs
src/app/admin/(dashboard)/settings/integrations/page.tsx
src/app/admin/(dashboard)/settings/page.tsx
src/app/admin/(dashboard)/site-settings/integrations/page.tsx
src/components/admin/AdminSettingsNavigation.tsx
src/components/admin/AdminSettingsView.tsx
src/components/admin/SiteSettingsNav.tsx
src/components/admin/integrations/CalendarIntegration.tsx
src/lib/google-calendar/oauth.ts
src/lib/google-calendar/routes.ts
src/lib/notifications/server.ts
supabase/migrations/202611290002_calendar_settings_route.sql
```

Verification: TypeScript, ESLint (three existing image warnings), Calendar/OAuth/relocation and synthetic PostgreSQL tests, notification/i18n/site-mode/admin-content regressions, translation validation, and standard production build with lint enabled passed. The build used an isolated copy, synthetic loopback Supabase responses, Calendar disabled and an 8GB Node heap. Browser checks used real components with mocked API responses at 320/390/768/1440px; physical iPhone and live production checks were not performed.
