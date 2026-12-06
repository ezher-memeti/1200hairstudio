import { createBrowserClient } from "@supabase/ssr";
import { monitorPasswordRecovery, traceRecovery } from "@/lib/auth/recovery";

export function createClient() {
  if (typeof window !== "undefined" && new URL(window.location.href).searchParams.has("code") && /\/reset-password$/.test(window.location.pathname)) {
    traceRecovery("code");
    traceRecovery(document.cookie.split(";").some(cookie => cookie.split("=")[0].includes("-code-verifier")) ? "verifier_present" : "verifier_absent");
  }
  const client = createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    process.env.NODE_ENV === "development" ? { global: { fetch: async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const exchange = url.pathname.endsWith("/auth/v1/token") && url.searchParams.get("grant_type") === "pkce";
      if (exchange) traceRecovery("exchange_started");
      try {
        const response = await fetch(input, init);
        if (exchange) traceRecovery(response.ok ? "exchange_succeeded" : "exchange_failed");
        return response;
      } catch (error) {
        if (exchange) traceRecovery("exchange_failed");
        throw error;
      }
    } } } : {},
  );
  monitorPasswordRecovery(client.auth);
  return client;
}
