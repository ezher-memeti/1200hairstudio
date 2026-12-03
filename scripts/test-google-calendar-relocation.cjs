const assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript');
function load(file,mocks={}){const mod={exports:{}};new Function('require','module','exports',ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText)(name=>name==='server-only'?{}:Object.hasOwn(mocks,name)?mocks[name]:require(name),mod,mod.exports);return mod.exports;}
const routes=load('src/lib/google-calendar/routes.ts');
(async()=>{
for(const locale of ['en','de'])for(const folder of ['site-settings','settings'])assert.equal(routes.calendarSettingsReturnPath(`/${locale}/admin/${folder}/integrations`),`/${locale}/admin/settings/integrations`);
for(const path of ['//evil.invalid','https://evil.invalid','/fr/admin/settings/integrations','/en/admin/settings/integrations?next=https://evil.invalid','/en/admin/settings/integrations/extra'])assert.equal(routes.calendarSettingsReturnPath(path),null);
assert.equal(routes.legacyCalendarSettingsDestination({calendar:'connected',code:'private',state:'private',next:'https://evil.invalid'}),'/admin/settings/integrations?calendar=connected');
for(const calendar of ['untrusted', ['connected','invalid_state'],undefined])assert.equal(routes.legacyCalendarSettingsDestination({calendar}),'/admin/settings/integrations');
let allowed=true,seen='';const legacy=load('src/app/admin/(dashboard)/site-settings/integrations/page.tsx',{'@/lib/auth/customer':{requireAdminUser:async()=>{if(!allowed)throw new Error('forbidden');}},'@/i18n/server':{redirect:async path=>{seen=path;throw new Error('redirect');}},'@/lib/google-calendar/routes':routes}).default;
await assert.rejects(legacy({searchParams:Promise.resolve({calendar:'authorization',code:'private'})}),/redirect/);assert.equal(seen,'/admin/settings/integrations?calendar=authorization');allowed=false;seen='';await assert.rejects(legacy({searchParams:Promise.resolve({})}),/forbidden/);assert.equal(seen,'');
const notification=load('src/lib/notifications/server.ts',{'@/lib/supabase/admin':{},'@/lib/auth/customer':{},'@/lib/logging':{},'@/lib/push/preferences':{},'@/lib/appointments/date-utils':{}});
assert.deepEqual(await notification.resolveNotificationTarget({}, {kind:'calendar_integration_issue'}),{href:'/admin/settings/integrations',missing:false});
assert(!fs.readFileSync('src/components/admin/SiteSettingsNav.tsx','utf8').includes('integrations'));
assert(fs.readFileSync('src/components/admin/AdminSettingsNavigation.tsx','utf8').includes('href="/admin/settings/integrations"'));
assert(fs.readFileSync('src/app/admin/(dashboard)/settings/integrations/page.tsx','utf8').includes('await requireAdminUser()'));
console.log('PASS relocated destinations, old/new localized OAuth allowlist, safe legacy query forwarding, protected legacy redirect, notification deep links and navigation placement.');
})().catch(error=>{console.error(error);process.exitCode=1;});
