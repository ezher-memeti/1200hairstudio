import { getTranslations } from "next-intl/server";
import { resolveManagedAppointment } from "@/lib/appointments/management";
import ManageBookingPage from "@/app/booking/manage/[token]/page";
import SmsPreferenceControl from "@/components/sms/SmsPreferenceControl";
import Header from "@/components/layout/Header";
import Footer from "@/components/layout/Footer";
import { createAdminClient } from "@/lib/supabase/admin";
import { createHash } from "node:crypto";
export const dynamic="force-dynamic";
export const metadata={robots:{index:false,follow:false},referrer:"no-referrer"};
export default async function SmsBookingPage({params}:{params:Promise<{token:string}>}) {
 const {token}=await params;
 if(!/^[A-Za-z0-9_-]{22}$/.test(token))return <ManageBookingPage params={params}/>;
 const {data}=await createAdminClient().from("sms_queue").select("appointment_id,kind")
  .eq("preference_hash",createHash("sha256").update(token).digest("hex")).eq("is_test",false)
  .gte("dispatch_at",new Date(Date.now()-90*86400000).toISOString()).maybeSingle();
 if(data?.kind==="thank_you") {
  const {data:settings}=await createAdminClient().from("sms_settings").select("review_url,thank_you").eq("singleton",true).single();
  const t=await getTranslations("sms");
  const url=settings?.review_url;
  const safe=url && /^https:\/\/(g\.page|search\.google\.com|maps\.google\.com|www\.google\.com|google\.com|maps\.app\.goo\.gl)\//.test(url);
  return <><Header/><main className="page-container min-h-[70vh] py-10">{safe&&settings?.thank_you&&<a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center border border-accent px-5 text-accent">{t("reviewButton")}</a>}<SmsPreferenceControl link={token}/></main><Footer/></>;
 }
 if(data?.appointment_id && await resolveManagedAppointment(token))return <ManageBookingPage params={params}/>;
 return <><Header/><main className="page-container min-h-[70vh] py-10"><SmsPreferenceControl link={token}/></main><Footer/></>;
}
