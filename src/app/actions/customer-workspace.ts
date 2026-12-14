"use server";
import { getCustomerWorkspacePage } from "@/lib/customers/pagination";
import { requireAdminUser } from "@/lib/auth/customer";
import { getRecurringBookingPage } from "@/lib/recurring-bookings/service";
import { parsePage } from "@/lib/pagination";

export async function loadCustomerWorkspace(customerId: string, kind: "history" | "upcoming" | "activity", page = 1, pageSize = 20) {
  return getCustomerWorkspacePage(customerId,kind,page,pageSize);
}
export async function loadCustomerRecurring(customerId: string, page: number, pageSize: number, history: boolean) {
  await requireAdminUser();
  if (!/^[a-f0-9-]{36}$/i.test(customerId)) throw new Error("Invalid customer.");
  return getRecurringBookingPage(customerId,parsePage({page:String(page),pageSize:String(pageSize)}),history);
}
