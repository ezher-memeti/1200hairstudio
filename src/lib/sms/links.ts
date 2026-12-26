import "server-only";
import { getBookingManagementUrl } from "@/lib/appointments/management";
import { PRODUCTION_SITE_URL, getLocalizedSiteUrl } from "@/lib/auth/url";
import type { Locale } from "@/i18n/config";
// Same length as a real token, deliberately invalid format. Never grants access.
const PREVIEW_TOKEN = "preview-not-an-access-token.".padEnd(43,"x");
export function smsPublicLinks(locale: Locale) {
  return {bookingUrl:getLocalizedSiteUrl("/#booking",locale),preferencesUrl:getLocalizedSiteUrl("/sms",locale)};
}
export function syntheticSmsLinks(locale: Locale, localLiveTest = false) {
  const base=smsPublicLinks(locale);
  const links={...base,preferencesUrl:base.preferencesUrl+"#preview-not-a-real-key",managementUrl:getBookingManagementUrl(PREVIEW_TOKEN,locale)};
  if(!localLiveTest)return links;
  const canonical=(link:string)=>{const url=new URL(link);return new URL(url.pathname+url.search+url.hash,PRODUCTION_SITE_URL).href;};
  return {bookingUrl:canonical(links.bookingUrl),preferencesUrl:canonical(links.preferencesUrl),managementUrl:canonical(links.managementUrl)};
}
