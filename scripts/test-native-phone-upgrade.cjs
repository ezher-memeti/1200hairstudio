// Actual SQL upgrade in isolated PostgreSQL only. No hosted credentials or writes.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { PGlite } = require(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const original = fs.readFileSync('supabase/migrations/202612120001_native_phone_verification.sql', 'utf8');
const upgrade = fs.readFileSync('supabase/migrations/202612120002_simplify_native_phone_verification.sql', 'utf8');
const a = '00000000-0000-4000-8000-000000000001';
const b = '00000000-0000-4000-8000-000000000002';
const guest = '00000000-0000-4000-8000-000000000003';
async function setup() {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.user_id',true),'')::uuid$$;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,phone text,phone_confirmed_at timestamptz,deleted_at timestamptz,phone_change text);
    create table profiles(id uuid primary key references auth.users on delete cascade,role text);
    create table customers(id uuid primary key,profile_id uuid references profiles on delete set null,full_name text,phone text,is_registered boolean,updated_at timestamptz default now());
    alter table customers enable row level security;
    create policy fixture_customer_ownership on customers for select to authenticated using(profile_id=auth.uid());
    grant select on customers to authenticated;
    create table appointments(id uuid primary key,customer_id uuid references customers,status text);
    create table sms_queue(id uuid primary key,appointment_id uuid references appointments,status text,provider_sid text);
    create table notification_settings(id integer primary key,sms_enabled boolean,email_enabled boolean);
    insert into notification_settings values(1,true,true);`);
  await db.exec(fs.readFileSync('supabase/migrations/202611250003_auth_form_validation.sql', 'utf8'));
  await db.exec(original);
  const q = async (sql, args = []) => (await db.query(sql, args)).rows;
  await q("insert into auth.users values($1,'synthetic@example.invalid',now(),'41795550123',now(),null,null),($2,'other@example.invalid',now(),null,null,null,null)", [a,b]);
  await q("insert into profiles values($1,'customer'),($2,'admin')", [a,b]);
  await q("insert into customers(id,profile_id,full_name,phone,is_registered) values($1,$1,'Verified',null,true),($2,null,'Guest','+41795550124',false)", [a,guest]);
  await q("insert into appointments values($1,$2,'confirmed')", [b,a]);
  await q("insert into sms_queue values($1,$1,'DELIVERED','SM_synthetic')", [b]);
  await db.exec("update phone_verification_settings set enabled=true,mk_test_phones=array['+38971777020'],messaging_service_sid='MGaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'");
  const result = (await q("select phone_verification_budget($1,'+41795550125',repeat('a',64),'send') r",[a]))[0].r;
  assert.equal(result.code, 'ok');
  await q("update phone_verification_requests set outcome='accepted',claimed_at=now(),provider_message_id='SM_synthetic' where id=$1", [result.requestId]);
  return { db, q };
}
async function protectedSnapshot(q) {
  const data = {};
  for (const table of ['auth.users','profiles','customers','appointments','sms_queue','notification_settings']) {
    data[table] = await q(`select * from ${table} order by id`);
  }
  data.settings = await q('select singleton,enabled,mk_test_phones from phone_verification_settings');
  data.functions = await q("select oid,proname,prosrc,proacl::text,prosecdef,proconfig from pg_proc where oid in ('public.guard_registered_customer_phone()'::regprocedure,'public.sync_verified_auth_phone()'::regprocedure,'public.my_verified_phone_status()'::regprocedure,'public.admin_customer_phone_status(uuid)'::regprocedure) order by proname");
  data.triggers = await q("select oid,tgname,tgenabled,tgfoid,pg_get_triggerdef(oid) definition from pg_trigger where tgname in ('registered_customer_phone_guard','sync_verified_customer_phone') order by tgname");
  data.policies = await q("select * from pg_policies where schemaname='public' order by tablename,policyname");
  data.rls = await q("select oid,relname,relrowsecurity,relforcerowsecurity,relacl::text from pg_class where oid in ('public.customers'::regclass,'public.phone_verification_settings'::regclass) order by relname");
  return data;
}
(async () => {
  assert.equal(createHash('sha256').update(original).digest('hex'), 'dc43876d341702d50bb5390aa7ded9928ca8f0766d914f5f1d7c643270bedc78', 'applied migration matches recovered original');
  const {db,q} = await setup();
  try {
    await db.exec(fs.readFileSync('supabase/diagnostics/native-phone-verification-state.sql','utf8'));
    const before = await protectedSnapshot(q);
    const budgetOid = (await q("select 'public.phone_verification_budget(uuid,text,text,text)'::regprocedure::oid oid"))[0].oid;
    const counterTable = (await q("select table_name from information_schema.tables where table_schema='public' and table_name like 'auth_form_%'"));
    const counters = {};
    for (const {table_name} of counterTable) counters[table_name] = await q(`select * from public.${table_name} order by 1`);
    await db.exec(upgrade);
    await db.exec(fs.readFileSync('supabase/diagnostics/native-phone-verification-state.sql','utf8'));
    assert.deepEqual(await protectedSnapshot(q), before, 'all customer/auth/business rows, settings, guard/status functions, trigger OIDs, RLS and grants unchanged');
    assert.equal((await q("select 'public.phone_verification_budget(uuid,text,text,text)'::regprocedure::oid oid"))[0].oid, budgetOid);
    for (const name of Object.keys(counters)) assert.deepEqual(await q(`select * from public.${name} order by 1`), counters[name], 'existing rate counters retained');
    assert.equal((await q("select to_regclass('public.phone_verification_requests') r"))[0].r, null);
    assert.equal((await q("select to_regprocedure('public.claim_phone_verification_sms(uuid,text)') r"))[0].r, null);
    assert.equal((await q("select count(*)::integer n from information_schema.columns where table_schema='public' and table_name='phone_verification_settings' and column_name='messaging_service_sid'"))[0].n, 0);
    await db.exec('set role authenticated');
    await assert.rejects(q('select * from phone_verification_settings'));
    await assert.rejects(q("select phone_verification_budget($1,'+41795550125',repeat('a',64),'send')", [a]));
    await db.exec('reset role');
    await q("update auth.users set phone_change='41795550126' where id=$1", [a]);
    assert.equal((await q('select phone from customers where id=$1', [a]))[0].phone, '+41795550123', 'pending change retains old verified number');
    await assert.rejects(q('update customers set phone=$2 where id=$1', [a,'+41795550126']));
    await q("update auth.users set phone=phone_change,phone_confirmed_at=now(),phone_change=null where id=$1", [a]);
    assert.equal((await q('select phone from customers where id=$1', [a]))[0].phone, '+41795550126', 'native verification still synchronizes');
    await q('update customers set phone=$2 where id=$1', [guest,'+41795550127']);
    assert.equal((await q("select phone_verification_budget($1,'+41795550125',repeat('a',64),'send') r", [a]))[0].r.code, 'ok', 'new function does not require MG/claim records');
    await db.exec(upgrade); // Idempotent corrective application; no customer mutations.
    assert.equal((await q('select phone from customers where id=$1',[a]))[0].phone,'+41795550126');
  } finally { await db.close(); }
  // Unknown dependencies must block the drop and roll back the earlier function replacement.
  for (const target of ['table','column','function','plpgsql']) {
    const {db,q} = await setup();
    try {
      const before = await protectedSnapshot(q);
      const oldBudget = (await q("select prosrc from pg_proc where oid='public.phone_verification_budget(uuid,text,text,text)'::regprocedure"))[0].prosrc;
      await db.exec(target === 'table'
        ? 'create view fixture_hook_dependency as select id from phone_verification_requests'
        : target === 'column' ? 'create view fixture_hook_dependency as select messaging_service_sid from phone_verification_settings'
        : target === 'function' ? `create view fixture_hook_dependency as select claim_phone_verification_sms('${a}'::uuid,'+41795550125')`
        : `create schema fixture; create function fixture.hook_dependency() returns bigint language plpgsql as $$begin return (select count(*) from public.phone_verification_requests);end $$`);
      await assert.rejects(db.exec(upgrade), e => e.code === (target === 'plpgsql' ? 'P0001' : '2BP01'));
      await db.exec('rollback');
      assert.deepEqual(await protectedSnapshot(q), before, 'failed dependency upgrade is atomic');
      assert.equal((await q("select prosrc from pg_proc where oid='public.phone_verification_budget(uuid,text,text,text)'::regprocedure"))[0].prosrc, oldBudget);
      assert((await q("select to_regclass('public.phone_verification_requests') r"))[0].r);
    } finally { await db.close(); }
  }
  console.log('PASS original→corrective SQL upgrade: recovered migration hash, preserved customer/Auth/booking/SMS/settings/limits/RLS/grants/guard+trigger identities, verified-number replacement/sync, restricted execution, removed hook objects, repeat execution, and dependency rollback for function/table/column and unknown PL/pgSQL consumers. Isolated PostgreSQL only.');
})().catch(error => { console.error(error); process.exitCode = 1; });
