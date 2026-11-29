"use client";
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import {
  customerCalendarRequest,
  type CustomerCalendarStatus,
} from "@/lib/customer-calendar/client";
export function CustomerCalendarBookingHint() {
  const t = useTranslations("customerCalendar"),
    [status, setStatus] = useState<CustomerCalendarStatus | null>(null);
  useEffect(() => {
    let active = true;
    void customerCalendarRequest<CustomerCalendarStatus>("status")
      .then((value) => {
        if (active) setStatus(value);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  if (!status?.available || (!status.googleEnabled && !status.appleEnabled))
    return null;
  return (
    <p className="mt-4 text-center text-xs leading-5 text-foreground-muted">
      {status.google?.enabled ? (
        t("bookingHint")
      ) : status.appleEnabled && status.apple.active ? (
        t("appleBookingHint")
      ) : (
        <Link
          href="/account?section=calendar"
          className="text-accent underline underline-offset-4"
        >
          {t("connectHint")}
        </Link>
      )}
    </p>
  );
}
