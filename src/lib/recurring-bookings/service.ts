import { safeLogDetails } from "@/lib/logging";
import { publicBookingModeError } from "@/lib/site-mode-booking";
import { notificationLocale } from "@/i18n/config";
import "server-only";

import { getUtcIsoForZurichDateTime } from "@/lib/appointments/availability";
import { createBookingCredentials } from "@/lib/appointments/management";
import { getAvailableSlots } from "@/lib/public/available-slots";
import { createAdminClient } from "@/lib/supabase/admin";
import { generateRecurringDates, weekdayForDateKey } from "@/lib/recurring-bookings/generator";
import { RECURRING_FREQUENCIES, type RecurringBookingInput, type RecurringBookingRecord, type RecurringBookingTemplate, type RecurringOccurrencePreview, type RecurringRemovalPreview } from "@/lib/recurring-bookings/types";
import { getRuntimeSettings } from "@/lib/admin/runtime-settings";
import { getOpenBusinessWeekdays } from "@/lib/public/business-hours-utils";
import { addDaysToDateKey, getCurrentZurichDateTime, getWeekdayNumber, parseDateKey } from "@/lib/public/booking-availability-utils";
import { sendRecurringBookingConfirmationEmail, sendRecurringBookingPausedEmail, sendRecurringBookingRemovedEmail, sendRecurringBookingResumedEmail, type RecurringEmailDetails } from "@/lib/email/recurring";
import { APPOINTMENT_FINANCIAL_HISTORY_MESSAGE, getProtectedAppointmentIds, isAppointmentForeignKeyError } from "@/lib/appointments/deletion-protection";
import { randomUUID } from "node:crypto";

function validateInput(input: RecurringBookingInput) {
  if (!input.serviceId || !RECURRING_FREQUENCIES.includes(input.frequency) || input.weekday < 1 || input.weekday > 7 || !/^\d{2}:\d{2}$/.test(input.startTime) || !/^\d{4}-\d{2}-\d{2}$/.test(input.startsOn) || !input.endsOn || !/^\d{4}-\d{2}-\d{2}$/.test(input.endsOn)) throw new Error("Complete all recurring booking fields, including an end date.");
  if (input.endsOn < input.startsOn) throw new Error("End date must be after the start date.");
}

function zurichTime(iso: string) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Zurich", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
}

async function getRecurringEmailDetails(series: RecurringBookingRecord): Promise<RecurringEmailDetails | null> {
  const admin = createAdminClient();
  const [{ data: customer }, { data: service }, { data: appointments }] = await Promise.all([
    admin.from("customers").select("full_name,email").eq("id", series.customer_id).maybeSingle(),
    admin.from("services").select("name,name_de").eq("id", series.service_id).maybeSingle(),
    admin.from("appointments").select("start_at").eq("recurring_booking_id", series.id).eq("status", "confirmed").gt("start_at", new Date().toISOString()).order("start_at", { ascending: true }),
  ]);
  if (!customer?.email || !service || !series.ends_on) return null;
  return { to: customer.email, customerId: series.customer_id, recurringBookingId: series.id, customerName: customer.full_name, serviceName: service.name, serviceNameDe: service.name_de, frequency: series.frequency, weekday: series.weekday, startTime: series.start_time.slice(0, 5), startsOn: series.starts_on, endsOn: series.ends_on, reservedCount: appointments?.length ?? 0, upcomingAppointments: (appointments ?? []).map((appointment) => ({ startAt: appointment.start_at })) };
}

async function sendRecurringNotification(event: "paused" | "resumed" | "removed", details: RecurringEmailDetails | null) {
  if (!details) return;
  const { notifications } = await getRuntimeSettings();
  const enabled = event === "removed" || event === "paused" ? notifications.cancellationEmail : notifications.rescheduleEmail;
  if (!enabled) return;
  try {
    if (event === "paused") await sendRecurringBookingPausedEmail(details);
    else if (event === "resumed") await sendRecurringBookingResumedEmail(details);
    else await sendRecurringBookingRemovedEmail(details);
  } catch (error) {
    console.error("RECURRING BOOKING EMAIL ERROR", safeLogDetails({ event, error }));
  }
}

