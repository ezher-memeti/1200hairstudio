import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

export function recoveryClient() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    // Native email OTP recovery is deliberately stateless and independent of
    // browser PKCE. Other application auth clients retain their existing PKCE.
    global: { fetch: (input,init) => fetch(input,{...init,signal:AbortSignal.any([AbortSignal.timeout(10000),...(init?.signal?[init.signal]:[])])}) },
    auth: { flowType: "implicit", persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
function key() {
  const value = process.env.AUTH_RECOVERY_ENCRYPTION_KEY?.trim() ?? "";
  const result = Buffer.from(value, "base64");
  if (result.length !== 32 || result.toString("base64") !== value) throw new Error("recovery_configuration");
  return result;
}
export function checkRecoveryConfiguration() {
  if(process.env.AUTH_RECOVERY_OTP_ENABLED!=="true")throw new Error("recovery_not_enabled");
  key();
}
export const recoveryCookie = (secure: boolean) => secure ? "__Host-1200-recovery" : "1200-recovery";
export function recoveryHash(value: string) { return createHash("sha256").update(value).digest("hex"); }
export function newRecoverySecret() { return randomBytes(32).toString("base64url"); }
export function encryptRecovery(session: {access_token:string;refresh_token:string;email:string}) {
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(Buffer.from("1200-recovery-v1"));
  const data = Buffer.concat([cipher.update(JSON.stringify(session), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64url");
}
export function decryptRecovery(value: string): {access_token:string;refresh_token:string;email:string} {
  const data = Buffer.from(value,"base64url"), decipher = createDecipheriv("aes-256-gcm",key(),data.subarray(0,12));
  decipher.setAAD(Buffer.from("1200-recovery-v1"));decipher.setAuthTag(data.subarray(12,28));
  const session = JSON.parse(Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString("utf8"));
  if(typeof session.access_token!=="string"||typeof session.refresh_token!=="string"||typeof session.email!=="string")throw new Error("invalid_session");
  return session;
}
export function recoverySessionId(accessToken:string) {
  const id=JSON.parse(Buffer.from(accessToken.split(".")[1],"base64url").toString("utf8")).session_id;
  if(typeof id!=="string"||!/^[a-f0-9-]{36}$/i.test(id))throw new Error("invalid_session");
  return id as string;
}
