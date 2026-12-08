import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { parseContactPhone } from "@/lib/phone";
import { smsConfiguration } from "./config";

export async function appointmentSmsEligibility(customerId: string | null, phone: string) {
  const db = createAdminClient(), c = smsConfiguration();
  const {data: settings, error} = await db.from("sms_settings").select("enabled,confirmation,environment,delivery_mode").eq("singleton", true).single();
  if (error) throw error;
  const pref = customerId ? await db.from("sms_customer_preferences").select("enabled").eq("customer_id", customerId).maybeSingle() : {data: null, error: null};
  if (pref.error) throw pref.error;
  const parsed = parseContactPhone(phone);
  const reason = !c.ready || !settings?.enabled || !settings.confirmation || settings.environment !== c.environment || settings.delivery_mode !== c.mode ? "SMS_DISABLED"
    : c.mode === "live" && (c.environment !== "production" || c.localLive) ? "LIVE_TEST_RESTRICTION"
    : !parsed ? "INVALID_PHONE_NUMBER" : !c.countries.includes(parsed.country) ? "UNSUPPORTED_COUNTRY"
    : c.mode === "live" && c.testOnly && !c.recipients.includes(parsed.number) ? "LIVE_TEST_RESTRICTION"
    : pref.data?.enabled === false ? "CUSTOMER_OPTED_OUT" : pref.data?.enabled === true ? null : "CONSENT_REQUIRED";
  return { eligible: reason === null, canRecordConsent: reason === "CONSENT_REQUIRED", reason };
}
