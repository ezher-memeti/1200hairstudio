import { AdminContentLocaleProvider } from "@/components/admin/content/AdminContentLocale";
import { redirect } from "@/i18n/server";
import { adminDisplayFont, adminPrimaryFont } from "@/app/fonts/admin";
import "@/app/fonts/admin.css";
import AdminShell from "@/components/admin/AdminShell";
import { requireAdminUser } from "@/lib/auth/customer";

export default async function AdminDashboardLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  await requireAdminUser();

  return (
    <div
      className={`${adminDisplayFont.variable} ${adminPrimaryFont.variable} admin-theme font-admin-primary`}
    >
      <AdminContentLocaleProvider><AdminShell>{children}</AdminShell></AdminContentLocaleProvider>
    </div>
  );
}
