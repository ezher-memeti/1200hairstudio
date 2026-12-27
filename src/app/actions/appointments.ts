"use server";
import { createAdminClient } from "@/lib/supabase/admin";

import { scheduleAppointmentSms } from "@/lib/sms/booking";
import { appointmentSmsEligibility } from "@/lib/sms/appointment";
import { canonicalContactPhone, parseContactPhone } from "@/lib/phone";
import { safeLogDetails } from "@/lib/logging";
import { revalidatePath } from "next/cache";
import {
  createAppointment,
  validateAppointmentRequest,
} from "@/lib/appointments/mutations";
import type { AppointmentStatus } from "@/lib/appointments/types";
import { sendBookingConfirmationEmail } from "@/lib/email/transactional";
import { getNotificationSettings } from "@/lib/admin/runtime-settings";
import { resolveCustomerByEmail } from "@/lib/customers/mutations";
import { getAvailableSlots, mapAvailableSlotsForDisplay } from "@/lib/public/available-slots";
import { createClient } from "@/lib/supabase/server";
import { clearGuestBookingCookie } from "@/lib/appointments/management";
import { createBookingCredentials, getBookingManagementUrl } from "@/lib/appointments/management";
import { processAppointmentStatusForLoyalty } from "@/lib/loyalty/process-completed-appointment";
import { APPOINTMENT_FINANCIAL_HISTORY_MESSAGE, getProtectedAppointmentIds, isAppointmentForeignKeyError } from "@/lib/appointments/deletion-protection";
import { APPOINTMENT_TIME_CONFLICT_MESSAGE, getAppointmentWriteErrorMessage, isAppointmentTimeConflictError } from "@/lib/appointments/write-errors";

function toErrorMessage(error: unknown) {
  if (error instanceof Error) {
    return error.message;
  }

  return "Unexpected server error.";
}

async function requireAdminClient() {
  const supabase = await createClient();
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user) {
    throw new Error("Unauthorized");
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();

  if (profileError || !profile || profile.role !== "admin") {
    throw new Error("Unauthorized");
  }

  return supabase;
}

export async function bookAppointment(formData: FormData) {
  try {
    const serviceId = (formData.get("serviceId") ?? "").toString().trim();
    const dateKey = (formData.get("dateKey") ?? "").toString().trim();
    const startTime = (formData.get("startTime") ?? "").toString().trim();
    const firstName = (formData.get("firstName") ?? "").toString().trim();
    const lastName = (formData.get("lastName") ?? "").toString().trim();
    const email = (formData.get("email") ?? "").toString().trim();
    const phone = (formData.get("phone") ?? "").toString().trim();
    const note = (formData.get("note") ?? "").toString().trim();
    const marketingEmailConsent = formData.get("marketingEmailConsent") === "on";
    const promotionId = (formData.get("promotionId") ?? "").toString().trim() || undefined;
    const loyaltyRewardId = (formData.get("loyaltyRewardId") ?? "").toString().trim() || undefined;

    if (!serviceId || !dateKey || !startTime) {
      return { error: "Choose a service, date, and time." };
    }

    const result = await createAppointment({
      serviceId,
      dateKey,
      startTime,
      note,
      firstName,
      lastName,
      email,
      phone,
      marketingEmailConsent,
      smsConsent: formData.get("smsConsent") === "on",
      promotionId,
      loyaltyRewardId,
    });

    return result;
  } catch (error) {
    return { error: toErrorMessage(error) };
  }
}

export async function clearGuestBookingSession() {
  try {
    await clearGuestBookingCookie();
    return { error: null };
  } catch {
    return { error: "Unable to clear the expired booking session." };
  }
}

