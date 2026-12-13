import { rememberSignup, signupConfiguration } from "@/lib/auth/signup-progress";
import { signupReturnPath } from "@/lib/auth/signup-state";

import { parseContactPhone } from "@/lib/phone";
import "server-only";
import { checkRecoveryConfiguration, recoveryClient } from "./recovery-session";
import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { safeLogDetails } from "@/lib/logging";
import { authFormFailureDetails, type AuthFormRpc } from "@/lib/auth/form-diagnostics";
import { isLocale, localizedPath, type Locale } from "@/i18n/config";
import { getLocalizedSiteUrl } from "./url";
import { isRateLimitError, isValidEmail, normalizeAuthEmail, validatePassword } from "./shared";

type Operation = "register" | "forgot-password";
function reply(body: object, status = 200, extra: Record<string, string> = {}) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store", ...extra } });
}
function requestOrigin(request: Request) {
  const incoming = new URL(request.url);
  const host = request.headers.get("host");
  if (!host) return incoming.origin;
  // Host is supplied by the browser/edge; do not trust arbitrary forwarded-host headers.
  const origin = new URL(`${incoming.protocol}//${host}`);
  if (origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash || origin.host !== host.toLowerCase()) throw new Error("forbidden");
  return origin.origin;
}
async function parse(request: Request) {
  if (request.headers.get("x-auth-form") !== "1" || request.headers.get("sec-fetch-site") === "cross-site" || (request.headers.get("origin") && request.headers.get("origin") !== requestOrigin(request))) throw new Error("forbidden");
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") throw new Error("invalid_request");
  const reader = request.body?.getReader();if (!reader) throw new Error("invalid_request");
  const chunks: Uint8Array[] = [];let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();if (done) break;
      size += value.length;if (size > 8192) { await reader.cancel();throw new Error("invalid_request"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid_request");
  return value as Record<string, unknown>;
}
function requestHash(request: Request, email: string) {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!secret) throw new Error("unavailable");
  // Trust forwarded IPs only behind the deployed Vercel edge, not arbitrary local/proxy headers.
  const ip = process.env.VERCEL === "1" ? request.headers.get("x-forwarded-for")?.trim() : null;
  const client = ip && isIP(ip) ? ip : "shared-untrusted-origin";
  const digest = (type: string, value: string) => createHmac("sha256", secret).update(`auth-form:${type}:${value}`).digest("hex");
  return { client: digest("client", client), email: digest("email", email) };
}
function signupRedirectUrl(request: Request, locale: Locale) {
  const path = "/login";
  // Preserve the initiating local origin for PKCE, even if local env points at production.
  if (process.env.NODE_ENV === "development") return new URL(localizedPath(path, locale), requestOrigin(request)).href;
  return getLocalizedSiteUrl(path, locale);
}
function duplicate() {
  console.info("[AUTH] Registration attempt: Account already exists");
  return reply({ success: false, code: "account_exists" }, 409);
}
function recoveryFailure(error: unknown) {
  let limited = false;
  try { limited = isRateLimitError(error as Parameters<typeof isRateLimitError>[0]); } catch { /* Unknown errors stay generic. */ }
  if (limited) {
    console.warn("[AUTH] Password reset: Rate limit exceeded", safeLogDetails(error));
    return reply({ success: false, code: "rate_limited", retryAfterSeconds: 60 }, 429, { "Retry-After": "60" });
  }
  console.warn("[AUTH] Password reset: Recovery request failed", safeLogDetails(error));
  return reply({ success: false, code: "email_send_failed" }, 502);
}
export async function handleAuthForm(request: Request, operation: Operation) {
  let rpc: AuthFormRpc | null = null;
  try {
    let body;
    try { body = await parse(request); } catch (error) {
      const forbidden = error instanceof Error && error.message === "forbidden";
      return reply({ success: false, code: forbidden ? "forbidden" : "invalid_request" }, forbidden ? 403 : 400);
    }
    const allowed = operation === "register" ? ["email", "locale", "password", "fullName", "phone", "marketingEmailConsent", "returnPath", "flow"] : ["email", "locale"];
    if (Object.keys(body).some(key => !allowed.includes(key)) || !isLocale(body.locale)) return reply({ success: false, code: "invalid_request" }, 400);
    const email = normalizeAuthEmail(body.email);
    if (!email || email.length > 254 || !isValidEmail(email)) return reply({ success: false, code: "invalid_email" }, 400);
    if (operation === "register") {
      if(body.flow!==undefined && body.flow!=="unified")return reply({success:false,code:"invalid_request"},400);
      if (typeof body.password !== "string" || validatePassword(body.password)) return reply({ success: false, code: "invalid_password" }, 400);
      if (typeof body.fullName !== "string" || !body.fullName.trim() || body.fullName.length > 200 || typeof body.phone !== "string" || !body.phone.trim() || body.phone.length > 80 || typeof body.marketingEmailConsent !== "boolean") return reply({ success: false, code: "invalid_request" }, 400);
    }
    const db = createAdminClient(), hashes = requestHash(request, email);
    rpc = "consume_auth_form_budget";
    const { data: retry, error: budgetError } = await db.rpc("consume_auth_form_budget", { p_action: operation, p_client_hash: hashes.client, p_email_hash: hashes.email });
    if (budgetError || typeof retry !== "number" || !Number.isFinite(retry) || retry < 0) throw budgetError ?? new Error("unavailable");
    if (retry > 0) {
      if(operation === "forgot-password") console.warn("[AUTH] Password reset: Rate limit exceeded");
      return reply({ success: false, code: "rate_limited", ...(operation === "forgot-password" ? {retryAfterSeconds:Math.ceil(retry)} : {}) }, 429, { "Retry-After": String(Math.ceil(retry)) });
    }
    rpc = "auth_form_account_exists";
    const { data: exists, error: lookupError } = await db.rpc("auth_form_account_exists", { p_email: email });
    if (lookupError || typeof exists !== "boolean") throw lookupError ?? new Error("unavailable");
    rpc = null;
    if (operation === "forgot-password") {
      if (!exists) {
        console.info("[AUTH] Password reset: Account not found");
        return reply({ success: false, code: "account_not_found" }, 404);
      }
      // Recovery OTP uses a stateless server client, never the browser session or PKCE.
      checkRecoveryConfiguration();
      rpc="recovery_otp_budget";
      const {data:budget,error:otpBudgetError}=await db.rpc("recovery_otp_budget",{p_action:"send",p_client_hash:hashes.client,p_email_hash:hashes.email});
      if(otpBudgetError||!budget||typeof budget.retryAfterSeconds!=="number")throw otpBudgetError??new Error("unavailable");
      rpc=null;
      if(budget.retryAfterSeconds>0)return reply({success:false,code:"rate_limited",retryAfterSeconds:budget.retryAfterSeconds},429,{"Retry-After":String(budget.retryAfterSeconds)});
      try {
        const supabase = recoveryClient();
        const { error } = await supabase.auth.resetPasswordForEmail(email);
        if (error) return recoveryFailure(error);
        console.info("[AUTH] Password reset: Recovery request accepted");
        return reply({ success: true, code: "email_sent" });
      } catch (error) {
        return recoveryFailure(error);
      }
    }
    if (exists) return duplicate();
    const config=await signupConfiguration();
    if(config.signup_paused)return reply({success:false,code:"signup_paused"},503);
    // This OTP UI must not silently create legacy, unenrolled accounts during a partial rollout.
    if(body.flow==="unified" && config.signup_otp_enabled!==true){
      console.warn("[AUTH] Unified signup rejected: activation disabled");
      return reply({success:false,code:"signup_unavailable"},503);
    }
    const phone=parseContactPhone(body.phone);
    if(!phone)return reply({success:false,code:"invalid_phone"},400);
    if(config.signup_otp_enabled && !config.enabled)return reply({success:false,code:"unavailable"},503);
    if(config.signup_otp_enabled && phone.country!=="CH" && !(phone.country==="MK" && config.mk_test_phones?.includes(phone.number)))return reply({success:false,code:"destination"},400);
    const supabase = config.signup_otp_enabled ? recoveryClient() : await createClient();
    const { data, error } = await supabase.auth.signUp({
      email, password: body.password as string,
      options: { emailRedirectTo: signupRedirectUrl(request, body.locale), data: {
        preferred_locale: body.locale, full_name: (body.fullName as string).trim(), phone: phone.number, marketing_email_consent: body.marketingEmailConsent, signup_return_path:signupReturnPath(body.returnPath),
      } },
    });
    if (error) {
      if (["user_already_exists", "email_exists"].includes(error.code ?? "") || /already (?:been )?registered/i.test(error.message)) return duplicate();
      console.warn("[AUTH] Registration request was not accepted", safeLogDetails(error));
      return reply({ success: false, code: isRateLimitError(error) ? "rate_limited" : "unavailable" }, isRateLimitError(error) ? 429 : 503);
    }
    // Supabase may obfuscate a concurrently-created confirmed account instead of returning an error.
    if (data.user?.identities?.length === 0) return duplicate();
    if (!data.user) throw new Error("unavailable");
    if(config.signup_otp_enabled && data.session){
      console.warn("[AUTH] Unified signup rejected: unexpected authenticated session");
      return reply({success:false,code:"unavailable"},503);
    }
    if(config.signup_otp_enabled) await rememberSignup(request,data.user.id);
    if(config.signup_otp_enabled)console.info("[AUTH] Signup accepted: email verification required; session not established; progress saved");
    return reply({ success: true, hasSession: Boolean(data.session), unified:config.signup_otp_enabled===true, flow:config.signup_otp_enabled?"unified":"legacy", ...(config.signup_otp_enabled?{nextStep:"email"}:{}) });
  } catch (error) {
    console.error("[AUTH] Form request failed", authFormFailureDetails(error, operation, rpc));
    return reply({ success: false, code: "unavailable" }, 503);
  }
}

export { parse as parseAuthRequest, requestHash as authRequestHash, reply as authReply };
