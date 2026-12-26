// Real admin Calendar components and production CSS; API/Google/Supabase fully mocked.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  http = require("node:http");
const { build } = require(process.env.ESBUILD_MODULE_PATH || "esbuild"),
  { chromium, webkit } = require(
    process.env.PLAYWRIGHT_MODULE_PATH || "playwright",
  );
const root = process.cwd(),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "1200-studio-calendar-ui-"));
(async () => {
  let browser, server;
  try {
    await build({
      stdin: {
        contents: `import ToastProvider from '${root}/src/components/notifications/ToastProvider';import React from'react';import{createRoot}from'react-dom/client';import{NextIntlClientProvider}from'next-intl';import Calendar from'${root}/src/components/admin/integrations/CalendarIntegration';import Customer from'${root}/src/components/admin/integrations/CustomerCalendarSettings';import Nav,{AdminSettingsHeader}from'${root}/src/components/admin/AdminSettingsNavigation';import en from'${root}/messages/en.json';import de from'${root}/messages/de.json';const p=new URLSearchParams(location.search),locale=p.get('locale')||'en';createRoot(document.getElementById('root')).render(<React.StrictMode><NextIntlClientProvider locale={locale} messages={locale==='en'?en:de} timeZone="Europe/Zurich">{p.has('compact')?<Calendar compact appointmentId="22222222-2222-4222-8222-222222222222"/>:<><AdminSettingsHeader/><div className="mt-7 grid min-w-0 gap-7 lg:grid-cols-[220px_minmax(0,1fr)] xl:gap-10"><Nav active="integrations"/><div className="min-w-0"><Calendar/><Customer/></div></div></>}<ToastProvider/></NextIntlClientProvider></React.StrictMode>);`,
        resolveDir: root,
        loader: "tsx",
      },
      outfile: path.join(temp, "bundle.js"),
      bundle: true,
      jsx: "automatic",
      tsconfig: path.join(root, "tsconfig.json"),
      plugins: [
        {
          name: "nav",
          setup(b) {
            b.onResolve(
              { filter: /^(next\/navigation|next\/link|@\/i18n\/navigation)$/ },
              (a) => ({ path: a.path, namespace: "mock" }),
            );
            b.onLoad({ filter: /.*/, namespace: "mock" }, (a) => ({
              contents:
                a.path === "next/navigation"
                  ? "export const useSearchParams=()=>new URLSearchParams(location.search);"
                  : a.path === "next/link"
                    ? "export const useLinkStatus=()=>({pending:false});"
                    : "import React from'react';export const useRouter=()=>({}),usePathname=()=>location.pathname;export const Link=({href,children,...props})=><a href={href} {...props}>{children}</a>;",
              loader: "tsx",
              resolveDir: root,
            }));
          },
        },
      ],
    });
    const cssDir = path.join(
      process.env.CALENDAR_BUILD_DIR || root,
      ".next/static/css",
    );
    assert(fs.existsSync(cssDir), "Build production CSS first");
    const css = fs
      .readdirSync(cssDir, { recursive: true })
      .filter((p) => p.endsWith(".css"))
      .map((p) => fs.readFileSync(path.join(cssDir, p), "utf8"))
      .join("\n");
    server = http.createServer((req, res) => {
      if (req.url === "/bundle.js") {
        res.setHeader("Content-Type", "text/javascript");
        return res.end(fs.readFileSync(path.join(temp, "bundle.js")));
      }
      if (req.url === "/style.css") {
        res.setHeader("Content-Type", "text/css");
        return res.end(css+fs.readFileSync(path.join(temp,'bundle.css'),'utf8'));
      }
      res.end(
        '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><main id="root" class="page-container min-w-0 py-6"></main><script src="/bundle.js"></script>',
      );
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const origin = "http://127.0.0.1:" + server.address().port;
    browser = await (process.env.WEBKIT === "1" ? webkit : chromium).launch({
      headless: true,
    });
    const page = await browser.newPage({
        viewport: { width: 390, height: 1000 },
        isMobile: process.env.WEBKIT === "1" || process.env.MOBILE === "1",
        hasTouch: process.env.WEBKIT === "1" || process.env.MOBILE === "1",
      }),
      errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (e) => {
      if (e.type() === "error") errors.push(e.text());
    });
    await page.addInitScript(() => {
      const p = new URLSearchParams(location.search),
        scenario = p.get("scenario") || "connected";
      window.__actions = [];
      window.__reads = 0;
      const integration = {
        status: ["uncertain", "missing", "reconnect"].includes(scenario)
          ? "reconnect_required"
          : scenario === "paused"
            ? "paused"
            : scenario === "connecting"
              ? "connecting"
              : "connected",
        sync_enabled: ![
          "uncertain",
          "missing",
          "reconnect",
          "paused",
          "connecting",
        ].includes(scenario),
        include_customer_name: false,
        event_locale: "de",
        google_account_email: null,
        google_calendar_id:
          scenario === "uncertain"
            ? null
            : "synthetic@group.calendar.google.com",
        google_calendar_name: "1200 HAIRSTUDIO — Appointments",
        provision_state: scenario === "uncertain" ? "uncertain" : "ready",
        last_successful_sync_at: "2026-12-03T10:00:00Z",
        last_sync_attempt_at: "2026-12-03T10:05:00Z",
        last_error_code:
          scenario === "uncertain"
            ? "provisioning_unknown"
            : scenario === "missing"
              ? "calendar_missing"
              : scenario === "reconnect"
                ? "authorization"
                : scenario === "error"
                  ? "ownership_conflict"
                  : null,
      };
      const state = {
          success: true,
          configured: scenario !== "unconfigured",
          localDisabled: scenario === "unconfigured",
          environment: "production",
          integration: ["disconnected", "unconfigured"].includes(scenario)
            ? null
            : integration,
          pending: scenario === "pending" ? 3 : 0,
          failed: scenario === "failed" ? 1 : 0,
          activity:
            scenario === "failed"
              ? [
                  {
                    id: "11111111-1111-4111-8111-111111111111",
                    appointment_id: "22222222-2222-4222-8222-222222222222",
                    booking_reference: "SYNTHETIC",
                    operation: "reconcile",
                    status: "failed",
                    last_error_code: "provider",
                    updated_at: "2026-12-03T10:00:00Z",
                  },
                ]
              : [],
          appointment: p.has("compact")
            ? {
                status: "failed",
                last_synced_at: "2026-12-03T10:00:00Z",
                href: "https://calendar.google.com/calendar/event?eid=synthetic",
              }
            : undefined,
        },
        customer = {
          success: true,
          configured: true,
          settings: {
            enabled: true,
            googleEnabled: false,
            appleEnabled: true,
            reminderMinutes: 720,
          },
          googleCount: 2,
          appleCount: 3,
          pending: 4,
          failed: 1,
        };
      window.open = url => { window.__opened=url; };
      Object.defineProperty(navigator,"clipboard",{value:{writeText:async value=>{window.__copied=value}}});
      let apple={active:false,confirmed:false,id:null,testOnly:scenario==="unconfigured"};
      window.fetch = async (url, options = {}) => {
        if(String(url).includes("/apple-calendar/")){
          const action=url.split("/").at(-1);
          if(action==="status")return Response.json({success:true,apple});
          const body=JSON.parse(options.body);
          window.__actions.push({action,body,headers:options.headers});
          if(action==="apple"||action==="rotate"){
            apple={active:true,confirmed:false,id:action};
            const https="https://studio.test/api/calendar/admin-feed/"+(action==="apple"?"a":"b").repeat(43);
            return Response.json({success:true,apple,https,webcal:https.replace("https:","webcal:")});
          }
          if(action==="confirm-apple")apple.confirmed=true;
          if(action==="revoke")apple={active:false,confirmed:false,id:null};
          return Response.json({success:true,apple});
        }
        const isCustomer = String(url).includes("/customer-calendar/");
        if (!options.method || options.method === "GET") {
          window.__reads++;
          if (!isCustomer && scenario === "apiFailure")
            return Response.json(
              { success: false, code: "storage" },
              { status: 503 },
            );
          return Response.json(isCustomer ? customer : state);
        }
        const action = String(url).split("/").at(-1),
          body = JSON.parse(options.body);
        window.__actions.push({
          action,
          body,
          method: options.method,
          headers: options.headers,
          customer: isCustomer,
        });
        if (
          !isCustomer &&
          scenario === "requestFailure" &&
          action === "settings"
        )
          return Response.json(
            { success: false, code: "storage" },
            { status: 409 },
          );
        if (isCustomer && action === "settings")
          customer.settings = { ...body };
        if (!isCustomer && action === "settings") {
          if (body.enabled !== undefined) {
            integration.sync_enabled = body.enabled;
            integration.status = body.enabled ? "connected" : "paused";
          }
          if (body.includeCustomerName !== undefined)
            integration.include_customer_name = body.includeCustomerName;
          if (body.locale) integration.event_locale = body.locale;
        }
        if (!isCustomer && action === "disconnect") {
          integration.status = "disconnected";
          integration.sync_enabled = false;
        }
        return Response.json({ success: true, ...(action === "sync" ? {code:"upToDate"}: {}) });
      };
    });
    for (const locale of ["en", "de"]) {
      const m = require("../messages/" + locale + ".json").googleCalendar,
        u = require("../messages/" + locale + ".json").adminCalendarUx,
        c = require("../messages/" + locale + ".json").customerCalendar;
      for (const scenario of [
        "disconnected",
        "connected",
        "pending",
        "failed",
        "paused",
        "reconnect",
        "uncertain",
        "missing",
        "error",
        "connecting",
        "unconfigured",
        "requestFailure",
        "apiFailure",
      ]) {
        await page.goto(origin + `/?locale=${locale}&scenario=${scenario}`);
        await page
          .getByRole("heading", { name: u.studio, exact: true })
          .waitFor();
        await page
          .getByRole("heading", { name: u.customers, exact: true })
          .waitFor();
        await page.waitForFunction(() => window.__reads >= 4);
        const studio = page.getByRole("region", {
            name: u.studio,
            exact: true,
          }),
          advanced = studio.locator("details").filter({hasText:u.advanced}),
          customer = page
            .locator("section")
            .filter({
              has: page.getByRole("heading", {
                name: u.customers,
                exact: true,
              }),
            })
            .last();
        assert.equal(await advanced.getAttribute("open"), null);
        assert.equal(
          await customer.locator("details").getAttribute("open"),
          null,
        );
        assert.equal(
          await page
            .getByRole("navigation")
            .getByRole("link", { name: m.heading, exact: true })
            .getAttribute("href"),
          "/admin/settings/integrations",
        );
        assert.equal(
          await page.evaluate(() => window.__actions.length),
          0,
          "loading never writes settings",
        );
        assert(
          !(await studio.innerText()).includes(
            "synthetic@group.calendar.google.com",
          ),
        );
        if (
          ["connected", "paused", "pending", "failed", "error"].includes(
            scenario,
          )
        ) {
          assert.equal(
            await studio
              .getByRole("link", { name: m.reconnect, exact: true })
              .count(),
            0,
          );
          assert.equal(
            await studio
              .getByRole("link", { name: u.manage, exact: true })
              .getAttribute("rel"),
            "noopener noreferrer",
          );
        }
        if (scenario === "unconfigured") {
          await studio.getByText(u.googleLocalDisabled, {exact:true}).waitFor();
          await studio.getByText(u.appleTestOnly, {exact:true}).waitFor();
          const ux=require("../messages/"+locale+".json").calendarUx;
          const button=name=>studio.getByRole("button",{name,exact:true});
          await button(c.connectApple).click();
          await studio.getByRole("textbox").waitFor();
          assert.match(await page.evaluate(()=>window.__opened),/^webcal:\/\/studio.test\/api\/calendar\/admin-feed\/a{43}$/);
          await button(u.copyLink).click();
          assert.equal(await page.evaluate(()=>window.__copied),await studio.getByRole("textbox").inputValue());
          await button(ux.confirmApple).click();
          await studio.getByText(ux.appleConfirmedShort,{exact:true}).waitFor();
          await button(u.regenerate).click();
          await page.keyboard.press("Escape");
          assert.equal(await page.getByRole("dialog").count(),0);
          await button(u.regenerate).click();
          await page.getByRole("dialog").getByText(c.confirm,{exact:true}).click();
          await button(ux.confirmApple).waitFor();
          assert.match(await studio.getByRole("textbox").inputValue(),/b{43}$/);
          for(const width of [320,390,768,1024,1440]){
            await page.setViewportSize({width,height:1000});
            assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
          }
          await button(c.disconnect).click();
          await page.getByRole("dialog").getByText(c.confirm,{exact:true}).click();
          await button(c.connectApple).waitFor();
          assert.equal(await studio.getByRole("textbox").count(),0);
          assert.deepEqual(await page.evaluate(()=>window.__actions.map(a=>a.action)),["apple","confirm-apple","rotate","revoke"]);
        }
        if (scenario === "disconnected") {
          await studio.getByRole("button",{name:u.copyLink,exact:true}).click();
          await studio.getByRole("textbox").waitFor();
          assert.equal(await page.evaluate(()=>window.__opened),undefined);
          assert.equal(await page.evaluate(()=>window.__copied),await studio.getByRole("textbox").inputValue());
          assert.equal(
            await studio
              .getByRole("link", { name: m.connect, exact: true })
              .getAttribute("href"),
            "/api/admin/integrations/google-calendar/connect?locale=" + locale,
          );
        }
        if (scenario === "reconnect")
          assert.equal(
            await studio
              .getByRole("link", { name: m.reconnect, exact: true })
              .count(),
            1,
          );
        if (["uncertain", "missing", "error", "failed"].includes(scenario))
          assert(await studio.getByRole("alert").isVisible());
        for (const width of scenario === "connected"
          ? [320, 375, 390, 430, 768, 1024, 1280, 1440]
          : [320, 390]) {
          await page.setViewportSize({ width, height: 1000 });
          assert(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
            `${locale}/${scenario}/${width} overflow`,
          );
          if (scenario === "connected")
            await page.screenshot({
              path: path.join(temp, `${locale}-${width}.png`),
              fullPage: true,
            });
        }
        if (scenario === "connected") {
          const toggle = studio.getByRole("switch", {
            name: u.automatic,
            exact: true,
          });
          await toggle.uncheck();
          await page.waitForFunction(() => window.__actions.length === 1);
          await page.waitForFunction(
            () => !document.querySelector("[role=switch]").checked,
          );
          assert.deepEqual(
            await page.evaluate(() => window.__actions[0].body),
            { enabled: false },
          );
          await toggle.check();
          await page.waitForFunction(() => window.__actions.length === 2);
          assert.deepEqual(
            await page.evaluate(() => window.__actions[1].body),
            { enabled: true },
          );
          await advanced.locator("summary").click();
          assert(
            await studio.getByText(m.lastSync, { exact: true }).isVisible(),
          );
          assert(
            await studio.getByText(u.lastAttempt, { exact: true }).isVisible(),
          );
          await advanced
            .getByRole("checkbox", { name: m.names, exact: true })
            .check();
          await advanced.getByRole("combobox",{name:m.language}).click();await page.getByRole("option",{name:m.en,exact:true}).click();
          const before = await page.evaluate(() => window.__actions.length);
          await advanced
            .getByRole("button", { name: m.save, exact: true })
            .evaluate((el) => {
              el.click();
              el.click();
            });
          await page.waitForFunction(
            (n) => window.__actions.length === n + 1,
            before,
          );
          assert.deepEqual(
            await page.evaluate(() => window.__actions.at(-1).body),
            { includeCustomerName: true, locale: "en" },
          );
          assert.equal(
            await page.evaluate(() => window.__actions.at(-1).method),
            "PATCH",
          );
          assert.equal(
            await page.evaluate(
              () => window.__actions.at(-1).headers["x-calendar-admin"],
            ),
            "1",
          );
          await advanced
            .getByRole("button", { name: m.sync, exact: true })
            .click();
          await page.locator("li[data-tone]")
            .filter({ hasText: m.upToDate })
            .waitFor();
          await studio
            .getByRole("button", { name: m.disconnect, exact: true })
            .click();
          await page.getByRole("dialog").waitFor();
          await page.keyboard.press("Escape");
          assert.equal(await page.getByRole("dialog").isVisible(), false);
          await studio
            .getByRole("button", { name: m.disconnect, exact: true })
            .click();
          await page
            .getByRole("dialog")
            .getByRole("button", { name: m.confirm, exact: true })
            .click();
          await studio
            .getByRole("link", { name: m.connect, exact: true })
            .waitFor();
          assert.equal(
            await page.evaluate(
              () =>
                window.__actions.filter((a) => a.action === "disconnect")
                  .length,
            ),
            1,
          );
        }
        if (["uncertain", "missing"].includes(scenario)) {
          assert.equal(
            await studio
              .getByRole("link", { name: m.reconnect, exact: true })
              .count(),
            0,
          );
          await studio
            .getByRole("button", { name: u.recoveryOptions, exact: true })
            .click();
          assert.equal(await advanced.getAttribute("open"), "");
          await advanced
            .getByRole("textbox", { name: m.calendarId, exact: true })
            .fill("synthetic@group.calendar.google.com");
          await advanced
            .getByRole("button", { name: m.recover, exact: true })
            .click();
          await page.waitForFunction(() => window.__actions.length === 1);
          assert.deepEqual(
            await page.evaluate(() => window.__actions[0].body),
            {
              confirm: true,
              calendarId: "synthetic@group.calendar.google.com",
            },
          );
          await advanced
            .getByRole("button", { name: m.replace, exact: true })
            .click();
          await page.getByRole("dialog").waitFor();
          assert(
            await page
              .getByRole("dialog")
              .getByText(m.replaceHelp, { exact: true })
              .isVisible(),
          );
          await page.keyboard.press("Escape");
        }
        if (scenario === "failed") {
          await advanced.locator("summary").click();
          assert(
            (await advanced
              .getByText("Reconcile · SYNTHETIC", { exact: true })
              .count()) || locale === "de",
          );
          const retries = advanced.getByRole("button", {
            name: m.retry,
            exact: true,
          });
          await retries.last().click();
          await page.waitForFunction(() => window.__actions.length === 1);
          assert.equal(
            await page.evaluate(() => window.__actions[0].body.appointmentId),
            "22222222-2222-4222-8222-222222222222",
          );
        }
        if (scenario === "apiFailure")
          await studio.getByRole("status")
            .filter({ hasText: u.unavailable })
            .waitFor();
        if (scenario === "requestFailure") {
          await studio
            .getByRole("switch", { name: u.automatic, exact: true })
            .click();
          await page.locator("li[data-tone]")
            .filter({ hasText: u.requestFailed })
            .waitFor();
          await page.waitForFunction(
            () =>
              document.querySelector("[role=switch]").checked &&
              !document.querySelector("[role=switch]").disabled,
          );
          assert.equal(await page.evaluate(() => window.__actions.length), 1);
          assert.equal(await advanced.getAttribute("open"), null);
        }
        if (scenario === "paused") {
          await studio
            .getByRole("switch", { name: u.automatic, exact: true })
            .check();
          await page.waitForFunction(() => window.__actions.length === 1);
          assert.deepEqual(
            await page.evaluate(() => window.__actions[0].body),
            { enabled: true },
          );
        }
        if (scenario === "connected") {
          assert((await customer.getByRole("combobox").textContent()).includes(u.reminders["720"]));assert((await customer.getByRole("combobox").boundingBox()).height>=40);
          assert.equal(
            await customer
              .getByRole("checkbox", {
                name: u.customerSettings.googleEnabled,
                exact: true,
              })
              .isChecked(),
            false,
          );
          await customer
            .getByRole("checkbox", {
              name: u.customerSettings.googleEnabled,
              exact: true,
            })
            .check();
          await customer.getByRole("combobox").click();
          assert.deepEqual(await page.getByRole("option").allTextContents(),["0","2880","1440","720","120","60"].map(value=>u.reminders[value]));
          await page.getByRole("option",{name:u.reminders["2880"],exact:true}).click();
          await customer
            .getByRole("button", { name: c.admin.save, exact: true })
            .click();
          await page
            .locator("li[data-tone]")
            .getByText(c.admin.saved, { exact: true })
            .waitFor();
          assert.deepEqual(
            await page.evaluate(
              () =>
                window.__actions.filter(
                  (a) => a.customer && a.action === "settings",
                )[0].body,
            ),
            {
              enabled: true,
              googleEnabled: true,
              appleEnabled: true,
              reminderMinutes: 2880,
            },
          );
          await customer.locator("details > summary").click();
          await customer
            .getByText(c.admin.appleCount, { exact: true })
            .waitFor();
          await customer
            .getByRole("button", { name: c.admin.retry, exact: true })
            .click();
          await page.waitForFunction(() =>
            window.__actions.some((a) => a.customer && a.action === "retry"),
          );
          await page.waitForFunction(
            (label) =>
              [...document.querySelectorAll("button")].some(
                (b) => b.textContent.trim() === label && !b.disabled,
              ),
            c.admin.retry,
          );
          const reads = await page.evaluate(() => window.__reads);
          await page.waitForTimeout(200);
          assert.equal(await page.evaluate(() => window.__reads), reads);
        }
      }
      await page.goto(origin + `/?locale=${locale}&scenario=failed&compact`);
      await page
        .getByRole("link", { name: m.settingsLink, exact: true })
        .waitFor();
      await page.getByRole("button", { name: m.retry, exact: true }).click();
      await page.waitForFunction(() => window.__actions.length === 1);
      assert.equal(
        await page.evaluate(() => window.__actions[0].body.appointmentId),
        "22222222-2222-4222-8222-222222222222",
      );
      assert.equal(
        await page
          .getByRole("link", { name: m.open, exact: true })
          .getAttribute("target"),
        "_blank",
      );
    }
    assert.deepEqual(errors, []);
    console.log(
      "PASS " +
        (process.env.WEBKIT === "1"
          ? "mobile WebKit"
          : process.env.MOBILE === "1"
            ? "mobile Chromium"
            : "desktop Chromium") +
        " actual admin page components EN/DE, 320–1440: Studio/Customer separation, collapsed advanced/statistics, first-click connect/reconnect, pause/resume isolated payloads, unchanged calendars, dialogs/Escape, uncertainty/recovery/replacement safeguards, direct Apple subscription without Google, copy, confirmation, rotation and revocation, bounded activity/retry, customer provider/reminder persistence and compact appointment control. Mock API only, no Google writes. Previews: " +
        temp,
    );
  } finally {
    await browser?.close();
    if (server) await new Promise((r) => server.close(r));
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
