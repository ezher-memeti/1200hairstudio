// Actual migration and SQL functions, synthetic in-memory PostgreSQL only. Never reads .env.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
let PGlite;
try {({PGlite}=require(process.env.PGLITE_MODULE || '@electric-sql/pglite'));}
catch {throw new Error('Install @electric-sql/pglite in a temporary directory and set PGLITE_MODULE to its absolute package path. No hosted database is used.');}
const db=new PGlite();
const q=async(sql,args=[]) => (await db.query(sql,args)).rows;
const one=async(sql,args=[]) => (await q(sql,args))[0];
const id='11111111-1111-4111-8111-111111111111', svc='22222222-2222-4222-8222-222222222222', customer='33333333-3333-4333-8333-333333333333';
const aid=n=>`aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12,'0')}`;
await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
create table profiles(id uuid primary key,role text);insert into profiles values('${id}','admin');
create table services(id uuid primary key,name text,name_de text);
create table customers(id uuid primary key,full_name text);
create table appointments(id uuid primary key,start_at timestamptz,end_at timestamptz,status text,service_id uuid,customer_id uuid,customer_name text,guest_name text,booking_reference text,notes text,booking_source text);
create table admin_notifications(id uuid primary key default gen_random_uuid(),admin_user_id uuid,kind text constraint admin_notifications_kind_check check(kind in ('customer_registered','appointment_confirmed','appointment_completed')),entity_id uuid);
insert into services values('${svc}','Haircut','Haarschnitt');insert into customers values('${customer}','Synthetic Person');`);
await db.exec(fs.readFileSync('supabase/migrations/202611290001_google_calendar.sql','utf8'));
const grantsBefore=await one("select oid,proowner,proacl::text from pg_proc where oid='public.gc_begin_oauth(text,uuid,text,text,text,text)'::regprocedure");
await db.exec(fs.readFileSync('supabase/migrations/202611290002_calendar_settings_route.sql','utf8'));
assert.deepEqual(await one("select oid,proowner,proacl::text from pg_proc where oid='public.gc_begin_oauth(text,uuid,text,text,text,text)'::regprocedure"),grantsBefore);
for(const [n,path] of ['/en/admin/settings/integrations','/de/admin/settings/integrations','/en/admin/site-settings/integrations','/de/admin/site-settings/integrations'].entries()) {
 const admin='bbbbbbbb-bbbb-4bbb-8bbb-'+String(n).padStart(12,'0');await q("insert into profiles values($1,'admin')",[admin]);
 await q('select gc_begin_oauth($1,$2,$3,$4,$5,$6)',['development:relocation-'+n,admin,'session','route-'+n,'synthetic-cipher',path]);
}
await assert.rejects(q('select gc_begin_oauth($1,$2,$3,$4,$5,$6)',['production',id,'session','unsafe','cipher','https://evil.invalid']),/forbidden/);

assert.equal((await q("select relname from pg_class where relname like 'google_calendar_%' and relkind='r' and relrowsecurity")).length,5);
for(const role of ['anon','authenticated']) {
 await db.exec(`set role ${role}`);
 await assert.rejects(q('select * from google_calendar_credentials'),/permission denied/);
 await assert.rejects(q("select gc_claim('production')"),/permission denied/);
 await db.exec('reset role');
}
const begin=async(env,hash)=> (await one('select gc_begin_oauth($1,$2,$3,$4,$5,$6) i',[env,id,'session',hash,'encrypted-synthetic','/en/admin/settings/integrations'])).i;
let integration=await begin('production','one');
const iid=integration.id;
const stamp=Math.floor(Date.now()/1000);assert.equal((await one("select gc_accept_wake('production',$1) v",[stamp])).v,true);assert.equal((await one("select gc_accept_wake('production',$1) v",[stamp])).v,false);assert.equal((await one("select gc_accept_wake('production',$1) v",[stamp-100])).v,false);
assert.equal(integration.sync_enabled,false);
assert.equal((await one('select gc_consume_oauth($1,$2,$3,$4) s',['one',id,'wrong','production'])).s,null);
assert.equal((await one('select gc_consume_oauth($1,$2,$3,$4) s',['one',id,'session','preview:other'])).s,null);
assert.ok((await one('select gc_consume_oauth($1,$2,$3,$4) s',['one',id,'session','production'])).s);
assert.equal((await one('select gc_consume_oauth($1,$2,$3,$4) s',['one',id,'session','production'])).s,null);
await q("select gc_save_credentials($1,'production',$2,'sub',null,'client','cipher','v1',array['scope'])",[iid,integration.epoch]);
await assert.rejects(q("select gc_save_credentials($1,'production',$2,'different',null,'client','cipher','v1',array['scope'])",[iid,integration.epoch]),/wrong_account/);
assert.equal((await one("select gc_provision_claim($1,'production',$2) v",[iid,integration.epoch])).v,true);
assert.equal((await one("select gc_provision_claim($1,'production',$2) v",[iid,integration.epoch])).v,false);
assert.equal((await one("select gc_set_calendar($1,'production',$2,'secondary@group.calendar.google.com') v",[iid,integration.epoch])).v,true);
await q("select gc_control($1,'production','settings','de',false,true)",[iid]);
const insert=async(n,status='confirmed',source='customer',when="now()+interval '1 day'")=> db.exec(`insert into appointments values('${aid(n)}',${when},${when}+interval '1 hour','${status}','${svc}','${customer}',null,null,'TEST-${n}',null,'${source}')`);
for(const [n,source] of [[1,'customer'],[2,'guest'],[3,'admin'],[4,'recurring']]) await insert(n,'confirmed',source);
assert.equal((await one('select count(*)::int n from google_calendar_sync_jobs')).n,4);
await db.exec(`update appointments set notes='not synchronized' where id='${aid(1)}'`);
assert.equal((await one('select revision from google_calendar_sync_jobs where appointment_id=$1',[aid(1)])).revision,1);
await db.exec(`update appointments set start_at=start_at+interval '1 hour',end_at=end_at+interval '1 hour' where id='${aid(1)}'`);
assert.equal((await one('select revision from google_calendar_sync_jobs where appointment_id=$1',[aid(1)])).revision,2);
let jobs=await q("select * from gc_claim('production')");assert.equal(jobs.length,4);
assert.equal((await q("select * from gc_claim('production')")).length,0); // no double claim, serialized integration lock
const job=jobs.find(j=>j.appointment_id===aid(1));
let epoch=(await one('select epoch from google_calendar_integrations where id=$1',[iid])).epoch;
assert.equal((await one("select gc_job_valid($1,$2,'production',$3) v",[job.id,job.locked_by,epoch])).v,true);
await db.exec(`update appointments set status='cancelled' where id='${aid(1)}'`);
await q('select gc_finish($1,$2,$3,null,null)',[job.id,job.locked_by,job.revision]);
assert.equal((await one('select status from google_calendar_sync_jobs where id=$1',[job.id])).status,'pending'); // newer revision not lost
for(const j of jobs.filter(j=>j.id!==job.id)) await q('select gc_finish($1,$2,$3,null,null)',[j.id,j.locked_by,j.revision]);
const newer=(await q("select * from gc_claim('production')"))[0];assert.equal(newer.appointment_id,aid(1));
await q("select gc_finish($1,$2,$3,'rate_limited',300)",[newer.id,newer.locked_by,newer.revision]);
assert.equal((await q("select * from gc_claim('production')")).length,0);
await q("select gc_scan($1,'production',true,'{}')",[iid]);
assert.ok(Date.parse((await one('select available_at from google_calendar_sync_jobs where id=$1',[newer.id])).available_at)>Date.now()); // scan doesn't erase backoff
await q("update google_calendar_sync_jobs set status='failed',attempts=8 where id=$1",[newer.id]);
await q("select gc_scan($1,'production',true,'{}')",[iid]);
assert.equal((await one('select status from google_calendar_sync_jobs where id=$1',[newer.id])).status,'failed');
await q("insert into google_calendar_event_mappings(integration_id,appointment_id,google_calendar_id,google_event_id) values($1,$2,'secondary@group.calendar.google.com','a123')",[iid,aid(2)]);
await db.exec(`delete from appointments where id='${aid(2)}'`);
assert.ok(await one('select * from google_calendar_event_mappings where appointment_id=$1',[aid(2)]));
assert.equal((await one('select operation from google_calendar_sync_jobs where appointment_id=$1',[aid(2)])).operation,'delete');
await db.exec(`update appointments set status='completed' where id='${aid(3)}';update appointments set status='no_show' where id='${aid(4)}'`);
const rev=(await one('select revision from google_calendar_sync_jobs where appointment_id=$1',[aid(3)])).revision;
await db.exec(`update services set name_de='Neuer Haarschnitt' where id='${svc}'`);
assert.ok((await one('select revision from google_calendar_sync_jobs where appointment_id=$1',[aid(3)])).revision>rev);
const before=(await one('select revision from google_calendar_sync_jobs where appointment_id=$1',[aid(3)])).revision;
await db.exec(`update customers set full_name='Other Person' where id='${customer}'`);
assert.equal((await one('select revision from google_calendar_sync_jobs where appointment_id=$1',[aid(3)])).revision,before);
await q("update google_calendar_sync_jobs set status='failed' where appointment_id=$1",[aid(3)]);
await q("select gc_control($1,'production','settings','en',true,true)",[iid]);
assert.equal((await one('select status from google_calendar_sync_jobs where appointment_id=$1',[aid(3)])).status,'pending');
await db.exec(`update customers set full_name='Third Person' where id='${customer}'`);
assert.ok((await one('select revision from google_calendar_sync_jobs where appointment_id=$1',[aid(3)])).revision>before);
// Interrupted lease and stale tokens.
jobs=await q("select * from gc_claim('production')");const expired=jobs[0];assert.ok(expired);
await q("update google_calendar_sync_jobs set lease_expires_at=now()-interval '1 second' where id=$1",[expired.id]);
const replacement=(await q("select * from gc_claim('production')")).find(j=>j.id===expired.id);assert.ok(replacement);assert.notEqual(replacement.locked_by,expired.locked_by);
await q('select gc_finish($1,$2,$3,null,null)',[expired.id,expired.locked_by,expired.revision]);
assert.equal((await one('select status from google_calendar_sync_jobs where id=$1',[expired.id])).status,'processing');
await q('update google_calendar_sync_jobs set attempts=8 where id=$1',[replacement.id]);
assert.equal((await one("select gc_finish($1,$2,$3,'provider',60) result",[replacement.id,replacement.locked_by,replacement.revision])).result,'failed');
const stopped=jobs.find(j=>j.id!==expired.id);assert.ok(stopped);
assert.equal((await one("select gc_finish($1,$2,$3,'stopped',60) result",[stopped.id,stopped.locked_by,stopped.revision])).result,'pending');
assert.equal((await one('select attempts from google_calendar_sync_jobs where id=$1',[stopped.id])).attempts,0);
assert.equal((await one("select gc_control($1,'production','disconnect') v",[iid])).v,'draining');
assert.equal((await one("select gc_job_valid($1,$2,'production',$3) v",[replacement.id,replacement.locked_by,epoch])).v,false);
assert.ok(await one('select * from google_calendar_credentials where integration_id=$1',[iid]));
await q("update google_calendar_sync_jobs set lease_expires_at=now()-interval '1 second' where integration_id=$1 and status='processing'",[iid]);
assert.equal((await one("select gc_control($1,'production','disconnect') v",[iid])).v,'disconnected');
assert.equal(await one('select * from google_calendar_credentials where integration_id=$1',[iid]),undefined);
assert.ok(await one('select * from google_calendar_event_mappings where integration_id=$1',[iid]));
// Reconnection retains calendar identity; expired/replaced OAuth state cannot be consumed.
integration=await begin('production','two');assert.equal(integration.google_calendar_id,'secondary@group.calendar.google.com');
await q("update google_calendar_oauth_states set expires_at=now()-interval '1 second' where state_hash='two'");
assert.equal((await one("select gc_consume_oauth('two',$1,'session','production') s",[id])).s,null);
await begin('production','three');await assert.rejects(begin('production','four'),/rate_limited/);
// Preview shares no jobs and scans only explicitly selected synthetic IDs.
const preview=await q("insert into google_calendar_integrations(environment,status,sync_enabled,provision_state,google_calendar_id) values('preview:synthetic','connected',true,'ready','preview@group.calendar.google.com') returning *");
await insert(5);await insert(6,'confirmed','guest',"now()-interval '1 year'");
assert.equal((await one("select gc_scan($1,'preview:synthetic',true,'{}') n",[preview[0].id])).n,0);
assert.equal((await one("select gc_scan($1,'preview:synthetic',true,$2) n",[preview[0].id,[aid(5),aid(6)]])).n,1);
assert.equal((await q("select * from gc_claim('development:other')")).length,0);
await q("select gc_problem($1,'production','configuration',true,-1)",[iid]);assert.equal((await one('select last_error_code from google_calendar_integrations where id=$1',[iid])).last_error_code,null);
const notifications=(await one('select count(*)::int n from admin_notifications')).n;
for(let n=0;n<2;n++) await q("select gc_problem($1,'preview:synthetic','authorization',true)",[preview[0].id]);
assert.equal((await one('select count(*)::int n from admin_notifications')).n,notifications);
for(let n=0;n<2;n++) await q("select gc_problem($1,'production','authorization',true)",[iid]);
assert.equal((await one('select count(*)::int n from admin_notifications')).n,notifications+5);
// Scheduler SQL syntax/security with synthetic extension stubs. Real pgcrypto/pg_net remain manual rollout checks.
await db.exec(`create schema vault;create schema net;create schema cron;create schema extensions;
create table vault.decrypted_secrets(name text,decrypted_secret text);
create table public.synthetic_hmac_calls(payload text,secret text,algorithm text);
create table public.synthetic_http_requests(url text,headers jsonb,body jsonb,timeout_ms int);
create table cron.job(jobid bigserial,jobname text,schedule text,command text);
create function extensions.hmac(data bytea,key bytea,type text) returns bytea language plpgsql as $$begin
insert into public.synthetic_hmac_calls values(convert_from(data,'UTF8'),convert_from(key,'UTF8'),type);return decode(repeat('ab',32),'hex');end$$;
create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds int) returns bigint language sql as $$insert into public.synthetic_http_requests values(url,headers,body,timeout_milliseconds) returning 1::bigint$$;
create function cron.schedule(name text,schedule text,command text) returns bigint language sql as $$insert into cron.job(jobname,schedule,command) values(name,schedule,command) returning jobid$$;
insert into vault.decrypted_secrets values('google_calendar_job_url','https://1200hairstudio.ch/api/internal/jobs/google-calendar-sync'),('google_calendar_job_secret','synthetic-scheduler-signing-secret-at-least-32');`);
await db.exec(`create schema auth;create table auth.users(id uuid primary key,email_confirmed_at timestamptz,deleted_at timestamptz);
alter table customers add column profile_id uuid,add column is_registered boolean,add column preferred_locale text;
alter table appointments add column created_at timestamptz default now(),add column updated_at timestamptz default now();
create function cron.unschedule(bigint) returns boolean language sql as $$delete from cron.job where jobid=$1 returning true$$;`);
await db.exec(fs.readFileSync('supabase/customer-calendar-schema.sql','utf8'));
await db.exec(fs.readFileSync('supabase/customer-calendar-functions.sql','utf8'));
await db.exec(fs.readFileSync('supabase/migrations/202612130002_background_calendar_processing.sql','utf8'));
await q("update google_calendar_integrations set status='connected',sync_enabled=true,last_scan_at=null where id=$1",[iid]);
await db.exec(fs.readFileSync('supabase/google-calendar-scheduler.sql','utf8'));
await q('select gc_scheduled_wake()');
const request=await one('select * from synthetic_http_requests'),signed=await one('select * from synthetic_hmac_calls');
assert.equal((await one('select schedule from cron.job')).schedule,'* * * * *');assert.equal(request.headers['x-calendar-signature'],'ab'.repeat(32));assert.ok(!JSON.stringify(request).includes('synthetic-scheduler-signing-secret'));assert.equal(signed.payload,'POST\n/api/internal/jobs/google-calendar-sync\n'+request.headers['x-calendar-timestamp']);assert.equal(signed.algorithm,'sha256');
await q("update vault.decrypted_secrets set decrypted_secret='https://preview.vercel.app/api/internal/jobs/google-calendar-sync' where name='google_calendar_job_url'");await q('select gc_scheduled_wake()');assert.equal((await q('select * from synthetic_http_requests')).length,1);
console.log('PASS actual migration in synthetic PostgreSQL: private tables/RPC grants, lifecycle triggers, coalescing, exclusive claims, leases/fences, backoff/exhaustion, OAuth replay/session/environment/expiry/rate limits, provisioning CAS, tombstones, disconnect draining, scoped reconciliation, notification deduplication.');
await db.close();
