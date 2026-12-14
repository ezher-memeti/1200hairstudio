import SalesManager from "@/components/admin/finance/SalesManager";
import Pagination from "@/components/shared/Pagination";
import { getAdminSales, getAdminSalesPage } from "@/lib/sales/server";
import { getFinanceSettings } from "@/lib/admin/runtime-settings";
import { parsePage, type PageSearchParams } from "@/lib/pagination";

export default async function FinanceSalesPage({ searchParams }: { searchParams: Promise<PageSearchParams> }) {
  const params = await searchParams;
  const saleId = typeof params.saleId === "string" && /^[0-9a-f-]{36}$/i.test(params.saleId) ? params.saleId : undefined;
  const [result, settings, linked] = await Promise.all([getAdminSalesPage(parsePage(params)), getFinanceSettings(), saleId ? getAdminSales(undefined, saleId) : Promise.resolve([])]);
  return <><SalesManager sales={result.items} linkedSale={linked[0]} enabledPaymentMethods={settings.enabledPaymentMethods}/><Pagination {...result}/></>;
}
