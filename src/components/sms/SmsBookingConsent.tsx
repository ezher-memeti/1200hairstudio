"use client";
import { useTranslations } from "next-intl";
export default function SmsBookingConsent({checked,onChange}:{checked:boolean;onChange:(value:boolean)=>void}){
 const t=useTranslations("sms");return <label className="flex cursor-pointer items-start gap-3 text-left"><input type="checkbox" checked={checked} onChange={e=>onChange(e.target.checked)} className="mt-1 size-4 shrink-0 accent-[var(--accent)]"/><span className="text-xs leading-5 text-foreground-secondary sm:text-sm">{t("bookingConsent")}<span className="mt-1 block text-xs text-foreground-muted">{t("optional")}</span></span></label>;
}
