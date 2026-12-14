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
await q('select gc_scheduled_wake()');await q('select cc_scheduled_wake()');assert.equal((await q('select * from net.calls')).length,0,'no integration = no HTTP');
const gi=uid(100),svc=uid(101);
await q("insert into services values($1,'Haircut','Haarschnitt')",[svc]);
await q("insert into google_calendar_integrations(id,environment,status,sync_enabled,google_calendar_id,last_scan_at) values($1,'production','connected',true,'synthetic-admin',now())",[gi]);
await q("insert into customer_calendar_settings(environment,enabled) values('production',true)");
for(let n=1;n<=3;n++){
 await q('insert into auth.users values($1,null,now(),null)',[uid(n)]);await q("insert into profiles values($1,'customer')",[uid(n)]);
 await q("insert into customers values($1,$2,true,'de','Synthetic',null)",[uid(10+n),uid(n)]);
 await q("insert into customer_calendar_integrations(id,customer_id,bound_profile_id,environment,status,sync_enabled,google_calendar_id,last_scan_at) values($1,$2,$3,'production','connected',true,$4,now())",[uid(20+n),uid(10+n),uid(n),'synthetic-'+n]);
}
// 160 individual recurring events across three customers, one transaction and no new series model.
await db.exec('begin');
for(let n=0;n<160;n++)await q("insert into appointments(id,customer_id,service_id,start_at,end_at,booking_reference) values($1,$2,$3,now()+interval '40 days'+make_interval(days=>$4),now()+interval '40 days 1 hour'+make_interval(days=>$4),$5)",[uid(1000+n),uid(11+n%3),svc,n,'synthetic-series-'+n%3]);
await db.exec('commit');
assert.equal((await one('select count(*)::int n from net.calls')).n,2,'one wake per channel for bulk rows');
assert.equal((await one('select count(*)::int n from google_calendar_sync_jobs')).n,160);
assert.equal((await one('select count(*)::int n from customer_calendar_sync_jobs')).n,160);
assert.equal((await one('select bool_and(not verify_external) v from google_calendar_sync_jobs')).v,true);
const drain=async prefix=>{let count=0;while(true){const jobs=await q(`select * from ${prefix}_claim('production')`);if(!jobs.length)break;for(const j of jobs){assert.equal((await one(`select ${prefix}_finish($1,$2,$3) v`,[j.id,j.locked_by,j.revision])).v,'completed');count++;}}return count;};
assert.equal(await drain('gc'),160);assert.equal(await drain('cc'),160);
// Existing mapped/hash-compatible data is retained by the upgrade and regular queue drainage.
for(const [prefix,table]of[['gc','google_calendar'],['cc','customer_calendar']]){
 await db.exec(`insert into ${table}_event_mappings(integration_id,appointment_id,google_calendar_id,google_event_id,sync_status,last_synced_payload_hash,last_synced_at)
 select j.integration_id,j.appointment_id,i.google_calendar_id,j.id::text,'synced','synthetic-hash',now() from ${table}_sync_jobs j join ${table}_integrations i on i.id=j.integration_id`);
}
await db.exec("update calendar_worker_dispatch set dispatch_until='-infinity';truncate net.calls");
await q('select gc_scheduled_wake()');await q('select cc_scheduled_wake()');assert.equal((await q('select * from net.calls')).length,0,'idle completed jobs cause no HTTP');
await q("update appointments set notes='not calendar relevant'");assert.equal((await one("select count(*)::int n from google_calendar_sync_jobs where status='pending'")).n,0);
await q('select gc_scan($1,\'production\')',[gi]);await q("select cc_reconcile('production')");assert.equal((await one("select count(*)::int n from google_calendar_sync_jobs where status='pending'")).n,0,'no repeated full scan inside daily interval');
await db.exec('begin');await q("update appointments set start_at=start_at+interval '1 hour',end_at=end_at+interval '1 hour'");await db.exec('commit');
assert.equal((await one('select count(*)::int n from net.calls')).n,2,'bulk modifications coalesced');
assert.equal(await drain('gc'),160);assert.equal(await drain('cc'),160);
await q("update appointments set start_at=start_at+interval '1 hour' where id=$1",[uid(1000)]);
const j=(await q("select * from gc_claim('production')"))[0];await q("update appointments set status='cancelled' where id=$1",[uid(1000)]);
assert.equal((await one('select gc_finish($1,$2,$3) v',[j.id,j.locked_by,j.revision])).v,'pending','concurrent revision survives completion');
await drain('gc');await drain('cc');
// Genuine retry readiness and expired leases must wake, but future retries must not.
await q("update google_calendar_sync_jobs set status='pending',available_at=now()+interval '1 hour' where appointment_id=$1",[uid(1001)]);
await db.exec("update calendar_worker_dispatch set dispatch_until='-infinity';truncate net.calls");await q('select gc_scheduled_wake()');assert.equal((await q('select * from net.calls')).length,0);
await q("update google_calendar_sync_jobs set available_at=now()-interval '1 second' where appointment_id=$1",[uid(1001)]);assert.equal((await q('select * from net.calls')).length,1);
await q("select * from gc_claim('production')");await q("update google_calendar_sync_jobs set lease_expires_at=now()-interval '1 second' where appointment_id=$1",[uid(1001)]);await db.exec("update calendar_worker_dispatch set dispatch_until='-infinity';truncate net.calls");await q('select gc_scheduled_wake()');assert.equal((await q('select * from net.calls')).length,1);await drain('gc');
// Daily scan is deliberate external consistency work, distinct from event-driven hash fast paths.
await q("update google_calendar_integrations set last_scan_at=now()-interval '25 hours'");await q("select gc_scan($1,'production')",[gi]);
assert.equal((await one("select bool_and(verify_external) v from google_calendar_sync_jobs where status='pending'")).v,true);await drain('gc');
await db.exec('begin');await q("update appointments set status='cancelled'");await db.exec('commit');assert.equal(await drain('gc'),159);await drain('cc');
await q("update google_calendar_event_mappings set sync_status='deleted'");await q("update customer_calendar_event_mappings set sync_status='deleted'");
await q("select gc_scan($1,'production',true)",[gi]);for(let n=1;n<=3;n++)await q("select cc_scan_one($1,'production','{}',true)",[uid(20+n)]);
assert.equal((await one("select count(*)::int n from google_calendar_sync_jobs where status='pending'")).n,0,'deleted events never repeatedly enqueue');
// Transaction rollback cancels both queue work and pg_net request/gate; transport failures never fail booking.
await db.exec("update calendar_worker_dispatch set dispatch_until='-infinity';truncate net.calls");await db.exec("begin");await q("update appointments set status='confirmed' where id=$1",[uid(1002)]);await db.exec('rollback');assert.equal((await q('select * from net.calls')).length,0);
await db.exec("create or replace function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds integer) returns bigint language plpgsql as $$begin raise exception 'synthetic_transport_unavailable';end$$");await q("update appointments set status='confirmed' where id=$1",[uid(1002)]);assert.equal((await one('select status from appointments where id=$1',[uid(1002)])).status,'confirmed');
// Price claims are independent of delivery state and persist backoff on crash/null/failure.
await q("update sms_settings set enabled=true,environment='production',delivery_mode='live',activated_at=now()-interval '1 day'");
const sms=uid(5000),sid='SM'+'1'.repeat(32);
await q("insert into sms_queue(id,kind,locale,environment,delivery_mode,appointment_start,scheduled_at,idempotency_key,is_test,status,provider_sid,dispatch_at) values($1,'confirmation','de','production','live',now()+interval '1 day',now(),'synthetic-price',true,'DELIVERED',$2,now())",[sms,sid]);
const price=(await q("select * from sms_claim_pricing('production')"))[0];assert(price);assert.equal((await q("select * from sms_claim_pricing('production')")).length,0,'no duplicate price claims');
assert.equal((await one('select pricing_next_attempt_at>now()+interval \'4 minutes\' v from sms_queue where id=$1',[sms])).v,true);
await q("select sms_finish_pricing($1,$2,'missing_price')",[sms,price.pricing_claim]);assert.equal((await one('select status from sms_queue where id=$1',[sms])).status,'DELIVERED');assert.equal((await q("select * from sms_claim_pricing('production')")).length,0);
await q("update sms_queue set pricing_next_attempt_at=now()-interval '1 second' where id=$1",[sms]);const retry=(await q("select * from sms_claim_pricing('production')"))[0];assert.equal((await one("select pricing_next_attempt_at>now()+interval '9 minutes' v from sms_queue where id=$1",[sms])).v,true);
await q('select sms_apply_status($1,$2,\'DELIVERED\',null,1,0.05,\'USD\')',[sms,sid]);await q('select sms_finish_pricing($1,$2,null)',[sms,retry.pricing_claim]);assert.equal((await q("select * from sms_claim_pricing('production')")).length,0,'priced callbacks stop retries');
// Missing prices with a future retry do not independently wake Vercel.
await db.exec("create or replace function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds integer) returns bigint language plpgsql as $$begin insert into net.calls values(url,headers);return 1;end$$;truncate net.calls");
await q("update sms_queue set actual_price=null,pricing_next_attempt_at=now()+interval '1 hour' where id=$1",[sms]);await q('select sms_wake()');assert.equal((await q('select * from net.calls')).length,0);
await q("update sms_queue set pricing_next_attempt_at=now()-interval '1 second' where id=$1",[sms]);await q('select sms_wake()');assert.equal((await q('select * from net.calls')).length,1);
await q('update sms_settings set enabled=false');
// Existing recurring generator uses separate occurrence transactions; those wakes also coalesce.
await db.exec("update calendar_worker_dispatch set dispatch_until='-infinity';truncate net.calls");
for(let n=0;n<241;n++)await q("insert into appointments(id,customer_id,service_id,start_at,end_at) values($1,$2,$3,now()+interval '80 days',now()+interval '80 days 1 hour')",[uid(10000+n),uid(11),svc]);
assert.equal((await q('select * from net.calls')).length,2,'separate occurrence transactions coalesce per channel');
await drain('gc');await drain('cc');
assert.equal((await one("select gc_scan($1,'production',true) n",[gi])).n,200);assert((await one('select scan_cursor from google_calendar_integrations where id=$1',[gi])).scan_cursor);
await q("select gc_scan($1,'production')",[gi]);assert.equal((await one('select scan_cursor from google_calendar_integrations where id=$1',[gi])).scan_cursor,null);
assert.equal((await one("select cc_scan_one($1,'production','{}',true) n",[uid(21)])).n,200);assert((await one('select scan_cursor from customer_calendar_integrations where id=$1',[uid(21)])).scan_cursor);
await q("select cc_scan_one($1,'production')",[uid(21)]);assert.equal((await one('select scan_cursor from customer_calendar_integrations where id=$1',[uid(21)])).scan_cursor,null);
for(const role of ['anon','authenticated']){await db.exec('set role '+role);await assert.rejects(q("select calendar_request_wake('admin')"));await assert.rejects(q("select sms_claim_pricing('production')"));await db.exec('reset role');}
const countsBefore=await one('select (select count(*) from appointments) appointments,(select count(*) from google_calendar_event_mappings) mappings,(select count(*) from customer_calendar_integrations) integrations');
await apply('supabase/rollback/20261213_background_processing.sql');
assert.deepEqual(await one('select (select count(*) from appointments) appointments,(select count(*) from google_calendar_event_mappings) mappings,(select count(*) from customer_calendar_integrations) integrations'),countsBefore,'rollback preserves all source/mapping/integration records');
assert.equal((await q("select 1 from pg_trigger where tgname in('gc_queue_wake','cc_queue_wake')")).length,0);
console.log('PASS background SQL upgrade: 160 recurring appointments/3 customers, lifecycle coalescing, queue drainage, unchanged updates, daily verification, deleted mappings, revisions, retries/leases, rollback/HTTP failure isolation, private grants and persistent SMS pricing backoff. Synthetic PostgreSQL; no external HTTP.');
await db.close();
