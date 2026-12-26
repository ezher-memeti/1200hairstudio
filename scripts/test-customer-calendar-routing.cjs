// Exercise actual Next production middleware/routes against synthetic configuration. No .env or hosted services.
const assert = require("node:assert/strict"),
  path = require("node:path"),
  fs = require("node:fs"),
  http = require("node:http"),
  { spawn } = require("node:child_process");
(async () => {
  const buildDir = process.env.CALENDAR_BUILD_DIR;
  assert(
    buildDir && fs.existsSync(path.join(buildDir, ".next/BUILD_ID")),
    "Provide isolated CALENDAR_BUILD_DIR without real .env files",
  );
  for (const name of fs.readdirSync(buildDir))
    assert(
      !/^\.env(?:\.|$)/.test(name),
      "Use isolated build without environment files",
    );
  const fake = http.createServer((_req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.end("[]");
  });
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  const supabase = "http://127.0.0.1:" + fake.address().port;
  let server;
  try {
    for (const mode of ["live", "coming_soon", "under_construction"]) {
      const portServer = http.createServer();
      await new Promise((r) => portServer.listen(0, "0.0.0.0", r));
      const port = portServer.address().port;
      await new Promise((r) => portServer.close(r));
      const origin = "http://localhost:" + port;
      server = spawn(
        process.execPath,
        [
          path.resolve("node_modules/next/dist/bin/next"),
          "start",
          "-H",
          "0.0.0.0",
          "-p",
          String(port),
        ],
        {
          cwd: buildDir,
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            NODE_ENV: "production",
            NEXT_TELEMETRY_DISABLED: "1",
            NEXT_PUBLIC_SUPABASE_URL: supabase,
            NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "synthetic-publishable",
            NEXT_PUBLIC_SUPABASE_ANON_KEY: "synthetic-anon",
            SUPABASE_SERVICE_ROLE_KEY: "synthetic-service",
            NEXT_PUBLIC_SITE_URL: "https://1200hairstudio.ch",
            CUSTOMER_CALENDAR_ENABLED: "false",
            APP_SITE_MODE: mode,
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let output = "";
      server.stdout.on("data", (x) => (output += x));
      server.stderr.on("data", (x) => (output += x));
      const deadline = Date.now() + 30000;
      while (!output.includes("Ready in")) {
        assert(server.exitCode === null, "Next process exited");
        assert(Date.now() < deadline, "Next startup timeout");
        await new Promise((r) => setTimeout(r, 100));
      }
      for (const locale of ["en", "de"]) {
        const response = await fetch(
          origin + "/" + locale + "/account?section=calendar",
          { redirect: "manual" },
        );
        if ([302, 303, 307, 308].includes(response.status)) {
          assert.match(
            response.headers.get("location"),
            new RegExp("/" + locale + "/login"),
          );
        } else {
          const html = await response.text();
          if (response.status !== 200)
            fs.writeFileSync("/tmp/cc-routing-server.log", output);
          assert.equal(
            response.status,
            200,
            `${mode}/${locale} account status`,
          );
          assert(
            html.includes("NEXT_REDIRECT") &&
              html.includes("/" + locale + "/login"),
            `${mode}/${locale} streamed account redirect`,
          );
        }
      }
      const feed = await fetch(
        origin + "/api/calendar/customer-feed/" + "a".repeat(43),
        { redirect: "manual" },
      );
      assert.equal(feed.status, 404);
      assert.match(feed.headers.get("cache-control"), /private, no-store/);
      assert(!feed.headers.has("set-cookie"));
      assert.equal(await feed.text(), "");
      const studio = await fetch(origin + "/api/calendar/admin-feed/invalid", {redirect:"manual"});
      assert.equal(studio.status,404);
      assert.match(studio.headers.get("cache-control"),/private, no-store/);
      assert(!studio.headers.has("set-cookie"));
      for(const action of ["status","apple","confirm-apple","revoke","rotate"]){
        const res=await fetch(origin+"/api/admin/integrations/apple-calendar/"+action,{method:action==="status"?"GET":"POST",redirect:"manual"});
        assert.equal(res.status,401);
      }
      const manual = await fetch(origin + "/api/calendar/appointment", {
        method: "POST",
        headers: {
          origin,
          "content-type": "application/json",
          "x-customer-calendar": "1",
        },
        body: JSON.stringify({
          action: "status",
          locale: "en",
          appointmentId: "33333333-3333-4333-8333-333333333321",
        }),
      });
      assert.equal(manual.status, 401);
      assert.equal((await manual.json()).code, "unauthenticated");
      const acknowledge = await fetch(
        origin + "/api/customer/integrations/calendar/confirm-apple",
        {
          method: "POST",
          headers: {
            origin,
            "content-type": "application/json",
            "x-customer-calendar": "1",
          },
          body: JSON.stringify({ confirm: true }),
        },
      );
      assert.equal(acknowledge.status, 401);
      const owner = await fetch(
        origin + "/api/customer/integrations/calendar/status",
      );
      assert.equal(owner.status, 401);
      assert.equal((await owner.json()).code, "unauthenticated");
      const action = await fetch(
        origin + "/api/customer/integrations/calendar/apple",
        {
          method: "POST",
          headers: {
            origin,
            "content-type": "application/json",
            "x-customer-calendar": "1",
          },
          body: "{}",
        },
      );
      assert.equal(action.status, 401);
      assert.equal((await action.json()).code, "unauthenticated");
      assert.equal(
        (
          await fetch(
            origin +
              "/api/customer/integrations/google-calendar/connect?locale=en",
            {
              redirect: "manual",
              headers: { referer: origin + "/en/account" },
            },
          )
        ).status,
        401,
      );
      assert.equal(
        (
          await fetch(origin + "/api/internal/jobs/customer-calendar-sync", {
            method: "POST",
          })
        ).status,
        401,
      );
      server.kill("SIGTERM");
      await new Promise((r) => server.once("exit", r));
      server = null;
    }
    console.log(
      "PASS actual Next production middleware/routes in live/coming_soon/under_construction: EN/DE account protection, private feed bypass/no cookie/no-store/404, unauthorized customer status/actions/OAuth and scheduler rejection. Synthetic local backend only.",
    );
  } finally {
    if (server) {
      server.kill("SIGTERM");
      await new Promise((r) => server.once("exit", r));
    }
    await new Promise((r) => fake.close(r));
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
