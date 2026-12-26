import "server-only";
import {
  eligibleCustomerAppointment,
  type CalendarDisplay,
  type CustomerCalendarAppointment,
} from "./events";
import { isCalendarId, REMINDER_MINUTES } from "./config";
// RFC 5545 TEXT escaping, UTF-8 octet-aware folding and CRLF. No client input is a property name.
export function icalText(value: string) {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
}
export function foldCalendarLine(value: string) {
  let line = "",
    bytes = 0;
  const lines: string[] = [];
  for (const character of value) {
    const size = Buffer.byteLength(character, "utf8");
    if (bytes + size > 75) {
      lines.push(line);
      line = " ";
      bytes = 1;
    }
    line += character;
    bytes += size;
  }
  lines.push(line);
  return lines.join("\r\n");
}
export function timestamp(value: string) {
  if (!Number.isFinite(Date.parse(value)))
    throw new Error("invalid_calendar_date");
  return new Date(value)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
}
export function customerCalendarFeed(
  entries: {
    appointment: CustomerCalendarAppointment;
    display: CalendarDisplay;
  }[],
  customer: string,
  settingsModifiedAt: string,
  sequence: number,
  now = new Date(),
) {
  if (
    !isCalendarId(customer) ||
    !Number.isSafeInteger(sequence) ||
    sequence < 1 ||
    sequence > 2147483647
  )
    throw new Error("ineligible");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//1200 HAIRSTUDIO//Customer Calendar//EN",
    "CALSCALE:GREGORIAN",
    "X-WR-CALNAME:1200 HAIRSTUDIO",
    "X-WR-TIMEZONE:Europe/Zurich",
  ];
  for (const { appointment: a, display } of entries) {
    if (
      a.customer_id !== customer ||
      !isCalendarId(a.id) ||
      !eligibleCustomerAppointment(a) ||
      !REMINDER_MINUTES.includes(display.reminder)
    )
      throw new Error("ineligible");
    const modified = new Date(
      Math.max(Date.parse(a.updated_at), Date.parse(settingsModifiedAt)),
    ).toISOString();
    lines.push(
      "BEGIN:VEVENT",
      `UID:${a.id}@customer-calendar.1200hairstudio.ch`,
      `DTSTAMP:${timestamp(modified)}`,
      `LAST-MODIFIED:${timestamp(modified)}`,
      `SEQUENCE:${sequence}`,
      `DTSTART:${timestamp(a.start_at)}`,
      `DTEND:${timestamp(a.end_at)}`,
      `SUMMARY:${icalText(display.service)}`,
      `LOCATION:${icalText(display.location)}`,
      `DESCRIPTION:${icalText(display.description)}`,
      "STATUS:CONFIRMED",
      "CLASS:PRIVATE",
      "TRANSP:OPAQUE",
    );
    if (
      display.reminder > 0 &&
      a.status === "confirmed" &&
      Date.parse(a.start_at) > now.getTime()
    )
      lines.push(
        "BEGIN:VALARM",
        "ACTION:DISPLAY",
        `TRIGGER:-PT${display.reminder}M`,
        `DESCRIPTION:${icalText(display.service)}`,
        "END:VALARM",
      );
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(foldCalendarLine).join("\r\n") + "\r\n";
}

// One-time import, deliberately separate from the automatic subscription lifecycle.
export function individualAppointmentCalendar(
  appointment: CustomerCalendarAppointment,
  display: CalendarDisplay,
  now = new Date(),
) {
  if (
    !isCalendarId(appointment.id) ||
    appointment.status !== "confirmed" ||
    !eligibleCustomerAppointment(appointment) ||
    Date.parse(appointment.start_at) <= now.getTime() ||
    !REMINDER_MINUTES.includes(display.reminder)
  )
    throw new Error("ineligible");
  const sequence =
    Math.floor(Date.parse(appointment.updated_at) / 1000) - 1577836800;
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//1200 HAIRSTUDIO//Appointment//EN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${appointment.id}@customer-calendar.1200hairstudio.ch`,
    `DTSTAMP:${timestamp(now.toISOString())}`,
    `LAST-MODIFIED:${timestamp(appointment.updated_at)}`,
    ...(Number.isSafeInteger(sequence) &&
    sequence >= 0 &&
    sequence <= 2147483647
      ? [`SEQUENCE:${sequence}`]
      : []),
    `DTSTART:${timestamp(appointment.start_at)}`,
    `DTEND:${timestamp(appointment.end_at)}`,
    `SUMMARY:${icalText(`1200 HAIRSTUDIO — ${display.service}`)}`,
    `LOCATION:${icalText(display.location)}`,
    `DESCRIPTION:${icalText(display.description)}`,
    "STATUS:CONFIRMED",
    "CLASS:PRIVATE",
    "TRANSP:OPAQUE",
  ];
  if (display.reminder > 0)
    lines.push(
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      `TRIGGER:-PT${display.reminder % 60 === 0 ? `${display.reminder / 60}H` : `${display.reminder}M`}`,
      `DESCRIPTION:${icalText(display.service)}`,
      "END:VALARM",
    );
  lines.push("END:VEVENT", "END:VCALENDAR");
  return lines.map(foldCalendarLine).join("\r\n") + "\r\n";
}