export async function getRecurringOpenBusinessWeekdays() {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("business_hours")
    .select("day_of_week,is_closed,open_time,close_time")
    .order("day_of_week", { ascending: true });
  if (error) throw new Error("Unable to load studio working days.");
  return getOpenBusinessWeekdays(data ?? []);
}

function addMonthsToDateKey(dateKey: string, months: number) {
  const [year, month, day] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1 + months, day)).toISOString().slice(0, 10);
}

export async function buildRecurringBookingTemplate(seriesId: string): Promise<RecurringBookingTemplate> {
  const admin = createAdminClient();
  const { data: series, error } = await admin.from("recurring_bookings").select("customer_id,service_id,frequency,weekday,start_time,starts_on,ends_on").eq("id", seriesId).maybeSingle();
  if (error || !series) throw new Error("Recurring booking not found.");
  const today = getCurrentZurichDateTime().dateKey;
  const todayDate = parseDateKey(today);
  if (!todayDate) throw new Error("Unable to calculate a new recurring start date.");
  const startsOn = addDaysToDateKey(today, (series.weekday - getWeekdayNumber(todayDate) + 7) % 7);
  const knownDuration = ([3, 6, 12] as const).find((months) => series.ends_on === addMonthsToDateKey(series.starts_on, months));
  const oldStartMs = new Date(`${series.starts_on}T12:00:00Z`).getTime();
  const oldEndMs = series.ends_on ? new Date(`${series.ends_on}T12:00:00Z`).getTime() : oldStartMs;
  const durationDays = Math.max(1, Math.round((oldEndMs - oldStartMs) / 86_400_000));
  const durationChoice = knownDuration ? String(knownDuration) as "3" | "6" | "12" : "custom";
  return {
    customerId: series.customer_id,
    serviceId: series.service_id,
    frequency: series.frequency,
    weekday: series.weekday || 7,
    startTime: series.start_time.slice(0, 5),
    startsOn,
    endsOn: knownDuration ? addMonthsToDateKey(startsOn, knownDuration) : addDaysToDateKey(startsOn, durationDays),
    durationChoice,
  };
}

export async function previewRecurringBooking(input: RecurringBookingInput, options?: { enforceCustomerPolicy?: boolean; fromDate?: string | null }) {
  validateInput(input);
  const openWeekdays = await getRecurringOpenBusinessWeekdays();
  if (!openWeekdays.includes(input.weekday)) throw new Error("Choose one of the studio's regular working days.");
  const dates = generateRecurringDates({ startsOn: input.startsOn, endsOn: input.endsOn!, frequency: input.frequency, weekday: input.weekday, fromDate: options?.fromDate });
  const occurrences = await Promise.all(dates.map(async (occurrenceDate): Promise<RecurringOccurrencePreview> => {
    const slots = await getAvailableSlots(input.serviceId, occurrenceDate, {
      enforceCustomerPolicy: options?.enforceCustomerPolicy === true,
      bookingContext: "recurring",
    });
    const slot = slots.find((candidate) => zurichTime(candidate.slot_start) === input.startTime);
    if (slot) return { occurrenceDate, startAt: slot.slot_start, endAt: slot.slot_end, available: true, reason: null };
    const startAt = getUtcIsoForZurichDateTime(occurrenceDate, input.startTime);
    return { occurrenceDate, startAt, endAt: startAt, available: false, reason: "Time unavailable or studio closed" };
  }));
  return { occurrences };
}

async function applySeries(id: string, action: string, source: "admin" | "customer", template: object = {}, slots: object[] = []) {
  const { data, error } = await createAdminClient().rpc("series_apply", {
    p_id: id, p_action: action, p_source: source, p_template: template, p_slots: slots,
  });
  if (error || !data) throw new Error(error?.message ?? "Unable to update recurring booking.");
  return data as RecurringBookingRecord;
}

