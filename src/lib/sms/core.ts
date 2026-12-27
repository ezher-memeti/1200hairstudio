import { parseContactPhone } from "@/lib/phone";
import { isSupportedCountry, type CountryCode } from "libphonenumber-js/max";
import { type Locale } from "@/i18n/config";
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
 const date=new Intl.DateTimeFormat("de-CH",{timeZone:"Europe/Zurich",day:"2-digit",month:"2-digit",year:"2-digit"}).format(at);
 const time=new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/Zurich",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(at);
 const title=locale==="de"?{confirmation:"Termin bestaetigt",reminder:"Terminerinnerung",rescheduled:"Termin verschoben",cancelled:"Termin storniert",thank_you:"Danke fuer deinen Besuch! Bewertung willkommen."}:{confirmation:"Booking confirmed",reminder:"Appointment reminder",rescheduled:"Booking rescheduled",cancelled:"Booking cancelled",thank_you:"Thanks for visiting! We welcome your review."};
 const link=links.managementUrl ?? links.preferencesUrl;
 const text=title[kind]+" "+date+" "+time+"\n"+(locale==="de"?"Termin/SMS: ":"Booking/SMS: ")+link;
 return compactSms(text,title[kind]+"\n"+(locale==="de"?"Termin/SMS: ":"Booking/SMS: ")+link);
}

export function maskSmsPhone(phone:string|null){return phone?`•••• ${phone.slice(-4)}`:"—";}
export function smsRetryDelay(attempt:number){return Math.min(3600,60*2**Math.max(0,attempt-1));}

export function compactSms(preferred:string,fallback:string) {
 for(const text of [preferred,fallback]){const size=smsSegments(text);if(size.encoding==="GSM-7"&&size.units<=160)return text;}
 throw new Error("sms_template_too_long");
}
