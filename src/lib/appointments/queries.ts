import { createClient } from "@/lib/supabase/server";
import {
  getAdminIdentitySets,
  getNonAdminCustomerProfileFilter,
  isAdminCustomerIdentity,
} from "@/lib/customers/admin-filter";
import type { CustomerRecord } from "@/lib/customers/types";
import type { ServiceRecord } from "@/lib/services/types";
import {
  addMinutesToTime,
  formatZurichDate,
  formatZurichTimeRange,
  getUtcIsoForZurichDateTime,
} from "@/lib/appointments/availability";
import type {
  AdminAppointmentDetail,
  AdminCustomerOption,
  AdminAppointmentSummary,
  AppointmentRecord,
  CustomerAppointmentSummary,
} from "@/lib/appointments/types";
import type { AvailabilityExceptionRecord } from "@/lib/availability-exceptions/types";
import type { BusinessHourRecord } from "@/lib/business-hours/types";

function addDaysToDateKey(dateKey: string, days: number) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const nextDate = new Date(year, month - 1, day + days, 12, 0, 0, 0);
  return `${nextDate.getFullYear()}-${String(nextDate.getMonth() + 1).padStart(
    2,
    "0",
  )}-${String(nextDate.getDate()).padStart(2, "0")}`;
}

// Retained ciphertext is an internal delivery detail, never a UI/report field.
function withoutManagementSecret(appointment: AppointmentRecord) {
  const copy = {...appointment} as AppointmentRecord & {encrypted_manage_token?: unknown};
  delete copy.encrypted_manage_token;
  return copy;
}

function formatAppointmentSummary(
  appointment: AppointmentRecord,
  serviceName: string,
  currentTimestamp: number,
): CustomerAppointmentSummary {
  return {
    ...appointment,
    service_name: serviceName,
    date_label: formatZurichDate(appointment.start_at),
    time_label: formatZurichTimeRange(appointment.start_at, appointment.end_at),
    is_upcoming: new Date(appointment.end_at).getTime() >= currentTimestamp,
  };
}

export async function getAppointmentsForCustomer(customerId: string) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("appointments")
    .select("*")
    .eq("customer_id", customerId)
    .order("start_at", { ascending: true });

  if (error) {
    return [] as AppointmentRecord[];
  }

  return ((data ?? []) as AppointmentRecord[]).map(withoutManagementSecret);
}

export async function getCustomerAppointmentSummaries(
  customer: CustomerRecord,
  services: ServiceRecord[],
  currentDateTime: { dateKey: string },
) {
  const appointments = await getAppointmentsForCustomer(customer.id);
  const servicesById = new Map(services.map((service) => [service.id, service]));
  const currentTimestamp = new Date(
    getUtcIsoForZurichDateTime(currentDateTime.dateKey, "00:00"),
  ).getTime();

  return appointments.map((appointment) =>
    formatAppointmentSummary(
      appointment,
      servicesById.get(appointment.service_id)?.name ?? "Service",
      currentTimestamp,
    ),
  );
}

export async function getAdminAppointmentSummaries() {
  const supabase = await createClient();
  const { data: appointments, error } = await supabase
    .from("appointments")
    .select("*")
    .order("start_at", { ascending: true });

  if (error || !appointments?.length) {
    return [] as AdminAppointmentSummary[];
  }

  const appointmentRows = (appointments as AppointmentRecord[]).map(withoutManagementSecret);
  const customerIds = [
    ...new Set(
      appointmentRows
        .map((appointment) => appointment.customer_id)
        .filter((customerId): customerId is string => Boolean(customerId)),
    ),
  ];
  const serviceIds = [...new Set(appointmentRows.map((appointment) => appointment.service_id))];

  const [{ data: customers }, { data: services }] = await Promise.all([
    customerIds.length > 0
      ? supabase.from("customers").select("*").in("id", customerIds)
      : Promise.resolve({ data: [], error: null }),
    supabase.from("services").select("*").in("id", serviceIds),
  ]);

  const customersById = new Map(
    ((customers ?? []) as CustomerRecord[]).map((customer) => [customer.id, customer]),
  );
  const servicesById = new Map(
    ((services ?? []) as ServiceRecord[]).map((service) => [service.id, service]),
  );

  return appointmentRows.map((appointment) => {
    const customer = appointment.customer_id
      ? customersById.get(appointment.customer_id)
      : undefined;
    const service = servicesById.get(appointment.service_id);

    return {
      ...appointment,
      customer_name:
        customer?.full_name ?? appointment.customer_name ?? appointment.guest_name ?? "Guest",
      customer_email:
        customer?.email ?? appointment.customer_email ?? appointment.guest_email ?? "",
      customer_phone:
        customer?.phone ?? appointment.customer_phone ?? appointment.guest_phone ?? "",
      booking_type: (customer?.is_registered ? "customer" : "guest") as "customer" | "guest",
      service_name: service?.name ?? "Service",
      date_label: formatZurichDate(appointment.start_at),
      time_label: formatZurichTimeRange(appointment.start_at, appointment.end_at),
    };
  });
}

