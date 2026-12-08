"use client";
import { useId, useState } from "react";
import { getCountries, getCountryCallingCode, type CountryCode } from "libphonenumber-js/max";
import { useLocale, useTranslations } from "next-intl";
import { parseContactPhone } from "@/lib/phone";

export default function InternationalPhoneInput({ value, onChange, name, required, disabled, className = "" }: {
  value: string; onChange: (value: string) => void; name?: string; required?: boolean; disabled?: boolean; className?: string;
}) {
  const t = useTranslations("sms.appointmentControls"), locale = useLocale(), id = useId();
  const [selection, setSelection] = useState<CountryCode | "">(() => parseContactPhone(value)?.country ?? (value ? "" : "CH"));
  const country = parseContactPhone(value)?.country ?? selection;
  const countries = getCountries();
  const names = new Intl.DisplayNames([locale], { type: "region" });
  function update(raw: string, nextCountry = country) {
    const parsed = parseContactPhone(raw, nextCountry || undefined);
    onChange(parsed?.number ?? raw);
  }
  return <div className={`flex min-w-0 gap-2 ${className}`}>
    <select aria-label={t("country")} value={country} disabled={disabled} onChange={e => {
      const next = e.target.value as CountryCode; setSelection(next); update(value, next);
    }} className="min-h-12 w-28 shrink-0 border border-border bg-background px-2 text-sm text-foreground outline-none focus-visible:border-accent">
      <option value="">{t("selectCountry")}</option>
      {["CH", ...countries.filter(c => c !== "CH")].map(c => <option key={c} value={c}>{names.of(c)} +{getCountryCallingCode(c as CountryCode)}</option>)}
    </select>
    <input id={id} aria-label={t("phone")} type="tel" inputMode="tel" autoComplete="tel" name={name} value={value} required={required} disabled={disabled}
      onChange={e => update(e.target.value)} className="min-h-12 w-full min-w-0 border border-border bg-transparent px-3 text-base text-foreground outline-none focus-visible:border-accent sm:text-sm" />
  </div>;
}
