import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import PublicSmsPreference from "@/components/sms/PublicSmsPreference";
import Header from "@/components/layout/Header";
import Footer from "@/components/layout/Footer";
export const metadata={title:"SMS | 1200 Hairstudio",robots:{index:false,follow:false}};
export default async function SmsHelp(){const t=await getTranslations("sms");return <><Header/><main className="page-container min-h-[60vh] py-16"><section className="max-w-2xl space-y-6"><h1 className="font-display text-4xl text-foreground">{t("publicHeading")}</h1><p className="text-sm leading-7 text-foreground-secondary">{t("publicHelp")}</p><PublicSmsPreference/><div className="flex flex-wrap gap-4"><Link className="inline-flex min-h-11 items-center border border-border px-4 text-sm text-accent" href="/account">{t("account")}</Link><Link className="inline-flex min-h-11 items-center px-4 text-sm text-accent" href="/#contact">{t("contact")}</Link></div></section></main><Footer/></>;}