async function enrichAdminAppointments(
  supabase: Awaited<ReturnType<typeof createClient>>,
  appointmentRows: AppointmentRecord[],
) {
  if (!appointmentRows.length) {
    return [] as AdminAppointmentDetail[];
  }

  const customerIds = [
    ...new Set(
      appointmentRows
        .map((appointment) => appointment.customer_id)
        .filter((customerId): customerId is string => Boolean(customerId)),
    ),
  ];
  const serviceIds = [...new Set(appointmentRows.map((appointment) => appointment.service_id))];

  const [{ data: customers }, { data: services }] = await Promise.all([
    customerIds.length > 0
      ? supabase.from("customers").select("*").in("id", customerIds)
      : Promise.resolve({ data: [], error: null }),
    serviceIds.length > 0
      ? supabase.from("services").select("*").in("id", serviceIds)
      : Promise.resolve({ data: [], error: null }),
  ]);

  const customersById = new Map(
    ((customers ?? []) as CustomerRecord[]).map((customer) => [customer.id, customer]),
  );
  const servicesById = new Map(
    ((services ?? []) as ServiceRecord[]).map((service) => [service.id, service]),
  );

  return appointmentRows.map((appointment) => {
    const customer = appointment.customer_id
      ? customersById.get(appointment.customer_id)
      : undefined;
    const service = servicesById.get(appointment.service_id);

    return {
      ...appointment,
      customer_name:
        customer?.full_name ?? appointment.customer_name ?? appointment.guest_name ?? "Guest",
      customer_email:
        customer?.email ?? appointment.customer_email ?? appointment.guest_email ?? "",
      customer_phone:
        customer?.phone ?? appointment.customer_phone ?? appointment.guest_phone ?? "",
      booking_type: (customer?.is_registered ? "customer" : "guest") as "customer" | "guest",
      service_name: service?.name ?? "Service",
      date_label: formatZurichDate(appointment.start_at),
      time_label: formatZurichTimeRange(appointment.start_at, appointment.end_at),
    };
  });
}

export async function getAdminAppointmentsInRange(startIso: string, endIso: string) {
  const supabase = await createClient();
  const { data: appointments, error } = await supabase
    .from("appointments")
    .select("*")
    .gte("start_at", startIso)
    .lt("start_at", endIso)
    .order("start_at", { ascending: true });

  if (error || !appointments?.length) {
    return [] as AdminAppointmentDetail[];
  }

  return enrichAdminAppointments(supabase, (appointments as AppointmentRecord[]).map(withoutManagementSecret));
}

export async function getAdminBusinessHours() {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("business_hours")
    .select("*")
    .order("day_of_week", { ascending: true });

  if (error) {
    return [] as BusinessHourRecord[];
  }

  return (data ?? []) as BusinessHourRecord[];
}

export async function getAvailabilityExceptionsInRange(startDateKey: string, endDateKey: string) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("availability_exceptions")
    .select("*")
    .gte("date", startDateKey)
    .lte("date", endDateKey)
    .order("date", { ascending: true });

  if (error) {
    return [] as AvailabilityExceptionRecord[];
  }

  return (data ?? []) as AvailabilityExceptionRecord[];
}

