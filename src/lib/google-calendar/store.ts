import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import type { CalendarIntegration } from "./types";
export type CalendarDB = ReturnType<typeof createAdminClient>;
export async function rpc<T>(db: CalendarDB, name: string, args: object): Promise<T> {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error(["rate_limited", "draining", "paused", "wrong_account", "stale_connection", "reconnect_required", "invalid_settings"].includes(error.message) ? error.message : "storage");
  return data as T;
}
export async function integrationFor(db: CalendarDB, environment: string) {
  const { data, error } = await db.from("google_calendar_integrations").select("*").eq("environment", environment).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error("storage");
  return data as CalendarIntegration | null;
}
export async function credentialFor(db: CalendarDB, id: string) {
  const { data, error } = await db.from("google_calendar_credentials").select("encrypted_refresh_token").eq("integration_id", id).maybeSingle();
  if (error) throw new Error("storage");
  return data?.encrypted_refresh_token as string | undefined;
}
