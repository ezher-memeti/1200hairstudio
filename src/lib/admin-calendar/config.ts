import "server-only";
import { getSiteUrl, PRODUCTION_SITE_URL } from "@/lib/auth/url";
import { hash, isCalendarId } from "@/lib/customer-calendar/config";

export function adminFeedConfig() {
  const origin = getSiteUrl();
  const deployment = process.env.VERCEL_ENV;
  if (
    deployment === "production" ||
    (!deployment && process.env.NODE_ENV === "production")
  ) {
    return {
      origin: PRODUCTION_SITE_URL,
      environment: "production",
      testIds: [],
    };
  }
  const testIds = (process.env.ADMIN_CALENDAR_TEST_APPOINTMENT_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  const namespace = process.env.ADMIN_CALENDAR_TEST_NAMESPACE;
  if (
    !namespace ||
    !/^[a-z0-9-]{1,40}$/.test(namespace) ||
    testIds.length > 20 ||
    !testIds.every(isCalendarId)
  )
    throw new Error("configuration");
  const url = new URL(origin);
  if (deployment === "preview") {
    if (
      url.protocol !== "https:" ||
      url.host !== process.env.VERCEL_URL ||
      url.hostname.endsWith("1200hairstudio.ch")
    )
      throw new Error("configuration");
  } else if (!["localhost", "127.0.0.1"].includes(url.hostname))
    throw new Error("configuration");
  return {
    origin,
    environment: `test:${namespace}:${hash(origin).slice(0, 24)}`,
    testIds,
  };
}
