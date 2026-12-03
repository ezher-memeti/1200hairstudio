"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CalendarPlus, RefreshCw } from "lucide-react";
export type CalendarAccess = {
  appointmentId?: string;
  managementToken?: string;
};
export function calendarAccessFromManageUrl(
  value: string | null | undefined,
): CalendarAccess | null {
  if (!value) return null;
  try {
    const match = new URL(value, "https://1200hairstudio.ch").pathname.match(
      /^\/(?:en\/|de\/)?booking\/manage\/([A-Za-z0-9_-]{40,64})\/?$/,
    );
    return match ? { managementToken: match[1] } : null;
  } catch {
    return null;
  }
}
export default function AppointmentCalendarAction({
  access,
  revision = "",
  explain = false,
}: {
  access: CalendarAccess;
  revision?: string;
  explain?: boolean;
}) {
  const t = useTranslations("calendarUx"),
    locale = useLocale(),
    [status, setStatus] = useState<{
      eligible: boolean;
      automatic: "google" | "apple" | null;
      reminderMinutes: number;
    } | null>(null),
    [error, setError] = useState(false),
    [busy, setBusy] = useState(false),
    [downloaded, setDownloaded] = useState(false),
    url = useRef<string | null>(null);
  const appointmentId = access.appointmentId,
    managementToken = access.managementToken;
  const request = useCallback(
    (action: string) =>
      fetch("/api/calendar/appointment", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          "x-customer-calendar": "1",
        },
        body: JSON.stringify({
          action,
          locale,
          ...(appointmentId ? { appointmentId } : { managementToken }),
        }),
      }),
    [appointmentId, managementToken, locale],
  );
  useEffect(() => {
    let active = true,
      sequence = 0;
    const load = async () => {
      const current = ++sequence;
      setStatus(null);
      setError(false);
      setDownloaded(false);
      try {
        const r = await request("status"),
          data = await r.json();
        if (!r.ok || !data.success) throw new Error();
        if (active && current === sequence) setStatus(data);
      } catch {
        if (active && current === sequence) setError(true);
      }
    };
    void load();
    const refresh = () => {
      void load();
    };
    window.addEventListener("customer-calendar-updated", refresh);
    return () => {
      active = false;
      window.removeEventListener("customer-calendar-updated", refresh);
    };
  }, [request, revision]);
  useEffect(
    () => () => {
      if (url.current) URL.revokeObjectURL(url.current);
    },
    [],
  );
  async function download() {
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      const response = await request("export");
      if (
        !response.ok ||
        !response.headers.get("content-type")?.startsWith("text/calendar")
      ) {
        window.dispatchEvent(new Event("customer-calendar-updated"));
        throw new Error();
      }
      const blob = await response.blob();
      if (url.current) URL.revokeObjectURL(url.current);
      url.current = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url.current;
      a.download = "1200-hairstudio-appointment.ics";
      a.rel = "noreferrer";
      document.body.append(a);
      a.click();
      a.remove();
      setDownloaded(true);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  const button =
    "inline-flex min-h-11 max-w-full items-center justify-center gap-2 border border-accent px-4 py-3 text-left text-xs text-accent transition-colors hover:bg-accent hover:text-background focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50";
  if (!status)
    return (
      <div
        className="mt-4 text-xs leading-5 text-foreground-muted"
        role="status"
      >
        {error ? (
          <>
            <p>{t("unavailable")}</p>
            <button
              type="button"
              className={button}
              onClick={() =>
                window.dispatchEvent(new Event("customer-calendar-updated"))
              }
            >
              <RefreshCw size={14} aria-hidden="true" />
              {t("retry")}
            </button>
          </>
        ) : (
          t("checking")
        )}
      </div>
    );
  if (!status.eligible) return null;
  if (status.automatic)
    return explain ? (
      <p className="mt-4 text-xs leading-5 text-foreground-muted" role="status">
        {t(status.automatic === "google" ? "automatic" : "appleAutomatic")}
      </p>
    ) : null;
  return (
    <div className="mt-4 space-y-2">
      {explain && (
        <p className="text-xs leading-5 text-foreground-secondary">
          {t("saveExplanation")}
        </p>
      )}
      <button
        type="button"
        disabled={busy}
        className={button}
        onClick={download}
      >
        <CalendarPlus
          strokeWidth={1.4}
          size={16}
          className="shrink-0"
          aria-hidden="true"
        />
        <span>{t(busy ? "preparing" : "add")}</span>
      </button>
      <p className="max-w-xl text-xs leading-5 text-foreground-muted">
        {t("oneTime")}
      </p>
      {downloaded && (
        <p role="status" className="text-xs leading-5 text-foreground-muted">
          {t("downloaded")}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs leading-5 text-foreground-secondary">
          {t("unavailable")}
        </p>
      )}
    </div>
  );
}
