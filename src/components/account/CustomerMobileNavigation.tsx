"use client";

import { CalendarDays, House, ReceiptText, Sparkles, UserRound } from "lucide-react";
import { useTranslations } from "next-intl";
import styles from "./CustomerMobileNavigation.module.css";

export type CustomerAccountTab = "overview" | "appointments" | "loyalty" | "receipts" | "account";

const items = [
  { value: "overview", Icon: House },
  { value: "appointments", Icon: CalendarDays },
  { value: "loyalty", Icon: Sparkles },
  { value: "receipts", Icon: ReceiptText },
  { value: "account", Icon: UserRound },
] as const;

/** Controlled by the account section, including expanded booking/calendar details. */
export default function CustomerMobileNavigation({ activeTab, onNavigate }: {
  activeTab: CustomerAccountTab;
  onNavigate: (tab: CustomerAccountTab) => void;
}) {
  const t = useTranslations("customerNavigation");
  return (
    <nav aria-label={t("label")} className={styles.navigation}>
      {items.map(({ value, Icon }) => (
        <button
          key={value}
          type="button"
          aria-current={activeTab === value ? "location" : undefined}
          className={styles.item}
          onClick={() => onNavigate(value)}
        >
          <Icon width={22} height={22} strokeWidth={1.5} aria-hidden="true" focusable="false" />
          <span>{t(value)}</span>
        </button>
      ))}
    </nav>
  );
}
