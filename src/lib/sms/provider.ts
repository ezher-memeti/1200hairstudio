import "server-only";
import { randomUUID } from "node:crypto";
import twilio from "twilio";
import { normalizeSmsPhone, uuidPattern } from "./core";
import { smsConfiguration, isSmsLoopbackOrigin } from "./config";
export class SmsProviderError extends Error{constructor(public code:string,public outcome:"retry"|"failed"|"unknown"){super(code);}}
function client(){const c=smsConfiguration();if(!c.ready||c.mode!=="live")throw new SmsProviderError("not_configured","failed");return twilio(c.key!,c.secret!,{accountSid:c.account!,autoRetry:false,timeout:10000});}
export type LocalSmsTestContext={adminId:string;origin:string;isTest:true};
export async function sendSms(to:string,body:string,id:string,attempt:number,localTest?:LocalSmsTestContext){
 const c=smsConfiguration();if(!c.ready)throw new SmsProviderError("not_configured","failed");
 if(normalizeSmsPhone(to,c.countries)!==to)throw new SmsProviderError("invalid_recipient","failed");
 if(c.mode!=="live"){
  const failure=process.env.SMS_SIMULATED_FAILURE;
  if(failure==="permanent")throw new SmsProviderError("simulated_invalid_recipient","failed");
  if(failure==="timeout")throw new SmsProviderError("simulated_timeout","unknown");
  if(failure==="transient"&&attempt===1)throw new SmsProviderError("simulated_rate_limit","retry");
  return {sid:`${c.mode.toUpperCase()}_${randomUUID()}`,status:"SIMULATED",segments:null,price:null,currency:null};
 }
 if(c.localLive&&(!localTest||localTest.isTest!==true||!uuidPattern.test(localTest.adminId)||!isSmsLoopbackOrigin(localTest.origin)))throw new SmsProviderError("local_admin_test_required","failed");
 if(c.testOnly&&!c.recipients.includes(to))throw new SmsProviderError("test_recipient_not_allowed","failed");
 try{
  const message=await client().messages.create({from:c.sender,to,body,...(c.callback?{statusCallback:`${c.callback}?delivery=${encodeURIComponent(id)}`}:{})});
  if(!/^SM[a-f0-9]{32}$/i.test(message.sid??""))throw new SmsProviderError("invalid_provider_response","unknown");
  return{sid:message.sid,status:message.status==="sent"?"SENT":message.status==="failed"?"FAILED":message.status==="undelivered"?"UNDELIVERED":"QUEUED",segments:Number(message.numSegments)||null,price:message.price?Math.abs(Number(message.price)):null,currency:message.priceUnit};
 }catch(error){
  if(error instanceof SmsProviderError)throw error;
  const e=error as {status?:number;code?:number};
  const code=Number.isInteger(e.code)?`twilio_${e.code}`:"provider_transport_error";
  // Explicit 429 means no acceptance. All network/5xx uncertainty is terminal
  // DELIVERY_UNKNOWN, never an automatic send retry.
  throw new SmsProviderError(code,e.status===429?"retry":e.status&&e.status>=400&&e.status<500?"failed":"unknown");
 }
}
export async function fetchSmsStatus(sid:string){
 if(!/^SM[a-f0-9]{32}$/i.test(sid))throw new Error("invalid_sid");const m=await client().messages(sid).fetch();
 return{status:m.status.toUpperCase(),segments:Number(m.numSegments)||null,price:m.price?Math.abs(Number(m.price)):null,currency:m.priceUnit,error:m.errorCode?`twilio_${m.errorCode}`:null};
}
export function validSmsSignature(url:string,params:Record<string,string>,signature:string){const c=smsConfiguration();return !!c.authToken&&twilio.validateRequest(c.authToken,signature,url,params);}
