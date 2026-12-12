import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/max";
import { parseContactPhone } from "./phone";

/** Presentation only. The existing validator and E.164 payload remain authoritative. */
export function nationalPhoneDisplay(value: string, country?: CountryCode) {
  const parsed = parseContactPhone(value, country);
  if (!parsed) return value;
  const phone = parsePhoneNumberFromString(parsed.number)!;
  const formatted = phone.formatNational();
  const digits = formatted.replace(/\D/g, "");
  // Remove only a formatting-added trunk prefix. Significant Italian zeros stay.
  let prefix = digits.endsWith(phone.nationalNumber) ? digits.length - phone.nationalNumber.length : 0;
  return formatted.replace(/\d/g, digit => prefix-- > 0 ? "" : digit).trim();
}
