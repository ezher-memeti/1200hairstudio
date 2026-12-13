
import { canonicalContactPhone, parseContactPhone } from "@/lib/phone";
import { recordBookingSmsConsent } from "@/lib/sms/booking";
import { safeLogDetails } from "@/lib/logging";
import { publicBookingModeError } from "@/lib/site-mode-booking";
import { getLocale } from "next-intl/server";
import { resolveLocale } from "@/i18n/config";
import { revalidatePath } from "next/cache";

import {
  ensureCustomerRecord,
  getCurrentUserRole,
} from "@/lib/auth/customer";

import {
  addMinutesToTime,
  getUtcIsoForZurichDateTime,
} from "@/lib/appointments/availability";

import { sendBookingConfirmationEmail } from "@/lib/email/transactional";
import { sendAdminBookingNotificationEmail } from "@/lib/email/gmail";
import { recordMarketingEmailConsent } from "@/lib/customers/mutations";
import { getAvailableSlots } from "@/lib/public/available-slots";
import { createClient } from "@/lib/supabase/server";
import { getEffectiveServicePrice } from "@/lib/promotions/server";
import type { EffectiveServicePrice } from "@/lib/promotions/types";
import { createBookingCredentials, getBookingManagementUrl, setGuestBookingCookie } from "@/lib/appointments/management";
import { createAdminClient } from "@/lib/supabase/admin";
import type { BookingSettings } from "@/lib/admin/settings";
import { validateCustomerBookingTime } from "@/lib/booking/policy";
import { getBookingSettings } from "@/lib/booking/settings";
import { getRuntimeSettings } from "@/lib/admin/runtime-settings";
import { getAppointmentWriteErrorMessage } from "@/lib/appointments/write-errors";
import { discountTypeForReward, type LoyaltyRewardType } from "@/lib/discounts/types";

function toFullName(firstName: string, lastName: string) {
  return [firstName.trim(), lastName.trim()]
    .filter(Boolean)
    .join(" ")
    .trim();
}

export type AppointmentRequestInput = {
  serviceId: string;
  dateKey: string;
  startTime: string;
  excludeAppointmentId?: string;
  note?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  marketingEmailConsent?: boolean;
  smsConsent?: boolean;
  promotionId?: string;
  loyaltyRewardId?: string;
};

export async function validateAppointmentRequest(
  supabase: Awaited<ReturnType<typeof createClient>>,
  input: AppointmentRequestInput,
  options?: { customerBookingSettings?: BookingSettings },
) {
  const { data: service, error: serviceError } = await supabase
    .from("services")
    .select("id, name, name_de, price, duration_min, duration_max, is_active")
    .eq("id", input.serviceId)
    .maybeSingle();

  if (serviceError || !service || !service.is_active) {
    return {
      error: "This service is not available right now.",
    } as const;
  }

  const selectedStartAt = getUtcIsoForZurichDateTime(
    input.dateKey,
    input.startTime,
  );

  const bookingDuration =
    service.duration_max ?? service.duration_min;

  const selectedEndAt = getUtcIsoForZurichDateTime(
    input.dateKey,
    addMinutesToTime(
      input.startTime,
      bookingDuration,
    ),
  );

  if (options?.customerBookingSettings) {
    const policyError = validateCustomerBookingTime(
      selectedStartAt,
      input.dateKey,
      options.customerBookingSettings,
    );
    if (policyError) return { error: policyError } as const;
  }

  const availableSlots = await getAvailableSlots(
    service.id,
    input.dateKey,
    {
      excludeAppointmentId: input.excludeAppointmentId,
      bookingSettings: options?.customerBookingSettings,
      enforceCustomerPolicy: Boolean(options?.customerBookingSettings),
    },
  );

  const selectedStartMs = new Date(
    selectedStartAt,
  ).getTime();

  const selectedSlot = availableSlots.find(
    (slot) =>
      new Date(slot.slot_start).getTime() ===
      selectedStartMs,
  );

  if (!selectedSlot) {
    return {
      error:
        "This time is no longer available. Please choose another slot.",
    } as const;
  }

  return {
    error: null,
    service,
    startAt: selectedStartAt,
    endAt: selectedSlot.slot_end || selectedEndAt,
  } as const;
}

function logAppointmentInsertError(
  error: {
    code?: string;
    message?: string;
    details?: string;
    hint?: string;
  },
) {
  console.error("APPOINTMENT INSERT ERROR", safeLogDetails({ code: error.code }));

}

