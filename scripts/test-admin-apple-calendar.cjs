// Real handlers + disposable PostgreSQL. Mock only the session and Supabase transport.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  ts = require("typescript");
function loader(mocks = {}) {
  const cache = {};
  return function load(file) {
    file = path.resolve(file);
    if (cache[file]) return cache[file].exports;
    const mod = { exports: {} };
    cache[file] = mod;
    new Function(
      "require",
      "module",
      "exports",
      ts.transpileModule(fs.readFileSync(file, "utf8"), {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          esModuleInterop: true,
          resolveJsonModule: true,
        },
      }).outputText,
    )(
      (name) => {
        if (name === "server-only") return {};
        if (Object.hasOwn(mocks, name)) return mocks[name];
        if (name.startsWith("@/") || name.startsWith(".")) {
          const target = name.startsWith("@/")
            ? path.resolve("src", name.slice(2))
            : path.resolve(path.dirname(file), name);
          return target.endsWith(".json")
            ? require(target)
            : load(target + ".ts");
        }
        return require(name);
      },
      mod,
      mod.exports,
    );
    return mod.exports;
  };
}
(async () => {
  const { PGlite } = require(
    process.env.PGLITE_MODULE || "@electric-sql/pglite",
  );
  const { randomBytes } = require("node:crypto");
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
    `create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key,email_confirmed_at timestamptz,deleted_at timestamptz,banned_until timestamptz);create table profiles(id uuid primary key references auth.users on delete cascade,role text);create table customers(id uuid primary key,profile_id uuid references profiles on delete cascade,is_registered boolean,preferred_locale text,updated_at timestamptz default now());create table services(id uuid primary key,name text,name_de text);create table appointments(id uuid primary key,customer_id uuid references customers on delete set null,service_id uuid,start_at timestamptz,end_at timestamptz,status text,booking_reference text,created_at timestamptz default now(),updated_at timestamptz default now());`,
  );
  await db.exec(
    fs.readFileSync("supabase/customer-calendar-schema.sql", "utf8"),
  );
  await db.exec(
    fs.readFileSync("supabase/customer-calendar-functions.sql", "utf8"),
  );
  await db.exec(fs.readFileSync("supabase/customer-calendar-ux.sql", "utf8"));

  await db.exec(
    fs.readFileSync(
      "supabase/migrations/202612260001_admin_apple_calendar.sql",
      "utf8",
    ),
  );
  for (const user of [ua, ub, admin, uc]) {
    await q("insert into auth.users values($1,now(),null,null)", [user]);
    await q("insert into profiles values($1,$2)", [
      user,
      [admin, uc].includes(user) ? "admin" : "customer",
    ]);
  }
  await q(
    "insert into customers values($1,$2,true,'de',now()),($3,$4,true,'en',now())",
    [ca, ua, cb, ub],
  );
  await q("insert into services values($1,'Haircut','Haarschnitt')", [service]);
  await q(
    "insert into customer_calendar_settings(environment,enabled,apple_enabled) values('production',true,true)",
  );
  for (const role of ["anon", "authenticated"]) {
    await db.exec("set role " + role);
    await assert.rejects(
      q("select * from admin_calendar_subscriptions"),
      /permission denied/,
    );
    await assert.rejects(
      q("select admin_calendar_feed('production','x','{}')"),
      /permission denied/,
    );
    await assert.rejects(
      q("select admin_calendar_subscription(null,'production','status')"),
      /permission denied/,
    );
    await db.exec("reset role");
  }
  let session = { user: null, role: null };
  const transport = {
    async rpc(name, args) {
      const params = Object.keys(args)
        .map((k, i) => k + "=>$" + (i + 1))
        .join(",");
      await db.exec("set role service_role");
      try {
        const { data } = await one(
          "select " + name + "(" + params + ") data",
          Object.values(args),
        );
        return { data, error: null };
      } finally {
        await db.exec("reset role");
      }
    },
  };
  Object.assign(process.env, {
    VERCEL_ENV: "production",
    CUSTOMER_CALENDAR_TOKEN_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    GOOGLE_CALENDAR_ENABLED: "false",
    CUSTOMER_CALENDAR_ENABLED: "false",
  });
  const load = loader({
    "@/lib/supabase/admin": { createAdminClient: () => transport },
    "@/lib/auth/customer": { getCurrentUserRole: async () => session },
  });
  const { manageSubscription } = load("src/lib/admin-calendar/api.ts"),
    { adminFeed } = load("src/lib/admin-calendar/feed.ts");
  const { subscriptionToken } = load("src/lib/customer-calendar/crypto.ts");
  const origin = "https://1200hairstudio.ch";
  const call = async (action, body, expected = 200, site = origin) => {
    const response = await manageSubscription(
      new Request(origin, {
        method: body ? "POST" : "GET",
        headers: {
          origin: site,
          "content-type": "application/json",
          "x-calendar-admin": "1",
        },
        body: JSON.stringify(body),
      }),
      action,
    );
    const data = await response.json();
    assert.equal(response.status, expected, data.code);
    assert.match(response.headers.get("cache-control"), /no-store/);
    return data;
  };
  await call("status", undefined, 401);
  session = { user: { id: ua }, role: "customer" };
  await call("apple", { locale: "en" }, 403);
  session = { user: { id: admin }, role: "admin" };
  await call("apple", { locale: "en" }, 403, "https://other.test");
  await call("apple", undefined, 405);
  await call("apple", { locale: "en", profile_id: uc }, 400);
  assert.equal((await call("status")).apple.active, false);
  const sub = await call("apple", { locale: "de" });
  assert.match(
    sub.webcal,
    /^webcal:\/\/1200hairstudio.ch\/api\/calendar\/admin-feed\/[\w-]{43}$/,
  );
  const token = sub.https.split("/").pop();
  assert.equal((await call("apple", { locale: "de" })).https, sub.https);
  assert(!JSON.stringify(await call("status")).includes(token));
  const stored = await one("select * from admin_calendar_subscriptions");
  assert(!JSON.stringify(stored).includes(token));
  const customer = subscriptionToken();
  await q("select cc_subscription($1,'production',$2,$3,'cipher','v1',false)", [
    ua,
    uuid(42),
    customer.hash,
  ]);
  assert.equal((await adminFeed(customer.token)).status, 404);
  assert.equal(
    (
      await one("select cc_feed_owner($1,'production') owner", [
        stored.token_hash,
      ])
    ).owner,
    null,
  );
  assert.equal((await adminFeed("invalid")).status, 404);
  const confirmed = { id: sub.apple.id, confirm: true };
  await call("rotate", { locale: "en", id: sub.apple.id }, 400);
  assert((await call("confirm-apple", confirmed)).apple.confirmed);
  const read = async () => {
    const r = await adminFeed(token);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("cache-control"), /private, no-store/);
    assert.match(r.headers.get("content-type"), /text\/calendar/);
    return r.text();
  };
  assert.doesNotMatch(await read(), /VEVENT/);
  for (const [i, owner] of [ca, cb, null].entries())
    await q(
      "insert into appointments(id,customer_id,service_id,start_at,end_at,status,booking_reference) values($1,$2,$3,'2030-01-05 11:00Z','2030-01-05 12:00Z','confirmed',$4)",
      [uuid(30 + i), owner, service, "REF" + i],
    );
  const first = await read();
  assert.equal(first.match(/BEGIN:VEVENT/g).length, 3);
  assert.match(first, /Haarschnitt — REF2/);
  assert(!first.includes(ca));
  await q(
    "update appointments set start_at=start_at+interval '1 day',end_at=end_at+interval '1 day',updated_at=now() where id=$1",
    [appt],
  );
  const moved = await read();
  for (const text of [first, moved])
    assert(text.includes("UID:" + appt + "@admin-calendar."));
  assert.match(moved, /DTSTART:20300106T110000Z/);
  await q("update appointments set status='cancelled' where id=$1", [appt]);
  assert(!(await read()).includes(appt));
  await q("update appointments set status='completed' where id=$1", [uuid(31)]);
  await q("update appointments set status='no_show' where id=$1", [uuid(32)]);
  assert.equal((await read()).match(/BEGIN:VEVENT/g).length, 2);
  await db.exec(
    "insert into appointments(id,start_at,end_at,status) select gen_random_uuid(),now(),now()+interval '1 hour','confirmed' from generate_series(1,1001)",
  );
  assert.equal((await read()).match(/BEGIN:VEVENT/g).length, 1003);
  await q(
    "update auth.users set banned_until=now()+interval '1 hour' where id=$1",
    [admin],
  );
  assert.equal((await adminFeed(token)).status, 404);
  await q("update auth.users set banned_until=null where id=$1", [admin]);
  Object.assign(process.env, {
    VERCEL_ENV: "development",
    NODE_ENV: "development",
    NEXT_PUBLIC_VERCEL_ENV: "development",
    NEXT_PUBLIC_SITE_URL: "http://localhost:3000",
    ADMIN_CALENDAR_TEST_NAMESPACE: "synthetic",
    ADMIN_CALENDAR_TEST_APPOINTMENT_IDS: uuid(31),
  });
  assert.equal((await adminFeed(token)).status, 404);
  const testSub = await call("apple", { locale: "de" });
  const testToken = testSub.https.split("/").pop();
  const testEvents = await (await adminFeed(testToken)).text();
  assert.equal(testEvents.match(/BEGIN:VEVENT/g).length, 1);
  assert(testEvents.includes(uuid(31)));
  process.env.VERCEL_ENV = "production";
  assert.equal((await adminFeed(testToken)).status, 404);
  session.user.id = uc;
  await call("revoke", confirmed, 409);
  session.user.id = admin;
  const next = await call("rotate", { ...confirmed, locale: "en" });
  assert(!next.apple.confirmed);
  assert.notEqual(next.https, sub.https);
  assert.equal((await adminFeed(token)).status, 404);
  await call("revoke", confirmed, 409);
  const rotated = next.https.split("/").pop();
  assert.equal((await adminFeed(rotated)).status, 200);
  await call("revoke", { id: next.apple.id, confirm: true });
  assert.equal((await adminFeed(rotated)).status, 404);
  const renewed = await call("apple", { locale: "en" });
  await q("update profiles set role='customer' where id=$1", [admin]);
  await call("status", undefined, 403);
  await q("update profiles set role='admin' where id=$1", [admin]);
  assert.equal((await adminFeed(renewed.https.split("/").pop())).status, 404);
  assert.equal(
    (await one("select cc_feed_owner($1,'production') owner", [customer.hash]))
      .owner.customer_id,
    ca,
  );
  await db.close();
  console.log(
    "PASS admin Apple subscription, authorization, isolation, lifecycle, rotation, revocation, role changes and >1000 appointments",
  );
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
