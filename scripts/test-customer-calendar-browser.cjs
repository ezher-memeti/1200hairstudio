// Real customer/admin components + production CSS; mock HTTP only, never opens native Calendar.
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
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "1200-customer-calendar-ui-"));
(async () => {
  let browser, server;
  try {
    await build({
      stdin: {
        contents: `import ToastProvider from '${root}/src/components/notifications/ToastProvider';import React from 'react';import{createRoot}from'react-dom/client';import{NextIntlClientProvider}from'next-intl';import Customer from'${root}/src/components/account/CustomerCalendarSection';import AppointmentCalendarAction from'${root}/src/components/account/AppointmentCalendarAction';import Admin from'${root}/src/components/admin/integrations/CustomerCalendarSettings';import en from'${root}/messages/en.json';import de from'${root}/messages/de.json';const p=new URLSearchParams(location.search),locale=p.get('locale')||'en';createRoot(document.getElementById('root')).render(<React.StrictMode><NextIntlClientProvider locale={locale} messages={locale==='en'?en:de} timeZone="Europe/Zurich">{p.has('admin')?<Admin/>:p.has('hint')?<AppointmentCalendarAction access={{appointmentId:'11111111-1111-4111-8111-111111111111'}} explain/>:<Customer/>}<ToastProvider/></NextIntlClientProvider></React.StrictMode>);`,
        loader: "tsx",
        resolveDir: root,
      },
      outfile: path.join(temp, "bundle.js"),
      bundle: true,
      jsx: "automatic",
      tsconfig: path.join(root, "tsconfig.json"),
      plugins: [
        {
          name: "navigation-fixture",
          setup(b) {
            b.onResolve(
              { filter: /^(next\/navigation|@\/i18n\/navigation)$/ },
              (args) => ({ path: args.path, namespace: "fixture" }),
            );
            b.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => ({
              contents:
                args.path === "next/navigation"
                  ? "export function useSearchParams(){return new URLSearchParams(location.search)}"
                  : "import React from 'react';export const useRouter=()=>({}),usePathname=()=>location.pathname;export const Link=({href,children,...props})=><a href={href} {...props}>{children}</a>;",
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
    assert(fs.existsSync(cssDir), "Production CSS required");
    const css = fs
      .readdirSync(cssDir, { recursive: true })
      .filter((x) => x.endsWith(".css"))
      .map((x) => fs.readFileSync(path.join(cssDir, x), "utf8"))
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
        '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><main id="root" class="mx-auto max-w-4xl p-4 sm:p-8"></main><script src="/bundle.js"></script>',
      );
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const origin = "http://127.0.0.1:" + server.address().port;
    browser = await (process.env.WEBKIT === "1" ? webkit : chromium).launch({
      headless: true,
    });
    const page = await browser.newPage({
        viewport: { width: 390, height: 1000 },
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
      window.__opened = [];
      window.open = (...args) => window.__opened.push(args);
      window.__state = {
        success: true,
        available: scenario !== "disabled",
        googleEnabled: scenario !== "disabled",
        appleEnabled: !["disabled", "apple_off"].includes(scenario),
        reminderMinutes: 1440,
        google:
          scenario === "disconnected" || scenario === "disabled"
            ? null
            : {
                status:
                  scenario === "reconnect"
                    ? "reconnect_required"
                    : scenario === "paused"
                      ? "paused"
                      : "connected",
                enabled: !["reconnect", "paused"].includes(scenario),
                delayed: scenario === "delayed",
                canReplace: scenario === "reconnect",
                canResume: scenario === "paused",
              },
        apple: {
          active: scenario !== "disconnected" && scenario !== "disabled",
        },
      };
      window.fetch = async (url, options = {}) => {
if(url==="/api/calendar/appointment")return Response.json({success:true,eligible:true,automatic:"google",reminderMinutes:1440});
        const action = String(url).split("/").at(-1);
        if (!options.method || options.method === "GET") {
          window.__reads++;
          return Response.json(
            p.has("admin")
              ? {
                  success: true,
                  configured: true,
                  settings: {
                    enabled: true,
                    googleEnabled: true,
                    appleEnabled: true,
                    reminderMinutes: 1440,
                  },
                  googleCount: 2,
                  appleCount: 3,
                  pending: 1,
                  failed: 1,
                }
              : window.__state,
          );
        }
        window.__actions.push({
          action,
          method: options.method,
          body: JSON.parse(options.body),
          headers: options.headers,
        });
        if (action === "revoke") window.__state.apple.active = false;
        if (action === "disconnect") window.__state.google = null;
        if (action === "apple" || action === "rotate")
          return Response.json({
            success: true,
            https:
              location.origin + "/api/calendar/customer-feed/" + "a".repeat(43),
            webcal: "webcal://example.invalid/private-subscription",
          });
        return Response.json({ success: true });
      };
    });
    for (const locale of ["en", "de"]) {
      const m = require("../messages/" + locale + ".json").customerCalendar;
      for (const scenario of [
        "disconnected",
        "connected",
        "paused",
        "reconnect",
        "delayed",
        "apple_off",
        "disabled",
      ]) {
        await page.goto(origin + `/?locale=${locale}&scenario=${scenario}`);
        await page.waitForFunction(() => window.__reads >= 2);
        if (scenario === "disabled") {
          await page.getByRole("heading",{name:m.heading,exact:true}).waitFor();
          continue;
        }
        await page
          .getByRole("heading", { name: m.heading, exact: true })
          .waitFor();
        assert.equal(
          await page
            .getByRole("link", {
              name: scenario === "disconnected" ? m.connectGoogle : m.reconnect,
              exact: true,
            })
            .getAttribute("href"),
          "/api/customer/integrations/google-calendar/connect?locale=" + locale,
        );
        assert.equal(await page.locator("details").getAttribute("open"), null);
        for (const width of scenario === "connected"
          ? [320, 375, 390, 430, 768, 1024, 1440]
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
        if(scenario==="apple_off"){await page.getByText(m.paused,{exact:true}).waitFor();assert.equal(await page.getByText(m.subscriptionReady,{exact:true}).count(),0);}
        if (scenario === "delayed")
          await page.getByText(m.syncDelayed, { exact: true }).waitFor();
        if (scenario === "paused")
          await page
            .getByRole("button", { name: m.resume, exact: true })
            .click();
        if (scenario === "reconnect")
          assert.equal(
            await page
              .getByRole("button", { name: m.replace, exact: true })
              .count(),
            1,
          );
        if (scenario === "connected") {
          await page.getByText(m.appleSetup, { exact: true }).click();
          assert.equal(await page.locator("details").getAttribute("open"), "");
          assert.equal(await page.locator("details li").count(), 3);
          await page
            .getByRole("button", { name: m.openSubscription, exact: true })
            .click();
          await page.getByRole("textbox").waitFor();
          assert.match(
            await page.getByRole("textbox").inputValue(),
            /\/api\/calendar\/customer-feed\/[a]{43}$/,
          );
          assert.equal(await page.evaluate(() => window.__opened.length), 1);
          assert.equal(
            await page.evaluate(
              () => window.__actions.filter((a) => a.action === "apple").length,
            ),
            1,
          );
          await page
            .getByRole("button", { name: m.rotate, exact: true })
            .click();
          await page.getByRole("dialog").waitFor();
          await page.keyboard.press("Escape");
          assert.equal(await page.getByRole("dialog").isVisible(), false);
          await page
            .getByRole("button", { name: m.rotate, exact: true })
            .click();
          await page
            .getByRole("dialog")
            .getByRole("button", { name: m.confirm, exact: true })
            .click();
          await page.waitForFunction(() =>
            window.__actions.some((a) => a.action === "rotate"),
          );
          assert.equal(
            await page.evaluate(
              () =>
                window.__actions.filter((a) => a.action === "rotate").length,
            ),
            1,
          );
          await page
            .getByRole("button", { name: m.revoke, exact: true })
            .click();
          await page
            .getByRole("dialog")
            .getByRole("button", { name: m.confirm, exact: true })
            .click();
          await page.waitForFunction(() => !window.__state.apple.active);
          await page.getByRole("textbox").waitFor({ state: "detached" });
          assert.equal(await page.getByRole("textbox").count(), 0);
          await page
            .getByRole("button", { name: m.disconnect, exact: true })
            .click();
          await page
            .getByRole("dialog")
            .getByRole("button", { name: m.confirm, exact: true })
            .click();
          await page.waitForFunction(() => window.__state.google === null);
          await page
            .getByRole("link", { name: m.connectGoogle, exact: true })
            .waitFor();
          assert.equal(
            await page.evaluate(
              () =>
                window.__actions.filter((a) => a.action === "disconnect")
                  .length,
            ),
            1,
          );
          const reads = await page.evaluate(() => window.__reads);
          await page.waitForTimeout(200);
          assert.equal(await page.evaluate(() => window.__reads), reads);
        }
      }
      await page.goto(origin + `/?locale=${locale}&admin`);
      await page.getByRole("heading", { name: require("../messages/"+locale+".json").adminCalendarUx.customers }).waitFor();
      await page.waitForFunction(() => window.__reads >= 2);
      assert.equal(await page.locator("details").getAttribute("open"), null);
      for (const width of [320, 375, 390, 430, 768, 1024, 1440]) {
        await page.setViewportSize({ width, height: 1000 });
        assert(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        await page.screenshot({
          path: path.join(temp, `${locale}-admin-${width}.png`),
          fullPage: true,
        });
      }
      await page.getByRole("combobox").click();await page.getByRole("option",{name:require("../messages/"+locale+".json").adminCalendarUx.reminders["60"],exact:true}).click();
      await page
        .getByRole("button", { name: m.admin.save, exact: true })
        .click();
      await page.waitForFunction(() => window.__actions.length === 1);
      assert.equal(
        await page.evaluate(() => window.__actions[0].body.reminderMinutes),
        60,
      );
      assert.equal(
        await page.evaluate(() => window.__actions[0].method),
        "PATCH",
      );
      await page.getByText(require("../messages/"+locale+".json").adminCalendarUx.statistics, { exact: true }).click();
      await page
        .getByRole("button", { name: m.admin.retry, exact: true })
        .click();
      await page.waitForFunction(() => window.__actions.length === 2);
      assert.equal(
        await page.evaluate(() => window.__actions[1].action),
        "retry",
      );
      await page.goto(origin + `/?locale=${locale}&hint`);
      await page.getByText(m.bookingHint, { exact: true }).waitFor();
    }
    assert.deepEqual(errors, []);
    console.log(
      "PASS " +
        (process.env.WEBKIT === "1" ? "WebKit mobile engine" : "Chromium") +
        " real customer/admin components, EN/DE, 320/375/390/430/768/1024/1440, connected/disconnected/paused/reconnect/delayed/disabled, Apple private URL/native-open mock/rotation/revocation, dialogs/Escape, Google links/disconnect, settings/retry, single mutations/no polling, no browser errors. Previews: " +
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
