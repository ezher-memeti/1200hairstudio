import "server-only";
import { customerCalendarConfiguration, hash } from "./config";
import {
  calendarSettings,
  customerIntegration,
  type CustomerCalendarDB,
} from "./store";
import type { CustomerCalendarStatus } from "./client";
export function readCalendarContext() {
  try {
    const config = customerCalendarConfiguration();
    if (config) return { config, environment: config.environment };
  } catch {
    /* Manual imports remain available when automatic integration is misconfigured. */
  }
  const production =
    process.env.VERCEL_ENV === "production" ||
    (!process.env.VERCEL_ENV && process.env.NODE_ENV === "production");
  const namespace = process.env.CUSTOMER_CALENDAR_TEST_NAMESPACE;
  return {
    config: null,
    environment: production
      ? "production"
      : process.env.VERCEL_ENV === "preview"
        ? `preview:${hash(process.env.VERCEL_URL ?? "unconfigured").slice(0, 24)}`
        : `development:${namespace && /^[a-z0-9-]{1,40}$/.test(namespace) ? namespace : "disabled"}`,
  };
}
export async function readCustomerCalendarStatus(
  db: CustomerCalendarDB,
  customer: string,
  user: string,
): Promise<CustomerCalendarStatus> {
  const { config, environment } = readCalendarContext(),
    settings = await calendarSettings(db, environment);
  const allowed = Boolean(
    config &&
    (environment === "production" || config.testCustomers.includes(customer)),
  );
  const integration = await customerIntegration(
    db,
    customer,
    user,
    environment,
  );
  const { data: sub, error } = await db
    .from("customer_calendar_subscriptions")
    .select("id,setup_confirmed_at")
    .eq("customer_id", customer)
    .eq("bound_profile_id", user)
    .eq("environment", environment)
    .eq("active", true)
    .maybeSingle();
  if (error) throw new Error("storage");
  const googleEnabled = Boolean(
      allowed &&
      settings?.enabled &&
      settings.google_enabled &&
      config?.clientId &&
      config.clientSecret,
    ),
    appleEnabled = Boolean(
      allowed && settings?.enabled && settings.apple_enabled,
    );
  let credential = false;
  if (integration && googleEnabled) {
    const result = await db
      .from("customer_calendar_credentials")
      .select("integration_id")
      .eq("integration_id", integration.id)
      .maybeSingle();
    if (result.error) throw new Error("storage");
    credential = Boolean(result.data);
  }
  return {
    available: Boolean(allowed && settings?.enabled),
    googleEnabled,
    appleEnabled,
    reminderMinutes: settings?.reminder_minutes ?? 0,
    google: integration
      ? {
          status: integration.status,
          delayed: Boolean(integration.last_error_code),
          enabled: Boolean(
            googleEnabled &&
            credential &&
            integration.sync_enabled &&
            integration.status === "connected" &&
            integration.provision_state === "ready" &&
            integration.google_calendar_id &&
            !integration.last_error_code,
          ),
          canResume:
            integration.status === "paused" &&
            integration.provision_state === "ready",
          canReplace:
            integration.provision_state === "uncertain" ||
            integration.last_error_code === "calendar_missing",
        }
      : null,
    apple: {
      active: Boolean(sub),
      confirmed: Boolean(sub?.setup_confirmed_at),
    },
  };
}
export function hasUsableAutomaticCalendar(status: CustomerCalendarStatus) {
  return Boolean(
    status.available &&
    (status.google?.enabled ||
      (status.appleEnabled && status.apple.active && status.apple.confirmed)),
  );
}
