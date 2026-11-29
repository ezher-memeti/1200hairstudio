// Owner-provided reference schema + incremental functions; synthetic PostgreSQL only. No .env/hosted SQL.
import fs from "node:fs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
let PGlite;
try {
  ({ PGlite } = require(process.env.PGLITE_MODULE || "@electric-sql/pglite"));
} catch {
  throw new Error(
    "Install @electric-sql/pglite in a temporary directory and set PGLITE_MODULE to its absolute package path. No hosted database is used.",
  );
}
const db = new PGlite();
const q = async (sql, args = []) => (await db.query(sql, args)).rows,
  one = async (sql, args = []) => (await q(sql, args))[0],
  uuid = (n) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`;
const ua = uuid(1),
  ub = uuid(2),
  admin = uuid(3),
  uc = uuid(4),
  ca = uuid(11),
  cb = uuid(12),
  service = uuid(20),
  appt = uuid(30);
await db.exec(
  `create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key,email_confirmed_at timestamptz,deleted_at timestamptz);create table profiles(id uuid primary key references auth.users on delete cascade,role text);create table customers(id uuid primary key,profile_id uuid references profiles on delete cascade,is_registered boolean,preferred_locale text,updated_at timestamptz default now());create table services(id uuid primary key,name text,name_de text);create table appointments(id uuid primary key,customer_id uuid references customers on delete set null,service_id uuid,start_at timestamptz,end_at timestamptz,status text,booking_reference text,created_at timestamptz default now(),updated_at timestamptz default now());`,
);
await db.exec(fs.readFileSync("supabase/customer-calendar-schema.sql", "utf8"));
await db.exec(
  fs.readFileSync("supabase/customer-calendar-functions.sql", "utf8"),
);
await db.exec(fs.readFileSync("supabase/customer-calendar-ux.sql", "utf8"));
assert.equal(
  (
    await one(
      "select count(*)::int n from pg_tables where schemaname='public' and tablename like 'customer_calendar_%' and rowsecurity",
    )
  ).n,
  7,
);
for (const user of [ua, ub, admin, uc]) {
  await q("insert into auth.users values($1,now(),null)", [user]);
  await q("insert into profiles values($1,$2)", [
    user,
    user === admin ? "admin" : "customer",
  ]);
}
await q(
  "insert into customers values($1,$2,true,'de',now()),($3,$4,true,'en',now())",
  [ca, ua, cb, ub],
);
await q("insert into services values($1,'Haircut','Haarschnitt')", [service]);
assert.equal((await one("select cc_owner($1) id", [ua])).id, ca);
assert.notEqual(ca, ua);
await assert.rejects(q("select cc_owner($1)", [admin]), /forbidden/);
for (const role of ["anon", "authenticated"]) {
  await db.exec("set role " + role);
  await assert.rejects(
    q("select * from customer_calendar_credentials"),
    /permission denied/,
  );
  await assert.rejects(
    q("select setup_confirmed_at from customer_calendar_subscriptions"),
    /permission denied/,
  );
  await assert.rejects(q("select cc_owner($1)", [ua]), /permission denied/);
  await db.exec("reset role");
}
await q(
  "insert into customer_calendar_settings(environment) values('production')",
);
const begin = async (user, key, env = "production") =>
  (
    await one("select cc_begin_oauth($1,$2,$3,$4,$5,$6,$7) i", [
      env,
      user,
      "session",
      key,
      "synthetic-cipher",
      "nonce",
      "/en/account",
    ])
  ).i;
await assert.rejects(begin(ua, "disabled"), /disabled/);
await assert.rejects(
  q("select cc_admin_settings($1,'production',true,true,true,1440)", [ua]),
  /forbidden/,
);
await q("select cc_admin_settings($1,'production',true,true,true,1440)", [
  admin,
]);
let settings = await one(
  "select * from customer_calendar_settings where environment='production'",
);
let ia = await begin(ua, "state-a");
assert.equal(ia.bound_profile_id, ua);
assert.equal(
  (
    await one(
      "select cc_consume_oauth('state-a',$1,'session','production') s",
      [ub],
    )
  ).s,
  null,
);
assert.equal(
  (
    await one("select cc_consume_oauth('state-a',$1,'wrong','production') s", [
      ua,
    ])
  ).s,
  null,
);
assert.ok(
  (
    await one(
      "select cc_consume_oauth('state-a',$1,'session','production') s",
      [ua],
    )
  ).s,
);
assert.equal(
  (
    await one(
      "select cc_consume_oauth('state-a',$1,'session','production') s",
      [ua],
    )
  ).s,
  null,
);
await q(
  "insert into customer_calendar_oauth_states(state_hash,integration_id,customer_id,authenticated_user_id,session_hash,environment,encrypted_verifier,nonce_hash,epoch,return_path,expires_at) values('expired-state',$1,$2,$3,'session','production','cipher','nonce',$4,'/en/account',now()-interval '1 second')",
  [ia.id, ca, ua, ia.epoch],
);
assert.equal(
  (
    await one(
      "select cc_consume_oauth('expired-state',$1,'session','production') s",
      [ua],
    )
  ).s,
  null,
);
const credential = async (i, user, sub = "sub") =>
  q(
    "select cc_save_credentials($1,$2,'production',$3,$4,null,'client','synthetic-encrypted','v1',array['scope'])",
    [i.id, user, i.epoch, sub],
  );
await credential(ia, ua);
await assert.rejects(credential(ia, ub), /stale_connection/);
await assert.rejects(credential(ia, ua, "wrong-sub"), /wrong_account/);
assert.equal(
  (
    await one("select cc_provision_claim($1,$2,'production',$3) ok", [
      ia.id,
      ua,
      ia.epoch,
    ])
  ).ok,
  true,
);
assert.equal(
  (
    await one("select cc_provision_claim($1,$2,'production',$3) ok", [
      ia.id,
      ua,
      ia.epoch,
    ])
  ).ok,
  false,
);
const finishConnection = async (i, user) =>
  q("select cc_set_calendar($1,$2,'production',$3,$4,'{}')", [
    i.id,
    user,
    i.epoch,
    i.id + "@group.calendar.google.com",
  ]);
await finishConnection(ia, ua);
let ib = await begin(ub, "state-b");
await credential(ib, ub);
await finishConnection(ib, ub);
const insert = async (id, customer = ca) =>
  q(
    "insert into appointments(id,customer_id,service_id,start_at,end_at,status,booking_reference) values($1,$2,$3,'2099-07-01T09:00:00Z','2099-07-01T10:00:00Z','confirmed','SYNTHETIC')",
    [id, customer, service],
  );
await insert(appt);
await insert(uuid(31), null);
assert.equal(
  (await one("select count(*)::int n from customer_calendar_sync_jobs")).n,
  1,
);
let jobs = await q("select * from cc_claim('production')");
assert.equal(jobs.length, 1);
let job = jobs[0];
const valid = async (j, i, kind = "read", cfg = settings) =>
  (
    await one("select cc_job_valid($1,$2,'production',$3,$4,$5,$6) ok", [
      j.id,
      j.locked_by,
      i.epoch,
      cfg.epoch,
      j.revision,
      kind,
    ])
  ).ok;
assert.equal(await valid(job, ia, "upsert"), true);
await q(
  "insert into customer_calendar_event_mappings(integration_id,appointment_id,google_calendar_id,google_event_id) values($1,$2,$3,'c123')",
  [ia.id, appt, ia.id + "@group.calendar.google.com"],
);
await q("update appointments set customer_id=$1 where id=$2", [cb, appt]);
assert.equal(await valid(job, ia, "upsert"), false);
assert.equal(
  (
    await one("select cc_finish($1,$2,$3,null,null) status", [
      job.id,
      job.locked_by,
      job.revision,
    ])
  ).status,
  "pending",
);
jobs = await q("select * from cc_claim('production')");
assert.equal(jobs.length, 2);
const old = jobs.find((j) => j.integration_id === ia.id),
  current = jobs.find((j) => j.integration_id === ib.id);
assert.equal(await valid(old, ia, "delete"), true);
assert.equal(await valid(old, ia, "upsert"), false);
assert.equal(await valid(current, ib, "upsert"), true);
assert.equal(await valid(current, ib, "delete"), false);
for (const j of jobs)
  await q("select cc_finish($1,$2,$3,null,null)", [
    j.id,
    j.locked_by,
    j.revision,
  ]);
await q("delete from appointments where id=$1", [appt]);
assert.ok(
  await one(
    "select * from customer_calendar_event_mappings where appointment_id=$1",
    [appt],
  ),
);
assert.equal(
  (
    await one(
      "select operation from customer_calendar_sync_jobs where integration_id=$1 and appointment_id=$2",
      [ia.id, appt],
    )
  ).operation,
  "delete",
);
const subscription = async (user, id, token, rotate = false) =>
  (
    await one("select cc_subscription($1,$2,$3,$4,$5,$6,$7) s", [
      user,
      "production",
      id,
      token,
      "synthetic-sub-cipher",
      "v1",
      rotate,
    ])
  ).s;
let sub = await subscription(ub, uuid(40), "token-one");
assert.equal(sub.bound_profile_id, ub);
assert.equal(sub.setup_confirmed_at, null);
await q(
  "update customer_calendar_subscriptions set setup_confirmed_at=now() where id=$1",
  [sub.id],
);
assert.ok(
  (await subscription(ub, uuid(44), "unused-token-confirmed"))
    .setup_confirmed_at,
);
assert.equal((await subscription(ub, uuid(41), "unused-token")).id, sub.id);
const feed = async (token) =>
  (await one("select cc_feed_owner($1,'production','{}') f", [token])).f;
assert.equal((await feed("token-one")).customer_id, cb);
const beforeAccess = (
  await one(
    "select updated_at from customer_calendar_subscriptions where id=$1",
    [sub.id],
  )
).updated_at;
await feed("token-one");
assert.equal(
  (
    await one(
      "select updated_at from customer_calendar_subscriptions where id=$1",
      [sub.id],
    )
  ).updated_at.getTime(),
  beforeAccess.getTime(),
);
await assert.rejects(
  q("select cc_revoke_subscription($1,'production')", [admin]),
  /forbidden/,
);
sub = await subscription(ub, uuid(42), "token-two", true);
assert.equal(sub.setup_confirmed_at, null);
assert.equal(await feed("token-one"), null);
assert.ok(await feed("token-two"));
await insert(uuid(32), cb);
const versionBefore = (await feed("token-two")).revision;
await q("update services set name_de='Neuer Haarschnitt' where id=$1", [
  service,
]);
assert.ok((await feed("token-two")).revision > versionBefore);
await q("update customers set preferred_locale='de' where id=$1", [cb]);
assert.equal((await feed("token-two")).locale, "de");
await q("select cc_admin_settings($1,'production',false,true,true,60)", [
  admin,
]);
assert.equal(await feed("token-two"), null);
assert.equal(
  (
    await one("select epoch from customer_calendar_integrations where id=$1", [
      ib.id,
    ])
  ).epoch,
  ib.epoch + 1,
);
await q("select cc_admin_settings($1,'production',true,true,true,60)", [admin]);
assert.equal((await feed("token-two")).reminder_minutes, 60);
const stamp = Math.floor(Date.now() / 1000);
assert.equal(
  (await one("select cc_wake('production',$1) ok", [stamp])).ok,
  true,
);
assert.equal(
  (await one("select cc_wake('production',$1) ok", [stamp])).ok,
  false,
);
assert.equal(
  (await one("select cc_wake('production',$1) ok", [stamp - 100])).ok,
  false,
);
// An ambiguous profile association fails closed even if an old deployment lacks the unique index.
await q("insert into customers values($1,$2,false,'en',now())", [uuid(13), ub]);
await assert.rejects(q("select cc_owner($1)", [ub]), /forbidden/);
assert.equal(await feed("token-two"), null);
await q("delete from customers where id=$1", [uuid(13)]);
// Transferring a customer row must never transfer a grant/private feed to the new profile.
await subscription(ua, uuid(43), "former-owner-token");
await q("update customers set profile_id=$1 where id=$2", [uc, ca]);
assert.equal(await feed("former-owner-token"), null);
assert.equal(
  (
    await one("select status from customer_calendar_integrations where id=$1", [
      ia.id,
    ])
  ).status,
  "disconnected",
);
await assert.rejects(q("select cc_owner($1)", [ua]), /forbidden/);
const fresh = await begin(uc, "new-profile-state");
assert.notEqual(fresh.id, ia.id);
assert.equal(fresh.google_account_identifier, null);
assert.equal(fresh.bound_profile_id, uc);
// Fair claiming fills spare capacity while allowing other customers a turn.
await credential(fresh, uc);
await finishConnection(fresh, uc);
for (let n = 50; n < 57; n++) await insert(uuid(n), ca);
await insert(uuid(58), cb);
jobs = await q("select * from cc_claim('production')");
assert.equal(jobs.length, 4);
assert(jobs.some((j) => j.integration_id === ib.id));
assert(jobs.some((j) => j.integration_id === fresh.id));
assert.equal(new Set(jobs.map((j) => j.id)).size, 4);
assert.equal(
  (await q("select * from cc_claim('production')")).some((j) =>
    jobs.some((old) => old.id === j.id),
  ),
  false,
);
job = jobs.find((j) => j.integration_id === ib.id);
assert.ok(job);
const oldToken = job.locked_by;
await q(
  "update customer_calendar_sync_jobs set lease_expires_at=now()-interval '1 second' where id=$1",
  [job.id],
);
let replacement = (await q("select * from cc_claim('production')")).find(
  (j) => j.id === job.id,
);
assert.ok(replacement);
assert.notEqual(replacement.locked_by, oldToken);
assert.equal(
  (
    await one("select cc_finish($1,$2,$3,null,null) status", [
      job.id,
      oldToken,
      job.revision,
    ])
  ).status,
  "stale",
);
await q("update customer_calendar_sync_jobs set attempts=8 where id=$1", [
  replacement.id,
]);
assert.equal(
  (
    await one("select cc_finish($1,$2,$3,'provider',60) status", [
      replacement.id,
      replacement.locked_by,
      replacement.revision,
    ])
  ).status,
  "failed",
);
await q("select cc_reconcile('production','{}','{}')");
assert.equal(
  (
    await one("select status from customer_calendar_sync_jobs where id=$1", [
      replacement.id,
    ])
  ).status,
  "failed",
);
await q("select cc_admin_retry($1,'production')", [admin]);
assert.equal(
  (
    await one("select status from customer_calendar_sync_jobs where id=$1", [
      replacement.id,
    ])
  ).status,
  "pending",
);
// Delete fences active work before local CASCADE; external events are deliberately retained.
await q(
  "update customer_calendar_sync_jobs set status='pending',locked_by=null,lease_expires_at=null where status='processing'",
);
await q("select * from cc_claim('production')");
assert.equal(
  (await one("select cc_prepare_account_delete($1) state", [uc])).state,
  "draining",
);
await q(
  "update customer_calendar_sync_jobs set lease_expires_at=now()-interval '1 second' where integration_id=$1 and status='processing'",
  [fresh.id],
);
assert.equal(
  (await one("select cc_prepare_account_delete($1) state", [uc])).state,
  "ready",
);
await q("delete from auth.users where id=$1", [uc]);
assert.equal(
  await one("select * from customer_calendar_integrations where id=$1", [
    fresh.id,
  ]),
  undefined,
);
assert.equal(
  await one(
    "select * from customer_calendar_credentials where integration_id=$1",
    [fresh.id],
  ),
  undefined,
);
await q("select cc_revoke_subscription($1,'production')", [ub]);
assert.equal(await feed("token-two"), null);
// Nonproduction requires both explicit synthetic allowlists and its own environment settings/credentials.
await q(
  "select cc_admin_settings($1,'development:synthetic',true,true,true,1440)",
  [admin],
);
const preview = await begin(ub, "test-state", "development:synthetic");
await q(
  "update customer_calendar_integrations set status='connected',sync_enabled=true,provision_state='ready',google_calendar_id='synthetic@group.calendar.google.com' where id=$1",
  [preview.id],
);
assert.equal(
  (
    await one("select cc_scan_one($1,'development:synthetic','{}',true) n", [
      preview.id,
    ])
  ).n,
  0,
);
await q("select cc_scan_one($1,'development:synthetic',$2,true)", [
  preview.id,
  [uuid(58)],
]);
assert.equal(
  (await q("select * from cc_claim('development:synthetic','{}','{}')")).length,
  0,
);
assert.equal(
  (
    await q("select * from cc_claim('development:synthetic',$1,$2)", [
      [cb],
      [uuid(58)],
    ])
  ).length,
  1,
);
console.log(
  "PASS actual customer SQL: private grants/RLS, verified ownership and ambiguity, OAuth session/replay/account binding, provisioning CAS, lifecycle/ownership/deletion, feed versions/revoke/rotation, global/reminder fences, replay guard, fair exclusive claims, lease recovery/exhaustion/retry, account deletion CASCADE and nonproduction isolation. No hosted records/SQL.",
);
await db.close();
