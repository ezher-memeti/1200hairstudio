import { parseContactPhone } from "@/lib/phone";
import { isSupportedCountry, type CountryCode } from "libphonenumber-js/max";
import { intlLocale, type Locale } from "@/i18n/config";
import type { SmsKind } from "./types";
export {smsKinds,uuidPattern} from "./types";
export type {SmsKind,SmsMode} from "./types";
export function allowedCountries(value="CH"):CountryCode[]{const codes=value.split(",").map(x=>x.trim());if(!codes.length||codes.some(x=>!isSupportedCountry(x)))throw new Error("invalid_countries");return codes as CountryCode[];}
export function normalizeSmsPhone(value:unknown,countries:CountryCode[]=["CH"]):string|null{
 const phone=parseContactPhone(value);return phone&&countries.includes(phone.country)?phone.number:null;
}
export const validSender=(value:string)=>value.length<=11&&/^[A-Za-z0-9 ]+$/.test(value)&&/[A-Za-z]/.test(value)&&value.trim()===value;
const gsm=new Set(Array.from("@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"));
const extended=new Set(Array.from("\f^{}\\[~]|€"));
export function smsSegments(text:string){let units=0,unicode=false;for(const char of text){if(gsm.has(char))units++;else if(extended.has(char))units+=2;else{unicode=true;break;}}if(unicode)units=text.length;let segments=units===0?0:1;
 if(units>(unicode?70:160)){let used=0;segments=1;const limit=unicode?67:153;for(const char of text){const cost=unicode?char.length:extended.has(char)?2:1;if(used+cost>limit){segments++;used=0;}used+=cost;}}
 return{encoding:unicode?"UCS-2":"GSM-7",units,segments};}
export function smsText(kind:SmsKind,start:string,locale:Locale,links:{managementUrl?:string;bookingUrl:string;preferencesUrl:string}){
 const at=new Date(start);if(!Number.isFinite(at.getTime()))throw new Error("invalid_date");
 const date=new Intl.DateTimeFormat(intlLocale(locale),{timeZone:"Europe/Zurich",day:"2-digit",month:locale==="de"?"2-digit":"short",year:"numeric"}).format(at);
 const time=new Intl.DateTimeFormat(intlLocale(locale),{timeZone:"Europe/Zurich",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(at);
 if(kind==='cancelled')return locale==='de'
  ? `1200 HAIRSTUDIO\n\nDein Termin am ${date} um ${time} Uhr wurde storniert.\n\nNeuen Termin buchen:\n${links.bookingUrl}\n\nSMS abbestellen: ${links.preferencesUrl}`
  : `1200 HAIRSTUDIO\n\nYour appointment on ${date} at ${time} has been cancelled.\n\nBook again:\n${links.bookingUrl}\n\nSMS opt-out: ${links.preferencesUrl}`;
 if(!links.managementUrl)throw new Error("management_link_unavailable");
 const texts=locale==='de'?{confirmation:"Dein Termin ist bestätigt.",reminder:"Wir erinnern dich an deinen bevorstehenden Termin.",rescheduled:"Dein Termin wurde verschoben."}:{confirmation:"Your appointment is confirmed.",reminder:"A friendly reminder of your upcoming appointment.",rescheduled:"Your appointment has been rescheduled."};
 return `1200 HAIRSTUDIO\n\n${texts[kind]}\n\n${date} | ${time}\n\n${locale==='de'?"Termin verwalten:":"Manage appointment:"}\n${links.managementUrl}\n\n${locale==="de"?"SMS abbestellen":"SMS opt-out"}: ${links.preferencesUrl}`;
}

export function maskSmsPhone(phone:string|null){return phone?`•••• ${phone.slice(-4)}`:"—";}
export function smsRetryDelay(attempt:number){return Math.min(3600,60*2**Math.max(0,attempt-1));}
