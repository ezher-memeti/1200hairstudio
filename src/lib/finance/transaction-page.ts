import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireAdminUser } from "@/lib/auth/customer";
import { getUtcIsoForZurichDateTime } from "@/lib/appointments/availability";
import { pageRange, type PageRequest, type PageSearchParams } from "@/lib/pagination";
import { readPage } from "@/lib/pagination/query";
import type { FinanceTransaction } from "./types";

export function transactionFilters(input: PageSearchParams) {
  const string = (key: string) => typeof input[key] === "string" ? input[key] as string : "";
  const option = (key: string, values: string[]) => values.includes(string(key)) ? string(key) : "all";
  const date = (key: string) => /^\d{4}-\d{2}-\d{2}$/.test(string(key)) && Number.isFinite(Date.parse(`${string(key)}T12:00:00Z`)) && new Date(`${string(key)}T12:00:00Z`).toISOString().slice(0,10) === string(key) ? string(key) : "";
  return { from: date("from"), to: date("to"), method: option("method", ["cash","twint","card","bank_transfer","other"]), status: option("status", ["completed","pending","failed","voided"]), type: option("type", ["payment","refund"]), service: /^[a-f0-9-]{36}$/i.test(string("service")) ? string("service") : "all" };
}
export async function getTransactionPage(input: PageSearchParams, request: PageRequest, authorizedClient?: SupabaseClient) {
  const supabase = authorizedClient ?? (await requireAdminUser()).supabase;
  const filters = transactionFilters(input);
  const result = await readPage<Record<string, unknown>>(request, page => {
    let query = supabase.from("payments").select(`*,appointments${filters.service !== "all" ? "!inner" : ""}(booking_reference,customer_id,customer_name,guest_name,service_id,status,customers(full_name),services(name))`, { count: "exact" });
    if (filters.from) query = query.gte("paid_at", getUtcIsoForZurichDateTime(filters.from, "00:00"));
    if (filters.to) { const next = new Date(`${filters.to}T12:00:00Z`); next.setUTCDate(next.getUTCDate() + 1); query = query.lt("paid_at", getUtcIsoForZurichDateTime(next.toISOString().slice(0,10), "00:00")); }
    if (filters.method !== "all") query = query.eq("payment_method", filters.method);
    if (filters.status !== "all") query = query.eq("status", filters.status);
    if (filters.type !== "all") query = query.eq("transaction_type", filters.type);
    if (filters.service !== "all") query = query.eq("appointments.service_id", filters.service);
    return query.order("paid_at", { ascending: false }).order("id", { ascending: false }).range(...pageRange({ ...request, page }));
  });
  return { ...result, items: result.items.map(row => {
    const { appointments, ...payment } = row;
    const appointment = appointments as { customer_id: string | null; booking_reference: string; customer_name: string | null; guest_name: string | null; service_id: string; status: string; customers: { full_name: string } | null; services: { name: string } | null } | null;
    return { ...payment, amount: Number(payment.amount), currency: payment.currency ?? "CHF", booking_reference: appointment?.booking_reference ?? "No reference", customer_name: appointment?.customer_id ? appointment?.customers?.full_name ?? "Customer" : appointment?.customer_name ?? appointment?.guest_name ?? "Guest", service_id: appointment?.service_id ?? "", service_name: appointment?.services?.name ?? "Service", appointment_status: appointment?.status ?? "Unknown" } as FinanceTransaction;
  }), filters };
}

export async function getTransactionServices() {
  const { supabase } = await requireAdminUser();
  const { data, error } = await supabase.from("services").select("*").order("name");
  if (error) throw new Error("Unable to load services.");
  return (data ?? []) as import("@/lib/services/types").ServiceRecord[];
}
