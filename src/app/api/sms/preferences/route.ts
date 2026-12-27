import { createHash } from "node:crypto";
import { parseContactPhone } from "@/lib/phone";
import { signupState } from "@/lib/auth/signup-state";
import { safeLogDetails } from "@/lib/logging";
import { getCurrentUserRole } from "@/lib/auth/customer";
import { resolveManagedAppointment } from "@/lib/appointments/management";
import { createAdminClient } from "@/lib/supabase/admin";
import { smsBody,smsReply } from "@/lib/sms/http";
export const runtime="nodejs";
export async function POST(request:Request){
 let body;try{body=await smsBody(request);}catch{return smsReply({success:false,code:"invalid_request"},400);}
 if(Object.keys(body).some(x=>!["token","link","enabled"].includes(x))||(body.enabled!==undefined&&typeof body.enabled!=="boolean"))return smsReply({success:false,code:"invalid_request"},400);
 try{
  const db=createAdminClient();
  if(body.link!==undefined){
   if(body.token!==undefined||typeof body.link!=="string"||!/^[-_A-Za-z0-9]{22}$/.test(body.link))return smsReply({success:false,code:"invalid_link"},400);
   const {data,error}=await db.rpc("sms_link_preference",{p_hash:createHash("sha256").update(body.link).digest("hex"),p_enabled:body.enabled??null});
   if(error)throw error;
   return data===null?smsReply({success:false,code:"invalid_link"},404):smsReply({success:true,enabled:data});
  }
  if(body.token!==undefined){
   if(typeof body.token!=="string")return smsReply({success:false,code:"forbidden"},403);
   const managed=await resolveManagedAppointment(body.token);if(!managed)return smsReply({success:false,code:"forbidden"},403);
   if(typeof body.enabled==="boolean"){
     const {error}=await db.rpc("sms_managed_preference",{p_id:managed.appointment.id,p_enabled:body.enabled});if(error)throw error;
   }
   const {data,error}=await db.rpc("sms_has_consent",{p_appointment:managed.appointment.id});if(error)throw error;return smsReply({success:true,enabled:!!data});
  }
  const {user,role}=await getCurrentUserRole();if(!user)return smsReply({success:false,code:"unauthenticated"},401);if(role!=="customer")return smsReply({success:false,code:"forbidden"},403);
  if((await signupState(user.id)).required)return smsReply({success:false,code:"signup_required"},403);
  const {data:customer,error:lookupError}=await db.from("customers").select("id,phone").eq("profile_id",user.id).eq("is_registered",true).single();if(lookupError||!customer)return smsReply({success:false,code:"forbidden"},403);
  if(typeof body.enabled==="boolean"){const {error}=await db.rpc("sms_set_customer_preference",{p_customer:customer.id,p_enabled:body.enabled});if(error)throw error;}
  const {data,error}=await db.rpc("sms_preference_state",{cid:customer.id,num:parseContactPhone(customer.phone)?.number??null});if(error)throw error;return smsReply({success:true,enabled:data??false});
 }catch(error){console.warn("SMS PREFERENCE REQUEST FAILED",safeLogDetails(error));return smsReply({success:false,code:"unavailable"},503);}
}
