import { getTranslations } from "next-intl/server";
import { requireAdminUser } from "@/lib/auth/customer";
import CustomersNavigation from "@/components/admin/CustomersNavigation";
import SmsMonitor from "@/components/sms/SmsMonitor";

export default async function AdminCustomerSmsPage() {
  await requireAdminUser();
  const t = await getTranslations("smsMonitor");
  return (
    <section className="min-w-0 space-y-7">
      <h1 className="font-admin-display text-[clamp(2.2rem,5vw,4.25rem)] uppercase leading-none text-foreground">
        {t("pageTitle")}
      </h1>
      <CustomersNavigation />
      <SmsMonitor />
    </section>
  );
}
