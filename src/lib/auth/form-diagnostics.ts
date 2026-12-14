import "server-only";
import { safeLogDetails } from "@/lib/logging";

export type AuthFormRpc = "consume_auth_form_budget" | "auth_form_account_exists" | "recovery_otp_budget";
const argumentsByRpc = {
  recovery_otp_budget: ["p_action", "p_client_hash", "p_email_hash"],
  consume_auth_form_budget: ["p_action", "p_client_hash", "p_email_hash"],
  auth_form_account_exists: ["p_email"],
} as const;
// Match only PostgREST's structural function-resolution diagnostics. Arbitrary
// SQL/provider text can contain submitted values, so it must never be logged.
const fn = "public\\.(?:consume_auth_form_budget|auth_form_account_exists|recovery_otp_budget)";
const parameter = "(?:p_action|p_client_hash|p_email_hash|p_email)";
const parameters = `${parameter}(?:, ?${parameter})*`;
const call = `${fn}\\((?:${parameters})?\\)`;
const structural = {
  message: new RegExp(`^(?:Could not find the function ${call} in the schema cache|Could not find the ${call} function in the schema cache)\\.?$`),
  details: new RegExp(`^Searched for the function ${fn} (?:with parameters ${parameters}|without parameters) or with a single unnamed json/jsonb parameter, but no matches were found in the schema cache\\.$`),
  hint: new RegExp(`^(?:Perhaps you meant to call the function ${fn}(?:\\((?:${parameters})?\\))?|If a new function was created in the database with this name and parameters, try reloading the schema cache\\.)$`),
};
export function authFormFailureDetails(error: unknown, form: "register" | "forgot-password", rpc: AuthFormRpc | null) {
  const result: Record<string, unknown> = { ...safeLogDetails(error), form, operation: rpc ? "public." + rpc : "form_processing" };
  if (!rpc) return result;
  result.parameterNames = argumentsByRpc[rpc];
  for (const field of ["message", "details", "hint"] as const) {
    result[field] = null;
    try {
      const value = error && typeof error === "object" ? (error as Record<string, unknown>)[field] : undefined;
      if (value !== undefined && value !== null) result[field] = result.code === "PGRST202" && typeof value === "string" && value.length <= 1600 && structural[field].test(value) ? value : "[redacted: unrecognized diagnostic text]";
    } catch { result[field] = "[redacted: unreadable diagnostic]"; }
  }
  return result;
}