async function generateOccurrences(id: string, input: RecurringBookingInput & {customerId: string}, source: "admin" | "customer", action: "created" | "resumed", fromDate?: string) {
  const admin = createAdminClient();
  const { data: customer, error } = await admin.from("customers").select("preferred_locale").eq("id", input.customerId).single();
  if (error || !customer) throw new Error("Customer is unavailable.");
  const locale = notificationLocale(customer.preferred_locale,undefined);
  const preview = await previewRecurringBooking(input, { fromDate, enforceCustomerPolicy: source === "customer" });
  const slots = preview.occurrences.map(slot => {
    if (!slot.available) return slot;
    const credentials = createBookingCredentials();
    return { ...slot, reference: credentials.bookingReference, hash: credentials.managementTokenHash, encrypted: credentials.encryptedManagementToken };
  });
  const series = await applySeries(id, action, source, {customer_id: input.customerId, service_id: input.serviceId, starts_on: input.startsOn,
    ends_on: input.endsOn, frequency: input.frequency, weekday: input.weekday, start_time: input.startTime, locale}, slots);
  return { series, preview };
}

export async function createRecurringBookingSeries(input: RecurringBookingInput & { customerId: string }, bookingSource: "admin" | "customer") {
  if (bookingSource === "customer") {
    const modeError = await publicBookingModeError();
    if (modeError) throw new Error(modeError);
  }
  validateInput(input);
  if (weekdayForDateKey(input.startsOn) !== input.weekday) throw new Error("Starting date must match the selected weekday.");
  const {series, preview} = await generateOccurrences(input.requestId ?? randomUUID(), input, bookingSource, "created");
  try {
    const [details, runtimeSettings] = await Promise.all([
      getRecurringEmailDetails(series as RecurringBookingRecord),
      getRuntimeSettings(),
    ]);
    const reserved = preview.occurrences.filter((occurrence) => occurrence.available);
    if (runtimeSettings.notifications.bookingConfirmationEmail && details) {
      await sendRecurringBookingConfirmationEmail({ ...details, reservedCount: reserved.length, conflictCount: preview.occurrences.length - reserved.length, upcomingAppointments: reserved.map((occurrence) => ({ startAt: occurrence.startAt })) });
    }
  } catch (notificationError) {
    console.error("RECURRING BOOKING SUMMARY EMAIL ERROR", safeLogDetails({ recurringBookingId: series.id, error: notificationError }));
  }
  return { series: series as RecurringBookingRecord, ...preview };
}

export async function setRecurringBookingState(seriesId: string, action: "pause" | "resume" | "cancel", bookingSource: "admin" | "customer") {
  const admin = createAdminClient();
  const { data: existingSeries } = await admin.from("recurring_bookings").select("*").eq("id", seriesId).maybeSingle();
  if (!existingSeries) throw new Error("Recurring booking not found.");
  const emailDetails = await getRecurringEmailDetails(existingSeries as RecurringBookingRecord);
  const data = action === "resume"
    ? (await generateOccurrences(seriesId, {customerId:existingSeries.customer_id, serviceId:existingSeries.service_id,
        frequency:existingSeries.frequency, weekday:existingSeries.weekday || 7, startTime:existingSeries.start_time.slice(0,5),
        startsOn:existingSeries.starts_on, endsOn:existingSeries.ends_on}, bookingSource, "resumed", getCurrentZurichDateTime().dateKey)).series
    : await applySeries(seriesId, action === "pause" ? "paused" : "cancelled", bookingSource);
  if (action === "resume") {
    await sendRecurringNotification("resumed", await getRecurringEmailDetails(data as RecurringBookingRecord));
  } else if (action === "pause") {
    await sendRecurringNotification("paused", emailDetails);
  }
  return data as RecurringBookingRecord;
}

