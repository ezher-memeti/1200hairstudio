// Mocked OAuth, provider, API and worker flows. No hosted database or Google requests.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  ts = require("typescript");
function loader(mocks = {}) {
  mocks={"@/lib/auth/signup-state":{signupState:async()=>({required:false})},...mocks};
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
const uid = (n) => `33333333-3333-4333-8333-${String(n).padStart(12, "0")}`,
  pa = uid(1),
  pb = uid(2),
  ca = uid(11),
  cb = uid(12),
  cg = uid(13),
  aa = uid(21),
  ab = uid(22),
  ag = uid(23),
  service = uid(30),
  integration = uid(40),
  subscription = uid(50),
  token = "g".repeat(43),
  registeredToken = "r".repeat(43);
const saved = { ...process.env };
Object.assign(process.env, {
  NODE_ENV: "production",
  CUSTOMER_CALENDAR_ENABLED: "true",
  CUSTOMER_CALENDAR_GOOGLE_CLIENT_ID: "synthetic-customer",
  CUSTOMER_CALENDAR_GOOGLE_CLIENT_SECRET: "synthetic-secret",
  CUSTOMER_CALENDAR_GOOGLE_REDIRECT_URI:
    "https://1200hairstudio.ch/api/customer/integrations/google-calendar/callback",
  CUSTOMER_CALENDAR_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 55).toString(
    "base64",
  ),
});
for (const k of [
  "VERCEL_ENV",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CALENDAR_CLIENT_ID",
  "GOOGLE_CALENDAR_TOKEN_ENCRYPTION_KEY",
  "VAPID_PRIVATE_KEY",
])
  delete process.env[k];
let user = { id: pa, email_confirmed_at: "2026-01-01" },
  role = "customer";
