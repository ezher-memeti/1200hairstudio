"use server";

import { canonicalContactPhone, parseContactPhone } from "@/lib/phone";

import { safeLogDetails } from "@/lib/logging";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import type { CustomerEmailLog } from "@/lib/customers/types";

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

export async function updateAdminCustomer(input: {
  customerId: string;
  fullName: string;
  email: string;
  phone: string;
  notes: string;
}) {
  try {
    const supabase = await requireAdminClient();
    const customerId = input.customerId.trim();

    if (!customerId) {
      return { error: "Customer not found." };
    }

    const fullName = input.fullName.trim();
    const email = input.email.trim().toLowerCase();
    const phone = canonicalContactPhone(input.phone);
    const notes = input.notes.trim() || null;

    if (!fullName) {
      return { error: "Full name is required." };
    }

    if (!email) {
      return { error: "Email is required." };
    }

    const { data: current, error: currentError } = await supabase.from("customers").select("phone,is_registered").eq("id", customerId).maybeSingle();
    if (currentError || !current) return { error: "Customer not found." };
    if(!current.is_registered && phone && !parseContactPhone(phone))return {error:"Enter a valid international phone number."};
    if (current.is_registered && phone !== canonicalContactPhone(current.phone ?? "")) return { error: "Phone changes for registered accounts require customer verification." };

    const { error } = await supabase
      .from("customers")
      .update({
        full_name: fullName,
        email,
        phone,
        notes,
      })
      .eq("id", customerId);

    if (error) {
      console.error("ADMIN CUSTOMER UPDATE ERROR", safeLogDetails(error));
      return {
        error:
          error.code === "23505"
            ? "Another customer already uses this email address."
            : "Unable to update the customer right now.",
      };
    }

    revalidatePath("/admin/customers");
    revalidatePath("/admin/appointments");
    revalidatePath("/account");
    return { error: null };
  } catch (error) {
    return { error: toErrorMessage(error) };
  }
}

export async function updateAdminCustomerNotes(input: {
  customerId: string;
  notes: string;
}) {
  try {
    const supabase = await requireAdminClient();
    const customerId = input.customerId.trim();

    if (!customerId) {
      return { error: "Customer not found." };
    }

    const { error } = await supabase
      .from("customers")
      .update({ notes: input.notes.trim() || null })
      .eq("id", customerId);

    if (error) {
      console.error("ADMIN CUSTOMER NOTES UPDATE ERROR", safeLogDetails(error));
      return { error: "Unable to save customer notes right now." };
    }

    revalidatePath("/admin/customers");
    return { error: null };
  } catch (error) {
    return { error: toErrorMessage(error) };
  }
}

export async function getAdminCustomerEmailLogs(input: {
  customerId: string;
  offset?: number;
  limit?: number;
}) {
  try {
    const supabase = await requireAdminClient();
    const customerId = input.customerId.trim();
    const offset = Math.max(0, Math.floor(input.offset ?? 0));
    const limit = Math.min(50, Math.max(1, Math.floor(input.limit ?? 20)));
    if (!customerId || customerId.startsWith("legacy-guest:")) {
      return { error: null, logs: [] as CustomerEmailLog[], total: 0 };
    }

    const { data, error, count } = await supabase
      .from("customer_email_logs")
      .select("id,customer_id,appointment_id,recipient_email,email_type,subject,status,provider_message_id,sent_at,failed_at,error_message,metadata,created_at", { count: "exact" })
      .eq("customer_id", customerId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false }).range(offset, offset + limit - 1);

    if (error) {
      console.error("ADMIN CUSTOMER EMAIL LOG QUERY ERROR", safeLogDetails({ error }));
      return { error: "Unable to load email history.", logs: [] as CustomerEmailLog[], total: 0 };
    }

    return { error: null, logs: (data ?? []) as CustomerEmailLog[], total: count ?? 0 };
  } catch (error) {
    return { error: toErrorMessage(error), logs: [] as CustomerEmailLog[], total: 0 };
  }
}
