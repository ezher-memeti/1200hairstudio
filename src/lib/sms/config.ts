import "server-only";
import { allowedCountries, normalizeSmsPhone, validSender, type SmsMode } from "./core";
export const SMS_CALLBACK_PATH="/api/webhooks/twilio/sms-status";
export function isSmsLoopbackOrigin(value:string){
 try{const url=new URL(value);return ["http:","https:"].includes(url.protocol)&&["localhost","127.0.0.1","[::1]"].includes(url.hostname)&&!url.username&&!url.password&&url.pathname==="/"&&!url.search&&!url.hash;}catch{return false;}
}
export function isLocalSmsRequest(request:Request){
 if(!isSmsLoopbackOrigin(new URL(request.url).origin))return false;
 // Next dev supplies forwarded headers too. A public tunnel/LAN proxy is not
 // permission to use the localhost exception, even if its backend is loopback.
 const forwarded=request.headers.get("x-forwarded-host");
 return !forwarded||isSmsLoopbackOrigin(`http://${forwarded}`);
}
export function smsConfiguration(){
 const raw=process.env.SMS_DELIVERY_MODE??"mock",mode:SmsMode=raw==="live"?"live":raw==="test"?"test":"mock";
 const enabled=process.env.SMS_NOTIFICATIONS_ENABLED==="true",sender=process.env.TWILIO_SENDER_ID?.trim()||"1200HAIR";
 const missing:string[]=[];if(!["live","mock","test"].includes(raw))missing.push("SMS_DELIVERY_MODE");if(!validSender(sender))missing.push("TWILIO_SENDER_ID");
 let countries;try{countries=allowedCountries(process.env.SMS_ALLOWED_COUNTRY_CODES??"CH");}catch{countries=allowedCountries();missing.push("SMS_ALLOWED_COUNTRY_CODES");}
 const environment=process.env.VERCEL_ENV==="production"?"production":process.env.VERCEL_ENV==="preview"?`preview:${process.env.VERCEL_URL??"unconfigured"}`:"development";
 const testOnly=process.env.SMS_LIVE_TEST_ONLY!=="false";
 const localDevelopment=process.env.NODE_ENV==="development"&&!process.env.VERCEL&&!process.env.VERCEL_ENV&&!process.env.NEXT_PUBLIC_VERCEL_ENV&&!process.env.VERCEL_URL&&!process.env.NEXT_PUBLIC_VERCEL_URL;
 const localLive=mode==="live"&&localDevelopment&&process.env.SMS_ALLOW_LOCAL_LIVE_TEST==="true"&&process.env.SMS_LIVE_TEST_ONLY==="true";
 const recipients=(process.env.SMS_TEST_RECIPIENTS??"").split(",").filter(Boolean).map(x=>normalizeSmsPhone(x,countries));
 if(recipients.some(x=>!x))missing.push("SMS_TEST_RECIPIENTS");
 const account=process.env.TWILIO_ACCOUNT_SID?.trim(),key=process.env.TWILIO_API_KEY_SID?.trim(),secret=process.env.TWILIO_API_KEY_SECRET?.trim(),authToken=process.env.TWILIO_AUTH_TOKEN?.trim();
 const callback=localLive?(process.env.SMS_STATUS_CALLBACK_URL?.trim()||""):(process.env.SMS_STATUS_CALLBACK_URL?.trim()||`https://1200hairstudio.ch${SMS_CALLBACK_PATH}`);
 if(mode==="live"){
  if(sender!=="1200HAIR")missing.push("TWILIO_SENDER_ID");
  if(environment==="production"&&process.env.NODE_ENV!=="production")missing.push("production_runtime_required");
  if(environment!=="production"&&!localLive)missing.push("production_only_or_authorized_local_test");
  if(!/^AC[a-f0-9]{32}$/i.test(account??""))missing.push("TWILIO_ACCOUNT_SID");
  if(!/^SK[a-f0-9]{32}$/i.test(key??""))missing.push("TWILIO_API_KEY_SID");
  if(!secret)missing.push("TWILIO_API_KEY_SECRET");if(!authToken)missing.push("TWILIO_AUTH_TOKEN");
  if((!localLive||callback)&&callback!==`https://1200hairstudio.ch${SMS_CALLBACK_PATH}`)missing.push("SMS_STATUS_CALLBACK_URL");
  if(process.env.TWILIO_MESSAGING_SERVICE_SID?.trim())missing.push("messaging_service_not_enabled");
  if(testOnly&&!recipients.length)missing.push("SMS_TEST_RECIPIENTS");
 }
 const scope=mode!=="live"?mode:localLive?"local_live_test":environment==="production"?(testOnly?"production_live_test":"production_live"):"live_blocked";
 return {mode,enabled,sender,countries,environment,testOnly,localLive,localDevelopment,scope,recipients:recipients.filter((x):x is string=>!!x),account,key,secret,authToken,callback,missing,ready:enabled&&missing.length===0};
}
export function publicSmsConfiguration(){const c=smsConfiguration();return{mode:c.mode,enabled:c.enabled,sender:c.sender,countries:c.countries,environment:c.environment,testOnly:c.testOnly,localLive:c.localLive,scope:c.scope,missing:c.missing,ready:c.ready};}
