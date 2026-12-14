// Mocked OAuth, provider, API and worker flows. No hosted database or Google requests.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  ts = require("typescript");
function loader(mocks = {}) {
  mocks={"@/lib/background/incremental-calendar":{syncCalendarIncrementally:async()=>({code:"upToDate",queued:0,pending:0})},"@/lib/auth/signup-state":{signupState:async()=>({required:false})},...mocks};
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
const id = (n) => `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`,
  customer = id(1),
  other = id(2),
  profile = id(3),
  integration = id(4),
  appointment = id(5),
  jobId = id(6),
  service = id(7),
  calendar = "synthetic@group.calendar.google.com",
  config = {
    environment: "production",
    origin: "https://1200hairstudio.ch",
    redirect:
      "https://1200hairstudio.ch/api/customer/integrations/google-calendar/callback",
    keyVersion: "v1",
    clientId: "synthetic-client",
    clientSecret: "synthetic-secret",
    testCustomers: [],
    testIds: [],
  };
const saved = { ...process.env };
process.env.CUSTOMER_CALENDAR_TOKEN_ENCRYPTION_KEY = Buffer.alloc(
  32,
  55,
).toString("base64");
const events = loader()("src/lib/customer-calendar/events.ts"),
  crypto = loader()("src/lib/customer-calendar/crypto.ts");
const source = {
    id: appointment,
    customer_id: customer,
    service_id: service,
    start_at: "2099-07-01T09:00:00Z",
    end_at: "2099-07-01T10:00:00Z",
    status: "confirmed",
    created_at: "2026-01-01",
    updated_at: "2026-01-01",
  },
  connection = {
    id: integration,
    customer_id: customer,
    bound_profile_id: profile,
    environment: "production",
    epoch: 2,
    status: "connected",
    sync_enabled: true,
    google_calendar_id: calendar,
    provision_state: "ready",
    google_account_identifier: null,
    oauth_client_hash: null,
  },
  job = {
    id: jobId,
    integration_id: integration,
    appointment_id: appointment,
    revision: 1,
    attempts: 1,
    max_attempts: 8,
    locked_by: id(8),
  },
  settings = {
    enabled: true,
    google_enabled: true,
    apple_enabled: true,
    reminder_minutes: 1440,
    epoch: 1,
  };
const query = (data, error = null) => {
  const result = { data, error };
  for (const k of ["eq", "select", "limit", "in", "update"])
    result[k] = () => result;
  result.maybeSingle = async () => ({ data, error });
  result.then = (resolve, reject) =>
    Promise.resolve({ data, error }).then(resolve, reject);
  return result;
};
(async () => {
  try {
    // Worker uses the latest source and deterministic mappings before external insertion.
    let row = { ...source },
      mapping = null,
      external = null,
      valid = true,
      insertCount = 0,
      patchCount = 0,
      deleteCount = 0,
      conflict = false,
      denyKind = "",
      saves = 0;
    const db = {
      from: (table) => {
        if (table === "customer_calendar_event_mappings") {
          return {
            select: () => query(mapping),
            upsert: async (value) => {
              mapping = { ...value };
              saves++;
              return { error: null };
            },
          };
        }
        return query(
          table === "appointments"
            ? row
            : table === "services"
              ? { name: "Cut", name_de: "Schnitt" }
              : { preferred_locale: "en" },
        );
      },
    };
    const provider = {
      get: async () => external,
      insert: async (cal, eventId, body) => {
        assert.equal(cal, calendar);
        assert.equal(mapping.google_event_id, eventId);
        insertCount++;
        external = { ...body, id: eventId, etag: "v1" };
        if (conflict) throw { response: { status: 409 } };
        return external;
      },
      patch: async (cal, eventId, body, etag) => {
        assert.equal(etag, external.etag);
        patchCount++;
        external = { ...body, id: eventId, etag: "v2" };
        return external;
      },
      remove: async () => {
        deleteCount++;
        external = null;
      },
    };
    const worker = loader({
      "@/lib/supabase/admin": { createAdminClient: () => db },
      "./store": {
        ccRpc: async (_db, name, args) =>
          name === "cc_job_valid" ? valid && args.p_kind !== denyKind : null,
      },
      "@/lib/admin/runtime-settings": {
        getBusinessSettings: async () => ({ businessName: "1200 HAIRSTUDIO" }),
      },
      "@/lib/business/identity": { businessAddress: () => ["Salmsach"] },
    })("src/lib/customer-calendar/worker.ts");
    const run = () =>
      worker.reconcileCustomerJob(
        db,
        config,
        settings,
        connection,
        job,
        provider,
      );
    await run();
    assert.equal(insertCount, 1);
    assert.equal(mapping.sync_status, "synced");
    assert(
      events.ownsCustomerEvent(external, integration, customer, appointment),
    );
    await run();
    assert.equal(insertCount, 1);
    assert.equal(patchCount, 0);
    row = {
      ...row,
      start_at: "2099-07-02T10:00:00Z",
      end_at: "2099-07-02T11:00:00Z",
    };
    await run();
    assert.equal(patchCount, 1);
    assert.equal(external.start.dateTime, "2099-07-02T10:00:00.000Z");
    await worker.reconcileCustomerJob(db,config,settings,connection,{...job,verify_external:false},{...provider,get:async()=>{throw Error("unchanged customer event must not read Google");}});
    external.summary = "Externally edited";
    await run();
    assert.equal(patchCount, 2);
    for (const status of ["completed", "no_show"]) {
      row = { ...row, status };
      await run();
      assert.deepEqual(external.reminders.overrides, []);
    }
    row = { ...row, status: "confirmed" };
    await run();
    assert.equal(external.reminders.overrides[0].minutes, 1440);
    const oldEvent = mapping.google_event_id;
    external = { id: oldEvent, status: "cancelled" };
    await run();
    assert.notEqual(mapping.google_event_id, oldEvent);
    assert.equal(mapping.event_generation, 2);
    assert.equal(insertCount, 2);
    external = null;
    mapping = null;
    conflict = true;
    await run();
    assert.equal(mapping.sync_status, "synced");
    conflict = false;
    external.extendedProperties.private.customer = other;
    await assert.rejects(run(), /ownership_conflict/);
    assert.equal(deleteCount, 0);
    external.extendedProperties.private.customer = customer;
    row = { ...row, customer_id: other };
    await run();
    assert.equal(deleteCount, 1);
    assert.equal(mapping.sync_status, "deleted");
    row = null;
    await run();
    assert.equal(deleteCount, 1);
    row = { ...source };
    mapping = null;
    external = null;
    denyKind = "upsert";
    const before = saves;
    await assert.rejects(run(), /stopped/);
    assert.equal(saves, before);
    denyKind = "";
    valid = false;
    await assert.rejects(run(), /stopped/);
    valid = true;
    await assert.rejects(
      worker.reconcileCustomerJob(
        db,
        { ...config, environment: "development:test" },
        settings,
        connection,
        job,
        provider,
      ),
      /configuration/,
    );
    const failures = loader()("src/lib/customer-calendar/provider.ts");
    assert.equal(
      failures.failure({
        response: { status: 429, headers: { "retry-after": "60" } },
      }).retry,
      true,
    );
    assert.equal(failures.failure({ response: { status: 503 } }).retry, true);
    assert.equal(
      failures.failure({
        response: { status: 400, data: { error: "invalid_grant" } },
      }).code,
      "authorization",
    );
    // No refresh or Calendar API calls while idle/disabled. Invalid credentials pause safely, never expose SDK payloads.
    let enabled = true,
      queued = [],
      providerCalls = 0,
      finished = [],
      problems = [];
    const processDb = { from: () => query(connection) };
    class SyntheticProvider {
      constructor() {
        providerCalls++;
        throw new Error("synthetic SDK credential error");
      }
    }
    const processor = loader({
      "@/lib/admin/runtime-settings": {
        getBusinessSettings: async () => ({ businessName: "1200 HAIRSTUDIO" }),
      },
      "./config": {
        customerCalendarConfiguration: () => (enabled ? config : null),
      },
      "./provider": {
        ...failures,
        CustomerCalendarProvider: SyntheticProvider,
      },
      "@/lib/supabase/admin": { createAdminClient: () => processDb },
      "./store": {
        calendarSettings: async () => settings,
        customerCredential: async () =>
          crypto.encryptCustomerSecret(
            "synthetic-refresh",
            crypto.secretContext("google", "production", customer, integration),
          ),
        ccRpc: async (_db, name, args) => {
          if (name === "cc_claim") { const claimed=queued;queued=[];return claimed; }
          if (name === "cc_wake") return true;
          if (name === "cc_problem") problems.push(args);
          if (name === "cc_finish") {
            finished.push(args);
            return "failed";
          }
          return null;
        },
      },
    })("src/lib/customer-calendar/worker.ts");
    assert.equal((await processor.processCustomerCalendarJobs()).processed, 0);
    assert.equal(providerCalls, 0);
    enabled = false;
    assert.equal(
      (await processor.processCustomerCalendarJobs()).disabled,
      true,
    );
    enabled = true;
    queued = Array.from({length:4},(_,index)=>({...job,id:id(100+index)}));
    await processor.processCustomerCalendarJobs();
    assert.equal(finished.length,4,"each claimed job records its own result");
    assert.equal(providerCalls, 1);
    assert.equal(problems[0].p_code, "configuration");
    assert.equal(finished[0].p_error, "configuration");
    assert(!JSON.stringify(finished).includes("SDK"));
    // PKCE, cookie/path/session/state/nonce, language and encrypted credential binding.
    let stored = null,
      cookie = "",
      consumed = false,
      connectionNow = { ...connection, status: "connecting" },
      newCalendars = 0,
      provisionClaim = true,
      nonceValid = true,
      googleSub = "synthetic-google-sub",
      refresh = "synthetic-refresh",
      exchanges = 0;
    const client = {
      generateCodeVerifierAsync: async () => ({
        codeVerifier: "synthetic-verifier",
        codeChallenge: "synthetic-challenge",
      }),
      generateAuthUrl: (options) => {
        assert.equal(options.access_type, "offline");
        assert.equal(options.prompt, "consent select_account");
        assert.equal(options.code_challenge_method, "S256");
        assert.deepEqual(options.scope, [
          "openid",
          "https://www.googleapis.com/auth/calendar.app.created",
        ]);
        cookie = options.state;
        return (
          "https://accounts.google.com/o/oauth2/v2/auth?state=" + options.state
        );
      },
      getToken: async (options) => {
        assert.equal(options.codeVerifier, "synthetic-verifier");
        exchanges++;
        return {
          tokens: {
            id_token: "synthetic-id-token",
            scope:
              "openid https://www.googleapis.com/auth/calendar.app.created",
            refresh_token: refresh,
          },
        };
      },
      verifyIdToken: async () => ({
        getPayload: () => ({
          sub: googleSub,
          nonce: nonceValid ? stored.nonce_hash : "wrong",
        }),
      }),
    };
    class OAuthProvider {
      async createCalendar() {
        newCalendars++;
        return calendar;
      }
      async validateCalendar(value) {
        assert.equal(value, calendar);
      }
    }
    const ownerContext = {
      user: { id: profile },
      customer: { id: customer },
      db: {},
      config,
    };
    const oauth = loader({
      "./auth": {
        customerCalendarOwner: async () => ownerContext,
        customerSessionHash: async () => "synthetic-session-hash",
      },
      "next/headers": {
        cookies: async () => ({ get: () => ({ value: cookie }) }),
      },
      "./provider": {
        ...failures,
        customerOAuthClient: () => client,
        CustomerCalendarProvider: OAuthProvider,
      },
      "./store": {
        customerIntegration: async () => connectionNow,
        customerCredential: async () =>
          crypto.encryptCustomerSecret(
            "prior-refresh",
            crypto.secretContext("google", "production", customer, integration),
          ),
        ccRpc: async (_db, name, args) => {
          if (name === "cc_begin_oauth") {
            stored = {
              integration_id: integration,
              customer_id: customer,
              epoch: 2,
              encrypted_verifier: args.p_verifier,
              nonce_hash: args.p_nonce,
              return_path: args.p_return,
            };
            assert.equal(args.p_session, "synthetic-session-hash");
            assert(!args.p_verifier.includes("synthetic-verifier"));
            consumed = false;
          }
          if (name === "cc_consume_oauth") {
            assert.equal(args.p_session, "synthetic-session-hash");
            if (consumed) return null;
            consumed = true;
            return stored;
          }
          if (name === "cc_provision_claim") return provisionClaim;
          if (name === "cc_set_calendar") return true;
          if (name === "cc_save_credentials") {
            assert(!args.p_token.includes("synthetic-refresh"));
            assert.equal(
              crypto.decryptCustomerSecret(
                args.p_token,
                crypto.secretContext(
                  "google",
                  "production",
                  customer,
                  integration,
                ),
              ),
              refresh || "prior-refresh",
            );
          }
          return null;
        },
      },
    })("src/lib/customer-calendar/oauth.ts");
    const connect = (locale) =>
        oauth.customerCalendarConnect(
          new Request(
            config.origin +
              "/api/customer/integrations/google-calendar/connect?locale=" +
              locale,
            { headers: { referer: config.origin + "/" + locale + "/account" } },
          ),
        ),
      callback = (state) =>
        oauth.customerCalendarCallback(
          new Request(
            config.redirect + "?state=" + state + "&code=synthetic-code",
          ),
        );
    for (const locale of ["en", "de"]) {
      let response = await connect(locale);
      assert.equal(response.status, 307);
      const cookies = response.headers.get("set-cookie");
      assert.match(cookies, /HttpOnly/i);
      assert.match(cookies, /Secure/i);
      assert.match(cookies, /SameSite=lax/i);
      assert.match(
        cookies,
        /Path=\/api\/customer\/integrations\/google-calendar\/callback/,
      );
      assert.match(cookies, /Max-Age=600/);
      response = await callback(cookie);
      assert.equal(
        response.headers.get("location"),
        config.origin + "/" + locale + "/account?calendar=connected",
      );
      assert.equal(newCalendars, 0);
      assert.match(
        (await callback(cookie)).headers.get("location"),
        /invalid_state/,
      );
    }
    await connect("en");
    const beforeExchange = exchanges;
    assert.match(
      (await callback("x".repeat(43))).headers.get("location"),
      /invalid_state/,
    );
    assert.equal(exchanges, beforeExchange);
    nonceValid = false;
    assert.match(
      (await callback(cookie)).headers.get("location"),
      /authorization/,
    );
    nonceValid = true;
    connectionNow = {
      ...connectionNow,
      google_account_identifier: "other-account",
      oauth_client_hash: require("node:crypto")
        .createHash("sha256")
        .update(config.clientId)
        .digest("hex"),
    };
    await connect("en");
    assert.match(
      (await callback(cookie)).headers.get("location"),
      /wrong_account/,
    );
    connectionNow = { ...connectionNow, google_account_identifier: googleSub };
    refresh = undefined;
    await connect("en");
    assert.match((await callback(cookie)).headers.get("location"), /connected/);
    connectionNow = {
      ...connectionNow,
      google_account_identifier: null,
      oauth_client_hash: null,
    };
    await connect("en");
    assert.match(
      (await callback(cookie)).headers.get("location"),
      /missing_refresh_token/,
    );
    refresh = "synthetic-refresh";
    connectionNow = {
      ...connectionNow,
      google_calendar_id: null,
      provision_state: "none",
    };
    await connect("en");
    assert.match((await callback(cookie)).headers.get("location"), /connected/);
    assert.equal(newCalendars, 1);
    provisionClaim = false;
    await connect("en");
    assert.match(
      (await callback(cookie)).headers.get("location"),
      /provisioning_unknown/,
    );
    assert.equal(newCalendars, 1);
    assert.equal(
      (
        await oauth.customerCalendarConnect(
          new Request(
            config.origin +
              "/api/customer/integrations/google-calendar/connect",
            { headers: { referer: "https://evil.test" } },
          ),
        )
      ).status,
      403,
    );
    // API rejects unauthenticated/noncustomer/extra client IDs; URL retrieval never returns credential material.
    let authError = null,
      apiCalls = 0;
    const apiDb = { from: () => query({ id: id(90) }) };
    const api = loader({
      "./auth": {
        customerCalendarOwner: async () => {
          if (authError) throw new Error(authError);
          return { ...ownerContext, db: apiDb };
        },
      },
      "@/lib/auth/customer": {
        getCurrentUserRole: async () => ({
          user: { id: profile },
          role: "customer",
        }),
      },
      "./store": {
        calendarSettings: async () => settings,
        customerIntegration: async () => connection,
        ccRpc: async (_db, name, args) => {
          apiCalls++;
          if (name === "cc_subscription")
            return { id: args.p_id, encrypted_token: args.p_cipher };
          return null;
        },
      },
    })("src/lib/customer-calendar/api.ts");
    const request = (body) =>
      new Request(config.origin + "/api/customer/integrations/calendar/apple", {
        method: "POST",
        headers: {
          origin: config.origin,
          "content-type": "application/json",
          "x-customer-calendar": "1",
        },
        body: JSON.stringify(body),
      });
    authError = "unauthenticated";
    assert.equal(
      (await api.customerCalendarApi(request({}), "apple")).status,
      401,
    );
    authError = "forbidden";
    assert.equal(
      (await api.customerCalendarApi(request({}), "apple")).status,
      403,
    );
    authError = null;
    assert.equal(
      (await api.customerCalendarApi(request({ customerId: other }), "apple"))
        .status,
      400,
    );
    assert.equal(apiCalls, 0);
    assert.equal(
      (await api.customerCalendarApi(request({}), "rotate")).status,
      400,
    );
    const callsBeforeSync = apiCalls;
    assert.equal((await (await api.customerCalendarApi(request({}), "sync")).json()).code,"upToDate");
    assert.equal(apiCalls,callsBeforeSync,"customer Sync Now never resets connection epoch or forces a scan");
    assert.equal((await api.customerCalendarApi(request({}), "verify")).status,400,"full verification requires confirmation");
    assert.equal((await (await api.customerCalendarApi(request({confirm:true}), "verify")).json()).code,"syncQueued");
    const result = await (
      await api.customerCalendarApi(request({}), "apple")
    ).json();
    assert.match(
      result.https,
      /^https:\/\/1200hairstudio.ch\/api\/calendar\/customer-feed\/[A-Za-z0-9_-]{43}$/,
    );
    assert.match(result.webcal, /^webcal:/);
    assert(!JSON.stringify(result).includes("encrypted"));
    assert.equal(
      (await api.customerCalendarAdminApi(request({}), "settings")).status,
      403,
    );
    // Account deletion always fences before Auth CASCADE, including while feature flag is off.
    let deletionState = "draining",
      deleteCountAuth = 0,
      prepareError = null;
    const order = [];
    const deletion = loader({
      "next/cache": { revalidatePath: () => {} },
      "@/lib/auth/customer": {
        requireCustomerUser: async () => ({ user: { id: profile } }),
      },
      "@/lib/appointments/managed-mutations": {},
      "@/lib/recurring-bookings/service": {},
      "@/lib/supabase/admin": {
        createAdminClient: () => ({
          rpc: async (name, args) => {
            assert.equal(name, "cc_prepare_account_delete");
            assert.equal(args.p_user, profile);
            order.push("fence");
            return { data: deletionState, error: prepareError };
          },
          auth: {
            admin: {
              deleteUser: async (user) => {
                assert.equal(user, profile);
                order.push("delete");
                deleteCountAuth++;
                return { error: null };
              },
            },
          },
        }),
      },
      "@/lib/logging": { safeLogDetails: () => ({}) },
    })("src/app/account/actions.ts");
    assert.match(
      (await deletion.deleteCustomerAccount()).error,
      /synchronization is stopping/,
    );
    assert.equal(deleteCountAuth, 0);
    deletionState = "ready";
    assert.equal((await deletion.deleteCustomerAccount()).error, null);
    assert.equal(deleteCountAuth, 1);
    assert.deepEqual(order, ["fence", "fence", "delete"]);
    prepareError = { message: "synthetic database unavailable" };
    const savedError = console.error;
    try {
      console.error = () => {};
      assert.match(
        (await deletion.deleteCustomerAccount()).error,
        /could not be deleted/,
      );
    } finally {
      console.error = savedError;
    }
    assert.equal(deleteCountAuth, 1);
    console.log(
      "PASS mocked customer Calendar flows: deterministic/idempotent worker reconciliation, reschedule/history/cancellation/deletion/ownership fences, external edits and deleted generations, ambiguous insert retry, provider failures and idle behavior; PKCE/cookie/session/nonce/state/replay/account/refresh-token and uncertain provisioning; protected API and private URL handling.",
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
