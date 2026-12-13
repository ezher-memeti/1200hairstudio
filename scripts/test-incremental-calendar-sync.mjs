// Real PostgreSQL functions in PGlite; extension HTTP/cron stubbed. No .env/network/providers.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{PGlite}=require(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const db=new PGlite(), q=async(s,a=[])=>(await db.query(s,a)).rows,one=async(s,a=[])=>(await q(s,a))[0];
const uid=n=>`aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12,'0')}`;
const apply=async p=>db.exec(fs.readFileSync(p,'utf8'));
await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,deleted_at timestamptz);
create table profiles(id uuid primary key references auth.users,role text);
create table customers(id uuid primary key,profile_id uuid references profiles,is_registered boolean,preferred_locale text,full_name text,phone text);
create table services(id uuid primary key,name text,name_de text);
create table appointments(id uuid primary key default gen_random_uuid(),customer_id uuid references customers,service_id uuid,start_at timestamptz,end_at timestamptz,status text default 'confirmed',customer_name text,guest_name text,booking_reference text,notes text,customer_phone text,guest_phone text,booking_locale text default 'de',created_at timestamptz default now(),updated_at timestamptz default now());
create table admin_notifications(id uuid primary key default gen_random_uuid(),admin_user_id uuid,kind text constraint admin_notifications_kind_check check(kind in('customer_registered')),entity_id uuid);
create schema vault;create table vault.decrypted_secrets(name text,decrypted_secret text);
create schema extensions;create function extensions.hmac(bytea,bytea,text) returns bytea language sql as $$ select decode(repeat(md5($1),2),'hex') $$;
create schema net;create table net.calls(url text,headers jsonb);
create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds integer) returns bigint language plpgsql as $$begin insert into net.calls values(url,headers);return 1;end$$;
create schema cron;create table cron.job(jobid bigserial primary key,jobname text);
create function cron.unschedule(bigint) returns boolean language sql as $$delete from cron.job where jobid=$1 returning true$$;
create function cron.schedule(text,text,text) returns bigint language sql as $$insert into cron.job(jobname) values($1) returning jobid$$;`);
for(const file of ['supabase/migrations/202611290001_google_calendar.sql','supabase/customer-calendar-schema.sql','supabase/customer-calendar-functions.sql','supabase/customer-calendar-ux.sql','supabase/migrations/202611250003_auth_form_validation.sql','supabase/migrations/202612070001_twilio_sms.sql','supabase/migrations/202612080002_sms_automatic_production.sql','supabase/migrations/202612130002_background_calendar_processing.sql','supabase/migrations/202612130003_sms_pricing_backoff.sql','supabase/google-calendar-scheduler.sql','supabase/customer-calendar-scheduler.sql','supabase/sms-scheduler.sql']) {
 if(file.endsWith('202612130002_background_calendar_processing.sql')){
  await q("insert into google_calendar_integrations(id,environment,status) values($1,'preview:upgrade','disconnected')",[uid(9000)]);
  await q("insert into google_calendar_sync_jobs(integration_id,appointment_id,status) values($1,$2,'pending'),($1,$3,'completed')",[uid(9000),uid(9001),uid(9002)]);
  await q("insert into google_calendar_event_mappings(integration_id,appointment_id,google_calendar_id,google_event_id,sync_status,last_synced_payload_hash) values($1,$2,'existing-calendar','existing-event','synced','existing-hash')",[uid(9000),uid(9002)]);
  await apply(file);
  assert.equal((await one('select bool_and(verify_external) v from google_calendar_sync_jobs where integration_id=$1',[uid(9000)])).v,true,'existing pending/completed rows default to external verification');
  assert.equal((await one('select last_synced_payload_hash from google_calendar_event_mappings where integration_id=$1',[uid(9000)])).last_synced_payload_hash,'existing-hash');
  // Only synthetic compatibility fixtures are removed, never hosted records.
  await q('delete from google_calendar_sync_jobs where integration_id=$1',[uid(9000)]);await q('delete from google_calendar_event_mappings where integration_id=$1',[uid(9000)]);await q('delete from google_calendar_integrations where id=$1',[uid(9000)]);
 }else await apply(file);
}
await db.exec(`insert into vault.decrypted_secrets values
 ('google_calendar_job_url','https://1200hairstudio.ch/api/internal/jobs/google-calendar-sync'),('google_calendar_job_secret','synthetic-not-a-secret-01234567890123456789'),
 ('customer_calendar_job_url','https://1200hairstudio.ch/api/internal/jobs/customer-calendar-sync'),('customer_calendar_job_secret','synthetic-not-a-secret-98765432109876543210'),
 ('sms_worker_url','https://1200hairstudio.ch/api/internal/sms'),('admin_push_job_secret','synthetic-not-a-secret-98765432109876543210');`);

await apply('supabase/migrations/202612130004_incremental_calendar_sync.sql');
const ts=require('typescript'),path=require('node:path');
const cache=new Map();
function load(file){file=path.resolve(file);if(cache.has(file))return cache.get(file).exports;const m={exports:{}};cache.set(file,m);new Function('require','module','exports',ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText)(name=>{
 if(name==='server-only')return{};
 if(name==='@/lib/admin/runtime-settings')return{getBusinessSettings:async()=>load('src/lib/business/identity.ts').DEFAULT_BUSINESS_SETTINGS};
 if(name.startsWith('.')||name.startsWith('@/')){const target=name.startsWith('@/')?path.resolve('src',name.slice(2)):path.resolve(path.dirname(file),name);return target.endsWith('.json')?require(target):load(target+'.ts');}return require(name);
},m,m.exports);return m.exports;}
const {syncCalendarIncrementally}=load('src/lib/background/incremental-calendar.ts');
const admin=uid(1),gi=uid(100),service=uid(200);
await q('insert into auth.users values($1,null,now(),null)',[admin]);await q("insert into profiles values($1,'admin')",[admin]);
await q("insert into google_calendar_integrations(id,environment,status,sync_enabled,google_calendar_id,last_scan_at) values($1,'production','connected',true,'admin-calendar',now())",[gi]);
await q("insert into customer_calendar_settings(environment,enabled) values('production',true)");
await q("insert into services values($1,'Haircut','Haarschnitt')",[service]);
for(let n=0;n<3;n++){
 await q('insert into auth.users values($1,null,now(),null)',[uid(10+n)]);await q("insert into profiles values($1,'customer')",[uid(10+n)]);
 await q("insert into customers values($1,$2,true,'en','Synthetic Person',null)",[uid(20+n),uid(10+n)]);
 await q("insert into customer_calendar_integrations(id,customer_id,bound_profile_id,environment,status,sync_enabled,google_calendar_id,last_scan_at) values($1,$2,$3,'production','connected',true,$4,now())",[uid(30+n),uid(20+n),uid(10+n),'customer-calendar-'+n]);
}
await db.exec('alter table appointments add column recurring_booking_id uuid');
for(let n=0;n<221;n++)await q("insert into appointments(id,customer_id,service_id,start_at,end_at,booking_reference,recurring_booking_id) values($1,$2,$3,now()+interval '60 days'+make_interval(days=>$4),now()+interval '60 days 1 hour'+make_interval(days=>$4),$5,$6)",[uid(1000+n),uid(20+n%3),service,n,'TEST-'+n,uid(500+n%3)]);
const settings=(await q('select * from customer_calendar_settings'))[0];
const business=load('src/lib/business/identity.ts').DEFAULT_BUSINESS_SETTINGS,adminEvents=load('src/lib/google-calendar/events.ts'),customerEvents=load('src/lib/customer-calendar/events.ts'),{customerCalendarDisplay}=load('src/lib/customer-calendar/display.ts');
const rpcCalls=[];
const adapter={rpc:async(name,args)=>{rpcCalls.push(name);try{const keys=Object.keys(args),values=keys.map(k=>k==='p_items'?JSON.stringify(args[k]):k==='p_test_ids'?'{'+args[k].join(',')+'}':args[k]);const r=await one(`select public.${name}(${keys.map((k,i)=>k+'=> $'+(i+1)).join(',')}) v`,values);return{data:r.v,error:null};}catch(error){return{data:null,error:{message:error.message,code:error.code}}}}};
const options=async(kind,id,user)=>({kind,integration:await one(`select * from ${kind==='admin'?'google_calendar':'customer_calendar'}_integrations where id=$1`,[id]),environment:'production',user,origin:'https://1200hairstudio.ch',testIds:[],settings});
async function markSynced(){
 for(const kind of ['admin','customer']){
  const prefix=kind==='admin'?'google_calendar':'customer_calendar';
  for(const i of await q(`select * from ${prefix}_integrations`))for(const a of await q("select * from appointments where status='confirmed' and ($1::uuid is null or customer_id=$1)",[kind==='customer'?i.customer_id:null])){
   const c=await one('select * from customers where id=$1',[a.customer_id]),s=await one('select * from services where id=$1',[a.service_id]);
   const hash=kind==='admin'?adminEvents.managedHash(adminEvents.appointmentEvent(i,a,s,c.full_name,'https://1200hairstudio.ch')):customerEvents.customerManagedHash(customerEvents.customerEvent(a,customerCalendarDisplay(settings,s,c,business,'https://1200hairstudio.ch'),i));
   await q(`insert into ${prefix}_event_mappings(integration_id,appointment_id,google_calendar_id,google_event_id,sync_status,last_synced_payload_hash,last_synced_at) values($1,$2,$3,$4,'synced',$5,now()) on conflict(integration_id,appointment_id) do update set sync_status='synced',last_synced_payload_hash=excluded.last_synced_payload_hash`,[i.id,a.id,i.google_calendar_id,'stable-'+a.id,hash]);
  }
  await q(`update ${prefix}_sync_jobs set status='completed',completed_at=now(),last_error_code=null,locked_by=null,lease_expires_at=null`);
 }
}
async function clearChecks(){await db.exec("update google_calendar_integrations set last_incremental_at=null,incremental_until=null;update customer_calendar_integrations set last_incremental_at=null,incremental_until=null;update calendar_worker_dispatch set dispatch_until='-infinity';truncate net.calls");}
await markSynced();await clearChecks();
await assert.rejects(q("select calendar_sync_snapshot('admin',$1,'production',$2,null,1,null,'{}')",[gi,admin]),/stale_connection/);
await assert.rejects(q("select calendar_sync_apply('admin',$1,'production',$2,null,1,'[]',true)",[gi,admin]),/stale_connection/);
const before=await q('select * from google_calendar_event_mappings order by appointment_id');
const scans=await q('select id,last_scan_at,scan_cursor from google_calendar_integrations');
let result=await syncCalendarIncrementally(adapter,await options('admin',gi,admin));assert.equal(result.code,'upToDate');assert.equal(result.queued,0);assert.equal((await q('select * from net.calls')).length,0,'221 completed unchanged rows must not wake workers');
assert.deepEqual(await q('select * from google_calendar_event_mappings order by appointment_id'),before);assert.deepEqual(await q('select id,last_scan_at,scan_cursor from google_calendar_integrations'),scans);assert.equal((await one("select count(*)::int n from google_calendar_sync_jobs where status='completed'")).n,221);
result=await syncCalendarIncrementally(adapter,await options('admin',gi,admin));assert.equal(result.coalesced,true);assert.equal(result.code,'upToDate');
for(let n=0;n<3;n++){result=await syncCalendarIncrementally(adapter,await options('customer',uid(30+n),uid(10+n)));assert.equal(result.code,'upToDate');assert.equal(result.queued,0);}
assert.equal((await q('select * from net.calls')).length,0);
// Missed-trigger recovery: compare the exact existing payload builder/hash, not arbitrary updated_at fields.
await clearChecks();await db.exec('alter table appointments disable trigger google_calendar_appointment_changed;alter table appointments disable trigger cc_appointment_changed');
await q("update appointments set start_at=start_at+interval '1 hour',end_at=end_at+interval '1 hour' where id=$1",[uid(1000)]);
await db.exec('alter table appointments enable trigger google_calendar_appointment_changed;alter table appointments enable trigger cc_appointment_changed');
result=await syncCalendarIncrementally(adapter,await options('admin',gi,admin));assert.equal(result.queued,1);assert.equal(result.pending,1);assert.equal((await one("select count(*)::int n from google_calendar_sync_jobs where status='completed'")).n,220);
result=await syncCalendarIncrementally(adapter,await options('customer',uid(30),uid(10)));assert.equal(result.queued,1);assert.equal((await q('select * from net.calls')).length,2);
await q("update google_calendar_sync_jobs set available_at=now()+interval '1 day',attempts=3 where appointment_id=$1",[uid(1000)]);const pendingBefore=await one('select * from google_calendar_sync_jobs where appointment_id=$1',[uid(1000)]);await clearChecks();await syncCalendarIncrementally(adapter,await options('admin',gi,admin));assert.deepEqual(await one('select * from google_calendar_sync_jobs where appointment_id=$1',[uid(1000)]),pendingBefore,'repeated check preserves pending revision, attempts and future retry');assert.equal((await q('select * from net.calls')).length,0,'future retry is not immediately woken');
await markSynced();await clearChecks();
// A missing mapping is real work; no event IDs/hashes on any other mapping are touched.
await q('delete from google_calendar_event_mappings where appointment_id=$1',[uid(1001)]);result=await syncCalendarIncrementally(adapter,await options('admin',gi,admin));assert.equal(result.queued,1);
await markSynced();await clearChecks();
await q("update google_calendar_sync_jobs set status='failed',last_error_code='network',attempts=max_attempts where appointment_id=$1",[uid(1002)]);result=await syncCalendarIncrementally(adapter,await options('admin',gi,admin));assert.equal(result.queued,1);assert.equal((await one('select verify_external from google_calendar_sync_jobs where appointment_id=$1',[uid(1002)])).verify_external,true);
await markSynced();await clearChecks();await q("update google_calendar_sync_jobs set status='failed',last_error_code='ownership_conflict' where appointment_id=$1",[uid(1002)]);result=await syncCalendarIncrementally(adapter,await options('admin',gi,admin));assert.equal(result.code,'syncAttention');assert.equal(result.queued,0);
await markSynced();await clearChecks();
await q("update customer_calendar_sync_jobs set status='failed',last_error_code='network',attempts=max_attempts where appointment_id=$1",[uid(1000)]);result=await syncCalendarIncrementally(adapter,await options('customer',uid(30),uid(10)));assert.equal(result.queued,1);assert.equal((await one('select verify_external from customer_calendar_sync_jobs where appointment_id=$1',[uid(1000)])).verify_external,true);
await markSynced();await clearChecks();await syncCalendarIncrementally(adapter,await options('admin',gi,admin));await q('update google_calendar_integrations set epoch=epoch+1 where id=$1',[gi]);result=await syncCalendarIncrementally(adapter,await options('admin',gi,admin));assert.notEqual(result.coalesced,true,'changed integration epoch invalidates the recent check');
// No ownership bypass from the private RPC API.
await assert.rejects(q("select calendar_sync_begin('customer',$1,'production',$2)",[uid(30),uid(11)]),/paused|forbidden/);
await markSynced();await clearChecks();
// Incremental checks preserve external inconsistencies for the deliberate daily/full verification path.
assert.equal((await one("select gc_scan($1,'production',true) n",[gi])).n,200);await q("select gc_scan($1,'production')",[gi]);assert.equal((await one("select count(*)::int n from google_calendar_sync_jobs where status='pending' and verify_external")).n,221);
for(let n=0;n<3;n++)await q("select cc_scan_one($1,'production','{}',true)",[uid(30+n)]);assert.equal((await one("select count(*)::int n from customer_calendar_sync_jobs where status='pending' and verify_external")).n,221);
assert.equal((await q('select google_event_id from google_calendar_event_mappings')).every(r=>r.google_event_id.startsWith('stable-')),true,'full verification enqueue does not recreate valid events');
for(const role of ['anon','authenticated']){await db.exec('set role '+role);await assert.rejects(q("select calendar_sync_begin('admin',$1,'production',$2)",[gi,admin]),/permission denied/);await db.exec('reset role');}
console.log('PASS incremental Calendar actual SQL + TS: 221 completed recurring appointments/3 customers, zero unchanged requeues/HTTP, repeated checks coalesced, exact hashes/IDs/scan timestamps preserved, missed modifications, missing mappings, failed eligibility, ownership/private grants, pending revision preservation and separate full/daily verification flags. No hosted data or Google calls.');await db.close();