export async function updateAdminAppointment(
  input: {
    appointmentId: string;
    sendThankYou?: boolean;
    status?: AppointmentStatus;
    notes?: string;
    serviceId?: string;
    dateKey?: string;
    startTime?: string;
    sendNotification?: boolean | string | null | undefined;
  },
) {
  try {
    const supabase = await requireAdminClient();
    if (input.serviceId && input.dateKey && input.startTime) {
      const sendNotification =
        typeof input.sendNotification === "boolean"
          ? input.sendNotification
          : input.sendNotification === "on" ||
            input.sendNotification === "true" ||
            input.sendNotification === "1";
      const { data: currentAppointment, error: lookupError } = await supabase
        .from("appointments")
        .select("*")
        .eq("id", input.appointmentId)
        .maybeSingle();

      if (lookupError || !currentAppointment) {
        return { error: "Appointment not found.", emailError: null, emailStatus: "skipped" as const };
      }

      const { data: appointmentCustomer } = currentAppointment.customer_id
        ? await supabase
            .from("customers")
            .select("full_name, email")
            .eq("id", currentAppointment.customer_id)
            .maybeSingle()
        : { data: null };

      const validation = await validateAppointmentRequest(supabase, {
        serviceId: input.serviceId,
        dateKey: input.dateKey,
        startTime: input.startTime,
        excludeAppointmentId: input.appointmentId,
      });

      if (validation.error || !validation.service) {
        return {
          error: validation.error ?? "This service is not available right now.",
          emailError: null,
          emailStatus: "skipped" as const,
        };
      }

      const notes = typeof input.notes === "string" ? input.notes.trim() || null : currentAppointment.notes;
      const { error: updateError } = await supabase
        .from("appointments")
        .update({
          service_id: validation.service.id,
          start_at: validation.startAt,
          end_at: validation.endAt,
          notes,
        })
        .eq("id", input.appointmentId);

      if (updateError) {
        return {
          error: isAppointmentTimeConflictError(updateError)
            ? APPOINTMENT_TIME_CONFLICT_MESSAGE
            : "Unable to update the appointment right now.",
          emailError: null,
          emailStatus: "skipped" as const,
        };
      }

      const customerName =
        appointmentCustomer?.full_name ??
        currentAppointment.customer_name ??
        currentAppointment.guest_name ??
        "Customer";
      const customerEmail =
        appointmentCustomer?.email ??
        currentAppointment.customer_email ??
        currentAppointment.guest_email ??
        "";
      let emailError: string | null = null;
      let emailStatus: "sent" | "failed" | "skipped" = "skipped";

      if (sendNotification && customerEmail && (await getNotificationSettings()).rescheduleEmail) {
        try {
          await import("@/lib/email/transactional").then(({ sendBookingUpdateEmail }) =>
            sendBookingUpdateEmail({
              to: customerEmail,
              customerId: currentAppointment.customer_id,
              appointmentId: currentAppointment.id,
              customerName,
              serviceName: validation.service.name,
              startAt: validation.startAt,
              endAt: validation.endAt,
              price: validation.service.price,
            }),
          );
          emailStatus = "sent";
        } catch (error) {
          emailError = toErrorMessage(error);
          emailStatus = "failed";
          console.error("ADMIN APPOINTMENT UPDATE EMAIL ERROR", safeLogDetails(error));
        }
      }

      revalidatePath("/admin/appointments");
      revalidatePath("/admin/calendar");
      revalidatePath("/admin/customers");
      revalidatePath("/account");
      return { error: null, emailError, emailStatus };
    }

    const payload: { status?: AppointmentStatus; notes?: string | null } = {};

    if (input.status) {
      payload.status = input.status;
    }

    if (typeof input.notes === "string") {
      payload.notes = input.notes.trim() || null;
    }

    if (Object.keys(payload).length === 0) {
      return { error: "No changes to save." };
    }

    const { data: updatedAppointment, error } = await supabase
      .from("appointments")
      .update(payload)
      .eq("id", input.appointmentId)
      .select("id,status")
      .maybeSingle();

    if (error || !updatedAppointment) {
      return { error: error?.message ?? "Appointment was not found or could not be updated." };
    }

    if (input.status === "completed" && input.sendThankYou === true) {
      try {
        const {data:{user}}=await supabase.auth.getUser();
        const {error}=await createAdminClient().rpc("sms_request_thank_you",{p_id:updatedAppointment.id,p_actor:user?.id});
        if(error)throw error;
        scheduleAppointmentSms(updatedAppointment.id);
      } catch(error) { console.warn("POST VISIT SMS QUEUE FAILED",safeLogDetails(error)); }
    }
    let loyaltyWarning: string | null = null;
    if (input.status) {
      try {
        await processAppointmentStatusForLoyalty(updatedAppointment.id);
      } catch (loyaltyError) {
        loyaltyWarning = "Appointment updated, but loyalty progress could not be synchronized. Retrying this status change is safe.";
        console.error("ADMIN APPOINTMENT LOYALTY PROCESSING ERROR", safeLogDetails({ appointmentId: updatedAppointment.id, status: updatedAppointment.status, error: loyaltyError }));
      }
    }

    revalidatePath("/admin/appointments");
    revalidatePath("/admin/calendar");
    revalidatePath("/admin/customers");
    revalidatePath("/account");
    revalidatePath("/");
    return { error: null, warning: loyaltyWarning };
  } catch (error) {
    return { error: toErrorMessage(error) };
  }
}

