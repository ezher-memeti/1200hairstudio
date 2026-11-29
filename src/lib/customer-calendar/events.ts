import "server-only";
import type { calendar_v3 } from "googleapis";
import { hash, REMINDER_MINUTES, type ReminderMinutes } from "./config";
export type CustomerCalendarAppointment = {
  id: string;
  customer_id: string | null;
  service_id: string;
  start_at: string;
  end_at: string;
  status: string;
  created_at: string;
  updated_at: string;
  booking_reference?: string | null;
};
export type CalendarDisplay = {
  locale: "en" | "de";
  service: string;
  location: string;
  description: string;
  reminder: ReminderMinutes;
};
export function customerEventId(
  integration: string,
  appointment: string,
  generation: number,
) {
  return `c${hash(`1200-customer-calendar-v1:${integration}:${appointment}:${generation}`)}`;
}
export function customerCalendarMarker(integration: {
  id: string;
  customer_id: string;
  environment: string;
}) {
  return `[1200-customer-calendar:${integration.id}:${hash(`${integration.environment}:${integration.customer_id}`).slice(0, 24)}]`;
}
export function ownsCustomerEvent(
  event: calendar_v3.Schema$Event,
  integration: string,
  customer: string,
  appointment: string,
) {
  const p = event.extendedProperties?.private;
  return (
    p?.application === "1200hairstudio-customer" &&
    p.integration === integration &&
    p.customer === customer &&
    p.appointment === appointment &&
    p.schema === "1"
  );
}
export function eligibleCustomerAppointment(a: CustomerCalendarAppointment) {
  return (
    ["confirmed", "completed", "no_show"].includes(a.status) &&
    Number.isFinite(Date.parse(a.start_at)) &&
    Number.isFinite(Date.parse(a.end_at)) &&
    Date.parse(a.end_at) > Date.parse(a.start_at)
  );
}
export function customerEvent(
  a: CustomerCalendarAppointment,
  display: CalendarDisplay,
  integration: { id: string; customer_id: string },
  now = Date.now(),
): calendar_v3.Schema$Event {
  if (
    !eligibleCustomerAppointment(a) ||
    a.customer_id !== integration.customer_id ||
    !REMINDER_MINUTES.includes(display.reminder)
  )
    throw new Error("ineligible");
  const clean = (value: string) =>
    value.replace(/[\r\n\x00-\x1f]/g, " ").slice(0, 200);
  const remind =
    display.reminder > 0 &&
    a.status === "confirmed" &&
    Date.parse(a.start_at) > now;
  return {
    summary: clean(display.service),
    location: clean(display.location),
    description: display.description,
    visibility: "private",
    transparency: "opaque",
    attendees: [],
    recurrence: [],
    start: {
      dateTime: new Date(a.start_at).toISOString(),
      timeZone: "Europe/Zurich",
    },
    end: {
      dateTime: new Date(a.end_at).toISOString(),
      timeZone: "Europe/Zurich",
    },
    reminders: {
      useDefault: false,
      overrides: remind ? [{ method: "popup", minutes: display.reminder }] : [],
    },
    extendedProperties: {
      private: {
        application: "1200hairstudio-customer",
        integration: integration.id,
        customer: integration.customer_id,
        appointment: a.id,
        schema: "1",
      },
    },
  };
}
export function customerManagedHash(event: calendar_v3.Schema$Event) {
  return hash(
    JSON.stringify({
      summary: event.summary,
      location: event.location,
      description: event.description,
      visibility: event.visibility,
      transparency: event.transparency,
      start: event.start?.dateTime
        ? new Date(event.start.dateTime).toISOString()
        : null,
      end: event.end?.dateTime
        ? new Date(event.end.dateTime).toISOString()
        : null,
      startZone: event.start?.timeZone,
      endZone: event.end?.timeZone,
      reminders: event.reminders,
      attendees: event.attendees?.length ?? 0,
      recurrence: event.recurrence?.length ?? 0,
      ownership: event.extendedProperties?.private,
    }),
  );
}