const row = (id, customer_id) => ({
  id,
  customer_id,
  service_id: service,
  start_at: "2099-07-01T09:00:00Z",
  end_at: "2099-07-01T10:00:00Z",
  status: "confirmed",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-11-29T12:00:00Z",
  booking_reference: "1200-SYNTHETIC",
  booking_locale: "de",
  customer_email: "MUST-NOT-EXPORT",
  notes: "MUST-NOT-EXPORT",
  final_price: 999,
});
const tables = {
  appointments: [row(aa, ca), row(ab, cb), row(ag, cg)],
  customers: [
    { id: ca, profile_id: pa, is_registered: true, preferred_locale: "en" },
    { id: cb, profile_id: pb, is_registered: true, preferred_locale: "de" },
    { id: cg, profile_id: null, is_registered: false },
  ],
  services: [{ id: service, name: "Haircut", name_de: "Haarschnitt" }],
  customer_calendar_settings: [
    {
      environment: "production",
      enabled: true,
      google_enabled: true,
      apple_enabled: true,
      reminder_minutes: 1440,
      epoch: 1,
    },
  ],
  customer_calendar_integrations: [],
  customer_calendar_credentials: [],
  customer_calendar_subscriptions: [],
};
let updates = [];
const db = {
  rpc: async (name, args) => ({
    data:
      name === "cc_owner"
        ? tables.customers.find(
            (c) => c.profile_id === args.p_user && c.is_registered,
          )?.id
        : null,
    error: null,
  }),
  from: (table) => {
    let filters = [],
      patch = null,
      limit = Infinity;
    const chain = {
      select: () => chain,
      eq: (key, val) => {
        filters.push([key, val]);
        return chain;
      },
      order: () => chain,
      limit: (n) => {
        limit = n;
        return chain;
      },
      update: (values) => {
        patch = values;
        return chain;
      },
      maybeSingle: async () => ({ data: finish()[0] ?? null, error: null }),
      then: (resolve, reject) =>
        Promise.resolve({ data: finish(), error: null }).then(resolve, reject),
    };
    function finish() {
      const rows = (tables[table] ?? [])
        .filter((r) => filters.every(([key, val]) => r[key] === val))
        .slice(0, limit);
      if (patch) {
        rows.forEach((r) => Object.assign(r, patch));
        updates.push(table);
      }
      return rows;
    }
    return chain;
  },
};
const mocks = {
  "@/lib/auth/customer": { getCurrentUserRole: async () => ({ user, role }) },
  "@/lib/supabase/admin": { createAdminClient: () => db },
  "@/lib/appointments/management": {
    isValidManagementToken: (v) => /^[A-Za-z0-9_-]{40,64}$/.test(v),
    resolveManagedAppointment: async (v) =>
      v === token
        ? { appointment: tables.appointments[2] }
        : v === registeredToken
          ? { appointment: tables.appointments[0] }
          : null,
  },
  "@/lib/admin/runtime-settings": {
    getBusinessSettings: async () => ({ businessName: "1200 HAIRSTUDIO" }),
  },
  "@/lib/business/identity": {
    businessAddress: () => ["Schulstrasse 2", "8599 Salmsach", "Switzerland"],
  },
};
(async () => {
  try {
    const load = loader(mocks),
      handler = load("src/lib/customer-calendar/appointment-export.ts"),
      status = load("src/lib/customer-calendar/status.ts");
    const request = (body) =>
        new Request("https://1200hairstudio.ch/api/calendar/appointment", {
          method: "POST",
          headers: {
            origin: "https://1200hairstudio.ch",
            "content-type": "application/json",
            "x-customer-calendar": "1",
          },
          body: JSON.stringify({ action: "status", locale: "en", ...body }),
        }),
      call = (body) => handler.appointmentCalendarExport(request(body));
    const json = async (body) => {
      const r = await call(body);
      assert.equal(r.status, 200);
      return r.json();
    };
    let result = await json({ appointmentId: aa });
    assert.equal(result.automatic, null);
    assert.equal(result.eligible, true);
    assert.equal(result.reminderMinutes, 1440);
    const integrationRow = {
      id: integration,
      customer_id: ca,
      bound_profile_id: pa,
      environment: "production",
      status: "connected",
      sync_enabled: true,
      provision_state: "ready",
      google_calendar_id: "synthetic@group.calendar.google.com",
      last_error_code: null,
    };
    tables.customer_calendar_integrations.push(integrationRow);
    tables.customer_calendar_credentials.push({ integration_id: integration });
    assert.equal((await json({ appointmentId: aa })).automatic, "google");
    assert.equal(
      (await call({ appointmentId: aa, action: "export" })).status,
      409,
    );
    for (const change of [
      { status: "reconnect_required" },
      { sync_enabled: false },
      { last_error_code: "repeated_failure" },
      { provision_state: "uncertain" },
    ]) {
      const original = { ...integrationRow };
      Object.assign(integrationRow, change);
      assert.equal((await json({ appointmentId: aa })).automatic, null);
      Object.assign(integrationRow, original);
    }
    tables.customer_calendar_settings[0].google_enabled = false;
    assert.equal((await json({ appointmentId: aa })).automatic, null);
    tables.customer_calendar_integrations.length = 0;
    const sub = {
      id: subscription,
      customer_id: ca,
      bound_profile_id: pa,
      environment: "production",
      active: true,
      setup_confirmed_at: null,
    };
    tables.customer_calendar_subscriptions.push(sub);
    assert.equal((await json({ appointmentId: aa })).automatic, null);
    assert.equal(
      (await status.readCustomerCalendarStatus(db, ca, pa)).apple.confirmed,
      false,
    );
    const api = loader({
      ...mocks,
      "./auth": {
        customerCalendarOwner: async () => ({
          user,
          customer: tables.customers[0],
          db,
          config: { environment: "production" },
        }),
      },
      "./oauth": {},
      "./provider": {},
    })("src/lib/customer-calendar/api.ts");
    let response = await api.customerCalendarApi(
      request({ confirm: true }),
      "confirm-apple",
    );
    assert.equal(response.status, 400); // strict body: export-specific keys rejected
    const confirmation = new Request(
      "https://1200hairstudio.ch/api/customer/integrations/calendar/confirm-apple",
      {
        method: "POST",
        headers: {
          origin: "https://1200hairstudio.ch",
          "content-type": "application/json",
          "x-customer-calendar": "1",
        },
        body: JSON.stringify({ confirm: true }),
      },
    );
    assert.equal(
      (await api.customerCalendarApi(confirmation, "confirm-apple")).status,
      200,
    );
    assert(sub.setup_confirmed_at);
    assert.equal((await json({ appointmentId: aa })).automatic, "apple");
    sub.active = false;
    assert.equal((await json({ appointmentId: aa })).automatic, null);
    sub.active = true;
    tables.customer_calendar_settings[0].apple_enabled = false;
    assert.equal((await json({ appointmentId: aa })).automatic, null);
    tables.customer_calendar_settings[0].apple_enabled = true;
    tables.customer_calendar_settings[0].enabled = false;
    assert.equal((await json({ appointmentId: aa })).automatic, null);
    tables.customer_calendar_settings[0].enabled = true;
    process.env.CUSTOMER_CALENDAR_ENABLED = "false";
    assert.equal((await json({ appointmentId: aa })).automatic, null);
    process.env.CUSTOMER_CALENDAR_ENABLED = "true";
    sub.active = false;
    assert.equal((await call({ appointmentId: ab })).status, 403);
    assert.equal(
      (await call({ appointmentId: aa, customerId: cb })).status,
      400,
    );
    assert.equal(
      (await call({ appointmentId: aa, managementToken: token })).status,
      400,
    );
    user = null;
    role = null;
    assert.equal((await call({ appointmentId: aa })).status, 401);
    assert.equal(
      (await call({ managementToken: registeredToken })).status,
      401,
    );
    assert.equal((await call({ managementToken: "x".repeat(43) })).status, 403);
    assert.equal((await call({ managementToken: "../bad" })).status, 403);
    assert.equal((await json({ managementToken: token })).eligible, true);
    response = await call({ managementToken: token, action: "export" });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^text\/calendar/);
    assert.match(
      response.headers.get("content-disposition"),
      /attachment; filename="1200-hairstudio-appointment.ics"/,
    );
    assert.match(response.headers.get("cache-control"), /private, no-store/);
    let ical = await response.text();
    assert.equal((ical.match(/^BEGIN:VEVENT\r$/gm) || []).length, 1);
    assert(
      ical
        .replace(/\r\n /g, "")
        .includes(`UID:${ag}@customer-calendar.1200hairstudio.ch`),
    );
    assert(ical.includes("TRIGGER:-PT24H"));
    assert(ical.includes("SUMMARY:1200 HAIRSTUDIO — Haarschnitt"));
    assert(!ical.includes(token));
    assert(!ical.includes("MUST-NOT-EXPORT"));
    assert(!ical.includes("999"));
    assert(!ical.includes("manage/"));
    for (const line of ical.split("\r\n"))
      assert(Buffer.byteLength(line) <= 75);
    let ICAL;
    try {
      ICAL = require(process.env.ICAL_MODULE || "ical.js");
    } catch {}
    if (ICAL) {
      const component = new ICAL.Component(ICAL.parse(ical));
      assert.equal(component.getAllSubcomponents("vevent").length, 1);
      assert.equal(
        component
          .getFirstSubcomponent("vevent")
          .getFirstPropertyValue("status"),
        "CONFIRMED",
      );
    }
    tables.appointments[2].start_at = "2099-07-02T10:00:00Z";
    tables.appointments[2].end_at = "2099-07-02T11:00:00Z";
    ical = await (
      await call({ managementToken: token, action: "export" })
    ).text();
    assert(ical.includes("DTSTART:20990702T100000Z"));
    for (const state of ["cancelled", "completed", "no_show"]) {
      tables.appointments[2].status = state;
      assert.equal((await json({ managementToken: token })).eligible, false);
      assert.equal(
        (await call({ managementToken: token, action: "export" })).status,
        409,
      );
    }
    tables.appointments[2].status = "confirmed";
    tables.appointments[2].start_at = "2000-01-01T00:00:00Z";
    assert.equal(
      (await call({ managementToken: token, action: "export" })).status,
      409,
    );
    tables.appointments[2] = row(ag, cg);
    tables.customer_calendar_settings[0].reminder_minutes = 0;
    ical = await (
      await call({ managementToken: token, action: "export" })
    ).text();
    assert(!ical.includes("VALARM"));
    tables.customer_calendar_settings[0].reminder_minutes = 1440;
    user = { id: pa, email_confirmed_at: "2026-01-01" };
    role = "customer";
    ical = await (await call({ appointmentId: aa, action: "export" })).text();
    assert(ical.includes("SUMMARY:1200 HAIRSTUDIO — Haircut")); // saved customer preference takes precedence
    const before = updates.length;
    await call({ appointmentId: aa, action: "export" });
    assert.equal(updates.length, before);
    assert.deepEqual(updates, ["customer_calendar_subscriptions"]);
    const hostile = {
      ...tables.appointments[0],
      booking_reference: "safe\r\nEND:VEVENT\r\nBEGIN:VEVENT",
    };
    tables.appointments[0] = hostile;
    ical = await (await call({ appointmentId: aa, action: "export" })).text();
    assert.equal((ical.match(/^BEGIN:VEVENT\r$/gm) || []).length, 1);
    assert.equal(
      (
        await handler.appointmentCalendarExport(
          new Request("https://1200hairstudio.ch/api/calendar/appointment", {
            method: "POST",
            headers: {
              origin: "https://evil.test",
              "content-type": "application/json",
              "x-customer-calendar": "1",
            },
            body: "{}",
          }),
        )
      ).status,
      403,
    );
    console.log(
      "PASS customer Calendar UX: server-derived Google/Apple usable state, explicit owner setup confirmation, unused/revoked/off/reconnect/failure fallback, guest token + verified registered ownership, cross-customer/ID-only/CSRF rejection, latest one-event UTF8 ICS, reminders/disabled alarms, localized names, cancellation/history/expiry, privacy/no business writes. Synthetic only" +
        (ICAL ? " with independent RFC parser." : "."),
    );
  } finally {
    for (const key of Object.keys(process.env))
      if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
