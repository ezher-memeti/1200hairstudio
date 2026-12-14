import FinancialReportsPanel from "@/components/admin/FinancialReportsPanel";
import Pagination from "@/components/shared/Pagination";
import { getAdminFinancialReportPage } from "@/lib/finance/queries";
import { getFinanceSettings } from "@/lib/admin/runtime-settings";
import { parsePage, type PageSearchParams } from "@/lib/pagination";

export default async function FinanceReportsPage({ searchParams }: { searchParams: Promise<PageSearchParams> }) {
  const request = parsePage(await searchParams);
  const [result, financeSettings] = await Promise.all([getAdminFinancialReportPage(request), getFinanceSettings()]);
  return <><FinancialReportsPanel reports={result.items} defaultGrouping={financeSettings.defaultReportGrouping === "month" ? "month" : "day"}/><Pagination {...result}/></>;
}
