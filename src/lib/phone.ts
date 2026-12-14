import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/max";

/** Country must be explicitly selected for ambiguous national numbers. */
export function parseContactPhone(value: unknown, country?: CountryCode) {
  if (typeof value !== "string" || value.length > 80 || !/^\+?[\d\s()./-]+$/.test(value.trim())) return null;
  const raw = value.trim().replace(/^00/, "+");
  if (!country && !raw.startsWith("+") && !/^0[1-9]/.test(raw)) return null;
  const phone = parsePhoneNumberFromString(raw, country ?? "CH");
  return phone?.isPossible() && phone.isValid() && phone.number.slice(1).length <= 15 && phone.country ? { number: String(phone.number), country: phone.country } : null;
}

/** Preserve historical ambiguous data; never guess a foreign national prefix. */
export function canonicalContactPhone(value: string) {
  return parseContactPhone(value)?.number ?? value.trim();
}
