import "server-only";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { CodeChallengeMethod } from "google-auth-library";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getCurrentUserRole } from "@/lib/auth/customer";
import { isPushId } from "@/lib/push/preferences";
import { safeLogDetails } from "@/lib/logging";
import { CALENDAR_SCOPE, configuration, digest } from "./config";
import { encrypt, decrypt } from "./crypto";
import { CalendarFailure, CalendarProvider, oauthClient } from "./provider";
import { credentialFor, integrationFor, rpc, type CalendarDB } from "./store";
import { calendarSettingsReturnPath, CALENDAR_SETTINGS_PATH } from "./routes";
import { json, sameOrigin, requestOrigin } from "./http";
import type { CalendarConfig } from "./config";
import type { CalendarIntegration } from "./types";
const COOKIE = "1200_calendar_oauth";
async function sessionHash(userId: string) {
  // getCurrentUserRole has verified this same SSR session via getUser, not just decoded a JWT.
  const client = await createClient();const { data, error } = await client.auth.getSession();
  if (error || !data.session || data.session.user.id !== userId) throw new Error("unauthenticated");
  const payload = JSON.parse(Buffer.from(data.session.access_token.split(".")[1], "base64url").toString("utf8"));
  if (payload.sub !== userId || !isPushId(payload.session_id)) throw new Error("unauthenticated");
  return digest(`${userId}:${payload.session_id}`);
}
export async function setupCalendar(db: CalendarDB, config: CalendarConfig, integration: CalendarIntegration, provider: CalendarProvider, recoveryId?: string) {
  if (recoveryId) {
    if (!recoveryId.endsWith("@group.calendar.google.com") || recoveryId.length > 256) throw new Error("invalid_request");
    await provider.validateCalendar(recoveryId, integration);
    if (!await rpc<boolean>(db, "gc_set_calendar", { p_id: integration.id, p_environment: config.environment, p_epoch: integration.epoch, p_calendar: recoveryId })) throw new Error("stale_connection");
    return;
  }
  if (integration.google_calendar_id) {
    await provider.validateCalendar(integration.google_calendar_id, integration);
    if (!await rpc<boolean>(db, "gc_set_calendar", { p_id: integration.id, p_environment: config.environment, p_epoch: integration.epoch, p_calendar: integration.google_calendar_id })) throw new Error("stale_connection");
    return;
  }
  if (!await rpc<boolean>(db, "gc_provision_claim", { p_id: integration.id, p_environment: config.environment, p_epoch: integration.epoch })) throw new CalendarFailure("provisioning_unknown");
  let id;
  try { id = await provider.createCalendar(integration); }
  catch { throw new CalendarFailure("provisioning_unknown"); }
  if (!await rpc<boolean>(db, "gc_set_calendar", { p_id: integration.id, p_environment: config.environment, p_epoch: integration.epoch, p_calendar: id })) throw new CalendarFailure("provisioning_unknown");
}
export async function calendarConnect(request: Request) {
  try {
    const { user, role } = await getCurrentUserRole();if (!user) return json({ success: false, code: "unauthenticated" }, 401);if (role !== "admin") return json({ success: false, code: "forbidden" }, 403);
    sameOrigin(request, true);
    const config = configuration();if (config && config.origin !== requestOrigin(request)) throw new Error("configuration");if (!config) return json({ success: false, code: "configuration" }, 503);
    const url = new URL(request.url), locale = url.searchParams.get("locale") === "en" ? "en" : "de";
    if ([...url.searchParams.keys()].some(key => key !== "locale")) throw new Error("invalid_request");
    const state = randomBytes(32).toString("base64url"), client = oauthClient(config);
    const verifier = await client.generateCodeVerifierAsync();
    if (!verifier.codeChallenge) throw new Error("configuration");
    const db = createAdminClient();
    await rpc(db, "gc_begin_oauth", { p_environment: config.environment, p_admin: user.id, p_session: await sessionHash(user.id), p_hash: digest(state), p_verifier: encrypt(verifier.codeVerifier, `state:${config.environment}:${digest(state)}`), p_return: `/${locale}${CALENDAR_SETTINGS_PATH}` });
    const response = NextResponse.redirect(client.generateAuthUrl({ scope: [CALENDAR_SCOPE, "openid"], access_type: "offline", prompt: "consent select_account", include_granted_scopes: false, state, nonce: digest(state), code_challenge: verifier.codeChallenge, code_challenge_method: CodeChallengeMethod.S256 }));
    response.cookies.set(COOKIE, state, { httpOnly: true, secure: config.origin.startsWith("https:"), sameSite: "lax", path: "/api/admin/integrations/google-calendar/callback", maxAge: 600 });
    response.headers.set("Cache-Control", "private, no-store");return response;
  } catch { return json({ success: false, code: "connection_unavailable" }, 409); }
}
export async function calendarCallback(request: Request) {
  let returnPath = `/de${CALENDAR_SETTINGS_PATH}`, config: CalendarConfig | null = null;
  let db: CalendarDB | undefined, stateContext: { id: string; epoch: number } | undefined;
  const redirect = (code: string) => {
    const response = NextResponse.redirect(new URL(`${returnPath}?calendar=${encodeURIComponent(code)}`, config?.origin ?? "https://1200hairstudio.ch"));
    response.cookies.set(COOKIE, "", { httpOnly: true, secure: (config?.origin ?? "https:").startsWith("https:"), sameSite: "lax", path: "/api/admin/integrations/google-calendar/callback", maxAge: 0 });
    response.headers.set("Cache-Control", "private, no-store");response.headers.set("Referrer-Policy", "no-referrer");return response;
  };
  try {
    const { user, role } = await getCurrentUserRole();if (!user || role !== "admin") return json({ success: false, code: "forbidden" }, 403);
    config = configuration();if (!config) return json({ success: false, code: "configuration" }, 503);
    const url = new URL(request.url), state = url.searchParams.get("state"), cookie = (await cookies()).get(COOKIE)?.value;
    if (!state || !cookie || !/^[A-Za-z0-9_-]{43}$/.test(state) || state.length !== cookie.length || !timingSafeEqual(Buffer.from(state), Buffer.from(cookie))) throw new Error("invalid_state");
    db = createAdminClient();
    const stored = await rpc<{ integration_id: string; encrypted_verifier: string; epoch: number; return_path: string } | null>(db, "gc_consume_oauth", { p_hash: digest(state), p_admin: user.id, p_session: await sessionHash(user.id), p_environment: config.environment });
    const destination = stored && calendarSettingsReturnPath(stored.return_path);
    if (!stored || !destination) throw new Error("invalid_state");
    returnPath = destination;stateContext = { id: stored.integration_id, epoch: stored.epoch };
    if (url.searchParams.has("error")) throw new Error("authorization");
    const code = url.searchParams.get("code");if (!code || code.length > 4096) throw new Error("invalid_state");
    const client = oauthClient(config);
    const { tokens } = await client.getToken({ code, codeVerifier: decrypt(stored.encrypted_verifier, `state:${config.environment}:${digest(state)}`), redirect_uri: config.redirect });
    if (!tokens.id_token || !tokens.scope?.split(" ").includes(CALENDAR_SCOPE)) throw new Error("authorization");
    const verified = (await client.verifyIdToken({ idToken: tokens.id_token, audience: config.clientId })).getPayload();
    if (!verified?.sub || verified.nonce !== digest(state)) throw new Error("authorization");
    const integration = await integrationFor(db, config.environment);
    if (!integration || integration.id !== stored.integration_id || integration.epoch !== stored.epoch || integration.status !== "connecting") throw new Error("stale_connection");
    if (integration.google_account_identifier && (integration.google_account_identifier !== verified.sub || integration.oauth_client_hash !== digest(config.clientId))) throw new Error("wrong_account");
    let token = tokens.refresh_token;
    if (!token && integration.google_account_identifier === verified.sub && integration.oauth_client_hash === digest(config.clientId)) {
      const old = await credentialFor(db, integration.id);if (old) token = decrypt(old, `token:${config.environment}:${integration.id}`);
    }
    if (!token) throw new Error("missing_refresh_token");
    await rpc(db, "gc_save_credentials", { p_id: integration.id, p_environment: config.environment, p_epoch: integration.epoch, p_sub: verified.sub, p_email: verified.email_verified ? verified.email ?? null : null, p_client: digest(config.clientId), p_token: encrypt(token, `token:${config.environment}:${integration.id}`), p_version: config.keyVersion, p_scopes: tokens.scope.split(" ") });
    try { await setupCalendar(db, config, integration, new CalendarProvider(config, token)); }
    catch (error) {
      const code = error instanceof CalendarFailure && ["calendar_missing", "ownership_conflict", "authorization"].includes(error.code) ? error.code : "provisioning_unknown";
      await rpc(db, "gc_problem", { p_id: integration.id, p_environment: config.environment, p_epoch: integration.epoch, p_code: code, p_pause: true });return redirect(code);
    }
    return redirect("connected");
  } catch (error) {
    if (!config) return json({ success: false, code: "configuration" }, 503);
    const code = error instanceof Error && ["invalid_state", "wrong_account", "missing_refresh_token", "configuration", "authorization", "stale_connection"].includes(error.message) ? error.message : "connection_unavailable";
    if (stateContext && db && !["invalid_state", "stale_connection"].includes(code)) {
      try { await rpc(db, "gc_problem", { p_id: stateContext.id, p_environment: config.environment, p_epoch: stateContext.epoch, p_code: ["authorization", "wrong_account", "missing_refresh_token"].includes(code) ? "authorization" : "configuration", p_pause: true }); }
      catch (statusError) { console.error("CALENDAR OAUTH STATUS PERSISTENCE FAILED", safeLogDetails(statusError)); }
    }
    return redirect(code);
  }
}
