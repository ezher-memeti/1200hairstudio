import "server-only";
import { createHash } from "node:crypto";
export const CUSTOMER_CALENDAR_CALLBACK =
  "/api/customer/integrations/google-calendar/callback";
export const CUSTOMER_CALENDAR_SCOPES = [
  "openid",
  "https://www.googleapis.com/auth/calendar.app.created",
] as const;
export const REMINDER_MINUTES = [0, 60, 120, 720, 1440, 2880] as const;
export type ReminderMinutes = (typeof REMINDER_MINUTES)[number];
export const isCalendarId = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
export const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export function customerCalendarConfiguration() {
  if (process.env.CUSTOMER_CALENDAR_ENABLED !== "true") return null;
  const redirect = process.env.CUSTOMER_CALENDAR_GOOGLE_REDIRECT_URI?.trim();
  const key = process.env.CUSTOMER_CALENDAR_TOKEN_ENCRYPTION_KEY?.trim(),
    keyVersion = process.env.CUSTOMER_CALENDAR_KEY_VERSION?.trim() || "v1";
  if (
    !redirect ||
    !key ||
    !/^[A-Za-z0-9+/]{43}=$/.test(key) ||
    Buffer.from(key, "base64").length !== 32 ||
    !/^[A-Za-z0-9_-]{1,20}$/.test(keyVersion)
  )
    throw new Error("configuration");
  if (
    [
      process.env.GOOGLE_CALENDAR_TOKEN_ENCRYPTION_KEY,
      process.env.VAPID_PRIVATE_KEY,
    ].some((shared) => shared?.trim() === key)
  )
    throw new Error("configuration");
  const url = new URL(redirect);
  if (
    url.pathname !== CUSTOMER_CALENDAR_CALLBACK ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error("configuration");
  const production =
    process.env.VERCEL_ENV === "production" ||
    (!process.env.VERCEL_ENV && process.env.NODE_ENV === "production");
  let environment = "production";
  if (production) {
    if (url.origin !== "https://1200hairstudio.ch")
      throw new Error("configuration");
  } else {
    if (process.env.CUSTOMER_CALENDAR_ALLOW_NONPRODUCTION !== "true")
      throw new Error("configuration");
    if (process.env.VERCEL_ENV === "preview") {
      if (
        url.protocol !== "https:" ||
        ![process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL].includes(
          url.host,
        ) ||
        ["1200hairstudio.ch", "www.1200hairstudio.ch"].includes(url.hostname)
      )
        throw new Error("configuration");
      environment = `preview:${hash(process.env.VERCEL_URL ?? url.host).slice(0, 24)}`;
    } else {
      const name = process.env.CUSTOMER_CALENDAR_TEST_NAMESPACE;
      if (
        url.protocol !== "http:" ||
        !["localhost", "127.0.0.1"].includes(url.hostname) ||
        !name ||
        !/^[a-z0-9-]{1,40}$/.test(name)
      )
        throw new Error("configuration");
      environment = `development:${name}`;
    }
  }
  const ids = (name: string, limit: number) => {
    const values = (process.env[name] ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
    if (values.length > limit || values.some((x) => !isCalendarId(x)))
      throw new Error("configuration");
    return values;
  };
  const clientId = process.env.CUSTOMER_CALENDAR_GOOGLE_CLIENT_ID?.trim(),
    clientSecret = process.env.CUSTOMER_CALENDAR_GOOGLE_CLIENT_SECRET?.trim();
  // Apple-only installations need no Google credential. Google actions separately require both.
  if (
    clientId &&
    [process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CALENDAR_CLIENT_ID].some(
      (shared) => shared?.trim() === clientId,
    )
  )
    throw new Error("configuration");
  return {
    environment,
    origin: url.origin,
    redirect,
    keyVersion,
    clientId,
    clientSecret,
    testCustomers: ids("CUSTOMER_CALENDAR_TEST_CUSTOMER_IDS", 10),
    testIds: ids("CUSTOMER_CALENDAR_TEST_APPOINTMENT_IDS", 20),
  };
}
export type CustomerCalendarConfig = NonNullable<
  ReturnType<typeof customerCalendarConfiguration>
>;
export function googleConfiguration(config: CustomerCalendarConfig) {
  if (!config.clientId || !config.clientSecret)
    throw new Error("configuration");
  return {
    ...config,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
  };
}
export function customerCalendarReturn(value: string) {
  return /^\/(en|de)\/account$/.test(value) ? value : null;
}
