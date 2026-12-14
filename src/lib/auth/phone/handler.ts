import { signupState } from "@/lib/auth/signup-state";
import "server-only";
import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { createClient as standaloneClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { parseContactPhone } from "@/lib/phone";

async function limitedText(request: Request, limit: number) {
  const reader = request.body?.getReader(); if (!reader) return null;
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let size = 0, text = "";
  try {
    while (true) { const { value, done } = await reader.read(); if (done) break; size += value.length; if (size > limit) { await reader.cancel(); return null; } text += decoder.decode(value, { stream: true }); }
    return text + decoder.decode();
  } finally { reader.releaseLock(); }
}

function reply(code: string, status = 200, extra: object = {}) {
  return Response.json({ success: status < 400, code, ...extra }, { status, headers: { "Cache-Control": "private, no-store" } });
}
function failure(error: { code?: string } | null) {
  if (["over_sms_send_rate_limit", "over_request_rate_limit"].includes(error?.code ?? "")) return reply("rate_limited", 429, { retryAfterSeconds: 60 });
  if (["otp_expired", "otp_disabled", "validation_failed"].includes(error?.code ?? "")) return reply("invalid_code", 400);
  if (error?.code === "phone_exists") return reply("phone_exists", 409);
  return reply("unavailable", 503);
}
export async function phoneVerificationRequest(request: Request) {
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (!user || authError) return reply("unauthenticated", 401);
    const { data: profile, error: roleError } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
    if (roleError || profile?.role !== "customer" || !user.email_confirmed_at || !user.email) return reply("forbidden", 403);
    const admin = createAdminClient();
    const { data: config, error: configError } = await admin.from("phone_verification_settings").select("enabled,mk_test_phones").eq("singleton", true).maybeSingle();
    const enabled = !configError && config?.enabled === true;
    const onboarding=await signupState(user.id);
    const verified = !!user.phone_confirmed_at && !!user.phone;
    if (request.method === "GET") return reply("status", 200, { enabled, phone: verified ? `+${user.phone!.replace(/^\+/, "")}` : null, confirmedAt: verified ? user.phone_confirmed_at : null, pendingPhone:parseContactPhone(user.new_phone?`+${user.new_phone.replace(/^\+/, "")}`:"")?.number??null, candidate: parseContactPhone(onboarding.required?onboarding.phone:user.user_metadata?.phone)?.number ?? "" });
    if (!enabled) return reply("disabled", 503);
    if (request.headers.get("origin") !== new URL(request.url).origin || request.headers.get("x-phone-verification") !== "1" || request.headers.get("sec-fetch-site") === "cross-site" || !request.headers.get("content-type")?.startsWith("application/json")) return reply("forbidden", 403);
    const raw = await limitedText(request, 8192);if (raw === null) return reply("invalid_request", 400);
    const body = JSON.parse(raw);
    if (!body || typeof body !== "object" || !["send", "verify"].includes(body.action)) return reply("invalid_request", 400);
    const phone = parseContactPhone(body.phone);
    if (!phone) return reply("invalid_phone", 400);
    if (phone.country !== "CH" && !(phone.country === "MK" && config.mk_test_phones?.includes(phone.number))) return reply("destination", 403);
    if (body.action === "send" && verified && phone.number === `+${user.phone!.replace(/^\+/, "")}`) return reply("already_verified", 200, { phone: phone.number, confirmedAt: user.phone_confirmed_at });
    const ip = process.env.VERCEL === "1" ? request.headers.get("x-forwarded-for") : null;
    const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!secret) return reply("unavailable", 503);
    const ipHash = createHmac("sha256", secret).update(`phone-verification:${ip && isIP(ip) ? ip : "shared-untrusted-origin"}`).digest("hex");
    if (body.action === "verify" && (!user.new_phone || `+${user.new_phone.replace(/^\+/, "")}` !== phone.number)) return reply("invalid_code", 400);
    if (body.action === "verify" && (typeof body.token !== "string" || !/^\d{6}$/.test(body.token))) return reply("invalid_code", 400);
    const { data: budget, error: budgetError } = await admin.rpc("phone_verification_budget", { p_user: user.id, p_phone: phone.number, p_ip_hash: ipHash, p_action: body.action });
    if (budgetError || !budget) return reply("unavailable", 503);
    if (budget.code !== "ok") return reply(budget.code, budget.code === "rate_limited" ? 429 : 403, { retryAfterSeconds: budget.retryAfterSeconds ?? 60 });
    if (body.action === "send") {
      if(body.initial===true){
        const {data:claimed,error:claimError}=await admin.rpc("signup_claim_initial_sms",{p_user:user.id});
        if(claimError)return reply("unavailable",503);
        if(claimed!==true)return reply("initial_skipped");
      }
      if(onboarding.required){const {error:progressError}=await admin.from("signup_onboarding").update({candidate_phone:phone.number}).eq("user_id",user.id);if(progressError)return reply("unavailable",503);}
      const { error } = await supabase.auth.updateUser({ phone: phone.number });
      return error ? failure(error) : reply("sent", 200, { retryAfterSeconds: 60 });
    }
    // verifyOtp may issue a session. Do not write its cookies before confirming ownership.
    const isolated = standaloneClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
    const { data, error } = await isolated.auth.verifyOtp({ phone: phone.number, token: body.token, type: "phone_change" });
    if (error || !data.session) return failure(error);
    const checked = await isolated.auth.getUser(data.session.access_token);
    if (checked.error || checked.data.user?.id !== user.id || !checked.data.user.phone_confirmed_at || `+${checked.data.user.phone?.replace(/^\+/, "")}` !== phone.number) return reply("forbidden", 403);
    const session = await supabase.auth.setSession({ access_token: data.session.access_token, refresh_token: data.session.refresh_token });
    return session.error ? reply("unavailable", 503) : reply("verified", 200, { phone: phone.number, confirmedAt: checked.data.user.phone_confirmed_at });
  } catch {
    // Never log request bodies, phone numbers, OTPs or raw Auth errors.
    console.warn("[AUTH] Phone verification request failed");
    return reply("unavailable", 503);
  }
}
