"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { CalendarDays } from "lucide-react";
import { customerCalendarRequest } from "@/lib/customer-calendar/client";
type Settings = {
  enabled: boolean;
  googleEnabled: boolean;
  appleEnabled: boolean;
  reminderMinutes: number;
};
type Status = {
  configured: boolean;
  settings: Settings | null;
  googleCount: number;
  appleCount: number;
  pending: number;
  failed: number;
};
const defaults: Settings = {
    enabled: false,
    googleEnabled: true,
    appleEnabled: true,
    reminderMinutes: 1440,
  },
  root = "/api/admin/integrations/customer-calendar";
export default function CustomerCalendarSettings() {
  const ux = useTranslations("adminCalendarUx"),
    submitting = useRef(false),
    requestVersion = useRef(0);
  const t = useTranslations("customerCalendar"),
    [data, setData] = useState<Status | null>(null),
    [settings, setSettings] = useState(defaults),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  const load = useCallback(async () => {
    const version = ++requestVersion.current;
    try {
      const value = await customerCalendarRequest<Status>(
        "status",
        undefined,
        root,
      );
      if (version !== requestVersion.current) return;
      setData(value);
      setNotice((current) => (current === "failed" ? "" : current));
      setSettings(value.settings ?? defaults);
      return true;
    } catch {
      if (version === requestVersion.current) setNotice("failed");
      return false;
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  async function action(name: "settings" | "retry") {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try {
      await customerCalendarRequest(
        name,
        name === "settings" ? settings : {},
        root,
      );
      if (await load()) setNotice("saved");
    } catch {
      setNotice("failed");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  const button =
    "min-h-11 border border-border px-4 py-2 text-xs text-foreground-secondary transition-colors hover:border-accent hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40";
  if (!data)
    return (
      <section className="mt-7 min-w-0 space-y-3 border border-border bg-background-secondary p-4 sm:p-6">
        <h2 className="font-admin-display text-2xl">{ux("customers")}</h2>
        <p role="status" className="text-xs text-foreground-muted">
          {notice ? t("errors.unavailable") : ux("loading")}
        </p>
        {notice && (
          <button type="button" className={button} onClick={load}>
            {ux("refresh")}
          </button>
        )}
      </section>
    );
  return (
    <section className="mt-7 min-w-0 space-y-5 border border-border bg-background-secondary p-4 sm:p-6">
      <header className="flex items-start gap-3">
        <CalendarDays
          size={22}
          strokeWidth={1.4}
          aria-hidden="true"
          className="mt-1 shrink-0 text-accent"
        />
        <div>
          <h2 className="font-admin-display text-2xl text-foreground">
            {ux("customers")}
          </h2>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-foreground-secondary">
            {ux("customersIntro")}
          </p>
        </div>
      </header>
      {!data?.configured && (
        <p className="text-xs text-foreground-muted">
          {t("admin.configuration")}
        </p>
      )}
      {(["enabled", "googleEnabled", "appleEnabled"] as const).map((key) => (
        <label
          key={key}
          className="flex min-h-11 items-center justify-between gap-4 text-sm text-foreground"
        >
          <span>{ux(`customerSettings.${key}`)}</span>
          <input
            type="checkbox"
            checked={settings[key]}
            disabled={busy || !data?.configured}
            onChange={(event) =>
              setSettings((current) => ({
                ...current,
                [key]: event.target.checked,
              }))
            }
            className="size-5 shrink-0 accent-[#a8845b]"
          />
        </label>
      ))}
      <label className="block text-sm text-foreground">
        {t("admin.reminder")}
        <select
          disabled={busy || !data?.configured}
          value={settings.reminderMinutes}
          onChange={(event) =>
            setSettings((current) => ({
              ...current,
              reminderMinutes: Number(event.target.value),
            }))
          }
          className="mt-2 block h-11 min-h-11 w-full border border-border bg-background px-3 text-sm sm:max-w-sm"
        >
          {[0, 2880, 1440, 720, 120, 60].map((value) => (
            <option key={value} value={value}>
              {ux(`reminders.${value}`)}
            </option>
          ))}
        </select>
      </label>
      <p className="text-xs leading-5 text-foreground-muted">
        {t("admin.independent")}
      </p>
      <button
        type="button"
        className={button}
        disabled={busy || !data?.configured}
        onClick={() => action("settings")}
      >
        {t("admin.save")}
      </button>
      {data.failed > 0 && (
        <p role="status" className="text-xs leading-5 text-accent">
          {ux("customerAttention")}
        </p>
      )}
      <details className="border-t border-border pt-4">
        <summary className="min-h-11 cursor-pointer py-2 text-xs text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
          {ux("statistics")}
        </summary>
        <dl className="mt-3 grid gap-4 text-xs sm:grid-cols-2">
          {(["googleCount", "appleCount", "pending", "failed"] as const).map(
            (key) => (
              <div key={key}>
                <dt className="text-foreground-muted">{t(`admin.${key}`)}</dt>
                <dd className="mt-1 text-foreground">{data?.[key] ?? 0}</dd>
              </div>
            ),
          )}
        </dl>
        <button
          type="button"
          className={`mt-4 ${button}`}
          disabled={busy || !data?.configured || !data.failed}
          onClick={() => action("retry")}
        >
          {t("admin.retry")}
        </button>
      </details>
      {notice && (
        <p role="status" className="text-xs text-foreground-secondary">
          {t(notice === "saved" ? "admin.saved" : "errors.unavailable")}
        </p>
      )}
    </section>
  );
}
