import "server-only";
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
    const { user, customer, db, config } = await customerCalendarOwner(),
      settings = await calendarSettings(db, config.environment);
    if (action === "status") {
      if (new URL(request.url).search) throw new Error("invalid_request");
      const integration = await customerIntegration(
          db,
          customer.id,
          user.id,
          config.environment,
        ),
        { data: sub, error } = await db
          .from("customer_calendar_subscriptions")
          .select("id")
          .eq("customer_id", customer.id)
          .eq("bound_profile_id", user.id)
          .eq("environment", config.environment)
          .eq("active", true)
          .maybeSingle();
      if (error) throw new Error("storage");
      return customerJson({
        success: true,
        available: Boolean(settings?.enabled),
        googleEnabled: Boolean(
          settings?.enabled &&
          settings.google_enabled &&
          config.clientId &&
          config.clientSecret,
        ),
        appleEnabled: Boolean(settings?.enabled && settings.apple_enabled),
        reminderMinutes: settings?.reminder_minutes ?? 1440,
        google: integration
          ? {
              status: integration.status,
              delayed: Boolean(integration.last_error_code),
              enabled:
                integration.sync_enabled &&
                Boolean(settings?.enabled && settings.google_enabled),
              canResume:
                integration.status === "paused" &&
                integration.provision_state === "ready",
              canReplace:
                integration.provision_state === "uncertain" ||
                integration.last_error_code === "calendar_missing",
            }
          : null,
        apple: { active: Boolean(sub) },
      });
    }
    const body = await customerInput(request),
      allowed = [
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
      ["rotate", "revoke", "disconnect", "replace", "recover"].includes(
        action,
      ) &&
      body.confirm !== true
    )
      throw new Error("invalid_request");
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
