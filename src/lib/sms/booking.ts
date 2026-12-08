import { safeLogDetails } from "@/lib/logging";
import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
export async function recordBookingSmsConsent(appointmentId:string,enabled:boolean){
 if(!enabled)return;
 try{const {error}=await createAdminClient().rpc("sms_record_booking_consent",{p_appointment:appointmentId});if(error)throw error;}
 catch(error){console.warn("SMS BOOKING CONSENT NOT RECORDED",safeLogDetails(error));}
}
