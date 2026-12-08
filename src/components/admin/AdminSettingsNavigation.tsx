"use client";
import { useTranslations } from "next-intl";
import { useUiText } from "@/i18n/use-ui-text";
import AdminNavLink from "@/components/admin/AdminNavLink";
import { Bell, Building2, CalendarClock, CalendarDays, CircleDollarSign, LockKeyhole } from "lucide-react";

type Section = "business" | "booking" | "notifications" | "finance" | "security";
const sections = [
  { id: "business", label: "Business", icon: Building2 },
  { id: "booking", label: "Booking", icon: CalendarClock },
  { id: "notifications", label: "Notifications", icon: Bell },
  { id: "finance", label: "Finance", icon: CircleDollarSign },
  { id: "security", label: "Security", icon: LockKeyhole },
] as const;
export function AdminSettingsHeader() {
  const ui = useTranslations("ui");
  return <header className="border-b border-border pb-7"><p className="text-[10px] uppercase tracking-[0.24em] text-accent">{ui("md01267ded931")}</p><h1 className="mt-3 font-admin-display text-4xl font-semibold tracking-[-0.03em] text-foreground sm:text-5xl">{ui("mc7f73bb54d92")}</h1><p className="mt-3 max-w-2xl text-sm leading-6 text-foreground-secondary">{ui("mcfec52f6fe7f")}</p></header>;
}
export default function AdminSettingsNavigation({ active, onSelect, dirty = {} }: { active: Section | "integrations" | "sms"; onSelect?: (section: Section) => void; dirty?: Partial<Record<Section, boolean>> }) {
  const ui = useTranslations("ui"), uiText = useUiText(), calendar = useTranslations("googleCalendar"), sms = useTranslations("sms");
  const style = (selected: boolean) => `flex min-h-11 shrink-0 items-center gap-3 border-l px-4 py-3 text-[10px] uppercase tracking-[0.16em] transition-colors lg:w-full ${selected ? "border-accent bg-accent/[0.07] text-accent" : "border-transparent text-foreground-muted hover:border-border hover:bg-surface hover:text-foreground"}`;
  return <nav aria-label={ui("m2e7109bda2f0")} className="flex min-w-0 gap-2 overflow-x-auto overscroll-x-contain scroll-smooth border-b border-border pb-3 [scrollbar-width:none] lg:block lg:space-y-1 lg:overflow-visible lg:border-b-0 lg:pb-0 [&::-webkit-scrollbar]:hidden">
    {sections.map(({ id, label, icon: Icon }) => {
      const content = <><Icon size={15} aria-hidden="true" />{uiText(label)}{dirty[id] ? <span className="ml-auto size-1.5 rounded-full bg-accent" aria-label={ui("m29267269c048")} /> : null}</>;
      return onSelect ? <button key={id} type="button" onClick={() => onSelect(id)} className={style(active === id)}>{content}</button> : <AdminNavLink key={id} href={`/admin/settings?section=${id}`} className={style(active === id)}>{content}</AdminNavLink>;
    })}
    <AdminNavLink href="/admin/settings/sms" aria-current={active === "sms" ? "page" : undefined} className={style(active === "sms")}><Bell size={15} aria-hidden="true" />{sms("heading")}</AdminNavLink>
    <AdminNavLink href="/admin/settings/integrations" aria-current={active === "integrations" ? "page" : undefined} className={style(active === "integrations")}><CalendarDays size={15} aria-hidden="true" />{calendar("heading")}</AdminNavLink>
  </nav>;
}
