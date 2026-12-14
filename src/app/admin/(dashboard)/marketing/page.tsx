import type { PageSearchParams } from "@/lib/pagination";
import { ContentEditor } from "@/components/admin/content/AdminContentLocale";
import AdminMarketingView from "@/components/admin/AdminMarketingView";
import { requireAdminUser } from "@/lib/auth/customer";
import { getMarketingDashboardData } from "@/lib/marketing/queries";
import { getAdminPromotions } from "@/lib/promotions/queries";
import { getActiveServices } from "@/lib/public/services";

export default async function AdminMarketingPage({ searchParams }: { searchParams: Promise<PageSearchParams> }) {
  await requireAdminUser();
  const [dashboard, services, promotions] = await Promise.all([getMarketingDashboardData(await searchParams), getActiveServices(), getAdminPromotions()]);
  return <ContentEditor>{<AdminMarketingView {...dashboard} services={services} promotions={promotions} activeServices={services.map((service) => service.source_name ?? service.name)} />}</ContentEditor>;
}
