import "server-only";
import { getCurrentUserRole } from "@/lib/auth/customer";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { customerCalendarConfiguration, hash, isCalendarId } from "./config";
import { ccRpc, verifiedCustomer } from "./store";
export async function customerCalendarOwner() {
  const { user, role } = await getCurrentUserRole();
  if (!user) throw new Error("unauthenticated");
  if (role !== "customer" || !user.email_confirmed_at)
    throw new Error("forbidden");
  const config = customerCalendarConfiguration();
  if (!config) throw new Error("disabled");
  const db = createAdminClient(),
    customer = await verifiedCustomer(db, user.id);
  if (
    config.environment !== "production" &&
    !config.testCustomers.includes(customer.id)
  )
    throw new Error("forbidden");
  if (
    (await ccRpc<string>(db, "cc_owner", { p_user: user.id })) !== customer.id
  )
    throw new Error("forbidden");
  return { user, customer, db, config };
}
export async function customerSessionHash(user: string) {
  const client = await createClient(),
    { data, error } = await client.auth.getSession();
  if (error || data.session?.user.id !== user)
    throw new Error("unauthenticated");
  const payload = JSON.parse(
    Buffer.from(data.session.access_token.split(".")[1], "base64url").toString(
      "utf8",
    ),
  );
  if (payload.sub !== user || !isCalendarId(payload.session_id))
    throw new Error("unauthenticated");
  return hash(`${user}:${payload.session_id}`);
}