export async function sendConfirmationEmailSafely(details: {
  to: string;
  customerId?: string | null;
  appointmentId?: string | null;
  customerName: string;
  serviceName: string;
  serviceNameDe?: string | null;
  startAt: string;
  endAt: string;
  price: number;
  bookingReference: string;
  manageUrl: string;
}) {
  try {
    await sendBookingConfirmationEmail(details);
  } catch (error) {
    console.error("BOOKING CONFIRMATION EMAIL ERROR", safeLogDetails({ error: error }));
  }
}

export async function createAppointment(
  input: AppointmentRequestInput,
) {
  const modeError = await publicBookingModeError();
  if (modeError) return { error: modeError };
  const supabase = await createClient();

  const { user, role } = await getCurrentUserRole();
  const bookingSettings = await getBookingSettings();
  const runtimeSettings = await getRuntimeSettings();

  if (role !== "customer" && !bookingSettings.allowGuestBookings) {
    return { error: "Guest bookings are currently unavailable. Please sign in or create an account to continue." };
  }

  const validation = await validateAppointmentRequest(
    supabase,
    input,
    { customerBookingSettings: bookingSettings },
  );

  if (validation.error) {
    return {
      error: validation.error,
    };
  }

  const service = validation.service;
  const startAt = validation.startAt;
  const endAt = validation.endAt;

  if (!service || !startAt || !endAt) {
    return {
      error: "This service is not available right now.",
    };
  }

  const fullName = toFullName(
    input.firstName ?? "",
    input.lastName ?? "",
  );

  const phone = canonicalContactPhone(input.phone ?? "");
  if(input.phone?.trim()&&!parseContactPhone(input.phone))return {error:"Enter a valid international phone number."};
  const email =
    input.email?.trim().toLowerCase() ?? "";
  const notes = input.note?.trim() || null;
  let promotionPrice: EffectiveServicePrice | null = null;
  let adminNotificationDetails: Parameters<typeof sendAdminBookingNotificationEmail>[0] | null = null;
  const credentials = createBookingCredentials();
  const manageUrl = getBookingManagementUrl(credentials.managementToken, resolveLocale(await getLocale()));

  if (role === "customer" && user) {
    const customer = await ensureCustomerRecord(
      fullName,
      phone,
    );

    promotionPrice = await getEffectiveServicePrice({ customerId: customer.id, serviceId: service.id, authenticatedCustomer: true, supabase });
    if (input.promotionId && promotionPrice?.promotionId !== input.promotionId) return { error: "Your promotion is no longer available. Please review the updated price before booking." };

    const finalPolicyError = validateCustomerBookingTime(startAt, input.dateKey, bookingSettings);
    if (finalPolicyError) return { error: finalPolicyError };

    let loyaltyReward: { id: string; reward_type: string; reward_value: number | string | null; expires_at: string | null } | null = null;
    let loyaltyDiscount = 0;
    const adminSupabase = createAdminClient();
    if (input.loyaltyRewardId) {
      const [{ data: loyaltySettings }, { data: reward }] = await Promise.all([
        adminSupabase.from("loyalty_settings").select("is_enabled").limit(1).maybeSingle(),
        adminSupabase.from("loyalty_rewards").select("id,reward_type,reward_value,expires_at").eq("id", input.loyaltyRewardId).eq("customer_id", customer.id).eq("status", "available").maybeSingle(),
      ]);
      if (!loyaltySettings?.is_enabled || !reward || (reward.expires_at && new Date(reward.expires_at).getTime() <= Date.now())) return { error: "This loyalty reward is no longer available. Please review your booking." };
      const rewardValue = Number(reward.reward_value ?? 0);
      loyaltyDiscount = reward.reward_type === "free_service" ? Number(service.price) : reward.reward_type === "percentage" ? Number(service.price) * Math.min(100, Math.max(0, rewardValue)) / 100 : Math.min(Number(service.price), Math.max(0, rewardValue));
      loyaltyReward = reward;
      promotionPrice = null;
    }

    const originalPrice = Number(service.price);
    const appliedDiscount = loyaltyReward ? Math.min(originalPrice, loyaltyDiscount) : promotionPrice?.discountAmount ?? 0;
    const finalPrice = loyaltyReward ? Math.max(0, originalPrice - appliedDiscount) : promotionPrice?.finalPrice ?? originalPrice;
    const { data: createdAppointment, error: insertError } = await adminSupabase
      .from("appointments")
      .insert({
        sms_opt_in: input.smsConsent === true,
        booking_locale: resolveLocale(await getLocale()),
        customer_id: customer.id,
        service_id: service.id,
        start_at: startAt,
        end_at: endAt,
        status: "confirmed",
        notes,
        guest_name: null,
        guest_email: null,
        guest_phone: null,
        original_price: originalPrice,
        discount_amount: appliedDiscount,
        final_price: finalPrice,
        promotion_id: promotionPrice?.promotionId ?? null,
        discount_source: loyaltyReward ? "loyalty" : promotionPrice ? "promotion" : null,
        discount_label: loyaltyReward ? "Loyalty Reward" : promotionPrice?.promotionName ?? null,
        discount_type: loyaltyReward ? discountTypeForReward(loyaltyReward.reward_type as LoyaltyRewardType) : promotionPrice?.discountType ?? null,
        discount_value: loyaltyReward ? Number(loyaltyReward.reward_value ?? 0) : promotionPrice?.discountValue ?? null,
        loyalty_reward_id: loyaltyReward?.id ?? null,
        booking_reference: credentials.bookingReference,
        manage_token_hash: credentials.managementTokenHash, ...(credentials.encryptedManagementToken ? {encrypted_manage_token: credentials.encryptedManagementToken} : {}),
      })
      .select("id, booking_reference, manage_token_hash")
      .maybeSingle();

    if (
      insertError ||
      !createdAppointment ||
      createdAppointment.booking_reference !== credentials.bookingReference ||
      createdAppointment.manage_token_hash !== credentials.managementTokenHash
    ) {
      if (!insertError) {
        console.error("CUSTOMER APPOINTMENT CREDENTIAL VERIFICATION ERROR", safeLogDetails({ appointmentId: createdAppointment?.id ?? null, hasBookingReference: Boolean(createdAppointment?.booking_reference), hasManagementTokenHash: Boolean(createdAppointment?.manage_token_hash) }));
      }
      return {
        error: insertError
          ? (logAppointmentInsertError(insertError), getAppointmentWriteErrorMessage(insertError))
          : "Your booking could not be verified. Please contact the studio.",
      };
    }

    await setGuestBookingCookie(credentials.managementToken);
    await recordBookingSmsConsent(createdAppointment.id, input.smsConsent === true);

    if (input.marketingEmailConsent) {
      try {
        await recordMarketingEmailConsent(supabase, customer.id, "booking_form");
      } catch (error) {
        console.error("BOOKING MARKETING CONSENT ERROR", safeLogDetails({ error: error }));
      }
    }

    const recipientEmail = customer.email || user.email || "";

    if (recipientEmail && runtimeSettings.notifications.bookingConfirmationEmail) {
      await sendConfirmationEmailSafely({
        to: recipientEmail,
        customerId: customer.id,
        appointmentId: createdAppointment.id,
        customerName: fullName || customer.full_name || "Customer",
        serviceName: service.name,
        serviceNameDe: service.name_de,
        startAt,
        endAt,
        price: finalPrice,
        bookingReference: createdAppointment.booking_reference,
        manageUrl,
      });
    }
    adminNotificationDetails = {
      adminEmail: runtimeSettings.business.email,
      to: recipientEmail,
      customerName: fullName || customer.full_name || "Customer",
      serviceName: service.name,
      serviceNameDe: service.name_de,
      startAt,
      endAt,
      price: finalPrice,
      bookingReference: createdAppointment.booking_reference,
      manageUrl,
    };
  } else {
    if (!fullName) {
      return {
        error:
          "Full name is required for guest bookings.",
      };
    }

    if (!email) {
      return {
        error:
          "Email is required for guest bookings.",
      };
    }

    if (!phone) {
      return {
        error:
          "Phone is required for guest bookings.",
      };
    }

    const adminSupabase = createAdminClient();
    const { data: guestCustomerId, error: guestCustomerError } = await adminSupabase.rpc(
      "get_or_create_guest_customer",
      {
        p_full_name: fullName,
        p_email: email,
        p_phone: phone || null,
        p_marketing_consent: input.marketingEmailConsent === true,
      },
    );

    if (guestCustomerError || typeof guestCustomerId !== "string" || !guestCustomerId) {
      console.error("GUEST CUSTOMER RPC ERROR", safeLogDetails({ code: guestCustomerError?.code }));
      return {
        error: guestCustomerError?.code === "42501"
          ? "Please sign in to book with an existing customer account."
          : "Unable to prepare your booking right now. Please try again.",
      };
    }

    promotionPrice = await getEffectiveServicePrice({ customerId: guestCustomerId, serviceId: service.id, authenticatedCustomer: false, supabase });
    if (input.promotionId && promotionPrice?.promotionId !== input.promotionId) {
      return { error: promotionPrice?.promotionId ? "Your promotional price changed. Please review the updated offer before booking." : "This offer has already been used or is no longer available. Please review the normal price before booking." };
    }

    const finalPolicyError = validateCustomerBookingTime(startAt, input.dateKey, bookingSettings);
    if (finalPolicyError) return { error: finalPolicyError };

    const { data: createdAppointment, error: guestAppointmentError } = await adminSupabase
      .from("appointments")
      .insert({
        sms_opt_in: input.smsConsent === true,
        booking_locale: resolveLocale(await getLocale()),
        customer_id: guestCustomerId,
        service_id: service.id,
        booking_source: "customer",
        customer_name: fullName,
        customer_email: email,
        customer_phone: phone,
        start_at: startAt,
        end_at: endAt,
        status: "confirmed",
        notes,
        guest_name: fullName,
        guest_email: email,
        guest_phone: phone,
        original_price: promotionPrice?.originalPrice ?? service.price,
        discount_amount: promotionPrice?.discountAmount ?? 0,
        final_price: promotionPrice?.finalPrice ?? service.price,
        promotion_id: promotionPrice?.promotionId ?? null,
        booking_reference: credentials.bookingReference,
        manage_token_hash: credentials.managementTokenHash, ...(credentials.encryptedManagementToken ? {encrypted_manage_token: credentials.encryptedManagementToken} : {}),
      })
      .select("id, booking_reference, manage_token_hash")
      .maybeSingle();

    if (
      guestAppointmentError ||
      !createdAppointment ||
      createdAppointment.booking_reference !== credentials.bookingReference ||
      createdAppointment.manage_token_hash !== credentials.managementTokenHash
    ) {
      if (!guestAppointmentError) {
        console.error("GUEST APPOINTMENT CREDENTIAL VERIFICATION ERROR", safeLogDetails({ appointmentId: createdAppointment?.id ?? null, hasBookingReference: Boolean(createdAppointment?.booking_reference), hasManagementTokenHash: Boolean(createdAppointment?.manage_token_hash) }));
      }
      return {
        error: guestAppointmentError
          ? (logAppointmentInsertError(guestAppointmentError), getAppointmentWriteErrorMessage(guestAppointmentError))
          : "Your booking could not be verified. Please contact the studio.",
      };
    }

    await setGuestBookingCookie(credentials.managementToken);
    await recordBookingSmsConsent(createdAppointment.id, input.smsConsent === true);

    const emailDetails = {
      to: email,
      customerId: guestCustomerId,
      appointmentId: createdAppointment.id,
      customerName: fullName,
      serviceName: service.name,
      serviceNameDe: service.name_de,
      startAt,
      endAt,
      price: promotionPrice?.finalPrice ?? service.price,
      bookingReference: createdAppointment.booking_reference,
      manageUrl,
    };
    if (runtimeSettings.notifications.bookingConfirmationEmail) {
      await sendConfirmationEmailSafely(emailDetails);
    }
    adminNotificationDetails = { ...emailDetails, adminEmail: runtimeSettings.business.email };
  }

  if (runtimeSettings.notifications.adminBookingNotification && adminNotificationDetails?.adminEmail) {
    try {
      await sendAdminBookingNotificationEmail(adminNotificationDetails);
    } catch (error) {
      console.error("ADMIN BOOKING NOTIFICATION EMAIL ERROR", safeLogDetails({ error: error }));
    }
  }

  revalidatePath("/");
  revalidatePath("/account");
  revalidatePath("/admin/appointments");
  revalidatePath("/admin/calendar");
  revalidatePath("/admin/customers");

  return {
    error: null,
    promotionPrice,
    bookingReference: credentials.bookingReference,
    manageUrl,
  };
}
