import { safeLogDetails } from "@/lib/logging";
import "server-only";
import { after } from "next/server";
import { smsConfiguration } from "./config";
import { processSms } from "./worker";
import { createAdminClient } from "@/lib/supabase/admin";
export async function recordBookingSmsConsent(appointmentId:string,enabled:boolean){
 scheduleAppointmentSms(appointmentId);
 if(!enabled)return;
 try{const {error}=await createAdminClient().rpc("sms_record_booking_consent",{p_appointment:appointmentId});if(error)throw error;}
 catch(error){console.warn("SMS BOOKING CONSENT NOT RECORDED",safeLogDetails(error));}
}

/** Queue INSERT has committed before this is registered. Never run local live customer jobs. */
export function scheduleAppointmentSms(appointmentId:string) {
 const c=smsConfiguration();
 if(!c.ready || (c.mode==='live' && (c.environment!=='production'||c.localLive)))return;
 try { after(async()=>{
  try {
   const {data,error}=await createAdminClient().from("sms_queue").select("id").eq("appointment_id",appointmentId).eq("is_test",false).eq("environment",c.environment).eq("delivery_mode",c.mode).eq("status","PENDING").lte("scheduled_at",new Date().toISOString()).limit(3);
   if(error)throw error;
   for(const row of data??[])await processSms(row.id);
  } catch(error){console.warn("SMS APPOINTMENT QUEUE PROCESSING FAILED",safeLogDetails(error));}
 }); } catch(error){console.warn("SMS APPOINTMENT WAKE REGISTRATION FAILED",safeLogDetails(error));}
}