export async function rescheduleSeriesTime(seriesId: string, time: string, source: "admin" | "customer") {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error("Invalid time.");
  const db = createAdminClient();
  const {data:rows,error} = await db.from("appointments").select("id,service_id,recurring_occurrence_date,start_at")
    .eq("recurring_booking_id", seriesId).eq("status","confirmed").gt("start_at",new Date().toISOString());
  if (error || !rows?.length) throw new Error("No upcoming appointments.");
  const slots = await Promise.all(rows.map(async row => {
    const day = new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Zurich",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(row.start_at));
    const options = await getAvailableSlots(row.service_id,day,{excludeAppointmentId:row.id,enforceCustomerPolicy:source==="customer",bookingContext:"recurring"});
    const slot = options.find(candidate=>zurichTime(candidate.slot_start)===time);
    if (!slot) throw new Error("Time unavailable for one or more occurrences.");
    return {occurrenceDate:row.recurring_occurrence_date,previousStart:row.start_at,startAt:slot.slot_start,endAt:slot.slot_end};
  }));
  await applySeries(seriesId,"rescheduled",source,{start_time:time},slots);
}

async function getProtectedRecurringAppointmentIds(appointmentIds: string[]) {
  const admin = createAdminClient();
  return getProtectedAppointmentIds(admin, appointmentIds);
}

async function getRecurringRemovalCandidates(seriesId: string) {
  const admin = createAdminClient();
  const now = new Date().toISOString();
  const { data, error } = await admin
    .from("appointments")
    .select("id,status,start_at")
    .eq("recurring_booking_id", seriesId)
    .gt("start_at", now)
    .neq("status", "completed");
  if (error) throw new Error("Unable to inspect future recurring appointments.");
  const appointments = data ?? [];
  const protectedIds = await getProtectedRecurringAppointmentIds(appointments.map((appointment) => appointment.id));
  const removableIds = appointments.filter((appointment) => !protectedIds.has(appointment.id)).map((appointment) => appointment.id);
  return { appointments, removableIds, protectedIds };
}

export async function previewRecurringBookingRemoval(seriesId: string): Promise<RecurringRemovalPreview> {
  const { appointments, removableIds, protectedIds } = await getRecurringRemovalCandidates(seriesId);
  return {
    futureAppointments: appointments.length,
    removableAppointments: removableIds.length,
    protectedAppointments: protectedIds.size,
  };
}

export async function removeRecurringAppointmentOccurrence(appointmentId: string) {
  const admin = createAdminClient();
  const { data: appointment, error } = await admin
    .from("appointments")
    .select("id,status,start_at,recurring_booking_id")
    .eq("id", appointmentId)
    .maybeSingle();
  if (error || !appointment?.recurring_booking_id) throw new Error("Recurring appointment not found.");
  if (appointment.status === "completed" || new Date(appointment.start_at).getTime() <= Date.now()) {
    throw new Error("Past or completed appointments cannot be removed.");
  }
  const protectedIds = await getProtectedRecurringAppointmentIds([appointment.id]);
  if (protectedIds.has(appointment.id)) throw new Error(APPOINTMENT_FINANCIAL_HISTORY_MESSAGE);
  const { data: deleted, error: deleteError } = await admin
    .from("appointments")
    .delete()
    .eq("id", appointment.id)
    .select("id")
    .maybeSingle();
  if (deleteError) {
    if (isAppointmentForeignKeyError(deleteError)) {
      console.error("RECURRING APPOINTMENT DELETE BLOCKED BY FOREIGN KEY:", safeLogDetails(deleteError));
      throw new Error(APPOINTMENT_FINANCIAL_HISTORY_MESSAGE);
    }
    console.error("RECURRING APPOINTMENT DELETE ERROR:", safeLogDetails(deleteError));
    throw new Error("Unable to remove this appointment.");
  }
  if (!deleted) throw new Error("Unable to remove this appointment.");
  return { appointmentId: deleted.id, recurringBookingId: appointment.recurring_booking_id };
}

