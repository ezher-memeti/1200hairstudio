import "server-only";
import { syncCalendarIncrementally } from "@/lib/background/incremental-calendar";
import { readCustomerCalendarStatus } from "./status";
import { randomUUID } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { getCurrentUserRole } from "@/lib/auth/customer";
import { customerCalendarOwner } from "./auth";
import {
  customerCalendarConfiguration,
  REMINDER_MINUTES,
  type ReminderMinutes,
} from "./config";
import {
  verifiedCustomer,
  calendarSettings,
  ccRpc,
  customerCredential,
  customerIntegration,
} from "./store";
import {
  decryptCustomerSecret,
  encryptCustomerSecret,
  secretContext,
  subscriptionToken,
} from "./crypto";
import { customerInput, customerJson, customerError } from "./http";
import { CustomerCalendarProvider } from "./provider";
import { provisionCustomerCalendar } from "./oauth";
export type CustomerAction =
  | "confirm-apple"
  | "sync"
  | "verify"
  | "status"
  | "apple"
  | "rotate"
  | "revoke"
  | "disconnect"
  | "resume"
  | "replace"
  | "recover";
export async function customerCalendarApi(
  request: Request,
  action: CustomerAction,
) {
  try {
    if (action === "status") {
      if (new URL(request.url).search) throw new Error("invalid_request");
      const { user, role } = await getCurrentUserRole();
      if (!user) throw new Error("unauthenticated");
      if (role !== "customer" || !user.email_confirmed_at)
        throw new Error("forbidden");
      const db = createAdminClient(),
        customer = await verifiedCustomer(db, user.id);
      if ((await ccRpc(db, "cc_owner", { p_user: user.id })) !== customer.id)
        throw new Error("forbidden");
      return customerJson({
        success: true,
        ...(await readCustomerCalendarStatus(db, customer.id, user.id)),
      });
    }
    const { user, customer, db, config } = await customerCalendarOwner(),
      settings = await calendarSettings(db, config.environment);
    const body = await customerInput(request),
      allowed = [
        "verify",
        "confirm-apple",
        "apple",
        "rotate",
        "revoke",
        "disconnect",
        "replace",
        "recover",
      ].includes(action)
        ? ["confirm", ...(action === "recover" ? ["calendarId"] : [])]
        : [];
    if (Object.keys(body).some((key) => !allowed.includes(key)))
      throw new Error("invalid_request");
    if (
      [
        "verify",
        "confirm-apple",
        "rotate",
        "revoke",
        "disconnect",
        "replace",
        "recover",
      ].includes(action) &&
      body.confirm !== true
    )
      throw new Error("invalid_request");
    if (action === "confirm-apple") {
      if (!settings?.enabled || !settings.apple_enabled)
        throw new Error("disabled");
      const { data, error } = await db
        .from("customer_calendar_subscriptions")
        .update({ setup_confirmed_at: new Date().toISOString() })
        .eq("customer_id", customer.id)
        .eq("bound_profile_id", user.id)
        .eq("environment", config.environment)
        .eq("active", true)
        .select("id")
        .maybeSingle();
      if (error) throw new Error("storage");
      if (!data) throw new Error("not_connected");
      return customerJson({ success: true });
    }
    if (action === "apple" || action === "rotate") {
      const { id, token, hash } = (() => {
        const generated = subscriptionToken();
        return { id: randomUUID(), ...generated };
      })();
      const sub = await ccRpc<{ id: string; encrypted_token: string | null }>(
        db,
        "cc_subscription",
        {
          p_user: user.id,
          p_environment: config.environment,
          p_id: id,
          p_hash: hash,
          p_cipher: encryptCustomerSecret(
            token,
            secretContext("subscription", config.environment, customer.id, id),
          ),
          p_version: config.keyVersion,
          p_rotate: action === "rotate",
        },
      );
      if (!sub.encrypted_token) throw new Error("rotate_required");
      const plain = decryptCustomerSecret(
        sub.encrypted_token,
        secretContext("subscription", config.environment, customer.id, sub.id),
      );
      const https = `${config.origin}/api/calendar/customer-feed/${plain}`;
      return customerJson({
        success: true,
        https,
        webcal: https.replace(/^https?:/, "webcal:"),
      });
    }
    if (action === "revoke") {
      await ccRpc(db, "cc_revoke_subscription", {
        p_user: user.id,
        p_environment: config.environment,
      });
      return customerJson({ success: true });
    }
    if (["sync", "verify", "resume"].includes(action)) {
      const integration = await customerIntegration(db, customer.id, user.id, config.environment);
      if (!integration) throw new Error("not_connected");
      if (action === "verify") {
        await ccRpc(db, "cc_control", { p_user: user.id, p_environment: config.environment, p_action: "recover" });
        await ccRpc(db, "cc_scan_one", { p_id: integration.id, p_environment: config.environment, p_test_ids: config.testIds, p_force: true });
        return customerJson({ success: true, code: "syncQueued" });
      }
      if (action === "sync" || integration.status === "connected" && integration.sync_enabled) {
        return customerJson({ success: true, ...await syncCalendarIncrementally(db, { kind: "customer", integration, environment: config.environment, user: user.id, origin: config.origin, testIds: config.testIds, settings: settings! }) });
      }
    }
    const result = await ccRpc<string>(db, "cc_control", {
      p_user: user.id,
      p_environment: config.environment,
      p_action: action,
    });
    if (result === "draining") throw new Error("draining");
    if (action === "replace" || action === "recover") {
      const integration = await customerIntegration(
        db,
        customer.id,
        user.id,
        config.environment,
      );
      if (!integration) throw new Error("not_connected");
      const cipher = await customerCredential(db, integration.id);
      if (!cipher) throw new Error("missing_refresh_token");
      if (
        action === "recover" &&
        (typeof body.calendarId !== "string" || body.calendarId.length > 256)
      )
        throw new Error("invalid_request");
      await provisionCustomerCalendar(
        db,
        config,
        integration,
        user.id,
        new CustomerCalendarProvider(
          config,
          decryptCustomerSecret(
            cipher,
            secretContext(
              "google",
              config.environment,
              customer.id,
              integration.id,
            ),
          ),
        ),
        action === "recover" ? String(body.calendarId) : undefined,
      );
    }
    if (action === "resume") {
      const integration = await customerIntegration(
        db,
        customer.id,
        user.id,
        config.environment,
      );
      if (integration)
        await ccRpc(db, "cc_scan_one", {
          p_id: integration.id,
          p_environment: config.environment,
          p_test_ids: config.testIds,
          p_force: true,
        });
    }
    return customerJson({ success: true });
  } catch (error) {
    if (
      action === "status" &&
      error instanceof Error &&
      error.message === "disabled"
    )
      return customerJson({
        success: true,
        available: false,
        googleEnabled: false,
        appleEnabled: false,
        reminderMinutes: 1440,
        google: null,
        apple: { active: false },
      });
    return customerError(error);
  }
}
export async function customerCalendarAdminApi(
  request: Request,
  action: "status" | "settings" | "retry",
) {
  try {
    const { user, role } = await getCurrentUserRole();
    if (!user) throw new Error("unauthenticated");
    if (role !== "admin") throw new Error("forbidden");
    const config = customerCalendarConfiguration();
    if (!config)
      return action === "status"
        ? customerJson({
            success: true,
            configured: false,
            settings: null,
            googleCount: 0,
            appleCount: 0,
            pending: 0,
            failed: 0,
          })
        : customerError(new Error("disabled"));
    const db = createAdminClient();
    if (action === "status")
      return customerJson({
        success: true,
        configured: true,
        ...(await ccRpc<object>(db, "cc_admin_status", {
          p_user: user.id,
          p_environment: config.environment,
        })),
      });
    const body = await customerInput(request);
    if (action === "retry") {
      if (Object.keys(body).length) throw new Error("invalid_request");
      await ccRpc(db, "cc_admin_retry", {
        p_user: user.id,
        p_environment: config.environment,
      });
    } else {
      if (
        Object.keys(body).some(
          (key) =>
            ![
              "enabled",
              "googleEnabled",
              "appleEnabled",
              "reminderMinutes",
            ].includes(key),
        ) ||
        typeof body.enabled !== "boolean" ||
        typeof body.googleEnabled !== "boolean" ||
        typeof body.appleEnabled !== "boolean" ||
        !REMINDER_MINUTES.includes(body.reminderMinutes as ReminderMinutes)
      )
        throw new Error("invalid_request");
      await ccRpc(db, "cc_admin_settings", {
        p_user: user.id,
        p_environment: config.environment,
        p_enabled: body.enabled,
        p_google: body.googleEnabled,
        p_apple: body.appleEnabled,
        p_reminder: body.reminderMinutes,
      });
    }
    return customerJson({ success: true });
  } catch (error) {
    return customerError(error);
  }
}
