import "server-only";
import { getCurrentUserRole } from "@/lib/auth/customer";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  resolveManagedAppointment,
  isValidManagementToken,
} from "@/lib/appointments/management";
import { getBusinessSettings } from "@/lib/admin/runtime-settings";
import { businessAddress } from "@/lib/business/identity";
import { createTranslator } from "next-intl";
import en from "../../../messages/en.json";
import de from "../../../messages/de.json";
import { customerInput, customerError, customerJson } from "./http";
import { isCalendarId } from "./config";
import { verifiedCustomer, ccRpc, calendarSettings } from "./store";
import {
  readCalendarContext,
  readCustomerCalendarStatus,
  hasUsableAutomaticCalendar,
} from "./status";
import { individualAppointmentCalendar } from "./ical";
import type { CustomerCalendarAppointment } from "./events";
const headers = {
  "Cache-Control": "private, no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'",
};
export async function appointmentCalendarExport(request: Request) {
  try {
    const body = await customerInput(request);
    if (
      Object.keys(body).some(
        (k) =>
          !["appointmentId", "managementToken", "action", "locale"].includes(k),
      ) ||
      !["status", "export"].includes(String(body.action)) ||
      !["en", "de"].includes(String(body.locale)) ||
      Object.prototype.hasOwnProperty.call(body, "appointmentId") ===
        Object.prototype.hasOwnProperty.call(body, "managementToken")
    )
      throw new Error("invalid_request");
    const { user, role } = await getCurrentUserRole(),
      db = createAdminClient();
    let appointment: CustomerCalendarAppointment & { booking_locale?: string };
    let customerId: string | undefined;
    if (Object.prototype.hasOwnProperty.call(body, "appointmentId")) {
      if (!isCalendarId(body.appointmentId)) throw new Error("invalid_request");
      if (!user) throw new Error("unauthenticated");
      if (role !== "customer" || !user.email_confirmed_at)
        throw new Error("forbidden");
      const customer = await verifiedCustomer(db, user.id);
      if ((await ccRpc(db, "cc_owner", { p_user: user.id })) !== customer.id)
        throw new Error("forbidden");
      customerId = customer.id;
      const { data, error } = await db
        .from("appointments")
        .select(
          "id,customer_id,service_id,start_at,end_at,status,created_at,updated_at,booking_reference,booking_locale",
        )
        .eq("id", body.appointmentId)
        .eq("customer_id", customer.id)
        .maybeSingle();
      if (error) throw new Error("storage");
      if (!data) throw new Error("forbidden");
      appointment = data;
    } else {
      if (
        typeof body.managementToken !== "string" ||
        !isValidManagementToken(body.managementToken)
      )
        throw new Error("forbidden");
      const managed = await resolveManagedAppointment(body.managementToken);
      if (!managed) throw new Error("forbidden");
      appointment = managed.appointment;
      if (appointment.customer_id) {
        const { data: linked, error } = await db
          .from("customers")
          .select("id,is_registered,profile_id")
          .eq("id", appointment.customer_id)
          .maybeSingle();
        if (error) throw new Error("storage");
        if (!linked) throw new Error("forbidden");
        if (linked.is_registered) {
          if (!user) throw new Error("unauthenticated");
          if (role !== "customer" || !user.email_confirmed_at)
            throw new Error("forbidden");
          const customer = await verifiedCustomer(db, user.id);
          if (
            customer.id !== appointment.customer_id ||
            (await ccRpc(db, "cc_owner", { p_user: user.id })) !== customer.id
          )
            throw new Error("forbidden");
          customerId = customer.id;
        }
      }
    }
    const eligible =
      appointment.status === "confirmed" &&
      Date.parse(appointment.start_at) > Date.now() &&
      Date.parse(appointment.end_at) > Date.parse(appointment.start_at);
    const { environment } = readCalendarContext(),
      settings = await calendarSettings(db, environment);
    let automatic: "google" | "apple" | null = null;
    if (customerId && user) {
      const status = await readCustomerCalendarStatus(db, customerId, user.id);
      if (hasUsableAutomaticCalendar(status))
        automatic = status.google?.enabled ? "google" : "apple";
    }
    if (body.action === "status")
      return customerJson({
        success: true,
        eligible,
        automatic,
        reminderMinutes: settings?.reminder_minutes ?? 0,
      });
    if (!eligible)
      return customerJson({ success: false, code: "ineligible" }, 409);
    if (automatic)
      return customerJson({ success: false, code: "automatic" }, 409);
    const { data: service, error } = await db
      .from("services")
      .select("name,name_de")
      .eq("id", appointment.service_id)
      .maybeSingle();
    if (error || !service?.name) throw new Error("storage");
    let locale =
      appointment.booking_locale === "en" || appointment.booking_locale === "de"
        ? appointment.booking_locale
        : (body.locale as "en" | "de");
    if (customerId) {
      const { data, error } = await db
        .from("customers")
        .select("preferred_locale")
        .eq("id", customerId)
        .eq("profile_id", user!.id)
        .maybeSingle();
      if (error) throw new Error("storage");
      if (data?.preferred_locale === "en" || data?.preferred_locale === "de")
        locale = data.preferred_locale;
    }
    const t = createTranslator({ locale, messages: locale === "en" ? en : de }),
      name =
        locale === "de" && service.name_de?.trim()
          ? service.name_de
          : service.name,
      business = await getBusinessSettings();
    const description = [
      t("calendarUx.eventIntro"),
      `${t("calendarUx.serviceLabel")}: ${name}`,
      ...(appointment.booking_reference
        ? [
            `${t("calendarUx.referenceLabel")}: ${appointment.booking_reference}`,
          ]
        : []),
    ].join("\n");
    return new Response(
      individualAppointmentCalendar(appointment, {
        locale,
        service: name,
        location: [
          business.businessName,
          ...businessAddress(business, locale),
        ].join(", "),
        description,
        reminder: settings?.reminder_minutes ?? 0,
      }),
      {
        headers: {
          ...headers,
          "Content-Type": "text/calendar; charset=utf-8",
          "Content-Disposition":
            'attachment; filename="1200-hairstudio-appointment.ics"',
        },
      },
    );
  } catch (error) {
    const response = customerError(error);
    for (const [key, value] of Object.entries(headers))
      response.headers.set(key, value);
    return response;
  }
}
