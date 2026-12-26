import { createHash, randomBytes } from "node:crypto";
import { getStoredBookingManagementUrl } from "@/lib/appointments/management";
import { smsPublicLinks, syntheticSmsLinks } from "./links";
import { parseContactPhone } from "@/lib/phone";
import { safeLogDetails } from "@/lib/logging";
import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { getCurrentUserRole } from "@/lib/auth/customer";
import { uuidPattern } from "./core";
import { resolveLocale } from "@/i18n/config";
import { normalizeSmsPhone, smsSegments, smsText, type SmsKind } from "./core";
import { smsConfiguration, isSmsLoopbackOrigin } from "./config";
import { fetchSmsStatus, sendSms, SmsProviderError } from "./provider";
export async function processSms(jobId?:string,adminTest?:{userId:string;origin:string}){
 const c=smsConfiguration();if(!c.ready)return{processed:0,disabled:true};
 // Local live processing is a user-session operation, never a scheduler path.
 if(c.localLive){
  if(!jobId||!uuidPattern.test(jobId)||!adminTest||!isSmsLoopbackOrigin(adminTest.origin))return{processed:0,disabled:true};
  const {user,role}=await getCurrentUserRole();if(!user||role!=="admin"||user.id!==adminTest.userId)return{processed:0,disabled:true};
 }
 const db=createAdminClient();
 if(c.localLive){
  const {data:owned,error:ownerError}=await db.from("sms_queue").select("id").eq("id",jobId).eq("environment","development").eq("delivery_mode","live").eq("is_test",true).eq("created_by",adminTest!.userId).maybeSingle();
  if(ownerError)throw ownerError;if(!owned)return{processed:0,disabled:true};
 }
 const {data:jobs,error}=await db.rpc("sms_claim",{p_environment:c.environment,p_mode:c.mode,p_id:jobId??null});if(error)throw error;
 const processed=await dispatchJobs(db,jobs??[],c,jobId,adminTest);
 // Reconciliation reads provider status/price; it NEVER submits a new SMS.
 if(c.mode==="live"&&!c.localLive){
  const {data:rows,error:reconcileError}=await db.rpc("sms_claim_pricing",{p_environment:c.environment});
  if(reconcileError)console.warn("SMS RECONCILIATION LOOKUP FAILED",safeLogDetails(reconcileError));
  for(const row of rows??[]){
   let pricingError:string|null=null;
   try{
    const r=await fetchSmsStatus(row.provider_sid);
    const {error}=await db.rpc("sms_apply_status",{p_id:row.id,p_sid:row.provider_sid,p_status:r.status,p_error:r.error,p_segments:r.segments,p_price:r.price,p_currency:r.currency});
    if(error)throw error;
    if(r.price===null)pricingError="missing_price";
   }catch(error){pricingError="provider_failure";console.warn("SMS STATUS RECONCILIATION FAILED",safeLogDetails(error));}
   // The claim persists backoff BEFORE contacting Twilio, including on process crashes.
   const finished=await db.rpc("sms_finish_pricing",{p_id:row.id,p_claim:row.pricing_claim,p_error:pricingError});
   if(finished.error)console.warn("SMS PRICING RESULT PERSISTENCE FAILED",safeLogDetails(finished.error));
  }
 }
 if(!c.localLive){const cleanup=await db.rpc("sms_cleanup");if(cleanup.error)console.warn("SMS RETENTION CLEANUP FAILED",safeLogDetails(cleanup.error));}
 return {processed,disabled:false};
}

