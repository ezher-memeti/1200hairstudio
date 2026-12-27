const fs = require("node:fs"),
  path = require("node:path"),
  ts = require("typescript"),
  assert = require("node:assert/strict");
function load(file, mocks) {
  const m = { exports: {} };
  new Function(
    "require",
    "module",
    "exports",
    ts.transpileModule(fs.readFileSync(file, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
  )(
    (n) =>
      n === "server-only"
        ? {}
        : Object.hasOwn(mocks, n)
          ? mocks[n]
          : n.startsWith("@/")
            ? load("src/" + n.slice(2) + ".ts", mocks)
            : n.startsWith(".")
              ? load(path.join(path.dirname(file), n + ".ts"), mocks)
              : require(n),
    m,
    m.exports,
  );
  return m.exports;
}
let user = null,
  role = null,
  budget = 0,
  allowed = true,
  environment = "production";
const calls = [],
  id = "11111111-1111-4111-8111-111111111111";
const db = {
  rpc: async (name, args) => {
    calls.push({ name, args });
    if (name === "consume_auth_form_bucket") return { data: budget };
    if (name === "sms_monitor_retry") return { data: allowed };
    if (name === "sms_monitor_detail")
      return { data: { id, message_redacted: "Message [link hidden]" } };
    return { data: { items: [], count: 0, summary: {} } };
  },
};
const { smsMonitor } = load("src/lib/sms/monitor.ts", {
  "@/lib/auth/customer": { getCurrentUserRole: async () => ({ user, role }) },
  "@/lib/supabase/admin": { createAdminClient: () => db },
  "./config": { smsConfiguration: () => ({ environment, localLive: false }) },
});
const get = (query) =>
  new Request("https://example.invalid/api/admin/sms/monitor" + query);
const post = (body, origin = "https://example.invalid") =>
  new Request("https://example.invalid/api/admin/sms/monitor", {
    method: "POST",
    headers: {
      origin,
      "content-type": "application/json",
      "x-sms-request": "1",
    },
    body: JSON.stringify(body),
  });
(async () => {
  assert.equal((await smsMonitor(get(""))).status, 401);
  user = { id };
  role = "customer";
  assert.equal((await smsMonitor(get(""))).status, 403);
  role = "admin";
  for (const query of [
    "?pageSize=1000",
    "?page=-1",
    "?language=xx",
    "?customer=bad",
    "?from=invalid",
    "?unexpected=1",
  ])
    assert.equal((await smsMonitor(get(query))).status, 400);
  assert.equal(
    (
      await smsMonitor(
        get(
          "?search=Guest+Name&status=PROBLEMS&language=de&page=2&pageSize=10&customer=" +
            id,
        ),
      )
    ).status,
    200,
  );
  assert.equal(calls.at(-1).args.p_filters.search, "Guest Name");
  assert.equal(calls.at(-1).args.p_page, 2);
  assert.equal(calls.at(-1).args.p_environment, "production");
  assert.equal((await smsMonitor(get("?id=" + id))).status, 200);
  assert.equal(calls.at(-1).name, "sms_monitor_detail");
  assert.equal((await smsMonitor(post({ id, confirmed: false }))).status, 400);
  assert.equal(
    (await smsMonitor(post({ id, confirmed: true }, "https://evil.invalid")))
      .status,
    400,
  );
  assert.equal((await smsMonitor(post({ id, confirmed: true }))).status, 200);
  assert.equal(calls.at(-1).args.p_actor, id);
  allowed = false;
  assert.equal((await smsMonitor(post({ id, confirmed: true }))).status, 409);
  budget = 1;
  assert.equal((await smsMonitor(post({ id, confirmed: true }))).status, 429);
  environment = "development";
  assert.equal((await smsMonitor(post({ id, confirmed: true }))).status, 409);
  console.log(
    "PASS SMS monitor API authorization, filter validation, customer scope, environment separation, CSRF, rate limits and confirmed retry. No provider access.",
  );
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
