import "server-only";
import { getBusinessSettings } from "@/lib/admin/runtime-settings";
import { calendarTodayInZurich } from "@/lib/calendar/date-policy";
import { getZurichDateKeyFromIso } from "@/lib/appointments/date-utils";
import { appointmentEvent, managedHash } from "@/lib/google-calendar/events";
import type { CalendarAppointment, CalendarIntegration, EventMapping } from "@/lib/google-calendar/types";
import type { CalendarDB } from "@/lib/google-calendar/store";
import { customerEvent, customerManagedHash, type CustomerCalendarAppointment } from "@/lib/customer-calendar/events";
import { customerCalendarDisplay } from "@/lib/customer-calendar/display";
import type { CustomerIntegration, CustomerCalendarSettings } from "@/lib/customer-calendar/types";

type Snapshot = {
  id: string;
  appointment: (CalendarAppointment & CustomerCalendarAppointment) | null;
  service: { name: string; name_de?: string | null };
  customer: { full_name?: string | null; preferred_locale?: string | null };
  mapping: EventMapping | null;
  job: { status: string; error: string | null } | null;
};
const retryable = new Set(["network", "provider", "rate_limited", "conflict", "lease_expired", "stopped"]);
export type IncrementalResult = { code: "upToDate" | "syncQueued" | "syncChecking" | "syncAttention"; queued: number; pending: number; coalesced?: boolean };
export function incrementalCandidate(row: Snapshot, desiredHash: string | null) {
  if (["pending", "processing"].includes(row.job?.status ?? "")) return null;
  if (row.job?.status === "failed" && !retryable.has(row.job.error ?? "")) return null;
  if (desiredHash === null && (!row.mapping || row.mapping.sync_status === "deleted")) return null;
  return {
    id: row.id, operation: desiredHash === null ? "delete" : "reconcile", desiredHash,
    observedHash: row.mapping?.last_synced_payload_hash ?? null,
    observedStatus: row.mapping?.sync_status ?? null,
    observedCalendar: row.mapping?.google_calendar_id ?? null,
  };
}

export async function syncCalendarIncrementally(db: CalendarDB, options: {
  kind: "admin" | "customer"; integration: CalendarIntegration | CustomerIntegration;
  environment: string; user: string; origin: string; testIds: string[];
  settings?: CustomerCalendarSettings;
}): Promise<IncrementalResult> {
  const { integration, kind } = options;
  const common = { p_kind: kind, p_id: integration.id, p_environment: options.environment, p_user: options.user };
  const call = async <T>(name: string, args: object): Promise<T> => {
    const { data, error } = await db.rpc(name, args);
    if (error) throw new Error(["forbidden", "paused", "rate_limited", "stale_connection", "disabled"].includes(error.message) ? error.message : "storage");
    return data as T;
  };
  const start = await call<{ coalesced: boolean; token: string; epoch: number; pending?: number; failed?: number; checking?: boolean }>("calendar_sync_begin", common);
  if (start.coalesced) return { code: start.checking ? "syncChecking" : start.pending ? "syncQueued" : start.failed ? "syncAttention" : "upToDate", queued: 0, pending: start.pending ?? 0, coalesced: true };
  const lease = { ...common, p_token: start.token, p_epoch: start.epoch };
  const business = kind === "customer" ? await getBusinessSettings() : null;
  let cursor: string | null = null, queued = 0;
  const deadline = Date.now() + 45000;
  while (true) {
    if (Date.now() > deadline) throw new Error("unavailable"); // Never falsely report a truncated scan as up to date.
    const rows: Snapshot[] = await call("calendar_sync_snapshot", { ...lease, p_cursor: cursor, p_test_ids: options.testIds });
    const candidates = rows.map(row => {
      const a = row.appointment, m = row.mapping;
      const owned = kind === "admin" || a?.customer_id === (integration as CustomerIntegration).customer_id;
      const eligible = a && owned && ["confirmed", "completed", "no_show"].includes(a.status) &&
        (m?.google_calendar_id === integration.google_calendar_id || getZurichDateKeyFromIso(a.start_at) >= calendarTodayInZurich());
      let desired: string | null = null;
      if (eligible) {
        if (!row.service?.name) throw new Error("storage");
        desired = kind === "admin"
          ? managedHash(appointmentEvent(integration as CalendarIntegration, a, row.service, row.customer?.full_name ?? null, options.origin))
          : customerManagedHash(customerEvent(a, customerCalendarDisplay(options.settings!, row.service, row.customer, business!, options.origin), integration as CustomerIntegration));
        if (m?.sync_status === "synced" && m.google_calendar_id === integration.google_calendar_id && m.last_synced_payload_hash === desired && row.job?.status !== "failed") return null;
      }
      return incrementalCandidate(row, desired);
    }).filter(item => item !== null);
    const finished = rows.length < 200;
    const result = await call<{ queued: number; pending: number; failed: number }>("calendar_sync_apply", { ...lease, p_items: candidates, p_finish: finished });
    queued += result.queued;
    if (finished) return { code: result.pending ? "syncQueued" : result.failed ? "syncAttention" : "upToDate", queued, pending: result.pending };
    cursor = rows.at(-1)!.id;
  }
}
