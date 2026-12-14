"use client";
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { CalendarDays, TriangleAlert } from "lucide-react";
import {
  customerCalendarRequest,
  type CustomerCalendarStatus,
} from "@/lib/customer-calendar/client";
export default function CustomerCalendarOverview({
  onManage,
}: {
  onManage: () => void;
}) {
  const t = useTranslations("calendarUx"),
    calendar = useTranslations("customerCalendar"),
    [status, setStatus] = useState<CustomerCalendarStatus | null>(null),
    [error, setError] = useState(false);
  useEffect(() => {
    let active = true,
      sequence = 0;
    const load = async () => {
      const current = ++sequence;
      try {
        const s =
          await customerCalendarRequest<CustomerCalendarStatus>("status");
        if (active && current === sequence) {
          setStatus(s);
          setError(false);
        }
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
  }, []);
  const google = status?.google?.enabled,
    apple =
      status?.appleEnabled && status.apple.active && status.apple.confirmed,
    attention = Boolean(
      (status?.google && status.google.status !== "disconnected" && !google) ||
      (status?.apple.active && !apple),
    );
  return (
    <section
      className="min-w-0 border-y border-border bg-surface/30 p-5 sm:p-6"
      aria-label={t("heading")}
    >
      <div className="flex items-start gap-3">
        <CalendarDays
          size={20}
          strokeWidth={1.4}
          className="mt-1 shrink-0 text-accent"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-xl text-foreground">
            {t("heading")}
          </h2>
          <div
            role="status"
            className="mt-2 space-y-2 text-xs leading-5 text-foreground-secondary"
          >
            {error ? (
              <p>{t("unavailable")}</p>
            ) : !status ? (
              <p>{t("checking")}</p>
            ) : (
              <>
                {google && (
                  <p>
                    {calendar("google")} · {t("automatic")}
                  </p>
                )}
                {apple && (
                  <p>
                    {calendar("apple")} · {t("appleConfirmed")}
                  </p>
                )}
                {status.apple.active && !status.apple.confirmed && (
                  <p>{calendar("subscriptionReady")}</p>
                )}
                {attention && (
                  <p className="flex items-start gap-2 text-accent">
                    <TriangleAlert
                      size={14}
                      className="mt-1 shrink-0"
                      aria-hidden="true"
                    />
                    {t("attention")}
                  </p>
                )}
                {!google && !apple && !attention && (
                  <p>{status.available ? t("intro") : t("inactive")}</p>
                )}
                <p className="text-foreground-muted">
                  {calendar("reminderLabel")}:{" "}
                  {calendar(`reminders.${status.reminderMinutes}`)}
                </p>
              </>
            )}
          </div>
          <button
            type="button"
            onClick={onManage}
            className="mt-3 inline-flex min-h-11 max-w-full items-center text-left text-xs text-accent underline underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
          >
            {t(google || apple || attention ? "manage" : "connect")}
          </button>
        </div>
      </div>
    </section>
  );
}
