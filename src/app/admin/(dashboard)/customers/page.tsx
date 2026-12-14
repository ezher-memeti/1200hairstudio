import AdminCustomersView from "@/components/admin/AdminCustomersView";
import { getAdminCustomerLoyaltySummaries } from "@/lib/customers/queries";
import { getCustomerDirectoryPage, directoryFilters } from "@/lib/customers/pagination";
import { getActiveServices } from "@/lib/public/services";
import type { PageSearchParams } from "@/lib/pagination";

export default async function AdminCustomersPage({searchParams}:{searchParams:Promise<PageSearchParams>}) {
  const params=await searchParams;
  const customerId=typeof params.customerId==="string"&&params.customerId.length<=400?params.customerId:undefined;
  const [page,services]=await Promise.all([getCustomerDirectoryPage(params),getActiveServices()]);
  const linkedCustomer=customerId&&!page.items.some(row=>row.id===customerId)?(await getCustomerDirectoryPage({},customerId)).items[0]??null:null;
  const ids=[...new Set([...page.items,...linkedCustomer?[linkedCustomer]:[]].filter(row=>!row.id.startsWith("legacy-guest:")).map(row=>row.id))];
  const loyaltySummaries=await getAdminCustomerLoyaltySummaries(ids);
  return <AdminCustomersView directoryPage={page} initialFilters={directoryFilters(params)} linkedCustomer={linkedCustomer} initialCustomerId={customerId} customers={page.items} activeServices={services.map(service=>({id:service.id,name:service.name,sourceName:service.source_name??service.name}))} recurringBookings={[]} loyaltySummaries={loyaltySummaries} todayIso={new Date().toISOString()}/>;
}
