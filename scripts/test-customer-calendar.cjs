// Synthetic fixtures, mocked database/Google SDK only. No .env and no external requests.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  ts = require("typescript"),
  { createHmac } = require("node:crypto");
function loader(mocks = {}) {
  mocks={"@/lib/auth/signup-state":{signupState:async()=>({required:false})},...mocks};
  const cache = {};
  return function load(file) {
    file = path.resolve(file);
    if (cache[file]) return cache[file].exports;
    const mod = { exports: {} };
    cache[file] = mod;
    const source = ts.transpileModule(fs.readFileSync(file, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
        resolveJsonModule: true,
      },
    }).outputText;
    new Function("require", "module", "exports", source)(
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
const uid = (n) => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`,
  customer = uid(1),
  other = uid(2),
  integration = uid(3),
  appointment = uid(4),
  profile = uid(5),
  service = uid(6);
const env = {
  NODE_ENV: "production",
  CUSTOMER_CALENDAR_ENABLED: "true",
  CUSTOMER_CALENDAR_GOOGLE_CLIENT_ID: "synthetic-customer-client",
  CUSTOMER_CALENDAR_GOOGLE_CLIENT_SECRET: "synthetic-secret",
  CUSTOMER_CALENDAR_GOOGLE_REDIRECT_URI:
    "https://1200hairstudio.ch/api/customer/integrations/google-calendar/callback",
  CUSTOMER_CALENDAR_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 55).toString(
    "base64",
  ),
};
const saved = { ...process.env };
for (const key of Object.keys(process.env))
  if (
    /^(CUSTOMER_CALENDAR_|GOOGLE_CALENDAR_|GOOGLE_CLIENT_|VAPID_|VERCEL_)/.test(
      key,
    )
  )
    delete process.env[key];
const appointmentData = {
  id: appointment,
  customer_id: customer,
  service_id: service,
  start_at: "2099-03-29T00:30:00Z",
  end_at: "2099-03-29T01:30:00Z",
  status: "confirmed",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-02-01T00:00:00Z",
  booking_reference: "NOT-EXPORTED",
};
const display = {
    locale: "de",
    service: "Haarschnitt; ä 漢字 💈".repeat(12),
    location: "1200 HAIRSTUDIO, Salmsach",
    description: "Manage in your account",
    reminder: 1440,
  },
  int = {
    id: integration,
    customer_id: customer,
    bound_profile_id: profile,
    environment: "production",
    epoch: 2,
    status: "connected",
    sync_enabled: true,
    google_calendar_id: "synthetic@group.calendar.google.com",
    provision_state: "ready",
  };
function queryResult(data, error = null) {
  const chain = { data, error, count: 0 };
  for (const k of [
    "select",
    "eq",
    "in",
    "gte",
    "order",
    "limit",
    "upsert",
    "update",
  ])
    chain[k] = () => chain;
  chain.maybeSingle = async () => ({ data, error });
  chain.then = (resolve, reject) =>
    Promise.resolve({ data, error }).then(resolve, reject);
  return chain;
}
(async () => {
  try {
    const load = loader(),
      cfg = load("src/lib/customer-calendar/config.ts");
    assert.equal(cfg.customerCalendarConfiguration(), null);
    Object.assign(process.env, env);
    const config = cfg.customerCalendarConfiguration();
    assert.equal(config.environment, "production");
    assert.equal(cfg.customerCalendarReturn("//evil.test"), null);
    assert.equal(
      cfg.customerCalendarReturn("/en/account?next=https://evil.test"),
      null,
    );
    assert.equal(cfg.customerCalendarReturn("/de/account"), "/de/account");
    for (const url of [
      "http://localhost:3000",
      "https://www.1200hairstudio.ch",
      "https://evil.test",
    ]) {
      process.env.CUSTOMER_CALENDAR_GOOGLE_REDIRECT_URI =
        url + "/api/customer/integrations/google-calendar/callback";
      assert.throws(() => cfg.customerCalendarConfiguration());
    }
    Object.assign(process.env, env);
    process.env.GOOGLE_CLIENT_ID = env.CUSTOMER_CALENDAR_GOOGLE_CLIENT_ID;
    assert.throws(() => cfg.customerCalendarConfiguration());
    delete process.env.GOOGLE_CLIENT_ID;
    process.env.GOOGLE_CALENDAR_TOKEN_ENCRYPTION_KEY =
      env.CUSTOMER_CALENDAR_TOKEN_ENCRYPTION_KEY;
    assert.throws(() => cfg.customerCalendarConfiguration());
    delete process.env.GOOGLE_CALENDAR_TOKEN_ENCRYPTION_KEY;
    Object.assign(process.env, {
      NODE_ENV: "development",
      CUSTOMER_CALENDAR_GOOGLE_REDIRECT_URI:
        "http://localhost:3000/api/customer/integrations/google-calendar/callback",
    });
    assert.throws(() => cfg.customerCalendarConfiguration());
    Object.assign(process.env, {
      CUSTOMER_CALENDAR_ALLOW_NONPRODUCTION: "true",
      CUSTOMER_CALENDAR_TEST_NAMESPACE: "synthetic",
    });
    assert.equal(
      cfg.customerCalendarConfiguration().environment,
      "development:synthetic",
    );
    Object.assign(process.env, {
      VERCEL_ENV: "preview",
      VERCEL_URL: "synthetic.vercel.app",
      CUSTOMER_CALENDAR_GOOGLE_REDIRECT_URI:
        "https://synthetic.vercel.app/api/customer/integrations/google-calendar/callback",
    });
    assert.match(cfg.customerCalendarConfiguration().environment, /^preview:/);
    delete process.env.VERCEL_ENV;
    Object.assign(process.env, env);
    const crypt = load("src/lib/customer-calendar/crypto.ts"),
      aad = crypt.secretContext("google", "production", customer, integration),
      cipher = crypt.encryptCustomerSecret("synthetic-refresh", aad);
    assert.equal(crypt.decryptCustomerSecret(cipher, aad), "synthetic-refresh");
    assert.throws(() =>
      crypt.decryptCustomerSecret(
        cipher,
        crypt.secretContext("google", "production", other, integration),
      ),
    );
    assert.throws(() =>
      crypt.decryptCustomerSecret(cipher.slice(0, -4) + "abcd", aad),
    );
    process.env.CUSTOMER_CALENDAR_PREVIOUS_ENCRYPTION_KEYS = JSON.stringify({
      v1: env.CUSTOMER_CALENDAR_TOKEN_ENCRYPTION_KEY,
    });
    process.env.CUSTOMER_CALENDAR_KEY_VERSION = "v2";
    process.env.CUSTOMER_CALENDAR_TOKEN_ENCRYPTION_KEY = Buffer.alloc(
      32,
      56,
    ).toString("base64");
    assert.equal(crypt.decryptCustomerSecret(cipher, aad), "synthetic-refresh");
    assert.match(crypt.encryptCustomerSecret("new", aad), /^v2\./);
    Object.assign(process.env, env);
    delete process.env.CUSTOMER_CALENDAR_KEY_VERSION;
    const tokens = new Set();
    for (let n = 0; n < 100; n++) {
      const t = crypt.subscriptionToken();
      assert.equal(t.token.length, 43);
      assert.equal(t.hash, cfg.hash(t.token));
      assert(crypt.validSubscriptionToken(t.token));
      tokens.add(t.token);
    }
    assert.equal(tokens.size, 100);
    assert(!crypt.validSubscriptionToken("../invalid"));
    const events = load("src/lib/customer-calendar/events.ts"),
      ics = load("src/lib/customer-calendar/ical.ts"),
      event = events.customerEvent(appointmentData, display, int);
    assert.equal(event.reminders.useDefault, false);
    assert.deepEqual(event.reminders.overrides, [
      { method: "popup", minutes: 1440 },
    ]);
    assert(!JSON.stringify(event).includes("NOT-EXPORTED"));
    assert(events.ownsCustomerEvent(event, integration, customer, appointment));
    assert(!events.ownsCustomerEvent(event, integration, other, appointment));
    assert.throws(() =>
      events.customerEvent(
        { ...appointmentData, customer_id: other },
        display,
        int,
      ),
    );
    assert.throws(() =>
      events.customerEvent(
        { ...appointmentData, status: "cancelled" },
        display,
        int,
      ),
    );
    for (const status of ["completed", "no_show"])
      assert.deepEqual(
        events.customerEvent({ ...appointmentData, status }, display, int)
          .reminders.overrides,
        [],
      );
    assert.deepEqual(
      events.customerEvent(appointmentData, { ...display, reminder: 0 }, int)
        .reminders,
      { useDefault: false, overrides: [] },
    );
    assert.equal(
      events.customerEventId(integration, appointment, 1),
      events.customerEventId(integration, appointment, 1),
    );
    assert.notEqual(
      events.customerEventId(integration, appointment, 1),
      events.customerEventId(integration, appointment, 2),
    );
    assert.match(
      events.customerEventId(integration, appointment, 1),
      /^[a-v0-9]{65}$/,
    );
    const input = [
        {
          appointment: appointmentData,
          display: {
            ...display,
            description:
              "safe\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:INJECTED",
          },
        },
      ],
      ical = ics.customerCalendarFeed(
        input,
        customer,
        "2026-03-01T00:00:00Z",
        10,
        new Date("2026-01-01"),
      );
    assert.equal((ical.match(/^BEGIN:VEVENT\r$/gm) || []).length, 1);
    assert(ical.endsWith("\r\n"));
    assert(!/(?<!\r)\n/.test(ical));
    for (const line of ical.split("\r\n"))
      assert(Buffer.byteLength(line) <= 75);
    assert(ical.includes("TRIGGER:-PT1440M"));
    assert(
      !ics
        .customerCalendarFeed(
          [
            {
              appointment: appointmentData,
              display: { ...display, reminder: 0 },
            },
          ],
          customer,
          "2026-03-01",
          11,
        )
        .includes("VALARM"),
    );
    assert.throws(() =>
      ics.customerCalendarFeed(input, other, "2026-03-01", 1),
    );
    let ICAL;
    try {
      ICAL = require(process.env.ICAL_MODULE || "ical.js");
    } catch {}
    if (ICAL) {
      const component = new ICAL.Component(ICAL.parse(ical));
      const vevent = component.getFirstSubcomponent("vevent");
      assert.equal(component.getAllSubcomponents("vevent").length, 1);
      assert.equal(vevent.getFirstPropertyValue("sequence"), 10);
      assert.equal(
        vevent.getFirstPropertyValue("dtstart").toJSDate().toISOString(),
        appointmentData.start_at.replace("Z", ".000Z"),
      );
      assert.equal(vevent.getFirstPropertyValue("summary"), display.service);
      assert.equal(
        vevent.getFirstPropertyValue("description"),
        input[0].display.description.replace(/\r\n/g, "\n"),
      );
    }
    // Zurich DST changes preserve UTC instants and actual duration, in both languages.
    for (const locale of ["en", "de"])
      for (const [start, end] of [
        ["2026-03-29T01:30:00+01:00", "2026-03-29T03:30:00+02:00"],
        ["2026-10-25T02:30:00+02:00", "2026-10-25T02:30:00+01:00"],
      ]) {
        const a = { ...appointmentData, start_at: start, end_at: end },
          e = events.customerEvent(
            a,
            { ...display, locale },
            int,
            Date.parse("2026-01-01"),
          );
        assert.equal(
          Date.parse(e.end.dateTime) - Date.parse(e.start.dateTime),
          3600000,
        );
        assert.equal(e.start.timeZone, "Europe/Zurich");
        const result = ics.customerCalendarFeed(
          [{ appointment: a, display: { ...display, locale } }],
          customer,
          "2026-01-01",
          12,
          new Date("2026-01-01"),
        );
        assert(
          result.includes(
            "DTSTART:" +
              new Date(start)
                .toISOString()
                .replace(/[-:]/g, "")
                .replace(".000Z", "Z"),
          ),
        );
      }
    for (const reminder of [0, 60, 120, 720, 1440, 2880]) {
      const e = events.customerEvent(
        appointmentData,
        { ...display, reminder },
        int,
      );
      assert.equal(e.reminders.overrides.length, reminder ? 1 : 0);
      if (reminder) assert.equal(e.reminders.overrides[0].minutes, reminder);
    }
    const http = load("src/lib/customer-calendar/http.ts"),
      req = (body = {}, headers = {}) =>
        new Request(
          "https://1200hairstudio.ch/api/customer/integrations/calendar/apple",
          {
            method: "POST",
            headers: {
              origin: "https://1200hairstudio.ch",
              "content-type": "application/json",
              "x-customer-calendar": "1",
              ...headers,
            },
            body: JSON.stringify(body),
          },
        );
    assert.deepEqual(await http.customerInput(req({})), {});
    await assert.rejects(
      http.customerInput(req({}, { origin: "https://evil.test" })),
    );
    await assert.rejects(
      http.customerInput(req({}, { "x-customer-calendar": "0" })),
    );
    await assert.rejects(http.customerInput(req({ x: "a".repeat(2100) })));
    assert.equal(
      (await http.customerError(new Error("secret SDK payload")).json()).code,
      "unavailable",
    );
    assert(
      !JSON.stringify(
        await http.customerError(new Error("secret SDK payload")).json(),
      ).includes("secret"),
    );
    // Verified server-side ownership, not email/customer IDs supplied by clients.
    let role = "customer",
      user = { id: profile, email_confirmed_at: "2026-01-01" },
      owner = customer;
    const auth = loader({
      "@/lib/auth/customer": {
        getCurrentUserRole: async () => ({ role, user }),
      },
      "@/lib/supabase/admin": { createAdminClient: () => ({}) },
      "./store": {
        verifiedCustomer: async () => ({
          id: customer,
          profile_id: profile,
          is_registered: true,
        }),
        ccRpc: async () => owner,
      },
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: {
            getSession: async () => ({
              data: {
                session: {
                  user: { id: profile },
                  access_token:
                    "x." +
                    Buffer.from(
                      JSON.stringify({ sub: profile, session_id: uid(99) }),
                    ).toString("base64url") +
                    ".x",
                },
              },
            }),
          },
        }),
      },
    })("src/lib/customer-calendar/auth.ts");
    assert.equal((await auth.customerCalendarOwner()).customer.id, customer);
    assert.match(await auth.customerSessionHash(profile), /^[a-f0-9]{64}$/);
    owner = other;
    await assert.rejects(auth.customerCalendarOwner(), /forbidden/);
    owner = customer;
    role = "admin";
    await assert.rejects(auth.customerCalendarOwner(), /forbidden/);
    role = "customer";
    user = null;
    await assert.rejects(auth.customerCalendarOwner(), /unauthenticated/);
    user = { id: profile };
    await assert.rejects(auth.customerCalendarOwner(), /forbidden/);
    // Feed is private, token-gated, dynamic, scoped and revalidated after source reads.
    let ownerCalls = 0,
      revoked = false,
      changed = false;
    const feedOwner = {
      customer_id: customer,
      locale: "de",
      subscription_updated_at: "2026-01-01",
      settings_updated_at: "2026-02-01",
      revision: 10,
      reminder_minutes: 1440,
    };
    const feedDb = {
      from: (table) =>
        queryResult(
          table === "appointments"
            ? [appointmentData]
            : [{ id: service, name: "Cut", name_de: "Schnitt" }],
        ),
    };
    const feed = loader({
      "@/lib/supabase/admin": { createAdminClient: () => feedDb },
      "./store": {
        ccRpc: async () => {
          ownerCalls++;
          return revoked
            ? null
            : {
                ...feedOwner,
                revision: changed && ownerCalls % 2 === 0 ? 11 : 10,
              };
        },
      },
      "@/lib/admin/runtime-settings": {
        getBusinessSettings: async () => ({ businessName: "1200 HAIRSTUDIO" }),
      },
      "@/lib/business/identity": { businessAddress: () => ["Salmsach"] },
    })("src/lib/customer-calendar/feed.ts");
    const token = crypt.subscriptionToken().token;
    let response = await feed.customerFeed(token);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control"), /private, no-store/);
    assert.match(response.headers.get("x-robots-tag"), /noindex/);
    assert((await response.text()).includes("SUMMARY:Schnitt"));
    assert.equal(ownerCalls, 2);
    assert.equal((await feed.customerFeed("../bad")).status, 404);
    revoked = true;
    assert.equal((await feed.customerFeed(token)).status, 404);
    revoked = false;
    ownerCalls = 0;
    changed = true;
    assert.equal((await feed.customerFeed(token)).status, 503);
    // Independent signed scheduler: missing/bad/stale/shared keys never call worker.
    let workerCalls = 0;
    process.env.CUSTOMER_CALENDAR_JOB_SECRET =
      "synthetic-customer-job-secret-32-characters";
    const scheduler = loader({
      "@/lib/customer-calendar/worker": {
        processCustomerCalendarJobs: async () => {
          workerCalls++;
          return { processed: 0, replayed: workerCalls > 1 };
        },
      },
      "@/lib/logging": { safeLogDetails: () => ({}) },
    })("src/app/api/internal/jobs/customer-calendar-sync/route.ts");
    const wake = (stamp, signature) =>
        new Request(
          "https://1200hairstudio.ch/api/internal/jobs/customer-calendar-sync",
          {
            method: "POST",
            headers: {
              "x-customer-calendar-timestamp": String(stamp),
              "x-customer-calendar-signature": signature,
            },
          },
        ),
      stamp = Math.floor(Date.now() / 1000),
      signature = createHmac("sha256", process.env.CUSTOMER_CALENDAR_JOB_SECRET)
        .update(`POST\n/api/internal/jobs/customer-calendar-sync\n${stamp}`)
        .digest("hex");
    assert.equal(
      (await scheduler.POST(wake(stamp, "0".repeat(64)))).status,
      401,
    );
    assert.equal(
      (await scheduler.POST(wake(stamp - 100, signature))).status,
      401,
    );
    assert.equal(workerCalls, 0);
    assert.equal((await scheduler.POST(wake(stamp, signature))).status, 200);
    assert.equal(
      (await (await scheduler.POST(wake(stamp, signature))).json()).replayed,
      true,
    );
    process.env.GOOGLE_CALENDAR_JOB_SECRET =
      process.env.CUSTOMER_CALENDAR_JOB_SECRET;
    assert.equal((await scheduler.POST(wake(stamp, signature))).status, 401);
    console.log(
      "PASS customer Calendar: configuration/isolation, encryption/AAD/key rotation, opaque tokens, event identity/ownership/reminders, RFC5545 injection/UTF8/CRLF" +
        (ICAL
          ? " and independent parser"
          : " (optional independent parser not installed)") +
        ", private feeds, customer authorization, CSRF/body limits and scheduler HMAC. All synthetic/mocked.",
    );
  } finally {
    for (const k of Object.keys(process.env))
      if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
