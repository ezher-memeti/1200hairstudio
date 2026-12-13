import "server-only";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { recoveryClient } from "./recovery-session";
import { authReply as reply,parseAuthRequest,authRequestHash } from "./form-handler";
import { signupState,signupReturnPath } from "./signup-state";
import { pendingSignup,signupCookie,signupConfiguration } from "./signup-progress";
import { normalizeAuthEmail,isValidEmail,isRateLimitError } from "./shared";
const maskEmail=(email:string)=>email.replace(/^(.).*(@.*)$/,"$1•••$2");
export async function signupRequest(request:Request) {
 try {
  const db=createAdminClient(),client=await createClient(),{data:{user}}=await client.auth.getUser();
  if(request.method==="GET") {
   const config=await signupConfiguration();
   if(user) {
    const state=await signupState(user.id);
    return reply({success:true,step:state.required?(user.email_confirmed_at?"phone":"email"):"complete",phone:state.phone??"",returnPath:signupReturnPath(state.returnPath),maskedEmail:maskEmail(user.email??""),locale:state.locale,unified:config.signup_otp_enabled===true});
   }
   const pending=await pendingSignup(request);
   if(!pending)return reply({success:true,step:"details",unified:config.signup_otp_enabled===true});
   const result=await db.auth.admin.getUserById(pending.user_id);
   return reply({success:true,step:"email",maskedEmail:maskEmail(result.data.user?.email??""),retryAfterSeconds:Math.max(0,Math.ceil((new Date(result.data.user?.confirmation_sent_at??0).getTime()+60000-Date.now())/1000)),unified:config.signup_otp_enabled===true});
  }
  let body;try{body=await parseAuthRequest(request)}catch{return reply({success:false,code:"invalid_request"},400)}
  if(Object.keys(body).some(k=>!["action","email","token"].includes(k))||!["verify","resend","restart"].includes(body.action as string))return reply({success:false,code:"invalid_request"},400);
  if(body.action==="restart"){
   if(user){const {error}=await client.auth.signOut({scope:"local"});if(error)throw new Error("Signup signout unavailable");}
   // No Auth account is deleted/renamed. Correct the address by starting again, or sign in.
   (await cookies()).set(signupCookie(request),"",{httpOnly:true,secure:new URL(request.url).protocol==="https:",sameSite:"lax",path:"/",maxAge:0});
   return reply({success:true});
  }
  const pending=await pendingSignup(request);
  const pendingUser=pending?await db.auth.admin.getUserById(pending.user_id):null;
  const email=normalizeAuthEmail(pendingUser?.data.user?.email??body.email);
  if(!isValidEmail(email)||email.length>254)return reply({success:false,code:"invalid_email"},400);
  const hashes=authRequestHash(request,email),{data:wait,error:budgetError}=await db.rpc("signup_email_budget",{p_client:hashes.client,p_email:hashes.email,p_action:body.action==="verify"?"verify":"send"});
  if(budgetError||typeof wait!=="number")throw new Error("Signup budget unavailable");
  if(wait>0)return reply({success:false,code:"rate_limited",retryAfterSeconds:wait},429);
  const isolated=recoveryClient();
  if(body.action==="resend") {
   const {error}=await isolated.auth.resend({type:"signup",email});
   return error?reply({success:false,code:isRateLimitError(error)?"rate_limited":"unavailable",retryAfterSeconds:60},isRateLimitError(error)?429:503):reply({success:true,code:"email_sent",retryAfterSeconds:60});
  }
  if(typeof body.token!=="string"||!/^\d{6}$/.test(body.token))return reply({success:false,code:"invalid_code"},400);
  const {data,error}=await isolated.auth.verifyOtp({email,token:body.token,type:"signup"});
  if(error||!data.session)return reply({success:false,code:isRateLimitError(error)?"rate_limited":"invalid_code",retryAfterSeconds:60},isRateLimitError(error)?429:400);
  const checked=await isolated.auth.getUser(data.session.access_token),verified=checked.data.user;
  if(checked.error||!verified?.email_confirmed_at||normalizeAuthEmail(verified.email)!==email||user&&verified.id!==user.id||pending&&pending.user_id!==verified.id)return reply({success:false,code:"forbidden"},403);
  const state=await signupState(verified.id);
  const saved=await client.auth.setSession({access_token:data.session.access_token,refresh_token:data.session.refresh_token});
  if(saved.error)throw new Error("Signup session unavailable");
  return reply({success:true,step:state.required?"phone":"complete",phone:state.phone??"",returnPath:signupReturnPath(state.returnPath)});
 }catch{
  console.warn("[AUTH] Signup verification unavailable");
  return reply({success:false,code:"unavailable"},503);
 }
}
