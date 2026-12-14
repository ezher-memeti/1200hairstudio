import "server-only";
import { createTranslator } from "next-intl";
import en from "../../../messages/en.json";
import de from "../../../messages/de.json";
import { businessAddress } from "@/lib/business/identity";
import type { BusinessSettings } from "@/lib/admin/settings";
import type { CalendarDisplay } from "./events";
import type { CustomerCalendarSettings } from "./types";

export function customerCalendarDisplay(settings: CustomerCalendarSettings, service: { name: string; name_de?: string | null }, customer: { preferred_locale?: string | null }, business: BusinessSettings, origin: string): CalendarDisplay {
  const locale = customer.preferred_locale === "en" ? "en" : "de";
  const t = createTranslator({ locale, messages: locale === "en" ? en : de });
  return {
    locale,
    service: locale === "de" && service.name_de?.trim() ? service.name_de : service.name,
    location: [business.businessName, ...businessAddress(business, locale)].join(", "),
    description: `${t("customerCalendar.eventDescription")}\n${origin}/${locale}/account`,
    reminder: settings.reminder_minutes,
  };
}
