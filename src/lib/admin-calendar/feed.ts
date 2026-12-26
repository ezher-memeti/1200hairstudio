import "server-only";
import { createTranslator } from "next-intl";
import en from "../../../messages/en.json";
import de from "../../../messages/de.json";
import { createAdminClient } from "@/lib/supabase/admin";
import { rpc } from "@/lib/google-calendar/store";
import { hash, isCalendarId } from "@/lib/customer-calendar/config";
import { validSubscriptionToken } from "@/lib/customer-calendar/crypto";
import {
  foldCalendarLine,
  icalText,
  timestamp,
} from "@/lib/customer-calendar/ical";
import { feedHeaders as headers } from "@/lib/calendar/subscription";
import { adminFeedConfig } from "./config";

type Snapshot = {
  locale: "en" | "de";
  appointments: {
    id: string;
    start_at: string;
    end_at: string;
    updated_at: string;
    status: "confirmed" | "completed" | "no_show";
    service: string;
    booking_reference: string | null;
  }[];
};
export async function adminFeed(token: string) {
  const unavailable = () => new Response(null, { status: 404, headers });
  if (!validSubscriptionToken(token)) return unavailable();
  try {
    const { environment, testIds } = adminFeedConfig();
    const feed = await rpc<Snapshot | null>(
      createAdminClient(),
      "admin_calendar_feed",
      { p_hash: hash(token), p_environment: environment, p_test_ids: testIds },
    );
    if (!feed) return unavailable();
    const t = createTranslator({
      locale: feed.locale,
      messages: (feed.locale === "de" ? de : en).googleCalendar,
    });
    const lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//1200 HAIRSTUDIO//Studio Calendar//EN",
      "CALSCALE:GREGORIAN",
      "X-WR-CALNAME:1200 HAIRSTUDIO - Studio",
      "X-WR-TIMEZONE:Europe/Zurich",
    ];
    for (const a of feed.appointments) {
      if (!isCalendarId(a.id)) throw new Error("storage");
      const modified = timestamp(a.updated_at);
      // Match the single-appointment export's revision epoch.
      const sequence = Math.floor(Date.parse(a.updated_at) / 1000) - 1577836800;
      const ref =
        a.booking_reference && /^[A-Za-z0-9_-]{1,80}$/.test(a.booking_reference)
          ? ` — ${a.booking_reference}`
          : "";
      lines.push(
        "BEGIN:VEVENT",
        `UID:${a.id}@admin-calendar.1200hairstudio.ch`,
        `DTSTAMP:${modified}`,
        `LAST-MODIFIED:${modified}`,
        ...(sequence >= 0 && sequence <= 2147483647
          ? [`SEQUENCE:${sequence}`]
          : []),
        `DTSTART:${timestamp(a.start_at)}`,
        `DTEND:${timestamp(a.end_at)}`,
        `SUMMARY:${icalText(a.service + ref)}`,
        `DESCRIPTION:${icalText(t(a.status))}`,
        "LOCATION:1200 HAIRSTUDIO",
        "STATUS:CONFIRMED",
        "CLASS:PRIVATE",
        "TRANSP:OPAQUE",
        "END:VEVENT",
      );
    }
    lines.push("END:VCALENDAR");
    return new Response(lines.map(foldCalendarLine).join("\r\n") + "\r\n", {
      headers: {
        ...headers,
        "Content-Type": "text/calendar; charset=utf-8",
        "Content-Disposition": 'inline; filename="1200-studio.ics"',
      },
    });
  } catch {
    return new Response(null, {
      status: 503,
      headers: { ...headers, "Retry-After": "60" },
    });
  }
}