export async function removeAdminAppointment(input: {
  appointmentId: string;
  sendNotification?: boolean | string | null | undefined;
}) {
  try {
    const supabase = await requireAdminClient();
    const sendNotification =
      typeof input.sendNotification === "boolean"
        ? input.sendNotification
        : input.sendNotification === "on" ||
          input.sendNotification === "true" ||
          input.sendNotification === "1";
    const { data: appointment, error: lookupError } = await supabase
      .from("appointments")
      .select("*")
      .eq("id", input.appointmentId)
      .maybeSingle();

    if (lookupError || !appointment) {
      return { error: "Appointment not found.", emailError: null, emailStatus: "skipped" as const };
    }

    const protectedIds = await getProtectedAppointmentIds(supabase, [appointment.id]);
    if (protectedIds.has(appointment.id)) {
      return { error: APPOINTMENT_FINANCIAL_HISTORY_MESSAGE, emailError: null, emailStatus: "skipped" as const };
    }

    const { data: appointmentCustomer } = appointment.customer_id
      ? await supabase
          .from("customers")
          .select("full_name, email")
          .eq("id", appointment.customer_id)
          .maybeSingle()
      : { data: null };

    const { data: service } = await supabase
      .from("services")
      .select("name, price")
      .eq("id", appointment.service_id)
      .maybeSingle();

    const { error } = await supabase.from("appointments").delete().eq("id", input.appointmentId);

    if (error) {
      if (isAppointmentForeignKeyError(error)) {
        console.error("ADMIN APPOINTMENT DELETE BLOCKED BY FOREIGN KEY:", safeLogDetails(error));
        return { error: APPOINTMENT_FINANCIAL_HISTORY_MESSAGE, emailError: null, emailStatus: "skipped" as const };
      }
      console.error("ADMIN APPOINTMENT DELETE ERROR:", safeLogDetails(error));
      return { error: "The appointment could not be deleted. Please try again.", emailError: null, emailStatus: "skipped" as const };
    }

    const customerName =
      appointmentCustomer?.full_name ??
      appointment.customer_name ??
      appointment.guest_name ??
      "Customer";
    const customerEmail =
      appointmentCustomer?.email ??
      appointment.customer_email ??
      appointment.guest_email ??
      "";
    let emailError: string | null = null;
    let emailStatus: "sent" | "failed" | "skipped" = "skipped";

    if (sendNotification && customerEmail && service && (await getNotificationSettings()).cancellationEmail) {
      try {
        await import("@/lib/email/transactional").then(({ sendBookingCancellationEmail }) =>
          sendBookingCancellationEmail({
            to: customerEmail,
            customerId: appointment.customer_id,
            // The appointment has been deleted; retain its reference without an invalid FK.
            bookingReference: appointment.booking_reference ?? undefined,
            customerName,
            serviceName: service.name,
            startAt: appointment.start_at,
            endAt: appointment.end_at,
            price: service.price,
          }),
        );
        emailStatus = "sent";
      } catch (cause) {
        emailError = toErrorMessage(cause);
        emailStatus = "failed";
        console.error("ADMIN APPOINTMENT REMOVAL EMAIL ERROR", safeLogDetails(cause));
      }
    }

    revalidatePath("/admin/appointments");
    revalidatePath("/admin/customers");
    revalidatePath("/account");
    revalidatePath("/admin/calendar");
    return { error: null, emailError, emailStatus };
  } catch (error) {
    return { error: toErrorMessage(error), emailError: null, emailStatus: "skipped" as const };
  }
}

export async function deleteAdminAppointment(appointmentId: string) {
  return removeAdminAppointment({ appointmentId, sendNotification: false });
}

export async function getAdminAvailableSlotTimes(input: {
  serviceId: string;
  dateKey: string;
  excludeAppointmentId?: string;
}) {
  try {
    await requireAdminClient();

    if (!input.serviceId || !input.dateKey) {
      return { error: "Choose a service and date first.", slots: [] };
    }

    const slots = await getAvailableSlots(
      input.serviceId,
      input.dateKey,
      input.excludeAppointmentId ? { excludeAppointmentId: input.excludeAppointmentId } : undefined,
    );
    return { error: null, slots: mapAvailableSlotsForDisplay(slots) };
  } catch (error) {
    return { error: toErrorMessage(error), slots: [] };
  }
}

