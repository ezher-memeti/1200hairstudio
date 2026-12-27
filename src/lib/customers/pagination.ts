import "server-only";
import { outstandingBalance } from "@/lib/finance/outstanding";
import { requireAdminUser } from "@/lib/auth/customer";
import { createAdminClient } from "@/lib/supabase/admin";
import { parsePage, type PageResult, type PageSearchParams } from "@/lib/pagination";
import { formatZurichDate, formatZurichTimeRange } from "@/lib/appointments/availability";
import type { AdminCustomerDirectoryEntry, AdminCustomerAppointment } from "./types";

export type DirectoryFilters = ReturnType<typeof directoryFilters>;
export function directoryFilters(params: PageSearchParams) {
  const text = (key: string) => typeof params[key] === "string" ? (params[key] as string).slice(0,200) : "";
  const option = (key: string, values: string[], fallback = "all") => values.includes(text(key)) ? text(key) : fallback;
  return { query: text("query"), filter: option("filter",["registered","guest"]), statusFilter: option("statusFilter",["prospect","new","returning","regular","at_risk","inactive"]), appointmentFilter: option("appointmentFilter",["upcoming","none"]), recencyFilter: option("recencyFilter",["30","60","90","120_plus"]), visitFilter: option("visitFilter",["0_1","2_4","5_plus"]), noShowFilter: option("noShowFilter",["1","2","3"]), favoriteServiceFilter: text("favoriteServiceFilter") || "all", sort: option("sort",["name","newest","most_visits","last_visit","next_appointment","most_no_shows"],"name") };
}
export function formatDirectoryAppointment(appointment: AdminCustomerAppointment | null) {
  return appointment ? { ...appointment, date_label: formatZurichDate(appointment.start_at), time_label: formatZurichTimeRange(appointment.start_at,appointment.end_at) } : null;
}
function formatEntry(entry: AdminCustomerDirectoryEntry) {
  return { ...entry, upcoming_appointment: formatDirectoryAppointment(entry.upcoming_appointment), last_appointment: formatDirectoryAppointment(entry.last_appointment),
    insights: entry.insights ? { ...entry.insights, lastCompletedAppointment: formatDirectoryAppointment(entry.insights.lastCompletedAppointment), nextConfirmedAppointment: formatDirectoryAppointment(entry.insights.nextConfirmedAppointment) } : undefined,
    statistics: entry.statistics ? { ...entry.statistics, lastVisit: formatDirectoryAppointment(entry.statistics.lastVisit), nextVisit: formatDirectoryAppointment(entry.statistics.nextVisit) } : undefined };
}
export type DirectoryPage = PageResult<AdminCustomerDirectoryEntry> & { summary: { totalCustomers: number; withUpcoming: number; newThisMonth: number } };
export async function getCustomerDirectoryPage(params: PageSearchParams = {}, customerId?: string): Promise<DirectoryPage> {
  await requireAdminUser();
  const request = parsePage(params);
  const { data, error } = await createAdminClient().rpc("dashboard_customer_directory", { p_filters: customerId ? {} : directoryFilters(params), p_page: request.page, p_size: request.pageSize, p_customer: customerId ?? null });
  if (error || !data) throw new Error("Unable to load customers.");
  const result = data as DirectoryPage;
  return { ...result, items: result.items.map(formatEntry) };
}
export type WorkspaceActivity = { id: string; timestamp: string; title: string; detail: string };
export async function getCustomerWorkspacePage(customerId: string, kind: "history" | "upcoming" | "activity", page = 1, pageSize = 20) {
  await requireAdminUser();
  if (!customerId || customerId.length > 400 || !["history","upcoming","activity"].includes(kind)) throw new Error("Invalid request.");
  const request = parsePage({ page: String(page), pageSize: String(pageSize) });
  const { data, error } = await createAdminClient().rpc("dashboard_customer_workspace", { p_customer: customerId, p_kind: kind, p_page: request.page, p_size: request.pageSize });
  if (error || !data) throw new Error("Unable to load customer history.");
  const result = data as PageResult<AdminCustomerAppointment | WorkspaceActivity>;
  if (kind === "activity") return result;
  const appointments = result.items as AdminCustomerAppointment[];
  const completedIds = appointments.filter(item => item.status === "completed").map(item => item.id);
  const balances = new Map<string, number>();
  if (completedIds.length) {
    const {data: finance, error} = await createAdminClient().from("appointment_finance_summary")
      .select("appointment_id,appointment_status,amount_due,net_paid").in("appointment_id",completedIds);
    if (error) throw new Error("Unable to load appointment balances.");
    for (const row of finance ?? []) {
      balances.set(row.appointment_id, outstandingBalance({appointmentStatus:row.appointment_status,amountDue:Number(row.amount_due),netPaid:Number(row.net_paid)}));
    }
  }
  return { ...result, items: appointments.map(item => ({...formatDirectoryAppointment(item)!, outstanding: balances.get(item.id) ?? 0})) };
}
