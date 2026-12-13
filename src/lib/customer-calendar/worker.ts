import "server-only";
import { drainCalendarJobs } from "@/lib/background/drain";
import { randomInt } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { safeLogDetails } from "@/lib/logging";
import { getBusinessSettings } from "@/lib/admin/runtime-settings";
import { businessAddress } from "@/lib/business/identity";
import { getZurichDateKeyFromIso } from "@/lib/appointments/date-utils";
import { calendarTodayInZurich } from "@/lib/calendar/date-policy";
import { createTranslator } from "next-intl";
import en from "../../../messages/en.json";
import de from "../../../messages/de.json";
import {
  customerCalendarConfiguration,
  type CustomerCalendarConfig,
} from "./config";
import { decryptCustomerSecret, secretContext } from "./crypto";
import {
  calendarSettings,
  ccRpc,
  customerCredential,
  type CustomerCalendarDB,
} from "./store";
import {
  customerEvent,
  customerEventId,
  customerManagedHash,
  eligibleCustomerAppointment,
  ownsCustomerEvent,
  type CustomerCalendarAppointment,
  type CalendarDisplay,
} from "./events";
import { CustomerCalendarProvider, CalendarFailure, failure } from "./provider";
import type {
  CustomerIntegration,
  CustomerJob,
  CustomerMapping,
  CustomerCalendarSettings,
} from "./types";
async function saveMapping(db: CustomerCalendarDB, mapping: CustomerMapping) {
  const { error } = await db
    .from("customer_calendar_event_mappings")
    .upsert(mapping, { onConflict: "integration_id,appointment_id" });
  if (error) throw new Error("storage");
}
export async function reconcileCustomerJob(
  db: CustomerCalendarDB,
  config: CustomerCalendarConfig,
  settings: CustomerCalendarSettings,
  integration: CustomerIntegration,
  job: CustomerJob,
  provider: CustomerCalendarProvider,
  deadline = Date.now() + 40000,
) {
  const valid = async (kind = "read") => {
    if (
      Date.now() > deadline ||
      !(await ccRpc<boolean>(db, "cc_job_valid", {
        p_job: job.id,
        p_lock: job.locked_by,
        p_environment: config.environment,
        p_epoch: integration.epoch,
        p_settings_epoch: settings.epoch,
        p_revision: job.revision,
        p_kind: kind,
      }))
    )
      throw new CalendarFailure("stopped", true);
  };
  if (
    config.environment !== "production" &&
    (!config.testCustomers.includes(integration.customer_id) ||
      !config.testIds.includes(job.appointment_id))
  )
    throw new CalendarFailure("configuration");
  await valid();
  const [source, mapped] = await Promise.all([
    db
      .from("appointments")
      .select(
        "id,customer_id,service_id,start_at,end_at,status,created_at,updated_at,booking_reference",
      )
      .eq("id", job.appointment_id)
      .maybeSingle(),
    db
      .from("customer_calendar_event_mappings")
      .select("*")
      .eq("integration_id", integration.id)
      .eq("appointment_id", job.appointment_id)
      .maybeSingle(),
  ]);
  if (source.error || mapped.error) throw new Error("storage");
  const appointment = source.data as CustomerCalendarAppointment | null;
  let mapping = mapped.data as CustomerMapping | null;
  const calendar = integration.google_calendar_id!;
  const eligible =
    appointment &&
    appointment.customer_id === integration.customer_id &&
    eligibleCustomerAppointment(appointment) &&
    (mapping?.google_calendar_id === calendar ||
      getZurichDateKeyFromIso(appointment.start_at) >= calendarTodayInZurich());
  if (!eligible) {
    if (!mapping || mapping.google_calendar_id !== calendar || mapping.sync_status === "deleted") return;
    await valid("delete");
    const external = await provider.get(calendar, mapping.google_event_id);
    if (external && external.status !== "cancelled") {
      if (
        !ownsCustomerEvent(
          external,
          integration.id,
          integration.customer_id,
          job.appointment_id,
        )
      )
        throw new CalendarFailure("ownership_conflict");
      await valid("delete");
      await provider.remove(calendar, mapping.google_event_id, external.etag);
    }
    await valid("delete");
    await saveMapping(db, {
      ...mapping,
      sync_status: "deleted",
      external_deleted_at: new Date().toISOString(),
      last_error_code: null,
    });
    return;
  }
  if (!appointment) throw new CalendarFailure("malformed");
  const [service, customer, business] = await Promise.all([
    db
      .from("services")
      .select("name,name_de")
      .eq("id", appointment.service_id)
      .maybeSingle(),
    db
      .from("customers")
      .select("preferred_locale")
      .eq("id", integration.customer_id)
      .eq("profile_id", integration.bound_profile_id)
      .maybeSingle(),
    getBusinessSettings(),
  ]);
  if (service.error || customer.error || !service.data?.name || !customer.data)
    throw new Error("storage");
  const locale = customer.data.preferred_locale === "en" ? "en" : "de",
    t = createTranslator({ locale, messages: locale === "en" ? en : de });
  const display: CalendarDisplay = {
    locale,
    service:
      locale === "de" && service.data.name_de?.trim()
        ? service.data.name_de
        : service.data.name,
    location: [
      business.businessName,
      ...businessAddress(business, locale),
    ].join(", "),
    description: `${t("customerCalendar.eventDescription")}\n${config.origin}/${locale}/account`,
    reminder: settings.reminder_minutes,
  };
  const body = customerEvent(appointment, display, integration),
    desired = customerManagedHash(body);
  if (!mapping) {
    mapping = {
      integration_id: integration.id,
      appointment_id: appointment.id,
      google_calendar_id: calendar,
      google_event_id: customerEventId(integration.id, appointment.id, 1),
      event_generation: 1,
      sync_status: "pending",
    };
    await valid("upsert");
    await saveMapping(db, mapping);
  }
  if (mapping.google_calendar_id !== calendar) {
    mapping = {
      ...mapping,
      google_calendar_id: calendar,
      google_event_id: customerEventId(
        integration.id,
        appointment.id,
        mapping.event_generation,
      ),
      sync_status: "pending",
      external_deleted_at: null,
    };
    await valid("upsert");
    await saveMapping(db, mapping);
  }
  if (job.verify_external === false && mapping.sync_status === "synced" && mapping.last_synced_payload_hash === desired) {
    await valid("upsert");
    return;
  }
  await valid("upsert");
  let external = await provider.get(calendar, mapping.google_event_id);
  if (
    external?.status === "cancelled" ||
    (!external &&
      (mapping.external_deleted_at ||
        (mapping.sync_status === "synced" && mapping.last_synced_at)))
  ) {
    mapping = {
      ...mapping,
      event_generation: mapping.event_generation + 1,
      google_event_id: customerEventId(
        integration.id,
        appointment.id,
        mapping.event_generation + 1,
      ),
      sync_status: "pending",
      last_synced_at: null,
      last_synced_payload_hash: null,
      google_event_etag: null,
      external_deleted_at: null,
    };
    await valid("upsert");
    await saveMapping(db, mapping);
    external = null;
  }
  if (!external) {
    await valid("upsert");
    try {
      external = await provider.insert(calendar, mapping.google_event_id, body);
    } catch (error) {
      if (failure(error).code !== "conflict") throw error;
      external = await provider.get(calendar, mapping.google_event_id);
      if (!external || external.status === "cancelled")
        throw new CalendarFailure("conflict", true);
    }
  }
  if (
    !ownsCustomerEvent(
      external,
      integration.id,
      integration.customer_id,
      appointment.id,
    )
  )
    throw new CalendarFailure("ownership_conflict");
  if (customerManagedHash(external) !== desired) {
    await valid("upsert");
    external = await provider.patch(
      calendar,
      mapping.google_event_id,
      body,
      external.etag,
    );
  }
  if (
    !ownsCustomerEvent(
      external,
      integration.id,
      integration.customer_id,
      appointment.id,
    ) ||
    external.id !== mapping.google_event_id
  )
    throw new CalendarFailure("malformed");
  await valid("upsert");
  await saveMapping(db, {
    ...mapping,
    sync_status: "synced",
    last_synced_at: new Date().toISOString(),
    last_synced_payload_hash: desired,
    google_event_etag: external.etag,
    last_error_code: null,
    external_deleted_at: null,
  });
}
export async function processCustomerCalendarJobs(stamp?: number) {
  const config = customerCalendarConfiguration();
  if (!config) return { processed: 0, disabled: true };
  const db = createAdminClient(),
    settings = await calendarSettings(db, config.environment);
  if (!settings?.enabled || !settings.google_enabled)
    return { processed: 0, disabled: true };
  if (
    stamp !== undefined &&
    !(await ccRpc<boolean>(db, "cc_wake", {
      p_environment: config.environment,
      p_seconds: stamp,
    }))
  )
    return { processed: 0, replayed: true };
  const deadline = Date.now() + 40000;
  await ccRpc(db, "cc_reconcile", {
    p_environment: config.environment,
    p_customers: config.testCustomers,
    p_appointments: config.testIds,
  });
  // Reuse OAuth/provider and health validation within this bounded invocation.
  const providers = new Map<string, Promise<CustomerCalendarProvider>>();
  const results = await drainCalendarJobs(
    () => ccRpc<CustomerJob[]>(db, "cc_claim", {
      p_environment: config.environment,
      p_customers: config.testCustomers,
      p_appointments: config.testIds,
    }),
    jobs => Promise.all(
    jobs.map(async (job) => {
      let code: string | null = null,
        retry: number | null = null,
        integration: CustomerIntegration | null = null;
      try {
        const { data, error } = await db
          .from("customer_calendar_integrations")
          .select("*")
          .eq("id", job.integration_id)
          .eq("environment", config.environment)
          .maybeSingle();
        if (error || !data) throw new Error("storage");
        integration = data as CustomerIntegration;
        const attempt = await db
          .from("customer_calendar_integrations")
          .update({ last_sync_attempt_at: new Date().toISOString() })
          .eq("id", integration.id)
          .eq("epoch", integration.epoch);
        if (attempt.error) throw new Error("storage");
        const providerKey = `${integration.id}:${integration.epoch}`;
        let pending = providers.get(providerKey);
        if (!pending) {
          const current = integration;
          pending = (async () => {
            const cipher = await customerCredential(db, current.id);
            if (!cipher) throw new CalendarFailure("configuration");
            let provider: CustomerCalendarProvider;
            try {
              const token = decryptCustomerSecret(cipher, secretContext("google", config.environment, current.customer_id, current.id));
              provider = new CustomerCalendarProvider(config, token);
            } catch { throw new CalendarFailure("configuration"); }
            await provider.validateCalendar(current.google_calendar_id!, current);
            return provider;
          })();
          providers.set(providerKey, pending);
        }
        const provider = await pending;
        await reconcileCustomerJob(
          db,
          config,
          settings,
          integration,
          job,
          provider,
          deadline,
        );
      } catch (error) {
        const f = failure(error);
        code = f.code;
        retry = f.retry
          ? Math.max(
              f.wait,
              Math.min(3600, 15 * 2 ** Math.min(job.attempts, 8)) +
                randomInt(0, 16),
            )
          : null;
        if (
          integration &&
          ["authorization", "calendar_missing", "configuration"].includes(code)
        )
          await ccRpc(db, "cc_problem", {
            p_id: integration.id,
            p_environment: config.environment,
            p_epoch: integration.epoch,
            p_code: code,
            p_pause: true,
          });
      }
      try {
        const status = await ccRpc<string>(db, "cc_finish", {
          p_job: job.id,
          p_lock: job.locked_by,
          p_revision: job.revision,
          p_error: code,
          p_retry_seconds: retry,
        });
        if (
          integration &&
          status === "failed" &&
          code &&
          !["authorization", "calendar_missing", "configuration"].includes(code)
        )
          await ccRpc(db, "cc_problem", {
            p_id: integration.id,
            p_environment: config.environment,
            p_epoch: integration.epoch,
            p_code: code === "ownership_conflict" ? code : "repeated_failure",
          });
        if (integration && !code && status === "completed") {
          const failed = await db
            .from("customer_calendar_sync_jobs")
            .select("id", { head: true, count: "exact" })
            .eq("integration_id", integration.id)
            .eq("status", "failed");
          const result = await db
            .from("customer_calendar_integrations")
            .update({
              last_successful_sync_at: new Date().toISOString(),
              ...(!failed.error && failed.count === 0
                ? { last_error_code: null }
                : {}),
            })
            .eq("id", integration.id)
            .eq("epoch", integration.epoch)
            .eq("status", "connected");
          if (result.error) throw new Error("storage");
        }
      } catch (error) {
        console.error(
          "CUSTOMER CALENDAR RESULT PERSISTENCE FAILED",
          safeLogDetails(error),
        );
      }
      return code;
    }),
    ), deadline,
  );
  return {
    processed: results.length,
    successful: results.filter((x) => !x).length,
    failed: results.filter(Boolean).length,
  };
}