export async function createAdminAppointment(input: {
  customerId: string | null;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  serviceId: string;
  dateKey: string;
  startTime: string;
  notes: string;
  sendConfirmationEmail: boolean | string | null | undefined;
  sendConfirmationSms?: boolean;
  recordSmsConsent?: boolean;
  saveCustomerPhone?: boolean;
}) {
  try {
    const supabase = await requireAdminClient();
    const sendConfirmation =
      typeof input.sendConfirmationEmail === "boolean"
        ? input.sendConfirmationEmail
        : input.sendConfirmationEmail === "on" ||
          input.sendConfirmationEmail === "true" ||
          input.sendConfirmationEmail === "1";
    if ([input.sendConfirmationSms,input.recordSmsConsent,input.saveCustomerPhone].some(v=>v!==undefined&&typeof v!=="boolean")) return {error:"Invalid notification options.",emailError:null};
    const selectedCustomerId = input.customerId?.trim() || null;
    const { data: selectedCustomer, error: customerLookupError } = selectedCustomerId
      ? await supabase
          .from("customers")
          .select("id, full_name, email, phone, is_registered, preferred_locale")
          .eq("id", selectedCustomerId)
          .maybeSingle()
      : { data: null, error: null };

    if (customerLookupError) {
      console.error("ADMIN CUSTOMER LOOKUP ERROR", safeLogDetails(customerLookupError));
      return { error: "Unable to load the selected customer.", emailError: null, emailStatus: "skipped" as const };
    }

    const customerName = (
      selectedCustomer?.full_name ??
      input.customerName
    ).trim();
    const customerEmail = (
      selectedCustomer?.email ??
      input.customerEmail
    ).trim().toLowerCase();
    const customerPhone = canonicalContactPhone(selectedCustomer && !input.saveCustomerPhone ? selectedCustomer.phone ?? "" : input.customerPhone);
    if (selectedCustomer?.is_registered && input.saveCustomerPhone && customerPhone !== canonicalContactPhone(selectedCustomer.phone ?? "")) return {error:"Phone changes for registered accounts require customer verification.",emailError:null};
    if ((input.saveCustomerPhone || !selectedCustomer) && customerPhone && !parseContactPhone(customerPhone)) return {error:"Enter a valid international phone number.",emailError:null};
    const notes = input.notes.trim() || null;

    if (!input.serviceId || !input.dateKey || !input.startTime) {
      return { error: "Choose a service, date, and time.", emailError: null };
    }

    if (!customerName) {
      return { error: "Customer name is required.", emailError: null };
    }

    if (!selectedCustomerId && !customerEmail) {
      return { error: "Customer email is required for a new customer.", emailError: null };
    }

    const validation = await validateAppointmentRequest(supabase, {
      serviceId: input.serviceId,
      dateKey: input.dateKey,
      startTime: input.startTime,
    });

    if (validation.error || !validation.service) {
      return { error: validation.error ?? "This service is not available right now.", emailError: null };
    }

    let appointmentCustomerId = selectedCustomerId;
    if (!appointmentCustomerId) {
      const customer = await resolveCustomerByEmail(supabase, {
        profileId: null,
        fullName: customerName,
        email: customerEmail,
        phone: customerPhone,
        isRegistered: false,
      });
      appointmentCustomerId = customer.id;
    }

    let smsReason: string|null = input.sendConfirmationSms ? null : "CONFIRMATION_NOT_REQUESTED";
    let recordConsent = false;
    if (input.sendConfirmationSms || input.recordSmsConsent) {
      try {
        const eligibility=await appointmentSmsEligibility(appointmentCustomerId,customerPhone);
        recordConsent=input.recordSmsConsent===true&&eligibility.canRecordConsent;
        smsReason=eligibility.eligible||recordConsent?null:eligibility.reason;
      } catch(error) { console.warn("SMS APPOINTMENT ELIGIBILITY FAILED",safeLogDetails(error));smsReason="QUEUE_PROCESSING_FAILED"; }
    }
    if (selectedCustomer && input.saveCustomerPhone && customerPhone!==selectedCustomer.phone) {
      const {error}=await supabase.from("customers").update({phone:customerPhone}).eq("id",selectedCustomer.id);
      if(error)return {error:"Unable to save the corrected phone number.",emailError:null};
    }

    const servicePrice = Number(validation.service.price);
    if (!Number.isFinite(servicePrice) || servicePrice < 0) {
      console.error("ADMIN APPOINTMENT SERVICE PRICE ERROR", safeLogDetails({ serviceId: validation.service.id }));
      return { error: "The selected service price could not be verified.", emailError: null, emailStatus: "skipped" as const };
    }
    const credentials = createBookingCredentials();
    const manageUrl = getBookingManagementUrl(credentials.managementToken);

    const { data: createdAppointment, error: insertError } = await supabase
      .from("appointments")
      .insert({
        customer_id: appointmentCustomerId,
        service_id: validation.service.id,
        booking_source: "admin",
        booking_locale: selectedCustomer?.preferred_locale === "en" ? "en" : "de",
        sms_confirmation_requested: input.sendConfirmationSms === true,
        sms_opt_in: recordConsent,
        customer_name: customerName,
        customer_email: customerEmail || null,
        customer_phone: customerPhone || null,
        start_at: validation.startAt,
        end_at: validation.endAt,
        status: "confirmed",
        notes,
        guest_name: selectedCustomerId ? null : customerName,
        guest_email: selectedCustomerId ? null : customerEmail || null,
        guest_phone: selectedCustomerId ? null : customerPhone || null,
        original_price: servicePrice,
        discount_amount: 0,
        final_price: servicePrice,
        promotion_id: null,
        discount_source: null,
        discount_label: null,
        discount_type: null,
        discount_value: null,
        booking_reference: credentials.bookingReference,
        manage_token_hash: credentials.managementTokenHash, ...(credentials.encryptedManagementToken ? {encrypted_manage_token: credentials.encryptedManagementToken} : {}),
      })
      .select("id, booking_reference, manage_token_hash, original_price, discount_amount, final_price")
      .maybeSingle();

    if (
      insertError ||
      !createdAppointment ||
      createdAppointment.booking_reference !== credentials.bookingReference ||
      createdAppointment.manage_token_hash !== credentials.managementTokenHash ||
      Number(createdAppointment.original_price) !== servicePrice ||
      Number(createdAppointment.discount_amount) !== 0 ||
      Number(createdAppointment.final_price) !== servicePrice
    ) {
      console.error("ADMIN APPOINTMENT INSERT ERROR", safeLogDetails(insertError));
      if (!insertError) {
        console.error("ADMIN APPOINTMENT SNAPSHOT VERIFICATION ERROR", safeLogDetails({ appointmentId: createdAppointment?.id ?? null, hasBookingReference: Boolean(createdAppointment?.booking_reference), hasManagementTokenHash: Boolean(createdAppointment?.manage_token_hash) }));
      }
      return {
        error: insertError
          ? getAppointmentWriteErrorMessage(insertError)
          : "Unable to create the appointment right now.",
        emailError: null,
        emailStatus: "skipped" as const,
      };
    }

    let emailError: string | null = null;
    scheduleAppointmentSms(createdAppointment.id);
    let emailStatus: "sent" | "failed" | "skipped" = "skipped";

    if (sendConfirmation && customerEmail && (await getNotificationSettings()).bookingConfirmationEmail) {
      try {
        await sendBookingConfirmationEmail({
          to: customerEmail,
          customerId: appointmentCustomerId,
          appointmentId: createdAppointment.id,
          customerName,
          serviceName: validation.service.name,
          startAt: validation.startAt,
          endAt: validation.endAt,
          price: servicePrice,
          bookingReference: createdAppointment.booking_reference,
          manageUrl,
        });
        emailStatus = "sent";
      } catch (error) {
        emailError = toErrorMessage(error);
        emailStatus = "failed";
        console.error("ADMIN APPOINTMENT EMAIL ERROR", safeLogDetails(error));
      }
    }

    revalidatePath("/admin/appointments");
    revalidatePath("/admin/calendar");
    revalidatePath("/admin/customers");
    revalidatePath("/account");

    return {
      error: null,
      emailError,
      emailStatus,
      smsReason,
      appointmentId: createdAppointment.id,
      bookingReference: createdAppointment.booking_reference,
    };
  } catch (error) {
    return { error: toErrorMessage(error), emailError: null, emailStatus: "skipped" as const };
  }
}
