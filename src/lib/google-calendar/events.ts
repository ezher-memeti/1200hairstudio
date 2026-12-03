import "server-only";
import { createTranslator } from "next-intl";
import type { calendar_v3 } from "googleapis";
import en from "../../../messages/en.json";
import de from "../../../messages/de.json";
import { getZurichDateKeyFromIso } from "@/lib/appointments/date-utils";
import { digest } from "./config";
import type { CalendarAppointment, CalendarIntegration } from "./types";
export function eventId(integration: string, appointment: string, generation: number) { return `a${digest(`1200-calendar-v1:${integration}:${appointment}:${generation}`)}`; }
export function calendarMarker(integration: CalendarIntegration) { return `[1200hairstudio:${integration.id}:${digest(integration.environment).slice(0, 24)}]`; }
export function ownsEvent(event: calendar_v3.Schema$Event, integration: string, appointment: string) {
  const props = event.extendedProperties?.private;
  return props?.application === "1200hairstudio" && props.integration === integration && props.appointment === appointment && props.schema === "1";
}
function customerLabel(name: string | null) {
  if (!name || !/^[\p{L}\p{M}'’ -]{1,120}$/u.test(name)) return "";
  const parts = name.trim().split(/\s+/);
  return parts[0] ? `${parts[0]}${parts.length > 1 ? ` ${[...parts.at(-1)!][0]}.` : ""}` : "";
}
export function appointmentEvent(integration: CalendarIntegration, appointment: CalendarAppointment, service: { name: string; name_de?: string | null }, customerName: string | null, origin: string): calendar_v3.Schema$Event {
  const locale = integration.event_locale;
  const t = createTranslator({ locale, messages: locale === "de" ? de.googleCalendar : en.googleCalendar });
  const serviceName = (locale === "de" && service.name_de?.trim() ? service.name_de : service.name).replace(/[\r\n\x00-\x1f]/g, " ").slice(0, 160);
  const name = integration.include_customer_name ? customerLabel(customerName || appointment.customer_name || appointment.guest_name) : "";
  const status = ["confirmed", "completed", "no_show"].includes(appointment.status) ? appointment.status as "confirmed" | "completed" | "no_show" : "confirmed";
  const reference = appointment.booking_reference && /^[A-Za-z0-9_-]{1,80}$/.test(appointment.booking_reference) ? appointment.booking_reference : null;
  return {
    summary: `${serviceName}${name ? ` — ${name}` : ""}${status === "no_show" ? ` (${t("no_show")})` : ""}`,
    description: [ `${t("eventService")}: ${serviceName}`, ...(reference ? [`${t("eventReference")}: ${reference}`] : []), `${t("eventStatus")}: ${t(status)}`, "", `${t("eventManage")}:`, `${origin}/${locale}/admin/appointments?view=day&date=${getZurichDateKeyFromIso(appointment.start_at)}&appointmentId=${appointment.id}` ].join("\n"),
    location: "1200 HAIRSTUDIO", visibility: "private", transparency: "opaque", attendees: [], recurrence: [],
    start: { dateTime: new Date(appointment.start_at).toISOString(), timeZone: "Europe/Zurich" },
    end: { dateTime: new Date(appointment.end_at).toISOString(), timeZone: "Europe/Zurich" },
    extendedProperties: { private: { application: "1200hairstudio", appointment: appointment.id, integration: integration.id, schema: "1" } },
  };
}
export function managedHash(event: calendar_v3.Schema$Event) {
  const instant = (value?: string | null) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : "";
  return digest(JSON.stringify({ summary: event.summary, description: event.description, location: event.location, visibility: event.visibility, transparency: event.transparency, attendees: event.attendees?.length ?? 0, recurrence: event.recurrence?.length ?? 0,
    start: instant(event.start?.dateTime), end: instant(event.end?.dateTime), startZone: event.start?.timeZone, endZone: event.end?.timeZone,
    props: Object.entries(event.extendedProperties?.private ?? {}).filter(([k]) => ["application", "appointment", "integration", "schema"].includes(k)).sort(([a],[b]) => a.localeCompare(b)) }));
}
