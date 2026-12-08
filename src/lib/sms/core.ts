import { parsePhoneNumberFromString, isSupportedCountry, type CountryCode } from "libphonenumber-js/max";
import { intlLocale, type Locale } from "@/i18n/config";
import type { SmsKind } from "./types";
export {smsKinds,uuidPattern} from "./types";
export type {SmsKind,SmsMode} from "./types";
export function allowedCountries(value="CH"):CountryCode[]{const codes=value.split(",").map(x=>x.trim());if(!codes.length||codes.some(x=>!isSupportedCountry(x)))throw new Error("invalid_countries");return codes as CountryCode[];}
export function normalizeSmsPhone(value:unknown,countries:CountryCode[]=["CH"]):string|null{
 if(typeof value!=="string"||value.length>80||!/^\+?[\d\s()./-]+$/.test(value.trim()))return null;
 const raw=value.trim().replace(/^00/,"+");if(!raw.startsWith("+")&&!/^0[1-9]/.test(raw))return null;
 const phone=parsePhoneNumberFromString(raw,"CH");return phone?.isValid()&&phone.country&&countries.includes(phone.country)?phone.number:null;
}
export const validSender=(value:string)=>value.length<=11&&/^[A-Za-z0-9 ]+$/.test(value)&&/[A-Za-z]/.test(value)&&value.trim()===value;
const gsm=new Set(Array.from("@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"));
const extended=new Set(Array.from("\f^{}\\[~]|€"));
export function smsSegments(text:string){let units=0,unicode=false;for(const char of text){if(gsm.has(char))units++;else if(extended.has(char))units+=2;else{unicode=true;break;}}if(unicode)units=text.length;let segments=units===0?0:1;
 if(units>(unicode?70:160)){let used=0;segments=1;const limit=unicode?67:153;for(const char of text){const cost=unicode?char.length:extended.has(char)?2:1;if(used+cost>limit){segments++;used=0;}used+=cost;}}
 return{encoding:unicode?"UCS-2":"GSM-7",units,segments};}
export function smsText(kind:SmsKind,start:string,locale:Locale,origin:string){
 const at=new Date(start);if(!Number.isFinite(at.getTime()))throw new Error("invalid_date");
 const date=new Intl.DateTimeFormat(intlLocale(locale),{timeZone:"Europe/Zurich",day:"2-digit",month:"2-digit",year:"numeric"}).format(at);
 const time=new Intl.DateTimeFormat(intlLocale(locale),{timeZone:"Europe/Zurich",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(at);
 const texts=locale==="de"?{confirmation:`Dein Termin am ${date}, ${time} Uhr ist bestätigt.`,reminder:`Erinnerung: Dein Termin am ${date}, ${time} Uhr.`,rescheduled:`Dein Termin wurde auf ${date}, ${time} Uhr verschoben.`,cancelled:`Dein Termin am ${date}, ${time} Uhr wurde storniert.`}:{confirmation:`Your appointment on ${date} at ${time} is confirmed.`,reminder:`Reminder: your appointment on ${date} at ${time}.`,rescheduled:`Your appointment has moved to ${date} at ${time}.`,cancelled:`Your appointment on ${date} at ${time} has been cancelled.`};
 return `1200 HAIRSTUDIO: ${texts[kind]} SMS: ${origin.replace(/^https?:\/\//,"")}/${locale}/sms`;
}
export function maskSmsPhone(phone:string|null){return phone?`•••• ${phone.slice(-4)}`:"—";}
export function smsRetryDelay(attempt:number){return Math.min(3600,60*2**Math.max(0,attempt-1));}
