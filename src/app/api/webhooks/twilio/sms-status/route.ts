import { safeLogDetails } from "@/lib/logging";
import { createAdminClient } from "@/lib/supabase/admin";
import { smsConfiguration } from "@/lib/sms/config";
import { uuidPattern } from "@/lib/sms/core";
import { validSmsSignature } from "@/lib/sms/provider";
export const runtime="nodejs";
export async function POST(request:Request){
 const c=smsConfiguration(),url=new URL(request.url),id=url.searchParams.get("delivery");
 if(!id||!uuidPattern.test(id)||[...url.searchParams.keys()].some(x=>x!=="delivery")||request.headers.get("content-type")?.split(";")[0]!=="application/x-www-form-urlencoded")return new Response(null,{status:400});
 if(Number(request.headers.get("content-length")??0)>16384)return new Response(null,{status:413});
 const reader=request.body?.getReader();if(!reader)return new Response(null,{status:400});let raw="",size=0;const decoder=new TextDecoder();
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>16384){await reader.cancel();return new Response(null,{status:413});}raw+=decoder.decode(value,{stream:true});}raw+=decoder.decode();}finally{reader.releaseLock();}
 const values=new URLSearchParams(raw),params:Record<string,string>={};for(const [key,value]of values){if(Object.prototype.hasOwnProperty.call(params,key))return new Response(null,{status:400});params[key]=value;}
 // Reconstruct the exact configured public URL. Never trust forwarded Host or
 // protocol headers when computing the signed URL behind Vercel's proxy.
 const publicUrl=`${c.callback}?delivery=${encodeURIComponent(id)}`;
 if(!c.account||params.AccountSid!==c.account||!validSmsSignature(publicUrl,params,request.headers.get("x-twilio-signature")??""))return new Response(null,{status:403});
 if(!/^SM[a-f0-9]{32}$/i.test(params.MessageSid??""))return new Response(null,{status:400});
 const status=(params.MessageStatus??"").toUpperCase();if(!["ACCEPTED","QUEUED","SENDING","SENT","DELIVERED","UNDELIVERED","FAILED"].includes(status))return new Response(null,{status:204});
 try{
  const {error}=await createAdminClient().rpc("sms_apply_status",{p_id:id,p_sid:params.MessageSid,p_status:status,p_error:/^\d{1,8}$/.test(params.ErrorCode??"")?`twilio_${params.ErrorCode}`:null,p_segments:/^\d{1,3}$/.test(params.NumSegments??"")&&Number(params.NumSegments)>0?Number(params.NumSegments):null,p_price:null,p_currency:null});
  if(error)throw error;return new Response(null,{status:204});
 }catch(error){console.warn("SMS CALLBACK FAILED",safeLogDetails(error));return new Response(null,{status:503});}
}
