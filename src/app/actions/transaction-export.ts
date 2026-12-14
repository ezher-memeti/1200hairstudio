"use server";
import { requireAdminUser } from "@/lib/auth/customer";
import { getTransactionPage } from "@/lib/finance/transaction-page";
import type { FinanceTransaction } from "@/lib/finance/types";
import type { PageSearchParams } from "@/lib/pagination";

/** Explicit export only; browsing never downloads the complete transaction history. */
export async function exportTransactions(filters: PageSearchParams): Promise<FinanceTransaction[]> {
  const { supabase } = await requireAdminUser();
  const rows: FinanceTransaction[] = [];
  let page = 1;
  while (true) {
    const result = await getTransactionPage(filters, { page, pageSize: 50 }, supabase);
    if (result.page !== page) break;
    rows.push(...result.items);
    if (page * 50 >= result.total) break;
    page += 1;
  }
  return rows;
}
