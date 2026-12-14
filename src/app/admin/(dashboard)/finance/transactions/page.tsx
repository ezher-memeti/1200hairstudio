import FinanceTransactions from "@/components/admin/finance/FinanceTransactions";
import Pagination from "@/components/shared/Pagination";
import { getTransactionPage, getTransactionServices } from "@/lib/finance/transaction-page";
import { parsePage, type PageSearchParams } from "@/lib/pagination";

export default async function FinanceTransactionsPage({ searchParams }: { searchParams: Promise<PageSearchParams> }) {
  const params = await searchParams;
  const [result, services] = await Promise.all([getTransactionPage(params, parsePage(params)), getTransactionServices()]);
  return <><FinanceTransactions transactions={result.items} services={services} filters={result.filters} total={result.total}/><Pagination {...result}/></>;
}
