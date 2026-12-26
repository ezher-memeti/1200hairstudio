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
    await build({define:{"process.env":"{}"},
      stdin: {
        contents: `import ToastProvider from '${root}/src/components/notifications/ToastProvider';import React from'react';import{createRoot}from'react-dom/client';import{NextIntlClientProvider}from'next-intl';import Overview from'${root}/src/components/account/CustomerCalendarOverview';import Action from'${root}/src/components/account/AppointmentCalendarAction';import Settings from'${root}/src/components/account/CustomerCalendarSection';import Dashboard from'${root}/src/components/account/CustomerAccountView';import en from'${root}/messages/en.json';import de from'${root}/messages/de.json';const p=new URLSearchParams(location.search),locale=p.get('locale')||'en',guest=p.get('scenario')==='guest';const appointment={id:'33333333-3333-4333-8333-333333333321',start_at:'2099-07-01T09:00:00Z',end_at:'2099-07-01T10:00:00Z',status:'confirmed',service_name:locale==='en'?'Haircut':'Haarschnitt',time_label:'11:00–12:00',final_price:50};const dashboardProps={customer:{id:'33333333-3333-4333-8333-333333333311',full_name:'Test Customer',email:'synthetic@example.invalid',phone:'',marketing_email_consent:false},pastAppointments:[],upcomingAppointments:[appointment],bookingDates:[],bookingCapabilities:{},receipts:[],loyalty:{},services:[],recurringBookings:[]};function RoutedDashboard(){const [tab,setTab]=React.useState("overview");window.navigate=url=>setTab(new URL(url,location.origin).searchParams.get("tab"));return <Dashboard {...dashboardProps} initialTab={tab}/>;}createRoot(document.getElementById('root')).render(<React.StrictMode><NextIntlClientProvider locale={locale} messages={locale==='en'?en:de} timeZone="Europe/Zurich">{p.has('dashboard')?<RoutedDashboard/>:<>{!guest&&<Overview onManage={()=>document.getElementById('customer-calendar').scrollIntoView()}/>}<div className="my-6 min-w-0"><Action access={guest?{managementToken:'g'.repeat(43)}:{appointmentId:'33333333-3333-4333-8333-333333333321'}} explain/></div>{!guest&&<Settings/>}</>}<ToastProvider/></NextIntlClientProvider></React.StrictMode>);`,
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
              {
                filter:
                  /^(next\/navigation|@\/i18n\/navigation|@\/app\/account\/actions|@\/lib\/supabase\/client|@\/components\/account\/(AccountBookingActions|CustomerLoyaltyView)|@\/components\/recurring-bookings\/RecurringBookingManager)$/,
              },
              (args) => ({ path: args.path, namespace: "fixture" }),
            );
            b.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => ({
              contents:
                args.path === "next/navigation"
                  ? "export function useSearchParams(){return new URLSearchParams(location.search)}"
                  : args.path === "@/i18n/navigation"
                    ? "import React from 'react';export const Link=({href,children,...props})=><a href={href} {...props}>{children}</a>;export const usePathname=()=>location.pathname;export const useRouter=()=>({push(url){window.navigate(url)},refresh(){}});"
                    : args.path === "@/app/account/actions"
                      ? "export const deleteCustomerAccount=async()=>({});export const subscribeToMarketingEmails=async()=>({});export const unsubscribeFromMarketingEmails=async()=>({});export const updateCustomerAccount=async()=>({});"
                      : args.path === "@/lib/supabase/client"
                        ? "export const createClient=()=>({auth:{signOut:async()=>{}}});"
                        : "export default function Fixture(){return null;}export function LoyaltyOverview(){return null;}",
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
        '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><main class="mx-auto max-w-4xl p-4 sm:p-8" id="root"></main><script src="/bundle.js"></script>',
      );
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const origin = "http://127.0.0.1:" + server.address().port;
    browser = await (process.env.WEBKIT === "1" ? webkit : chromium).launch({
      headless: true,
    });
    const page = await browser.newPage({
        acceptDownloads: true,
        viewport: { width: 390, height: 1000 },
        isMobile: process.env.WEBKIT === "1" || process.env.MOBILE === "1",
        hasTouch: process.env.WEBKIT === "1" || process.env.MOBILE === "1",
      }),
      errors = [],
      downloads = [];
    page.on("pageerror", (e) => {errors.push(e.message);console.error("Synthetic fixture runtime:",e.message);});
    page.on("console", (e) => {
      if (e.type() === "error") errors.push(e.text());
    });
    page.on("download", (d) => downloads.push(d));
    await page.addInitScript(() => {
      const p = new URLSearchParams(location.search),
        scenario = p.get("scenario") || "none";
      window.__actions = [];
      window.__requests = 0;
      window.__state = {
        success: true,
        available: scenario !== "disabled",
        googleEnabled: scenario !== "disabled",
        appleEnabled: scenario !== "disabled",
        reminderMinutes: 1440,
        google: ["google", "expired", "paused"].includes(scenario)
          ? {
              status:
                scenario === "expired"
                  ? "reconnect_required"
                  : scenario === "paused"
                    ? "paused"
                    : "connected",
              enabled: scenario === "google",
              canReplace: false,
              canResume: scenario === "paused",
            }
          : null,
        apple: {
          active: ["apple", "unused"].includes(scenario),
          confirmed: scenario === "apple",
        },
      };
      window.open = () => null;
      const waiting = [];
      window.__resolveStatus = () => {
        waiting.splice(0).forEach((resolve) => resolve());
      };
      window.fetch = async (url, options = {}) => {
        window.__requests++;
        if (url === "/api/calendar/appointment") {
          const body = JSON.parse(options.body);
          if (body.action === "status") {
            if (p.has("loading"))
              await new Promise((resolve) => waiting.push(resolve));
            return Response.json({
              success: true,
              eligible: scenario !== "cancelled",
              automatic:
                window.__state.available &&
                (window.__state.google?.enabled ||
                  (window.__state.appleEnabled &&
                    window.__state.apple.active &&
                    window.__state.apple.confirmed))
                  ? window.__state.google?.enabled
                    ? "google"
                    : "apple"
                  : null,
              reminderMinutes: 1440,
            });
          }
          window.__actions.push(body);
          return new Response(
            "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:synthetic\r\nDTSTART:20990701T090000Z\r\nDTEND:20990701T100000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
            { headers: { "Content-Type": "text/calendar; charset=utf-8" } },
          );
        }
        if (!options.method || options.method === "GET")
          return Response.json(window.__state);
        const action = String(url).split("/").at(-1);
        window.__actions.push({ action, ...JSON.parse(options.body) });
        if (action === "confirm-apple") window.__state.apple.confirmed = true;
        if (action === "revoke") window.__state.apple.active = false;
        if (action === "rotate") window.__state.apple.confirmed = false;
        return Response.json({ success: true, ...(action === "sync" ? {code:"upToDate"}: {}) });
      };
    });
    for (const locale of ["en", "de"]) {
      const m = require("../messages/" + locale + ".json").calendarUx,
        settings = require("../messages/" + locale + ".json").customerCalendar;
      for (const scenario of [
        "guest",
        "none",
        "google",
        "apple",
        "unused",
        "expired",
        "paused",
        "disabled",
        "cancelled",
      ]) {
        await page.goto(origin + `/?locale=${locale}&scenario=${scenario}`);
        if (scenario !== "guest")
          await page
            .getByRole("heading", { name: m.heading, exact: true })
            .waitFor();
        if (["google", "apple"].includes(scenario)) {
          await page
            .getByText(scenario === "google" ? m.automatic : m.appleAutomatic, {
              exact: true,
            })
            .last()
            .waitFor();
          assert.equal(
            await page
              .getByRole("button", { name: m.add, exact: true })
              .count(),
            0,
          );
          if (scenario === "google") {
            await page.getByRole("button", { name: settings.sync, exact: true }).click();
            await page.locator("li[data-tone]").filter({hasText:settings.upToDate}).waitFor();
            assert.equal(await page.evaluate(()=>window.__actions.at(-1).action),"sync");
          }
        } else if (scenario !== "cancelled")
          await page
            .getByRole("button", { name: m.add, exact: true })
            .waitFor();
        else {
          await page.waitForFunction(() => window.__requests >= 3);
          assert.equal(
            await page
              .getByRole("button", { name: m.add, exact: true })
              .count(),
            0,
          );
        }
        for (const width of [320, 375, 390, 430, 768, 1024, 1440]) {
          await page.setViewportSize({ width, height: 1000 });
          assert(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
            `${locale}/${scenario}/${width}`,
          );
          if (
            ["none", "google", "unused"].includes(scenario) &&
            [320, 390, 1440].includes(width)
          )
            await page.screenshot({
              path: path.join(temp, `ux-${locale}-${scenario}-${width}.png`),
              fullPage: true,
            });
        }
        if (scenario === "guest" || scenario === "none") {
          const before = downloads.length;
          const downloaded = page.waitForEvent("download");
          await page.getByRole("button", { name: m.add, exact: true }).click();
          const d = await downloaded;
          assert.equal(
            d.suggestedFilename(),
            "1200-hairstudio-appointment.ics",
          );
          const file = await d.path();
          assert(fs.readFileSync(file, "utf8").includes("BEGIN:VEVENT"));
          assert.equal(downloads.length, before + 1);
          assert.equal(
            await page.evaluate(
              () =>
                window.__actions.filter((a) => a.action === "export").length,
            ),
            1,
          );
          await page.getByText(m.downloaded, { exact: true }).waitFor();
        }
        if (scenario === "unused") {
          assert.equal(
            await page
              .getByRole("button", { name: m.add, exact: true })
              .count(),
            1,
          );
          await page
            .getByRole("button", { name: m.confirmApple, exact: true })
            .click();
          await page.getByText(m.appleAutomatic, { exact: true }).waitFor();
          assert.equal(
            await page
              .getByRole("button", { name: m.add, exact: true })
              .count(),
            0,
          );
          await page
            .getByText(`${settings.apple} · ${m.appleConfirmed}`, {
              exact: true,
            })
            .waitFor();
          await page
            .getByRole("button", { name: settings.revoke, exact: true })
            .click();
          await page
            .getByRole("dialog")
            .getByRole("button", { name: settings.confirm, exact: true })
            .click();
          await page
            .getByRole("button", { name: m.add, exact: true })
            .waitFor();
        }
        if (scenario === "none") {
          await page
            .getByRole("button", { name: m.connect, exact: true })
            .click();
          await page.waitForFunction(() => {
            const rect = document
              .getElementById("customer-calendar")
              .getBoundingClientRect();
            return rect.top >= 0 && rect.top < innerHeight;
          });
        }
      }
      await page.goto(origin + `/?locale=${locale}&scenario=none&dashboard`);
      await page
        .getByRole("heading", { name: m.heading, exact: true })
        .waitFor();
      for (const width of [320, 390, 768, 1440]) {
        await page.setViewportSize({ width, height: 1000 });
        if (width < 768) {
          const labels = require("../messages/" + locale + ".json").customerNavigation;
          const navigation = page.getByRole("navigation", { name: labels.label, exact: true });
          for (const section of ["overview", "appointments", "loyalty", "receipts", "account"]) {
            const item = navigation.getByRole("button", { name: labels[section], exact: true });
            await item.click();
            await navigation.locator('button[aria-current="location"]').filter({hasText:labels[section]}).waitFor({timeout:3000});
            assert.equal(await item.getAttribute("aria-current"), "location");
            assert.equal(await navigation.locator("[aria-current]").count(), 1);
          }
          // Restore the overview before the existing calendar-management assertion.
          await navigation.getByRole("button", { name: labels.overview, exact: true }).click();
        }
        assert(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        await page.screenshot({
          path: path.join(temp, `dashboard-${locale}-${width}.png`),
          fullPage: true,
        });
      }
      await page.getByRole("button", { name: m.connect, exact: true }).click();
      await page.locator("#customer-calendar").waitFor();
      await page.waitForFunction(
        () => document.activeElement?.id === "customer-calendar",
      );
      await page.goto(origin + `/?locale=${locale}&scenario=none&loading`);
      await page.waitForFunction(() => window.__requests >= 3);
      assert.equal(
        await page.getByRole("button", { name: m.add, exact: true }).count(),
        0,
      );
      await page.evaluate(() => window.__resolveStatus());
      await page.getByRole("button", { name: m.add, exact: true }).waitFor();
    }
    assert.deepEqual(errors, []);
    console.log(
      "PASS Calendar UX real components in " +
        (process.env.WEBKIT === "1" ? "WebKit" : "Chromium") +
        ": EN/DE at 320/375/390/430/768/1024/1440, guest/unconnected/Google/confirmed Apple/unused link/reconnect/paused/off/cancelled, loading without action flash, one-click .ics download, explicit Apple acknowledgment and revoke refresh across overview/profile/action, manage target, no overflow/browser errors. Mock API, no native installation. Previews: " +
        temp,
    );
  } finally {
    await browser?.close();
    if (server) await new Promise((r) => server.close(r));
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
