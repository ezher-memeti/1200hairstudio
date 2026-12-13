import { signupState } from "@/lib/auth/signup-state";
import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import type {
  CalendarCustomer,
  CustomerCalendarSettings,
  CustomerIntegration,
} from "./types";
export type CustomerCalendarDB = ReturnType<typeof createAdminClient>;
export async function ccRpc<T>(
  db: CustomerCalendarDB,
  name: string,
  args: object,
): Promise<T> {
  const { data, error } = await db.rpc(name, args);
  if (error)
    throw new Error(
      [
        "forbidden",
        "disabled",
        "rate_limited",
        "draining",
        "wrong_account",
        "stale_connection",
        "missing_refresh_token",
        "not_connected",
      ].includes(error.message)
        ? error.message
        : "storage",
    );
  return data as T;
}
export async function calendarSettings(
  db: CustomerCalendarDB,
  environment: string,
) {
  const { data, error } = await db
    .from("customer_calendar_settings")
    .select("*")
    .eq("environment", environment)
    .maybeSingle();
  if (error) throw new Error("storage");
  return data as CustomerCalendarSettings | null;
}
export async function customerIntegration(
  db: CustomerCalendarDB,
  customer: string,
  user: string,
  environment: string,
) {
  const { data, error } = await db
    .from("customer_calendar_integrations")
    .select("*")
    .eq("customer_id", customer)
    .eq("bound_profile_id", user)
    .eq("environment", environment)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error("storage");
  return data as CustomerIntegration | null;
}
export async function customerCredential(
  db: CustomerCalendarDB,
  integration: string,
) {
  const { data, error } = await db
    .from("customer_calendar_credentials")
    .select("encrypted_refresh_token")
    .eq("integration_id", integration)
    .maybeSingle();
  if (error) throw new Error("storage");
  return data?.encrypted_refresh_token as string | undefined;
}
export async function verifiedCustomer(db: CustomerCalendarDB, user: string) {
  if((await signupState(user)).required)throw new Error("forbidden");
  const { data, error } = await db
    .from("customers")
    .select("id,profile_id,is_registered,preferred_locale")
    .eq("profile_id", user)
    .limit(2);
  if (error) throw new Error("storage");
  if (
    data?.length !== 1 ||
    !data[0].is_registered ||
    data[0].profile_id !== user
  )
    throw new Error("forbidden");
  return data[0] as CalendarCustomer;
}
