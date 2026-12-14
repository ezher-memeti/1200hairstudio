import { requireAdminUser } from "@/lib/auth/customer";
import AdminSettingsNavigation, { AdminSettingsHeader } from "@/components/admin/AdminSettingsNavigation";
import CustomerCalendarSettings from "@/components/admin/integrations/CustomerCalendarSettings";
import CalendarIntegration from "@/components/admin/integrations/CalendarIntegration";
export default async function IntegrationsPage() {
  await requireAdminUser();
  return <section className="min-w-0"><AdminSettingsHeader /><div className="mt-7 grid min-w-0 gap-7 lg:grid-cols-[220px_minmax(0,1fr)] xl:gap-10"><AdminSettingsNavigation active="integrations" /><div className="min-w-0"><CalendarIntegration /><CustomerCalendarSettings /></div></div></section>;
}