export async function removeRecurringBookingSeries(seriesId: string, source: "admin" | "customer") {
  const admin = createAdminClient();
  const { data: series, error: seriesError } = await admin.from("recurring_bookings").select("*").eq("id", seriesId).maybeSingle();
  if (seriesError || !series) throw new Error("Recurring booking not found.");
  const emailDetails = await getRecurringEmailDetails(series as RecurringBookingRecord);
  const preview = await previewRecurringBookingRemoval(seriesId);
  const { removableIds, protectedIds } = await getRecurringRemovalCandidates(seriesId);
  const now = new Date().toISOString();
  await applySeries(seriesId, "cancelled", source);
  if (removableIds.length) {
    const { error: deleteError } = await admin.from("appointments").delete().in("id", removableIds);
    if (deleteError) throw new Error("The series was stopped, but its future appointments could not all be removed.");
  }
  if (protectedIds.size) {
    const { error: preserveError } = await admin
      .from("appointments")
      .update({ status: "cancelled", cancelled_at: now, updated_at: now })
      .in("id", Array.from(protectedIds));
    if (preserveError) throw new Error("Protected future appointments could not be removed from the active schedule.");
  }
  const currentDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const { error: conflictError } = await admin
    .from("recurring_booking_conflicts")
    .delete()
    .eq("recurring_booking_id", seriesId)
    .gte("occurrence_date", currentDate)
    .eq("status", "unresolved");
  if (conflictError) throw new Error("The series was removed, but future conflict records could not be cleared.");
  await sendRecurringNotification("removed", emailDetails ? { ...emailDetails, removedCount: preview.futureAppointments } : null);
  return preview;
}

export async function getRecurringBookings(customerId?: string, ids?: string[]) {
  const admin = createAdminClient();
  let query = admin.from("recurring_bookings").select("*").order("created_at", { ascending: false });
  if (customerId) query = query.eq("customer_id", customerId);
  if (ids) query = query.in("id", ids);
  const { data, error } = await query;
  if (error) throw error;
  const rows = (data ?? []) as RecurringBookingRecord[];
  const serviceIds = Array.from(new Set(rows.map((row) => row.service_id)));
  const customerIds = Array.from(new Set(rows.map((row) => row.customer_id)));
  const [{ data: services }, { data: customers }, { data: appointments }] = await Promise.all([
    serviceIds.length ? admin.from("services").select("id,name").in("id", serviceIds) : Promise.resolve({ data: [] }),
    customerIds.length ? admin.from("customers").select("id,full_name").in("id", customerIds) : Promise.resolve({ data: [] }),
    rows.length ? admin.from("appointments").select("recurring_booking_id,start_at").in("recurring_booking_id", rows.map((row) => row.id)).eq("status", "confirmed").gt("start_at", new Date().toISOString()).order("start_at", { ascending: true }) : Promise.resolve({ data: [] }),
  ]);
  const serviceNames = new Map((services ?? []).map((row) => [row.id, row.name]));
  const customerNames = new Map((customers ?? []).map((row) => [row.id, row.full_name]));
  const nextBySeries = new Map<string, string>();
  for (const appointment of appointments ?? []) if (appointment.recurring_booking_id && !nextBySeries.has(appointment.recurring_booking_id)) nextBySeries.set(appointment.recurring_booking_id, appointment.start_at);
  return rows.map((row) => ({ ...row, weekday: row.weekday || 7, service_name: serviceNames.get(row.service_id) ?? "Service", customer_name: customerNames.get(row.customer_id) ?? "Customer", next_appointment_at: nextBySeries.get(row.id) ?? null }));
}

export async function getRecurringBookingPage(customerId: string | undefined, request: import("@/lib/pagination").PageRequest, history: boolean) {
  const { readPage } = await import("@/lib/pagination/query");
  const { pageRange } = await import("@/lib/pagination");
  const admin = createAdminClient();
  const today = getCurrentZurichDateTime().dateKey;
  const result = await readPage<RecurringBookingRecord>(request, page => {
    let query = admin.from("recurring_bookings").select("*", { count: "exact" });
    if (customerId) query = query.eq("customer_id", customerId);
    if (history) query = query.or(`cancelled_at.not.is.null,status.not.in.(active,paused),ends_on.lt.${today}`);
    else query = query.is("cancelled_at", null).in("status", ["active","paused"]).or(`ends_on.is.null,ends_on.gte.${today}`);
    return query.order("created_at", { ascending: false }).order("id", { ascending: false }).range(...pageRange({ ...request, page }));
  });
  return { ...result, items: result.items.length ? await getRecurringBookings(customerId, result.items.map(row => row.id)) : [] };
}
