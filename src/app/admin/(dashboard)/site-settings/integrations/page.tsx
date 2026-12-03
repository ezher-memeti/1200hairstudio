import { requireAdminUser } from "@/lib/auth/customer";
import { redirect } from "@/i18n/server";
import { legacyCalendarSettingsDestination } from "@/lib/google-calendar/routes";
export default async function LegacyIntegrationsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdminUser();
  return redirect(legacyCalendarSettingsDestination(await searchParams));
}
