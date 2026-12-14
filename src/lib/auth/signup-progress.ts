import "server-only";
import { randomBytes, createHash } from "node:crypto";
import { cookies } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
export const signupHash=(value:string)=>createHash("sha256").update(value).digest("hex");
export const signupCookie=(request:Request)=>new URL(request.url).protocol==="https:"?"__Host-1200-signup":"1200-signup";
export async function rememberSignup(request:Request,userId:string) {
 const token=randomBytes(32).toString("base64url"),db=createAdminClient();
 const {data,error}=await db.from("signup_onboarding").update({resume_hash:signupHash(token),resume_expires_at:new Date(Date.now()+7*86400000).toISOString()}).eq("user_id",userId).select("user_id");
 if(error||!data?.length)throw new Error("Signup progress unavailable");
 (await cookies()).set(signupCookie(request),token,{httpOnly:true,secure:new URL(request.url).protocol==="https:",sameSite:"lax",path:"/",maxAge:7*86400});
}
export async function pendingSignup(request:Request) {
 const token=(await cookies()).get(signupCookie(request))?.value;
 if(!token||!/^[A-Za-z0-9_-]{43}$/.test(token))return null;
 const {data,error}=await createAdminClient().from("signup_onboarding").select("user_id,candidate_phone,locale,return_path").eq("resume_hash",signupHash(token)).gt("resume_expires_at",new Date().toISOString()).maybeSingle();
 if(error)throw new Error("Signup progress unavailable");return data;
}
export async function signupConfiguration() {
 const {data,error}=await createAdminClient().from("phone_verification_settings").select("enabled,signup_otp_enabled,signup_paused,mk_test_phones").eq("singleton",true).single();
 if(error||!data)throw new Error("Signup configuration unavailable");return data;
}
