import "server-only";
import { createHash } from "node:crypto";
export const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.app.created";
export const CALENDAR_NAME = "1200 HAIRSTUDIO — Appointments";
export const CALLBACK_PATH = "/api/admin/integrations/google-calendar/callback";
export function digest(value: string) { return createHash("sha256").update(value).digest("hex"); }
export function configuration() {
  if (process.env.GOOGLE_CALENDAR_ENABLED !== "true") return null;
  const clientId = process.env.GOOGLE_CALENDAR_CLIENT_ID?.trim(), clientSecret = process.env.GOOGLE_CALENDAR_CLIENT_SECRET?.trim();
  const redirect = process.env.GOOGLE_CALENDAR_REDIRECT_URI?.trim(), key = process.env.GOOGLE_CALENDAR_TOKEN_ENCRYPTION_KEY?.trim();
  if (!clientId || !clientSecret || !redirect || !key || Buffer.from(key, "base64").length !== 32 || clientId === process.env.GOOGLE_CLIENT_ID?.trim()) throw new Error("configuration");
  const uri = new URL(redirect);
  if (uri.pathname !== CALLBACK_PATH || uri.username || uri.password || uri.hash || uri.search) throw new Error("configuration");
  const deployment = process.env.VERCEL_ENV;
  const production = deployment === "production" || (!deployment && process.env.NODE_ENV === "production");
  let environment: string;
  if (production) {
    if (uri.origin !== "https://1200hairstudio.ch") throw new Error("configuration");
    environment = "production";
  } else {
    if (process.env.GOOGLE_CALENDAR_ALLOW_NONPRODUCTION !== "true") throw new Error("configuration");
    if (deployment === "preview") {
      if (uri.protocol !== "https:" || ![process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL].includes(uri.host) || ["1200hairstudio.ch", "www.1200hairstudio.ch"].includes(uri.hostname)) throw new Error("configuration");
      environment = `preview:${digest(process.env.VERCEL_URL ?? uri.host).slice(0, 24)}`;
    } else {
      if (uri.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(uri.hostname)) throw new Error("configuration");
      const namespace = process.env.GOOGLE_CALENDAR_TEST_NAMESPACE;
      if (!namespace || !/^[a-z0-9-]{1,40}$/.test(namespace)) throw new Error("configuration");
      environment = `development:${namespace}`;
    }
  }
  const testIds = (process.env.GOOGLE_CALENDAR_TEST_APPOINTMENT_IDS ?? "").split(",").map(x => x.trim()).filter(Boolean);
  if (testIds.length > 20 || testIds.some(x => !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x))) throw new Error("configuration");
  return { clientId, clientSecret, redirect, environment, origin: uri.origin, testIds, keyVersion: process.env.GOOGLE_CALENDAR_KEY_VERSION?.trim() || "v1" };
}
export type CalendarConfig = NonNullable<ReturnType<typeof configuration>>;
