import AdminSettingsView from "@/components/admin/AdminSettingsView";
import { requireAdminUser } from "@/lib/auth/customer";
import { getAllAdminSettings } from "@/lib/admin/settings";
import { getAppointmentReminderSettings } from "@/lib/reminders/settings";

export default async function AdminSettingsPage({ searchParams }: { searchParams?: Promise<{ section?: string }> }) {
  const section = (await searchParams)?.section;
  const initialSection = section === "booking" || section === "notifications" || section === "finance" || section === "security" ? section : "business";
  const [{ user }, settings, reminderSettings] = await Promise.all([requireAdminUser(), getAllAdminSettings(), getAppointmentReminderSettings()]);
  const gmailConnected = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REFRESH_TOKEN);
  return <AdminSettingsView initialSection={initialSection} initialSettings={settings} initialReminderSettings={reminderSettings} adminEmail={user.email ?? ""} gmailConnected={gmailConnected} />;
}
