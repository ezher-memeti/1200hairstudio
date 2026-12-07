import "server-only";
import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { safeLogDetails } from "@/lib/logging";
import { isLocale } from "@/i18n/config";
import { parseAuthRequest, authRequestHash } from "./form-handler";
import { normalizeAuthEmail, isValidEmail, validatePassword, isRateLimitError } from "./shared";
import { recoveryClient, recoveryCookie, recoveryHash, newRecoverySecret, encryptRecovery, decryptRecovery, recoverySessionId, checkRecoveryConfiguration } from "./recovery-session";

type Action="verify"|"password"|"status"|"cancel";
export async function handleRecovery(request:Request,action:Action) {
  const secure=new URL(request.url).protocol==="https:",name=recoveryCookie(secure);
  const respond=(code:string,status=200,extra:Record<string,unknown>={},cookie?:string|null)=>{
    const response=NextResponse.json({success:status<400,code,...extra},{status,headers:{"Cache-Control":"private, no-store","Pragma":"no-cache",...(typeof extra.retryAfterSeconds==="number"?{"Retry-After":String(extra.retryAfterSeconds)}:{})}});
    if(cookie!==undefined)response.cookies.set(name,cookie??"",{httpOnly:true,secure,sameSite:"strict",path:"/",maxAge:cookie?600:0});
    return response;
  };
  try {
    let body;
    try {body=await parseAuthRequest(request);}catch{return respond("invalid_request",400);}
    const fields=action==="verify"?["email","token","locale"]:action==="password"?["email","password","confirmPassword","locale"]:action==="status"?["email","locale"]:["locale"];
    if(!isLocale(body.locale)||Object.keys(body).some(field=>!fields.includes(field)))return respond("invalid_request",400);
    checkRecoveryConfiguration();
    const db=createAdminClient();
    const secret=request.headers.get("cookie")?.split(";").map(part=>part.trim()).find(part=>part.startsWith(name+"="))?.slice(name.length+1);
    const hash=secret&&/^[a-zA-Z0-9_-]{43}$/.test(secret)?recoveryHash(secret):null;
    if(action==="verify"){
      const email=normalizeAuthEmail(body.email);
      if(email.length>254||!isValidEmail(email))return respond("invalid_email",400);
      // Strings preserve leading zeros. Invalid shapes do not contact Auth.
      if(typeof body.token!=="string"||!/^\d{6}$/.test(body.token))return respond("invalid_code",400);
      const hashes=authRequestHash(request,email);
      const {data:budget,error:budgetError}=await db.rpc("recovery_otp_budget",{p_action:"verify",p_client_hash:hashes.client,p_email_hash:hashes.email});
      if(budgetError||!budget||typeof budget.retryAfterSeconds!=="number"||typeof budget.remainingAttempts!=="number")throw budgetError??new Error("unavailable");
      if(budget.retryAfterSeconds>0)return respond("rate_limited",429,{retryAfterSeconds:budget.retryAfterSeconds});
      const client=recoveryClient();
      const {data,error}=await client.auth.verifyOtp({email,token:body.token,type:"recovery"});
      if(error||!data.session||!data.user){
        if(error)console.warn("[AUTH] Recovery OTP verification rejected",safeLogDetails(error));
        if(budget.remainingAttempts===0)return respond("rate_limited",429,{retryAfterSeconds:900});
        // Supabase's otp_expired conflates incorrect/expired/consumed codes.
        if(isRateLimitError(error))return respond("rate_limited",429,{retryAfterSeconds:900});
        if(error?.code==="otp_expired")return respond("invalid_or_expired_code",400);
        if(error&&["invalid_credentials","validation_failed"].includes(error.code??""))return respond("invalid_code",400);
        return respond("unavailable",503);
      }
      try {
        if(normalizeAuthEmail(data.user.email)!==email)throw new Error("invalid_session");
        const {data:factors,error:factorError}=await client.auth.mfa.listFactors();
        if(factorError)throw factorError;
        if(factors.all.some(factor=>factor.status==="verified")){
          await client.auth.signOut({scope:"local"});return respond("mfa_required",403);
        }
        const sessionId=recoverySessionId(data.session.access_token),proof=newRecoverySecret();
        const {error:storeError}=await db.rpc("store_recovery_authorization",{p_hash:recoveryHash(proof),p_user_id:data.user.id,p_session_id:sessionId,p_encrypted_session:encryptRecovery({access_token:data.session.access_token,refresh_token:data.session.refresh_token,email}),p_email_hash:hashes.email});
        if(storeError)throw storeError;
        return respond("verified",200,{},proof);
      }catch(error){
        console.error("[AUTH] Recovery authorization could not be established",safeLogDetails(error));
        const {error:revokeError}=await client.auth.signOut({scope:"local"}).catch(error=>({error}));
        if(revokeError)console.warn("[AUTH] Recovery session revocation failed",safeLogDetails(revokeError));
        return respond("verification_failed",503,{},null);
      }
    }
    if(!hash)return respond(action==="status"?"verification_required":"recovery_expired",action==="status"?200:401,{},action==="status"?undefined:null);
    if(action==="status"){
      const {data,error}=await db.from("auth_recovery_authorizations").select("expires_at,consumed_at,encrypted_session").eq("token_hash",hash).maybeSingle();
      if(error)throw error;
      if(data&&!data.consumed_at&&Date.parse(data.expires_at)>Date.now()){
        const expectedEmail=normalizeAuthEmail(body.email);
        // Email is an intent check, never authorization by itself. This avoids
        // resuming a different tab/account's shared recovery cookie.
        if(expectedEmail&&decryptRecovery(data.encrypted_session).email===expectedEmail)return respond("verified");
        return respond("verification_required");
      }
      // Status is read-only: a late response must never delete a newer proof.
      return respond("verification_required");
    }
    if(action==="password"){
      if(typeof body.password!=="string"||body.password.length>1024||validatePassword(body.password))return respond("invalid_password",400);
      if(!isValidEmail(normalizeAuthEmail(body.email)))return respond("invalid_email",400);
      if(body.password!==body.confirmPassword)return respond("password_mismatch",400);
    }
    const {data:claimed,error:claimError}=await db.rpc("claim_recovery_authorization",{p_hash:hash});
    if(claimError)throw claimError;
    const authorization=claimed?.[0];
    if(!authorization)return respond("recovery_expired",401,{},null);
    // The durable claim consumes authorization BEFORE any password mutation.
    // Even a timeout/uncertain provider result cannot be automatically retried.
    const client=recoveryClient();let updated=false,validationRetry=false;
    try {
      const session=decryptRecovery(authorization.encrypted_session);
      const {data,error}=await client.auth.setSession(session);
      if(error||!data.session||recoverySessionId(data.session.access_token)!==authorization.session_id)return respond("recovery_expired",401,{},null);
      const {data:userData,error:userError}=await client.auth.getUser();
      if(userError||userData.user?.id!==authorization.user_id)return respond("recovery_expired",401,{},null);
      if(action==="cancel")return respond("cancelled",200,{},null);
      if(normalizeAuthEmail(userData.user.email)!==normalizeAuthEmail(body.email))return respond("recovery_expired",401,{},null);
      const {data:factors,error:factorError}=await client.auth.mfa.listFactors();
      if(factorError)throw factorError;
      if(factors.all.some(factor=>factor.status==="verified"))return respond("mfa_required",403,{},null);
      const {data:updatedUser,error:updateError}=await client.auth.updateUser({password:body.password as string});
      // Only explicit password-policy rejections guarantee no mutation occurred.
      // Never reauthorize after transport failures or generic validation errors.
      if(updateError&&["same_password","weak_password"].includes(updateError.code??"")&&[400,422].includes(updateError.status??0)){
        const proof=newRecoverySecret(),now=new Date().toISOString();
        const {data:rotated,error:rotationError}=await db.from("auth_recovery_authorizations").update({
          token_hash:recoveryHash(proof),consumed_at:null,update_lease_until:null,
          encrypted_session:encryptRecovery({access_token:data.session.access_token,refresh_token:data.session.refresh_token,email:normalizeAuthEmail(userData.user.email)}),
        }).eq("token_hash",hash).not("consumed_at","is",null).gt("expires_at",now).gt("update_lease_until",now).select("token_hash").maybeSingle();
        if(rotationError)throw rotationError;
        if(!rotated)return respond("recovery_expired",401,{},null);
        // Atomic nonce rotation preserves the original DB expiry and invalidates
        // the claimed nonce, including concurrent/replayed requests using it.
        validationRetry=true;
        return respond(updateError.code!,400,{},proof);
      }
      if(updateError||updatedUser.user?.id!==authorization.user_id){console.warn("[AUTH] Recovery password update rejected",safeLogDetails(updateError));return respond("password_update_failed",502,{},null);}
      updated=true;
      return respond("password_updated",200,{},null);
    }finally{
      // A lease also serializes updates across separately verified OTP sessions.
      // Keep it for 90s on uncertain outcomes. Explicit validation rejection
      // releases it only through the atomic proof rotation above.
      if(updated||action==="cancel"){
        try {
          const {error}=await db.from("auth_recovery_authorizations").update({update_lease_until:null}).eq("token_hash",hash);
          if(error)console.warn("[AUTH] Recovery update lease cleanup failed",safeLogDetails(error));
        } catch(error) {
          // Cleanup failure cannot turn a confirmed password update into a
          // retryable failure. The durable lease expires independently.
          console.warn("[AUTH] Recovery update lease cleanup failed",safeLogDetails(error));
        }
      }
      // Successful password recovery revokes the recovered user's refresh
      // sessions globally. An unrelated browser login is never overwritten.
      if(!validationRetry){
        const {error}=await client.auth.signOut({scope:updated?"global":"local"}).catch(error=>({error}));
        if(error)console.warn("[AUTH] Recovery session revocation failed",safeLogDetails(error));
      }
    }
  }catch(error){
    console.error("[AUTH] Recovery operation failed",safeLogDetails(error));
    return respond(action==="password"?"password_update_failed":"unavailable",503,{},action==="password"||action==="cancel"?null:undefined);
  }
}
