import FinanceReceipts from "@/components/admin/finance/FinanceReceipts";
import Pagination from "@/components/shared/Pagination";
import { getAdminReceiptPage } from "@/lib/finance/queries";
import { parsePage, type PageSearchParams } from "@/lib/pagination";

export default async function FinanceReceiptsPage({ searchParams }: { searchParams: Promise<PageSearchParams> }) {
  const result = await getAdminReceiptPage(parsePage(await searchParams));
  return <><FinanceReceipts receipts={result.items} total={result.total}/><Pagination {...result}/></>;
}
