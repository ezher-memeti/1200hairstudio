import type { SupabaseClient } from "@supabase/supabase-js";

// Temporary development-only diagnostics. Fixed labels, no callback material.
export function traceRecovery(event: "code" | "verifier_present" | "verifier_absent" | "exchange_started" | "exchange_succeeded" | "exchange_failed" | "recovery_event" | "session_reaffirmed" | "session" | "cleanup" | "ready" | "invalid") {
  if (process.env.NODE_ENV !== "development") return;
  switch (event) {
    case "code": console.warn("[AUTH recovery dev] Authorization code detected"); break;
    case "verifier_present": console.warn("[AUTH recovery dev] PKCE verifier present"); break;
    case "verifier_absent": console.warn("[AUTH recovery dev] PKCE verifier absent"); break;
    case "exchange_started": console.warn("[AUTH recovery dev] Code exchange started"); break;
    case "exchange_succeeded": console.warn("[AUTH recovery dev] Code exchange succeeded"); break;
    case "exchange_failed": console.warn("[AUTH recovery dev] Code exchange failed"); break;
    case "recovery_event": console.warn("[AUTH recovery dev] PASSWORD_RECOVERY received"); break;
    case "session_reaffirmed": console.warn("[AUTH recovery dev] Same recovery session reaffirmed"); break;
    case "session": console.warn("[AUTH recovery dev] Recovery session established"); break;
    case "cleanup": console.warn("[AUTH recovery dev] URL cleanup performed"); break;
    case "ready": console.warn("[AUTH recovery dev] Recovery state ready"); break;
    case "invalid": console.warn("[AUTH recovery dev] Recovery state invalid"); break;
  }
}

// Register at client creation, before asynchronous SDK initialization can emit
// PASSWORD_RECOVERY. An ordinary persisted/SIGNED_IN session is never proof.
const recoverySessions = new WeakMap<SupabaseClient["auth"], string>();
const monitored = new WeakSet<SupabaseClient["auth"]>();
export function monitorPasswordRecovery(auth: SupabaseClient["auth"]) {
  if (monitored.has(auth)) return;
  monitored.add(auth);
  auth.onAuthStateChange((event, session) => {
    if (event === "PASSWORD_RECOVERY" && session) {
      traceRecovery("recovery_event");
      recoverySessions.set(auth, session.access_token);
    }
    else if (event === "SIGNED_IN" && session && recoverySessions.get(auth) === session.access_token) {
      traceRecovery("session_reaffirmed");
    } else if (event === "SIGNED_OUT" || event === "SIGNED_IN") recoverySessions.delete(auth);
  });
}

export type RecoveryFailure = "expired_or_consumed" | "missing_pkce_verifier" | "code_exchange_failed" | "missing_recovery_session" | "invalid_link";
/** Fixed diagnostics only; SDK errors and callback URLs are never serialized. */
export function logRecoveryFailure(reason: RecoveryFailure) {
  switch (reason) {
    case "expired_or_consumed": console.warn("[AUTH] Password recovery: expired or consumed link"); break;
    case "missing_pkce_verifier": console.warn("[AUTH] Password recovery: missing PKCE verifier"); break;
    case "code_exchange_failed": console.warn("[AUTH] Password recovery: code exchange failed"); break;
    case "missing_recovery_session": console.warn("[AUTH] Password recovery: missing recovery session"); break;
    case "invalid_link": console.warn("[AUTH] Password recovery: invalid link"); break;
  }
}

export function recoveryFailureReason(error: unknown): RecoveryFailure {
  const code = error && typeof error === "object" && "code" in error ? error.code : null;
  // Provider OTP errors deliberately do not distinguish expired from already used.
  if (code === "otp_expired" || code === "flow_state_expired" || code === "flow_state_not_found") return "expired_or_consumed";
  if (code === "pkce_code_verifier_not_found") return "missing_pkce_verifier";
  return "code_exchange_failed";
}

/** Observe the browser SDK's automatic PKCE exchange; never exchange a code twice. */
export function observePasswordRecovery(
  auth: SupabaseClient["auth"],
  url: URL,
  onState: (state: "ready" | "invalid") => void,
  clearCallback: () => void,
  onFailure: (reason: RecoveryFailure) => void = () => undefined,
) {
  monitorPasswordRecovery(auth);
  let active = true;
  let verified = false;
  let lastState: "ready" | "invalid" | undefined;
  const hash = new URLSearchParams(url.hash.slice(1));
  const hasError = [url.searchParams, hash].some(params =>
    params.has("error") || params.has("error_code") || params.has("error_description"),
  );
  const implicitRecovery = hash.get("type") === "recovery" && hash.has("access_token");
  const finish = (state: "ready" | "invalid", reason: RecoveryFailure = "missing_recovery_session", report = true) => {
    if (!active || lastState === state) return;
    lastState = state;
    if (state === "ready") verified = true;
    else if (report) onFailure(reason);
    if (state === "ready") traceRecovery("session");
    clearCallback();
    traceRecovery(state);
    onState(state);
  };

  // Subscribe before awaiting initialization. Its recovery event can precede getSession().
  const { data: { subscription } } = auth.onAuthStateChange((event, session) => {
    if (hasError) return;
    if (event === "PASSWORD_RECOVERY" && session) finish("ready");
    if (event === "SIGNED_IN" && verified && recoverySessions.get(auth) !== session?.access_token) finish("invalid", "missing_recovery_session", false);
    if (event === "SIGNED_OUT") finish("invalid", "missing_recovery_session", false);
  });

  void (async () => {
    // initialize() retains the actual exchange error; getSession() alone loses it.
    const initialization = await auth.initialize();
    const { data: { session }, error } = await auth.getSession();
    if (!active || verified) return;
    const providerError = initialization.error ?? error;
    const errorCode = url.searchParams.get("error_code") ?? hash.get("error_code");
    if (hasError) return finish("invalid", errorCode === "otp_expired" ? "expired_or_consumed" : "invalid_link");
    if (providerError) return finish("invalid", recoveryFailureReason(providerError));
    const recoverySession = session && recoverySessions.get(auth) === session.access_token;
    if (session && (implicitRecovery || recoverySession)) return finish("ready");
    finish("invalid", url.searchParams.has("code") ? "missing_pkce_verifier" : "missing_recovery_session");
  })().catch(() => {
    if (!verified) finish("invalid", "code_exchange_failed");
  });

  return () => {
    active = false;
    subscription.unsubscribe();
  };
}

/** Keep private callback material out of the address bar and subsequent navigation. */
export function cleanRecoveryUrl(url: URL) {
  const clean = new URL(url);
  for (const key of ["code", "type", "error", "error_code", "error_description", "flow_id"]) {
    clean.searchParams.delete(key);
  }
  clean.hash = "";
  return clean.pathname + clean.search;
}
