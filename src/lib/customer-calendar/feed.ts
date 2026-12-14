import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { getBusinessSettings } from "@/lib/admin/runtime-settings";
import { businessAddress } from "@/lib/business/identity";
import { createTranslator } from "next-intl";
import en from "../../../messages/en.json";
import de from "../../../messages/de.json";
import {
  customerCalendarConfiguration,
  hash,
  type ReminderMinutes,
} from "./config";
import { validSubscriptionToken } from "./crypto";
import { ccRpc } from "./store";
import { customerCalendarFeed } from "./ical";
import type { CalendarDisplay, CustomerCalendarAppointment } from "./events";
const headers = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'",
  "X-Content-Type-Options": "nosniff",
};
export async function customerFeed(token: string) {
  const unavailable = () => new Response(null, { status: 404, headers });
  try {
    if (!validSubscriptionToken(token)) return unavailable();
    const config = customerCalendarConfiguration();
    if (!config) return unavailable();
    const db = createAdminClient(),
      args = {
        p_hash: hash(token),
        p_environment: config.environment,
        p_customers: config.testCustomers,
      };
    type Owner = {
      customer_id: string;
      locale: "en" | "de";
      subscription_updated_at: string;
      settings_updated_at: string;
      revision: number;
      reminder_minutes: ReminderMinutes;
    };
    const owner = await ccRpc<Owner | null>(db, "cc_feed_owner", args);
    if (!owner) return unavailable();
    let query = db
      .from("appointments")
      .select(
        "id,customer_id,service_id,start_at,end_at,status,created_at,updated_at,booking_reference",
      )
      .eq("customer_id", owner.customer_id)
      .in("status", ["confirmed", "completed", "no_show"])
      .gte("end_at", new Date(Date.now() - 90 * 86400000).toISOString())
      .order("start_at")
      .limit(5001);
    if (config.environment !== "production")
      query = query.in("id", config.testIds);
    const { data: rows, error } = await query;
    if (error) throw new Error("storage");
    if ((rows?.length ?? 0) > 5000) throw new Error("capacity");
    const ids = [...new Set((rows ?? []).map((a) => a.service_id))],
      services = ids.length
        ? await db.from("services").select("id,name,name_de").in("id", ids)
        : { data: [], error: null };
    if (services.error) throw new Error("storage");
    const byService = new Map((services.data ?? []).map((s) => [s.id, s]));
    const business = await getBusinessSettings(),
      t = createTranslator({
        locale: owner.locale,
        messages: owner.locale === "en" ? en : de,
      });
    const entries = (rows ?? []).map((a) => {
      const service = byService.get(a.service_id);
      if (!service) throw new Error("storage");
      const display: CalendarDisplay = {
        locale: owner.locale,
        service:
          owner.locale === "de" && service.name_de?.trim()
            ? service.name_de
            : service.name,
        location: [
          business.businessName,
          ...businessAddress(business, owner.locale),
        ].join(", "),
        description: `${t("customerCalendar.eventDescription")}\n${config.origin}/${owner.locale}/account`,
        reminder: owner.reminder_minutes,
      };
      return { appointment: a as CustomerCalendarAppointment, display };
    });
    const latest = await ccRpc<Owner | null>(db, "cc_feed_owner", args);
    if (!latest) return unavailable();
    if (
      latest.revision !== owner.revision ||
      latest.customer_id !== owner.customer_id
    )
      return new Response(null, {
        status: 503,
        headers: { ...headers, "Retry-After": "60" },
      });
    const modified = new Date(
      Math.max(
        Date.parse(owner.subscription_updated_at),
        Date.parse(owner.settings_updated_at),
      ),
    ).toISOString();
    return new Response(
      customerCalendarFeed(
        entries,
        owner.customer_id,
        modified,
        owner.revision,
      ),
      {
        headers: {
          ...headers,
          "Content-Type": "text/calendar; charset=utf-8",
          "Content-Disposition": 'inline; filename="1200-hairstudio.ics"',
        },
      },
    );
  } catch {
    return new Response(null, {
      status: 503,
      headers: { ...headers, "Retry-After": "60" },
    });
  }
}
