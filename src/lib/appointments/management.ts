import { retainManagementToken, recoverManagementToken } from "./management-secret";
import "server-only";
import { localizedPath, type Locale } from "@/i18n/config";

import { createHash, randomBytes, randomInt } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import type { AppointmentRecord } from "@/lib/appointments/types";
import { getSiteUrl } from "@/lib/auth/url";
import { cookies } from "next/headers";

const BOOKING_REFERENCE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const TOKEN_BYTES = 32;
export const GUEST_BOOKING_COOKIE = "1200_guest_booking";

export function generateBookingReference() {
  let suffix = "";

  for (let index = 0; index < 6; index += 1) {
    suffix += BOOKING_REFERENCE_ALPHABET[randomInt(BOOKING_REFERENCE_ALPHABET.length)];
  }

  return `1200-${suffix}`;
}

export function generateManagementToken() {
  return randomBytes(TOKEN_BYTES).toString("base64url");
}

export function hashManagementToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function isValidManagementToken(token: string) {
  return /^[A-Za-z0-9_-]{40,64}$/.test(token);
}

export function createBookingCredentials() {
  const managementToken = generateManagementToken();

  const managementTokenHash = hashManagementToken(managementToken);
  return {
    bookingReference: generateBookingReference(),
    managementToken,
    managementTokenHash,
    encryptedManagementToken: retainManagementToken(managementToken, managementTokenHash),
  };
}

export function getBookingManagementUrl(token: string, locale: Locale = "de") {
  return `${getSiteUrl()}${localizedPath(`/booking/manage/${encodeURIComponent(token)}`, locale)}`;
}

export async function getGuestBookingToken() {
  return (await cookies()).get(GUEST_BOOKING_COOKIE)?.value ?? null;
}

export async function setGuestBookingCookie(token: string) {
  (await cookies()).set(GUEST_BOOKING_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });
}

export async function clearGuestBookingCookie(expectedToken?: string) {
  const cookieStore = await cookies();
  const currentToken = cookieStore.get(GUEST_BOOKING_COOKIE)?.value;

  if (expectedToken && currentToken !== expectedToken) {
    return;
  }

  cookieStore.set(GUEST_BOOKING_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
    expires: new Date(0),
  });
}

export function isActiveManagedAppointment(appointment: Pick<AppointmentRecord,"status"|"end_at">, now = Date.now()) {
  return appointment.status === "confirmed" && new Date(appointment.end_at).getTime() > now;
}

export async function resolveManagedAppointment(token: string) {
  if (!isValidManagementToken(token) && !/^[A-Za-z0-9_-]{22}$/.test(token)) {
    return null;
  }

  const supabase = createAdminClient();
  let query = supabase.from("appointments").select("*");
  const hash = hashManagementToken(token);
  if (/^[A-Za-z0-9_-]{22}$/.test(token)) {
    const {data:binding,error}=await supabase.from("sms_queue").select("appointment_id,management_primary_hash")
      .eq("preference_hash",hash).eq("is_test",false).not("dispatch_at","is",null)
      .gte("dispatch_at",new Date(Date.now()-90*86400000).toISOString()).maybeSingle();
    if(error || !binding?.appointment_id || !binding.management_primary_hash)return null;
    query=query.eq("id",binding.appointment_id).eq("manage_token_hash",binding.management_primary_hash);
  } else if (/^s1_[A-Za-z0-9_-]{43}$/.test(token)) {
    const { data: binding, error } = await supabase
      .from("sms_queue")
      .select("appointment_id,management_primary_hash")
      .eq("management_alias_hash", hash)
      .not("dispatch_at", "is", null)
      .eq("is_test", false)
      .maybeSingle();
    if (error || !binding?.management_primary_hash) return null;
    query = query.eq("id", binding.appointment_id).eq("manage_token_hash", binding.management_primary_hash);
  } else {
    query = query.eq("manage_token_hash", hash);
  }
  const { data, error } = await query.maybeSingle();

  if (error || !data) {
    return null;
  }

  return {
    supabase,
    appointment: data as AppointmentRecord,
  };
}

/** Resolve the original credential when available. Only a claimed worker
 * may bind a fresh management credential to the existing primary hash. */
export async function getStoredBookingManagementUrl(
  appointmentId: string,
  locale: Locale,
  claim?: { id: string; claim_token: string },
) {
  const db = createAdminClient();
  const { data, error } = await db.from("appointments")
    .select("manage_token_hash,encrypted_manage_token,status,end_at")
    .eq("id", appointmentId)
    .maybeSingle();

  function unavailable(reason: string, retry = false): null {
    if (claim) {
      console.warn("SMS MANAGEMENT LINK", { appointmentId, jobId: claim.id, reason });
      if (retry) throw new Error(reason);
    }
    return null;
  }

  if (error) return unavailable("management_lookup_failed", true);
  if (!data) return unavailable("management_appointment_missing");
  if (!isActiveManagedAppointment(data)) return unavailable("management_appointment_inactive");
  if (!data.manage_token_hash) return unavailable("management_hash_missing");
  if (!/^[0-9a-f]{64}$/.test(data.manage_token_hash)) return unavailable("management_hash_invalid");

  if (data.encrypted_manage_token) {
    try {
      const token = recoverManagementToken(data.encrypted_manage_token, data.manage_token_hash);
      if (!isValidManagementToken(token) || hashManagementToken(token) !== data.manage_token_hash) {
        throw new Error("management_hash_mismatch");
      }
      return getBookingManagementUrl(token, locale);
    } catch (error) {
      const knownReasons = ["management_key_unavailable", "management_cipher_invalid", "management_hash_mismatch"];
      const reason = error instanceof Error && knownReasons.includes(error.message)
        ? error.message : "management_decryption_failed";
      unavailable(reason);
    }
  } else {
    unavailable("management_cipher_missing");
  }

  if (!claim) return null;
  const token = "s1_" + generateManagementToken();
  const binding = await db.rpc("sms_bind_management_link", {
    p_id: claim.id,
    p_claim: claim.claim_token,
    p_primary: data.manage_token_hash,
    p_alias: hashManagementToken(token),
  });
  if (binding.error || !binding.data) {
    return unavailable(binding.error ? "management_binding_failed" : "management_claim_changed", true);
  }
  return getBookingManagementUrl(token, locale);
}
