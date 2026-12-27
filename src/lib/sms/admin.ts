import { syntheticSmsLinks } from "./links";
import { safeLogDetails } from "@/lib/logging";
import "server-only";
import { getCurrentUserRole } from "@/lib/auth/customer";
import { createAdminClient } from "@/lib/supabase/admin";
import { getZurichDateKeyFromIso } from "@/lib/appointments/date-utils";
import { isLocale } from "@/i18n/config";
import { smsConfiguration, publicSmsConfiguration, isLocalSmsRequest } from "./config";
import { maskSmsPhone, normalizeSmsPhone, smsKinds, smsSegments, smsText, uuidPattern, type SmsKind } from "./core";
import { smsBody, smsReply } from "./http";
import { fetchSmsStatus } from "./provider";
import { processSms } from "./worker";
const statuses=["PENDING","PROCESSING","QUEUED","SENT","DELIVERED","UNDELIVERED","FAILED","CANCELLED","SKIPPED","SIMULATED","DELIVERY_UNKNOWN"];
const booleans=["enabled","confirmation","reminder","rescheduled","cancelled","second_reminder"];
const integers=["reminder_minutes","second_minutes","monthly_limit"];
export async function handleSmsAdmin(request:Request,action:"settings"|"history"|"test"|"status"){
 try{
  const {user,role}=await getCurrentUserRole();if(!user)return smsReply({success:false,code:"unauthenticated"},401);if(role!=="admin")return smsReply({success:false,code:"forbidden"},403);
  const db=createAdminClient(),c=smsConfiguration();
  if(request.method==="GET"){
   if(action==="settings"){
    const [{data:settings,error},{data:usage,error:usageError}]=await Promise.all([db.from("sms_settings").select("*").eq("singleton",true).single(),db.rpc("sms_usage")]);if(error||usageError)throw new Error("unavailable");return smsReply({success:true,settings,usage,configuration:publicSmsConfiguration()});
   }
   const p=new URL(request.url).searchParams,page=Number(p.get("page")??1),pageSize=Number(p.get("pageSize")??20),status=p.get("status"),kind=p.get("kind"),from=p.get("from"),to=p.get("to"),search=p.get("search");
   if(![10,20,50].includes(pageSize)||!Number.isInteger(page)||page<1||page>10000||(status&&!statuses.includes(status))||(kind&&!smsKinds.includes(kind as SmsKind))||[from,to].some(x=>x&&(!/^\d{4}-\d{2}-\d{2}$/.test(x)||!Number.isFinite(Date.parse(x))))||(search&&!uuidPattern.test(search))||[...p.keys()].some(x=>!["page","pageSize","status","kind","from","to","search"].includes(x)))return smsReply({success:false,code:"invalid_request"},400);
   let query=db.from("sms_queue").select("id,appointment_id,customer_id,kind,locale,scheduled_at,sent_at,delivered_at,processed_at,status,delivery_mode,phone,estimated_segments,actual_segments,actual_price,price_currency,provider_error,is_test,created_by,provider_sid",{count:"exact"}).eq("environment",c.environment).order("created_at",{ascending:false}).order("id",{ascending:false}).range((page-1)*pageSize,page*pageSize-1);
   if(status)query=query.eq("status",status);if(kind)query=query.eq("kind",kind);if(from)query=query.gte("created_at",`${from}T00:00:00Z`);if(to)query=query.lte("created_at",`${to}T23:59:59.999999Z`);if(search)query=query.or(`id.eq.${search},appointment_id.eq.${search},customer_id.eq.${search}`);
   const {data,error,count}=await query;if(error)throw error;
   const ids=(data??[]).map(row=>row.appointment_id).filter((id):id is string=>typeof id==="string");
   const linked=ids.length?await db.from("appointments").select("id,start_at").in("id",ids):{data:[],error:null};if(linked.error)throw linked.error;
   const hrefs=new Map((linked.data??[]).map(a=>[a.id,`/admin/appointments?view=day&date=${getZurichDateKeyFromIso(a.start_at)}&appointmentId=${a.id}`]));
   return smsReply({success:true,items:(data??[]).map(row=>{const {created_by,provider_sid,...item}=row;return{...item,phone:maskSmsPhone(row.phone),appointment_href:hrefs.get(row.appointment_id)??null,can_refresh_status:row.is_test&&row.delivery_mode==="live"&&created_by===user.id&&/^SM[a-f0-9]{32}$/i.test(provider_sid??"")};}),count:count??0,page,pageSize});
  }
  let body;try{body=await smsBody(request);}catch{return smsReply({success:false,code:"invalid_request"},400);}
  if(c.localLive&&!isLocalSmsRequest(request))return smsReply({success:false,code:"local_request_required"},403);
  if(action==="status"){
   if(Object.keys(body).length!==1||typeof body.id!=="string"||!uuidPattern.test(body.id))return smsReply({success:false,code:"invalid_request"},400);
   if(c.mode!=="live"||!c.ready)return smsReply({success:false,code:"disabled"},503);
   const {data:wait,error:budgetError}=await db.rpc("consume_auth_form_bucket",{p_key:`sms:status:${user.id}`,p_limit:10});if(budgetError)throw budgetError;
   if(typeof wait!=="number")throw new Error("unavailable");if(wait>0)return smsReply({success:false,code:"rate_limited",retryAfterSeconds:wait},429);
   const {data:row,error:lookupError}=await db.from("sms_queue").select("id,provider_sid,environment").eq("id",body.id).eq("delivery_mode","live").eq("is_test",true).eq("created_by",user.id).maybeSingle();if(lookupError)throw lookupError;
   if(!row||!/^SM[a-f0-9]{32}$/i.test(row.provider_sid??""))return smsReply({success:false,code:"status_unavailable"},404);
   if(row.environment!==c.environment)return smsReply({success:false,code:"forbidden"},403);
   const reported=await fetchSmsStatus(row.provider_sid);
   const {data:applied,error:applyError}=await db.rpc("sms_apply_status",{p_id:row.id,p_sid:row.provider_sid,p_status:reported.status,p_error:reported.error,p_segments:reported.segments,p_price:reported.price,p_currency:reported.currency});if(applyError)throw applyError;
   if(!applied)return smsReply({success:false,code:"status_unavailable"},502);
   const {data:result,error:resultError}=await db.from("sms_queue").select("id,status,delivery_mode,provider_sid,provider_error").eq("id",row.id).single();if(resultError)throw resultError;
   return smsReply({success:true,result});
  }
  if(action==="settings"){
   if(c.environment!=="production"){
    const {data:stored,error:scopeError}=await db.from("sms_settings").select("environment").eq("singleton",true).single();if(scopeError)throw scopeError;
    if(stored.environment==="production")return smsReply({success:false,code:"production_settings_protected"},409);
   }
   if(Object.keys(body).some(x=>![...booleans,...integers,"thank_you","review_url"].includes(x))||booleans.some(k=>typeof body[k]!=="boolean")||integers.some(k=>!Number.isInteger(body[k]))||Number(body.reminder_minutes)<30||Number(body.reminder_minutes)>10080||Number(body.second_minutes)<15||Number(body.second_minutes)>10080||Number(body.monthly_limit)<1||Number(body.monthly_limit)>10000||(body.second_reminder&&Number(body.second_minutes)>=Number(body.reminder_minutes)))return smsReply({success:false,code:"invalid_request"},400);
   if(body.thank_you!==undefined && typeof body.thank_you!=="boolean")return smsReply({success:false,code:"invalid_request"},400);
   if(body.review_url!==undefined){
    if(typeof body.review_url!=="string"||body.review_url.length>1000)return smsReply({success:false,code:"invalid_request"},400);
    if(body.review_url){const url=new URL(body.review_url);if(url.protocol!=="https:"||url.username||url.password||!["g.page","search.google.com","maps.google.com","www.google.com","google.com","maps.app.goo.gl"].includes(url.hostname))return smsReply({success:false,code:"invalid_request"},400);}
   }
   const {error}=await db.rpc("sms_save_settings",{p_values:body,p_environment:c.environment,p_mode:c.mode});if(error)throw error;return smsReply({success:true});
  }
  if(Object.keys(body).some(x=>!["recipient","kind","locale","preview","confirmed","operationId"].includes(x))||typeof body.kind!=="string"||!smsKinds.includes(body.kind as SmsKind)||!isLocale(body.locale)||typeof body.preview!=="boolean")return smsReply({success:false,code:"invalid_request"},400);
  const phone=normalizeSmsPhone(body.recipient,c.countries);if(!phone)return smsReply({success:false,code:"invalid_recipient"},400);
  const start=new Date(Date.now()+86400000).toISOString(),text=smsText(body.kind as SmsKind,start,body.locale,syntheticSmsLinks(body.locale,c.localLive)),estimate=smsSegments(text);
  if(body.preview)return smsReply({success:true,text,...estimate,mode:c.mode,sender:c.sender,locale:body.locale,link:body.kind==="cancelled"?syntheticSmsLinks(body.locale,c.localLive).bookingUrl:syntheticSmsLinks(body.locale,c.localLive).managementUrl});
  if(!c.ready)return smsReply({success:false,code:"disabled"},503);
  if(c.mode==="live"&&(body.confirmed!==true||!c.recipients.includes(phone)))return smsReply({success:false,code:"test_recipient_not_allowed"},403);
  if(typeof body.operationId!=="string"||!uuidPattern.test(body.operationId))return smsReply({success:false,code:"invalid_request"},400);
  const {data:retry,error:rateError}=await db.rpc("consume_auth_form_bucket",{p_key:`sms:test:${user.id}`,p_limit:3});if(rateError)throw rateError;if(typeof retry!=="number")throw new Error("unavailable");if(retry>0)return smsReply({success:false,code:"rate_limited",retryAfterSeconds:retry},429);
  const {data:settings,error:settingsError}=await db.from("sms_settings").select("enabled,environment,delivery_mode").eq("singleton",true).single();if(settingsError)throw settingsError;
  if(!settings.enabled||settings.environment!==c.environment||settings.delivery_mode!==c.mode)return smsReply({success:false,code:"settings_inactive"},409);
  const key=`${c.localLive?"sms-local-live-test":"sms-test"}:${user.id}:${body.operationId}`;
  const {data:inserted,error:insertError}=await db.from("sms_queue").upsert({kind:body.kind,locale:body.locale,environment:c.environment,delivery_mode:c.mode,phone,is_test:true,created_by:user.id,appointment_start:start,scheduled_at:new Date().toISOString(),idempotency_key:key},{onConflict:"idempotency_key",ignoreDuplicates:true}).select("id");if(insertError)throw insertError;
  let id=inserted?.[0]?.id;
  if(!id){const {data:existing,error:lookupError}=await db.from("sms_queue").select("id").eq("idempotency_key",key).single();if(lookupError)throw lookupError;id=existing.id;}
  await processSms(id,c.localLive?{userId:user.id,origin:new URL(request.url).origin}:undefined);
  const {data:result,error:resultError}=await db.from("sms_queue").select("id,status,delivery_mode,provider_sid,provider_error").eq("id",id).single();if(resultError)throw resultError;
  return smsReply({success:true,result,simulated:c.mode!=="live"});
 }catch(error){console.warn("SMS ADMIN REQUEST FAILED",safeLogDetails(error));return smsReply({success:false,code:"unavailable"},503);}
}
