// Synthetic fixtures and mocked SDK/database only. No .env or external network requests.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
function loader(mocks={}) {
 mocks={"@/lib/background/incremental-calendar":{syncCalendarIncrementally:async()=>({code:"upToDate",queued:0,pending:0})},...mocks};
 const cache={};return function load(file){file=path.resolve(file);if(cache[file])return cache[file].exports;const mod={exports:{}};cache[file]=mod;
 const source=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true,resolveJsonModule:true}}).outputText;
 new Function('require','module','exports',source)(name=>{
 if(name==='server-only')return{};if(Object.hasOwn(mocks,name))return mocks[name];
 if(name.startsWith('@/')||name.startsWith('.')) {let target=name.startsWith('@/')?path.resolve('src',name.slice(2)):path.resolve(path.dirname(file),name);if(target.endsWith('.json'))return require(target);return load(target+'.ts');}
 return require(name);},mod,mod.exports);return mod.exports;};
}
const id='11111111-1111-4111-8111-111111111111',apt='22222222-2222-4222-8222-222222222222';
const load=loader(),configModule=load('src/lib/google-calendar/config.ts');
const saved={...process.env};for(const k of Object.keys(process.env))if(k.startsWith('GOOGLE_CALENDAR_')||['VERCEL_ENV','VERCEL_URL','VERCEL_BRANCH_URL','GOOGLE_CLIENT_ID'].includes(k))delete process.env[k];
const env={GOOGLE_CALENDAR_ENABLED:'true',GOOGLE_CALENDAR_CLIENT_ID:'synthetic-calendar-client',GOOGLE_CALENDAR_CLIENT_SECRET:'synthetic-secret',GOOGLE_CALENDAR_REDIRECT_URI:'https://1200hairstudio.ch/api/admin/integrations/google-calendar/callback',GOOGLE_CALENDAR_TOKEN_ENCRYPTION_KEY:Buffer.alloc(32,7).toString('base64'),NODE_ENV:'production'};
(async()=>{
 assert.equal(configModule.configuration(),null);Object.assign(process.env,env);
 const config=configModule.configuration();assert.equal(config.environment,'production');
 process.env.GOOGLE_CALENDAR_REDIRECT_URI='http://localhost:3000/api/admin/integrations/google-calendar/callback';assert.throws(()=>configModule.configuration());
 process.env.NODE_ENV='development';assert.throws(()=>configModule.configuration());
 Object.assign(process.env,{GOOGLE_CALENDAR_ALLOW_NONPRODUCTION:'true',GOOGLE_CALENDAR_TEST_NAMESPACE:'synthetic'});assert.equal(configModule.configuration().environment,'development:synthetic');
 Object.assign(process.env,{VERCEL_ENV:'preview',VERCEL_URL:'synthetic.vercel.app',GOOGLE_CALENDAR_REDIRECT_URI:'https://synthetic.vercel.app/api/admin/integrations/google-calendar/callback'});assert.match(configModule.configuration().environment,/^preview:/);
 process.env.GOOGLE_CALENDAR_REDIRECT_URI=env.GOOGLE_CALENDAR_REDIRECT_URI;assert.throws(()=>configModule.configuration());delete process.env.VERCEL_ENV;Object.assign(process.env,env);
 process.env.GOOGLE_CLIENT_ID=env.GOOGLE_CALENDAR_CLIENT_ID;assert.throws(()=>configModule.configuration());delete process.env.GOOGLE_CLIENT_ID;
 const crypto=load('src/lib/google-calendar/crypto.ts'),cipher=crypto.encrypt('synthetic-refresh','aad');assert.equal(crypto.decrypt(cipher,'aad'),'synthetic-refresh');assert.throws(()=>crypto.decrypt(cipher,'different'));assert.throws(()=>crypto.decrypt(cipher.slice(0,-4)+'aaaa','aad'));
 process.env.GOOGLE_CALENDAR_PREVIOUS_ENCRYPTION_KEYS=JSON.stringify({v1:env.GOOGLE_CALENDAR_TOKEN_ENCRYPTION_KEY});process.env.GOOGLE_CALENDAR_KEY_VERSION='v2';process.env.GOOGLE_CALENDAR_TOKEN_ENCRYPTION_KEY=Buffer.alloc(32,8).toString('base64');assert.equal(crypto.decrypt(cipher,'aad'),'synthetic-refresh');assert.match(crypto.encrypt('new','aad'),/^v2\./);Object.assign(process.env,env);delete process.env.GOOGLE_CALENDAR_KEY_VERSION;
 const events=load('src/lib/google-calendar/events.ts');
 const integration={id,environment:'production',epoch:3,status:'connected',sync_enabled:true,event_locale:'de',include_customer_name:false,google_calendar_id:'test@group.calendar.google.com'};
 const appointment={id:apt,start_at:'2027-03-28T01:30:00Z',end_at:'2027-03-28T02:15:00Z',status:'confirmed',service_id:id,customer_id:id,customer_name:'Synthetic Person',guest_name:'Guest Person',booking_reference:'TEST-1',notes:'PRIVATE_NOTE',customer_email:'private@example.invalid',guest_phone:'+41000000000'};
 let body;
 for(const locale of ['en','de'])for(const start of ['2027-01-04T09:00:00Z','2027-07-04T09:00:00Z','2027-03-28T01:30:00Z','2027-10-31T01:30:00Z']) {
  body=events.appointmentEvent({...integration,event_locale:locale},{...appointment,start_at:start,end_at:new Date(Date.parse(start)+2700000).toISOString()},{name:'Haircut',name_de:'Haarschnitt'},'Private Name',config.origin);
  assert.equal(body.start.dateTime,new Date(start).toISOString());assert.equal(body.start.timeZone,'Europe/Zurich');assert.equal(body.visibility,'private');assert.equal(body.transparency,'opaque');assert.deepEqual(body.attendees,[]);
  assert.ok(!JSON.stringify(body).match(/PRIVATE_NOTE|private@example|410000|Synthetic|Private Name/));assert.ok(body.description.includes(`/${locale}/admin/appointments?view=day&date=`));
 }
 body=events.appointmentEvent({...integration,include_customer_name:true},appointment,{name:'Haircut'},null,config.origin);assert.ok(body.summary.includes('Synthetic P.'));assert.ok(!body.summary.includes('Person'));const renamed=events.appointmentEvent({...integration,include_customer_name:true},appointment,{name:'Haircut'},'Updated Name',config.origin);assert.ok(renamed.summary.includes('Updated N.'));assert.ok(!renamed.summary.includes('Synthetic'));
 body=events.appointmentEvent({...integration,include_customer_name:true},{...appointment,customer_name:'private@example.invalid'},{name:'Haircut'},null,config.origin);assert.equal(body.summary,'Haircut');
 assert.match(events.eventId(id,apt,1),/^[a-v0-9]{5,1024}$/);assert.notEqual(events.eventId(id,apt,1),events.eventId(id,apt,2));
 const providerModule=load('src/lib/google-calendar/provider.ts');
 for(const [error,code,retry] of [[{response:{status:429,headers:{'retry-after':'60'}}},'rate_limited',true],[{response:{status:503}},'provider',true],[{response:{status:401}},'authorization',false],[{response:{status:400,data:{error:'invalid_grant'}}},'authorization',false],[{response:{status:409}},'conflict',true],[{response:{status:412}},'conflict',true],[{response:{status:404}},'missing',false],[new Error('secret'),'network',true]]){const f=providerModule.failure(error);assert.equal(f.code,code);assert.equal(f.retry,retry);assert.ok(!f.message.includes('secret'));}
 assert.equal(providerModule.failure({response:{status:429,headers:{'retry-after':'60'}}}).wait,60);
 // Exercise Google's real OAuth2 client automatic refresh through a mocked transporter.
 const sdkProvider=new providerModule.CalendarProvider(config,'synthetic-refresh'),sdkAuth=sdkProvider.api.context._options.auth;let refreshes=0,requests=0;
 sdkAuth.transporter.request=async options=>{
  const url=String(options.url);
  if(url.includes('/token')){refreshes++;return{data:{access_token:'synthetic-access',token_type:'Bearer',expires_in:3600},status:200,headers:new Headers(),config:options};}
  requests++;assert.equal(options.headers.get('authorization'),'Bearer synthetic-access');
  return{data:{id:'synthetic',status:'confirmed'},status:200,headers:new Headers(),config:options};
 };
 await sdkProvider.get('synthetic@group.calendar.google.com','synthetic');await sdkProvider.get('synthetic@group.calendar.google.com','synthetic');assert.equal(refreshes,1);assert.equal(requests,2);sdkAuth.credentials.expiry_date=1;await sdkProvider.get('synthetic@group.calendar.google.com','synthetic');assert.equal(refreshes,2);
 // Full reconciliation uses latest source state, deterministic IDs and ownership, without a Google connection.
 let source={...appointment,start_at:'2099-07-01T09:00:00Z',end_at:'2099-07-01T10:00:00Z'},mapping=null,valid=true,external=null,insertions=0,patches=0,deletions=0,interrupt=false,conflict=false;
 const calls=[];
 const db={from(table){let value,write;const query={select(){return this;},eq(){return this;},maybeSingle:async()=>({data:table==='appointments'?source:table==='google_calendar_event_mappings'?mapping:table==='services'?{name:'Haircut',name_de:'Haarschnitt'}:{full_name:'Synthetic Person'},error:null}),upsert(v){value=v;write=true;return this;},then(resolve){if(write)mapping={...value};return Promise.resolve({data:null,error:null}).then(resolve);}};return query;},rpc:async(name,args)=>{calls.push([name,args]);return{data:name==='gc_job_valid'?valid:true,error:null};}};
 const workerLoad=loader({'@/lib/supabase/admin':{createAdminClient:()=>db}}),worker=workerLoad('src/lib/google-calendar/worker.ts');
 const fake={get:async()=>external,insert:async(calendar,eventId,b)=>{insertions++;external={...b,id:eventId,etag:'1'};if(interrupt){interrupt=false;throw new Error('synthetic network interruption');}if(conflict){conflict=false;throw{response:{status:409}};}return external;},patch:async(calendar,eventId,b)=>{patches++;external={...b,id:eventId,etag:'2'};return external;},remove:async()=>{deletions++;external=null;}};
 const job={id:apt,appointment_id:apt,locked_by:id,revision:1,attempts:1,max_attempts:8};
 await worker.reconcileJob(db,config,integration,job,fake);assert.equal(insertions,1);assert.equal(mapping.sync_status,'synced');
 await worker.reconcileJob(db,config,integration,job,fake);assert.equal(insertions,1);assert.equal(patches,0);
 source={...source,start_at:'2099-07-01T10:00:00Z',end_at:'2099-07-01T11:00:00Z'};await worker.reconcileJob(db,config,integration,job,fake);assert.equal(patches,1);
 await worker.reconcileJob(db,config,integration,{...job,verify_external:false},{...fake,get:async()=>{throw Error('unchanged event must not read Google')}});
 external.summary='External edit';await worker.reconcileJob(db,config,integration,job,fake);assert.equal(external.summary,'Haarschnitt');
 const previous=mapping.google_event_id;external=null;await worker.reconcileJob(db,config,integration,job,fake);assert.notEqual(mapping.google_event_id,previous);assert.equal(mapping.event_generation,2);
 // A replacement generation remains pending after an ambiguous insert, so a
 // second missing read cannot rotate again and leave a duplicate orphan event.
 external=null;interrupt=true;await assert.rejects(worker.reconcileJob(db,config,integration,job,fake));const generationId=mapping.google_event_id,generation=mapping.event_generation;assert.equal(mapping.sync_status,'pending');external=null;await worker.reconcileJob(db,config,integration,job,fake);assert.equal(mapping.google_event_id,generationId);assert.equal(mapping.event_generation,generation);
 for(const status of ['completed','no_show']){source.status=status;await worker.reconcileJob(db,config,integration,job,fake);assert.ok(external);assert.equal(mapping.sync_status,'synced');}
 source.status='cancelled';await worker.reconcileJob(db,config,integration,job,fake);assert.equal(deletions,1);assert.equal(mapping.sync_status,'deleted');
 source.status='confirmed';await worker.reconcileJob(db,config,integration,job,fake);assert.ok(external);assert.equal(mapping.event_generation,4);
 source=null;await worker.reconcileJob(db,config,integration,job,fake);assert.equal(mapping.sync_status,'deleted');assert.equal(deletions,2);
 source={...appointment,start_at:'2099-07-01T09:00:00Z',end_at:'2099-07-01T10:00:00Z'};mapping=null;external=null;interrupt=true;
 await assert.rejects(worker.reconcileJob(db,config,integration,job,fake));const accepted=external.id,number=insertions;await worker.reconcileJob(db,config,integration,job,fake);assert.equal(insertions,number);assert.equal(mapping.google_event_id,accepted);
 mapping=null;external=null;conflict=true;await worker.reconcileJob(db,config,integration,job,fake);assert.equal(mapping.sync_status,'synced');
 external.extendedProperties.private.integration='unrelated';await assert.rejects(worker.reconcileJob(db,config,integration,job,fake),e=>e.code==='ownership_conflict');
 source=null;await assert.rejects(worker.reconcileJob(db,config,integration,job,fake),e=>e.code==='ownership_conflict');assert.equal(deletions,2);
 valid=false;await assert.rejects(worker.reconcileJob(db,config,integration,job,fake),e=>e.code==='stopped');valid=true;
 await assert.rejects(worker.reconcileJob(db,{...config,environment:'preview:synthetic',testIds:[]},integration,job,fake),e=>e.code==='configuration');
 source={...appointment,status:'cancelled'};mapping=null;external=null;const before=insertions;await worker.reconcileJob(db,config,integration,job,fake);assert.equal(insertions,before);
 // Shared calendar/refresh errors consume bounded job attempts and honor provider backoff.
 const healthCalls=[];let healthClaimed=false;let healthFailure={response:{status:429,headers:{'retry-after':'600'}}};
 class HealthProvider {async validateCalendar(){throw healthFailure;}}
 const healthDB={from:()=>({update(){return this;},select(){return this;},eq(){return this;},then:resolve=>Promise.resolve({data:null,error:null,count:0}).then(resolve)})};
 const healthWorker=loader({'./config':{configuration:()=>config},'./crypto':{decrypt:()=> 'synthetic-refresh'},'./provider':{...providerModule,CalendarProvider:HealthProvider},'./store':{integrationFor:async()=>integration,credentialFor:async()=> 'synthetic-encrypted',rpc:async(db,name,args)=>{healthCalls.push([name,args]);if(name==='gc_claim'){if(healthClaimed)return[];healthClaimed=true;return[job];}return true;}},'@/lib/supabase/admin':{createAdminClient:()=>healthDB}})('src/lib/google-calendar/worker.ts');
 await healthWorker.processCalendarJobs();assert.equal(healthCalls.find(([n])=>n==='gc_finish')[1].p_error,'rate_limited');assert.ok(healthCalls.find(([n])=>n==='gc_finish')[1].p_retry_seconds>=600);
 healthCalls.length=0;healthClaimed=false;healthFailure={response:{status:401}};await healthWorker.processCalendarJobs();assert.ok(healthCalls.some(([n,a])=>n==='gc_problem'&&a.p_code==='authorization'&&a.p_pause));assert.equal(healthCalls.find(([n])=>n==='gc_finish')[1].p_retry_seconds,null);
 // Protected API, CSRF and disabled configuration. No DB query when disabled.
 let user={id},role='admin',enabled=false,dbCalls=0;const adminRpcCalls=[];
 const api=loader({'./oauth':{setupCalendar:async()=>{}},'@/lib/auth/customer':{getCurrentUserRole:async()=>({user,role})},'@/lib/supabase/admin':{createAdminClient:()=>{dbCalls++;return db;}},'./config':{...configModule,configuration:()=>enabled?config:null},'./store':{integrationFor:async()=>integration,rpc:async(_db,name,args)=>{adminRpcCalls.push([name,args]);return true;},credentialFor:async()=>null}})('src/lib/google-calendar/api.ts');
 const req=(data={},headers={})=>new Request(config.origin+'/api/admin/integrations/google-calendar/settings',{method:'POST',headers:{'content-type':'application/json','x-calendar-admin':'1',origin:config.origin,...headers},body:JSON.stringify(data)});
 user=null;assert.equal((await api.handleCalendar(req(),'settings')).status,401);user={id};role='customer';assert.equal((await api.handleCalendar(req(),'settings')).status,403);role='admin';
 assert.equal((await api.handleCalendar(req(),'status')).status,200);assert.equal(dbCalls,0);assert.equal((await api.handleCalendar(req(),'settings')).status,503);enabled=true;
 assert.equal((await (await api.handleCalendar(req(),'sync')).json()).code,'upToDate');assert.equal(adminRpcCalls.length,0,'incremental Sync Now never calls forced scans/control');
 assert.equal((await api.handleCalendar(req({confirm:false}),'verify')).status,400);
 assert.equal((await api.handleCalendar(req({confirm:true}),'verify')).status,200);assert(adminRpcCalls.some(([name,args])=>name==='gc_scan'&&args.p_force===true));
 const oldWarn=console.warn;console.warn=()=>{};
 try {assert.equal((await api.handleCalendar(req({}, {origin:'https://evil.invalid'}),'settings')).status,403);assert.equal((await api.handleCalendar(req({arbitrary:true}),'settings')).status,400);assert.equal((await api.handleCalendar(req({enabled:'yes'}),'settings')).status,400);assert.equal((await api.handleCalendar(req({confirm:false}),'disconnect')).status,400);}finally{console.warn=oldWarn;}
 const readQuery={select(){return this;},eq(){return this;},in(){return this;},order(){return this;},limit(){return this;},range(){return this;},then(resolve,reject){return Promise.resolve({data:[],count:0,error:null}).then(resolve,reject);}};
 const statusApi=loader({'./oauth':{},'@/lib/auth/customer':{getCurrentUserRole:async()=>({user:{id},role:'admin'})},'@/lib/supabase/admin':{createAdminClient:()=>({from:()=>readQuery})},'./config':{configuration:()=>config},'./store':{integrationFor:async()=>({...integration,last_sync_attempt_at:'2026-12-03T10:05:00Z'})}})('src/lib/google-calendar/api.ts');
 const statusResponse=await statusApi.handleCalendar(new Request(config.origin+'/api/admin/integrations/google-calendar/status'),'status');assert.equal(statusResponse.status,200);const visibleStatus=await statusResponse.json();assert.equal(visibleStatus.integration.last_sync_attempt_at,'2026-12-03T10:05:00Z');assert.equal(visibleStatus.integration.encrypted_refresh_token,undefined);assert.equal(visibleStatus.integration.oauth_client_hash,undefined);assert.deepEqual(visibleStatus.activityPage,{page:1,pageSize:20,total:0});assert.equal((await statusApi.handleCalendar(new Request(config.origin+'/api/admin/integrations/google-calendar/status?status=invalid'),'status')).status,400);
 const endpoint=loader({'@/lib/google-calendar/worker':{processCalendarJobs:async()=>({processed:0})}})('src/app/api/internal/jobs/google-calendar-sync/route.ts');process.env.GOOGLE_CALENDAR_JOB_SECRET='synthetic-secret-at-least-thirty-two-characters';
 assert.equal((await endpoint.POST(new Request(config.origin,{method:'POST'}))).status,401);const stamp=String(Math.floor(Date.now()/1000)),signature=require('node:crypto').createHmac('sha256',process.env.GOOGLE_CALENDAR_JOB_SECRET).update('POST\n/api/internal/jobs/google-calendar-sync\n'+stamp).digest('hex');assert.equal((await endpoint.POST(new Request(config.origin,{method:'POST',headers:{'x-calendar-timestamp':stamp,'x-calendar-signature':signature}}))).status,200);assert.equal((await endpoint.POST(new Request(config.origin,{method:'POST',headers:{'x-calendar-timestamp':String(Number(stamp)-100),'x-calendar-signature':signature}}))).status,401);assert.equal((await endpoint.POST(new Request(config.origin,{method:'POST',headers:{'x-calendar-timestamp':stamp,'x-calendar-signature':'0'.repeat(64)}}))).status,401);
 console.log('PASS configuration isolation, encryption/rotation/tampering, EN/DE private payloads and Zurich DST instants, provider error classification, latest-state reconciliation, idempotence, external edits/deletion, completed/no-show/cancel/hard-delete, ambiguous insert recovery/409, ownership protection, stale fences, admin auth/CSRF/validation and scheduler authentication.');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{for(const k of Object.keys(process.env))if(!(k in saved))delete process.env[k];Object.assign(process.env,saved);});
