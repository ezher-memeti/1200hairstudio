import "server-only";
import { randomUUID } from "node:crypto";
import { getCurrentUserRole } from "@/lib/auth/customer";
import { createAdminClient } from "@/lib/supabase/admin";
import { input } from "@/lib/google-calendar/http";
import { customerJson as json } from "@/lib/customer-calendar/http";
import { rpc } from "@/lib/google-calendar/store";
import { isCalendarId } from "@/lib/customer-calendar/config";
import {
  subscriptionToken,
  encryptCustomerSecret,
  decryptCustomerSecret,
} from "@/lib/customer-calendar/crypto";
import { subscriptionUrls } from "@/lib/calendar/subscription";
import { adminFeedConfig } from "./config";

const fail = (code: string, status: number) =>
  json({ success: false, code }, status);
export async function manageSubscription(request: Request, action: string) {
  try {
    const { user, role } = await getCurrentUserRole();
    if (!user) return fail("unauthenticated", 401);
    if (role !== "admin") return fail("forbidden", 403);
    if (
      !["status", "apple", "confirm-apple", "revoke", "rotate"].includes(action)
    )
      return fail("invalid_request", 404);
    if (request.method !== (action === "status" ? "GET" : "POST"))
      return fail("invalid_request", 405);
    const { origin, environment } = adminFeedConfig();
    const context = (id: string) =>
      `1200-admin-calendar-v1:${environment}:${user.id}:${id}`;
    const args: Record<string, unknown> = {
      p_user: user.id,
      p_environment: environment,
      p_action: action,
    };
    if (action !== "status") {
      const body = await input(request);
      const issue = action === "apple" || action === "rotate";
      const allowed = [
        ...(issue ? ["locale"] : []),
        ...(action === "apple" ? [] : ["id", "confirm"]),
      ];
      if (Object.keys(body).some((key) => !allowed.includes(key)))
        return fail("invalid_request", 400);
      if (action !== "apple") {
        if (body.confirm !== true || !isCalendarId(body.id))
          return fail("invalid_request", 400);
        args.p_expected = body.id;
      }
      if (issue) {
        if (body.locale !== "de" && body.locale !== "en")
          return fail("invalid_request", 400);
        const id = randomUUID(),
          { token, hash } = subscriptionToken();
        Object.assign(args, {
          p_id: id,
          p_hash: hash,
          p_cipher: encryptCustomerSecret(token, context(id)),
          p_locale: body.locale,
        });
      }
    }
    const sub = await rpc<{
      id: string | null;
      confirmed: boolean;
      cipher: string | null;
      code?: string;
    } | null>(createAdminClient(), "admin_calendar_subscription", args);
    if (!sub) return fail("forbidden", 403);
    if (sub.code) return fail("stale_connection", 409);
    const links =
      sub.id && sub.cipher
        ? subscriptionUrls(
            origin,
            "admin",
            decryptCustomerSecret(sub.cipher, context(sub.id)),
          )
        : {};
    return json({
      success: true,
      apple: { active: !!sub.id, id: sub.id, confirmed: sub.confirmed, testOnly: environment !== "production" },
      ...links,
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "forbidden" || code === "invalid_request")
      return fail(code, code === "forbidden" ? 403 : 400);
    return fail(code === "configuration" ? code : "storage", 503);
  }
}