export async function getAdminCustomerOptions() {
  const supabase = await createClient();
  const adminIdentities = await getAdminIdentitySets();
  const nonAdminFilter = getNonAdminCustomerProfileFilter(
    adminIdentities.adminUserIds,
  );
  let query = supabase
    .from("customers")
    .select("id, profile_id, full_name, email, phone, is_registered")
    .order("full_name", { ascending: true });

  if (nonAdminFilter) {
    query = query.or(nonAdminFilter);
  }

  const { data, error } = await query;

  if (error) {
    return [] as AdminCustomerOption[];
  }

  return (data ?? [])
    .filter((customer) => !isAdminCustomerIdentity(customer, adminIdentities))
    .map(({ id, full_name, email, phone, is_registered }) => ({
      is_registered,
      id,
      full_name,
      email,
      phone: phone ?? "",
    })) as AdminCustomerOption[];
}

/** Customer ID is resolved by the authenticated account page, never from URL input. */
export async function getCustomerAppointmentPage(customerId: string, services: ServiceRecord[], request: import("@/lib/pagination").PageRequest, filter: "upcoming" | "past" | "cancelled", now: string) {
  const { readPage } = await import("@/lib/pagination/query");
  const { pageRange } = await import("@/lib/pagination");
  const supabase = await createClient();
  const result = await readPage<AppointmentRecord>(request, page => {
    let query = supabase.from("appointments").select("*", { count: "exact" }).eq("customer_id", customerId);
    if (filter === "upcoming") query = query.eq("status", "confirmed").gt("end_at", now);
    else if (filter === "cancelled") query = query.eq("status", "cancelled");
    else query = query.neq("status", "cancelled").or(`status.neq.confirmed,end_at.lte.${now}`);
    return query.order("start_at", { ascending: filter === "upcoming" }).order("id", { ascending: filter === "upcoming" }).range(...pageRange({ ...request, page }));
  });
  const names = new Map(services.map(service => [service.id, service.name]));
  return { ...result, items: result.items.map(item => formatAppointmentSummary(withoutManagementSecret(item), names.get(item.service_id) ?? "Service", getCustomerSummaryDayStart(now))) };
}

export async function getCustomerOverviewAppointments(customerId: string, services: ServiceRecord[], now: string) {
  const supabase = await createClient();
  const [upcoming, past, completed] = await Promise.all([
    supabase.from("appointments").select("*").eq("customer_id", customerId).eq("status", "confirmed").gt("end_at", now).order("start_at").order("id").limit(1),
    supabase.from("appointments").select("*").eq("customer_id", customerId).or(`status.neq.confirmed,end_at.lte.${now}`).order("start_at", { ascending: false }).order("id", { ascending: false }).limit(3),
    supabase.from("appointments").select("*").eq("customer_id", customerId).eq("status", "completed").order("start_at", { ascending: false }).order("id", { ascending: false }).limit(1),
  ]);
  if (upcoming.error || past.error || completed.error) throw new Error("Unable to load appointment overview.");
  const names = new Map(services.map(service => [service.id, service.name]));
  const format = (rows: AppointmentRecord[]) => rows.map(item => formatAppointmentSummary(withoutManagementSecret(item), names.get(item.service_id) ?? "Service", getCustomerSummaryDayStart(now)));
  return { upcoming: format(upcoming.data ?? []), past: format(past.data ?? []), completed: format(completed.data ?? [])[0] ?? null };
}

export async function getAdminAppointmentListPage(startIso: string, endIso: string, request: import("@/lib/pagination").PageRequest) {
  const { readPage } = await import("@/lib/pagination/query");
  const { pageRange } = await import("@/lib/pagination");
  const { requireAdminUser } = await import("@/lib/auth/customer");
  const { supabase } = await requireAdminUser();
  const result = await readPage<AppointmentRecord>(request, page => supabase.from("appointments").select("*", { count: "exact" }).gte("start_at", startIso).lt("start_at", endIso).order("start_at").order("id").range(...pageRange({ ...request, page })));
  return { ...result, items: await enrichAdminAppointments(supabase, result.items.map(withoutManagementSecret)) };
}

function getCustomerSummaryDayStart(now: string) {
  const dateKey = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
  return Date.parse(getUtcIsoForZurichDateTime(dateKey, "00:00"));
}
