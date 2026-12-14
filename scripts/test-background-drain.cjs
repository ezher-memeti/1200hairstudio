// Bounded real drain helper, synthetic jobs and clock only.
const assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript');
const m={exports:{}};new Function('require','module','exports',ts.transpileModule(fs.readFileSync('src/lib/background/drain.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText)(()=>({}),m,m.exports);
(async()=>{
 let queue=Array.from({length:160},(_,id)=>({id})),active=0,peak=0,invocations=0;const done=[];
 while(queue.length){invocations++;await m.exports.drainCalendarJobs(async()=>queue.splice(0,4),jobs=>Promise.all(jobs.map(async j=>{active++;peak=Math.max(peak,active);await Promise.resolve();done.push(j.id);active--;return j.id;})),Date.now()+40000);}
 assert.equal(invocations,5);assert.equal(peak,4);assert.equal(new Set(done).size,160);
 let claims=0;await m.exports.drainCalendarJobs(async()=>{claims++;return[]},async()=>[],Date.now()+40000);assert.equal(claims,1);
 await m.exports.drainCalendarJobs(async()=>{throw Error('deadline must prevent claim')},async()=>[],Date.now()+10000);
 console.log('PASS bounded drain: 160 events in five invocations, four-way concurrency, unique processing, idle exit and deadline headroom. Synthetic only.');
})().catch(e=>{console.error(e);process.exitCode=1});
// Actual middleware with only its session dependency mocked: exact machine paths bypass it.
const {NextRequest}=require('next/server');
const middlewareModule={exports:{}};let sessionCalls=0;
new Function('require','module','exports',ts.transpileModule(fs.readFileSync('src/middleware.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText)(name=>{
 if(name==='@/lib/auth/url')return{getSiteUrl:()=> 'https://1200hairstudio.ch'};
 if(name==='@/lib/site-mode')return{getSiteMode:()=> 'live',siteModeDestination:()=>null};
 if(name==='@/i18n/config')return{isNonLocalizedPath:p=>p.startsWith('/api/'),isLocale:l=>['en','de'].includes(l),resolveLocale:()=> 'en'};
 if(name==='@/lib/supabase/middleware')return{updateSession:async()=>{sessionCalls++;return new Response(null)}};
 return require(name);
},middlewareModule,middlewareModule.exports);
(async()=>{
 for(const pathname of ['/api/internal/jobs/google-calendar-sync','/api/internal/jobs/customer-calendar-sync','/api/internal/sms','/api/internal/admin-push','/api/internal/appointment-reminder-email'])await middlewareModule.exports.middleware(new NextRequest('https://1200hairstudio.ch'+pathname));
 assert.equal(sessionCalls,0);
 for(const pathname of ['/api/internal/sms/other','/api/admin/sms','/api/internal/jobs/google-calendar-sync-other'])await middlewareModule.exports.middleware(new NextRequest('https://1200hairstudio.ch'+pathname));
 assert.equal(sessionCalls,3,'other routes retain session processing');
 console.log('PASS exact machine middleware paths skip redundant browser Auth; neighboring/admin paths retain session processing. Existing route suites test their independent authentication.');
})().catch(e=>{console.error(e);process.exitCode=1});
(async()=>{
 for(const [file,endpoint]of [
  ['src/app/api/internal/jobs/google-calendar-sync/route.ts','/api/internal/jobs/google-calendar-sync'],
  ['src/app/api/internal/jobs/customer-calendar-sync/route.ts','/api/internal/jobs/customer-calendar-sync'],
  ['src/app/api/internal/sms/route.ts','/api/internal/sms'],
  ['src/app/api/internal/admin-push/route.ts','/api/internal/admin-push'],
  ['src/app/api/internal/appointment-reminder-email/route.ts','/api/internal/appointment-reminder-email'],
 ]){
  const mod={exports:{}};
  new Function('require','module','exports',ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText)(name=>name.startsWith('@/')?new Proxy({},{get(){return()=>{throw Error('unauthenticated machine request reached protected dependency')}}}):require(name),mod,mod.exports);
  assert.equal((await mod.exports.POST(new NextRequest('https://1200hairstudio.ch'+endpoint,{method:'POST'}))).status,401,'route must still reject unsigned requests');
 }
 console.log('PASS all five machine endpoints retain route-level authentication and reject unsigned requests before database/provider work.');
})().catch(e=>{console.error(e);process.exitCode=1});