type ClaimedSms={id:string;claim_token:string;kind:string;attempts:number;is_test?:boolean;created_by?:string;environment?:string;delivery_mode?:string;appointment_id?:string};
async function dispatchJobs(db:ReturnType<typeof createAdminClient>,jobs:ClaimedSms[],c:ReturnType<typeof smsConfiguration>,jobId?:string,adminTest?:{userId:string;origin:string}){
 let processed=0;
 for(const job of jobs??[]){
  let result:Record<string,unknown>;
  try{
   // Re-check the deployment emergency switch for each message.
   if(!smsConfiguration().ready)break;
   if(c.localLive&&(job.id!==jobId||job.is_test!==true||job.created_by!==adminTest?.userId||job.environment!=="development"||job.delivery_mode!=="live"))continue;
   const {data:current,error:currentError}=await db.rpc("sms_current",{p_id:job.id,p_claim:job.claim_token});if(currentError)throw currentError;
   if(!current)result={status:"SKIPPED",error:"ineligible"};
   else{
    const phone=normalizeSmsPhone(current.phone,c.countries);
    if(!phone)result={status:"SKIPPED",error:parseContactPhone(current.phone)?"UNSUPPORTED_COUNTRY":"INVALID_PHONE_NUMBER"};
    else if(c.mode==="live"&&c.testOnly&&!c.recipients.includes(phone))result={status:"SKIPPED",error:"test_recipient_not_allowed"};
    else{
     const locale=resolveLocale(current.locale);
     const links = job.is_test ? syntheticSmsLinks(locale,c.localLive) : {
       ...smsPublicLinks(locale), managementUrl: undefined as string | undefined,
     };
     if(!job.is_test && job.kind!=="cancelled" && job.appointment_id){
       try {
         links.managementUrl=await getStoredBookingManagementUrl(job.appointment_id,locale,job) ?? undefined;
       } catch(error) {
         const reason=error instanceof Error && /^management_(lookup_failed|key_unavailable|cipher_invalid|decryption_failed|binding_failed|claim_changed)$/.test(error.message)
           ? error.message : "management_lookup_failed";
         console.warn("SMS MANAGEMENT PREPARATION RETRY",{jobId:job.id,reason});
         const finish=await db.rpc("sms_finish",{p_id:job.id,p_claim:job.claim_token,p_result:{status:"PENDING",error:reason}});
         if(finish.error)console.warn("SMS RESULT PERSISTENCE FAILED",safeLogDetails(finish.error));
         processed++;continue;
       }
     }
     if(job.kind!=='cancelled'&&!links.managementUrl){
      const {error}=await db.rpc("sms_finish",{p_id:job.id,p_claim:job.claim_token,p_result:{status:"SKIPPED",error:"management_link_unavailable"}});
      if(error)console.warn("SMS RESULT PERSISTENCE FAILED",safeLogDetails(error));
      processed++;continue;
     }
     const preferenceToken = randomBytes(16).toString("base64url");
     if (!job.is_test) links.preferencesUrl += "#" + preferenceToken;
     const permissionArgs = {p_id:job.id,p_claim:job.claim_token,p_phone:phone};
     const body=smsText(job.kind as SmsKind,current.start,locale,links),estimate=smsSegments(body);
     const {data:permission,error:permissionError}=await db.rpc(job.is_test ? "sms_authorize_dispatch" : "sms_dispatch_with_preference",{
      ...permissionArgs,p_segments:estimate.segments,
      ...job.is_test ? {} : {p_hash:createHash("sha256").update(preferenceToken).digest("hex")}
     });if(permissionError)throw permissionError;
     if(permission!=="authorized")result={status:"SKIPPED",error:permission??"ineligible"};
     else result=await sendSms(phone,body,job.id,job.attempts,c.localLive?{adminId:adminTest!.userId,origin:adminTest!.origin,isTest:true}:undefined);
    }
   }
  }catch(error){
   if(error instanceof SmsProviderError)result={status:error.outcome==="retry"?"PENDING":error.outcome==="unknown"?"DELIVERY_UNKNOWN":"FAILED",error:error.code};
   else{console.warn("SMS PROCESSING FAILED",safeLogDetails(error));result={status:"DELIVERY_UNKNOWN",error:"processing_unconfirmed"};}
  }
  const {error:finishError}=await db.rpc("sms_finish",{p_id:job.id,p_claim:job.claim_token,p_result:result});
  if(finishError)console.warn("SMS RESULT PERSISTENCE FAILED",safeLogDetails(finishError));
  processed++;
 }
 return processed;
}
