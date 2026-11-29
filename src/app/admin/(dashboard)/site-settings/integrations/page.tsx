import { requireAdminUser } from "@/lib/auth/customer";
import CalendarIntegration from "@/components/admin/integrations/CalendarIntegration";
export default async function IntegrationsPage() {
  await requireAdminUser();
  return <CalendarIntegration />;
}
