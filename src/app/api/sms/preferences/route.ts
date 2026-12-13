import { signupState } from "@/lib/auth/signup-state";
import { safeLogDetails } from "@/lib/logging";
import { getCurrentUserRole } from "@/lib/auth/customer";
import { resolveManagedAppointment } from "@/lib/appointments/management";
import { createAdminClient } from "@/lib/supabase/admin";
import { smsBody,smsReply } from "@/lib/sms/http";
export const runtime="nodejs";
export async function POST(request:Request){
 let body;try{body=await smsBody(request);}catch{return smsReply({success:false,code:"invalid_request"},400);}
 if(Object.keys(body).some(x=>!["token","enabled"].includes(x))||(body.enabled!==undefined&&typeof body.enabled!=="boolean"))return smsReply({success:false,code:"invalid_request"},400);
 try{
  const db=createAdminClient();
  if(body.token!==undefined){
   if(typeof body.token!=="string"||body.enabled===true)return smsReply({success:false,code:"forbidden"},403);
   const managed=await resolveManagedAppointment(body.token);if(!managed)return smsReply({success:false,code:"forbidden"},403);
   if(body.enabled===false){const {error}=await db.from("appointments").update({sms_opted_out:true,sms_opt_in:false}).eq("id",managed.appointment.id);if(error)throw error;}
   const {data,error}=await db.rpc("sms_has_consent",{p_appointment:managed.appointment.id});if(error)throw error;return smsReply({success:true,enabled:!!data});
  }
  const {user,role}=await getCurrentUserRole();if(!user)return smsReply({success:false,code:"unauthenticated"},401);if(role!=="customer")return smsReply({success:false,code:"forbidden"},403);
  if((await signupState(user.id)).required)return smsReply({success:false,code:"signup_required"},403);
  const {data:customer,error:lookupError}=await db.from("customers").select("id").eq("profile_id",user.id).eq("is_registered",true).single();if(lookupError||!customer)return smsReply({success:false,code:"forbidden"},403);
  if(typeof body.enabled==="boolean"){const {error}=await db.rpc("sms_set_customer_preference",{p_customer:customer.id,p_enabled:body.enabled});if(error)throw error;}
  const {data,error}=await db.from("sms_customer_preferences").select("enabled").eq("customer_id",customer.id).maybeSingle();if(error)throw error;return smsReply({success:true,enabled:data?.enabled??false});
 }catch(error){console.warn("SMS PREFERENCE REQUEST FAILED",safeLogDetails(error));return smsReply({success:false,code:"unavailable"},503);}
}
