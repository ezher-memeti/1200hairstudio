import { requireAdminUser } from "@/lib/auth/customer";
import AdminSettingsNavigation,{AdminSettingsHeader} from "@/components/admin/AdminSettingsNavigation";
import SmsSettings from "@/components/admin/SmsSettings";
export default async function SmsSettingsPage(){await requireAdminUser();return <section className="min-w-0"><AdminSettingsHeader/><div className="mt-7 grid min-w-0 gap-7 lg:grid-cols-[220px_minmax(0,1fr)] xl:gap-10"><AdminSettingsNavigation active="sms"/><SmsSettings/></div></section>;}
