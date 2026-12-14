import { createAdminClient } from "@/lib/supabase/admin";
import { requireAdminUser } from "@/lib/auth/customer";
import { parsePage, lastPage } from "@/lib/pagination";
import { safeLogDetails } from "@/lib/logging";
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { CustomerEmailLog } from "@/lib/customers/types";

export const EMAIL_HISTORY_PAGE_SIZE = 20;

export const EMAIL_TYPE_FILTERS = {
  appointment_confirmation: ["appointment_confirmation"],
  appointment_rescheduled: ["appointment_rescheduled"],
  appointment_cancelled: ["appointment_cancelled"],
  appointment_reminder: ["appointment_reminder"],
  regular_booking: ["regular_booking_confirmation", "regular_booking_updated", "regular_booking_removed", "regular_booking_paused", "regular_booking_resumed"],
  receipt: ["receipt"],
  marketing: ["marketing"],
  other: ["other"],
} as const;

export type EmailHistoryTypeFilter = "all" | keyof typeof EMAIL_TYPE_FILTERS;
export type EmailHistoryStatusFilter = "all" | "sent" | "failed" | "processing" | "skipped";

export type AdminEmailHistoryRow = CustomerEmailLog & { customer_name: string | null };

export async function getAdminEmailHistory(
  supabase: SupabaseClient,
  input: {
    search?: string;
    customerId?: string;
    type?: EmailHistoryTypeFilter;
    status?: EmailHistoryStatusFilter;
    page?: number;
    pageSize?: number;
  },
): Promise<{ rows: AdminEmailHistoryRow[]; total: number; page: number; pageSize: number }> {
  const search = input.search?.trim() ?? "";
  const customerId = input.customerId?.trim() ?? "";
  const type = input.type && (input.type === "all" || input.type in EMAIL_TYPE_FILTERS) ? input.type : "all";
  const status = input.status && ["all", "sent", "failed", "processing", "skipped"].includes(input.status) ? input.status : "all";
  const pageSize = [10,20,50].includes(input.pageSize ?? 0) ? input.pageSize! : EMAIL_HISTORY_PAGE_SIZE;
  const page = parsePage({ page: String(input.page ?? 1) }).page;
  const from = (page - 1) * pageSize;

  await requireAdminUser();
  const query = createAdminClient().rpc("dashboard_email_history", {
    p_search: search, p_customer: customerId,
    p_types: type === "all" ? null : [...EMAIL_TYPE_FILTERS[type]], p_status: status,
  }, { count: "exact" }).select("id,customer_id,appointment_id,recipient_email,email_type,subject,status,provider_message_id,sent_at,failed_at,error_message,metadata,created_at");

  const { data, error, count } = await query.order("created_at", { ascending: false }).order("id", { ascending: false }).range(from, from + pageSize - 1);
  if (error) {
    console.error("ADMIN EMAIL HISTORY QUERY ERROR", safeLogDetails({ error }));
    throw new Error("Unable to load customer email history.");
  }

  const finalPage = lastPage(count ?? 0, pageSize);
  if (page > finalPage && (count ?? 0) > 0) return getAdminEmailHistory(supabase, { ...input, page: finalPage, pageSize });

  const logs = (data ?? []) as CustomerEmailLog[];
  const customerIds = [...new Set(logs.map((log) => log.customer_id).filter((value): value is string => Boolean(value)))];
  const customerNames = new Map<string, string>();
  if (customerIds.length) {
    const { data: customers, error: customersError } = await supabase.from("customers").select("id,full_name").in("id", customerIds);
    if (customersError) throw new Error("Unable to resolve email recipients.");
    for (const customer of customers ?? []) customerNames.set(customer.id, customer.full_name);
  }

  return {
    rows: logs.map((log) => ({ ...log, customer_name: log.customer_id ? customerNames.get(log.customer_id) ?? null : null })),
    total: count ?? 0,
    page: Math.min(page, finalPage),
    pageSize,
  };
}
