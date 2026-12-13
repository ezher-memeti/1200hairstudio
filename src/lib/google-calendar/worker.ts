import "server-only";
import { drainCalendarJobs } from "@/lib/background/drain";
import { randomInt } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { safeLogDetails } from "@/lib/logging";
import { getZurichDateKeyFromIso } from "@/lib/appointments/date-utils";
import { calendarTodayInZurich } from "@/lib/calendar/date-policy";
import { configuration, type CalendarConfig } from "./config";
import { decrypt } from "./crypto";
import { appointmentEvent, eventId, managedHash, ownsEvent } from "./events";
import { CalendarFailure, CalendarProvider, failure } from "./provider";
import { credentialFor, integrationFor, rpc, type CalendarDB } from "./store";
import type { CalendarAppointment, CalendarIntegration, EventMapping, SyncJob } from "./types";
async function writeMapping(db: CalendarDB, mapping: EventMapping) {
  const { error } = await db.from("google_calendar_event_mappings").upsert({ ...mapping, updated_at: new Date().toISOString() }, { onConflict: "integration_id,appointment_id" });
  if (error) throw new Error("storage");
}
export async function reconcileJob(db: CalendarDB, config: CalendarConfig, integration: CalendarIntegration, job: SyncJob, provider: CalendarProvider, deadline = Date.now() + 40000) {
  const valid = async () => {
    if (Date.now() > deadline) throw new CalendarFailure("stopped", true);
    if (!await rpc<boolean>(db, "gc_job_valid", { p_job: job.id, p_lock: job.locked_by, p_environment: config.environment, p_epoch: integration.epoch })) throw new CalendarFailure("stopped", true);
  };
  if (config.environment !== "production" && !config.testIds.includes(job.appointment_id)) throw new CalendarFailure("configuration");
  await valid();
  const [{ data, error }, mapped] = await Promise.all([
    db.from("appointments").select("id,start_at,end_at,status,service_id,customer_id,customer_name,guest_name,booking_reference").eq("id", job.appointment_id).maybeSingle(),
    db.from("google_calendar_event_mappings").select("*").eq("integration_id", integration.id).eq("appointment_id", job.appointment_id).maybeSingle(),
  ]);
  if (error || mapped.error) throw new Error("storage");
  const appointment = data as CalendarAppointment | null;
  let mapping = mapped.data as EventMapping | null;
  const eligible = appointment && ["confirmed", "completed", "no_show"].includes(appointment.status) && (Boolean(mapping && mapping.google_calendar_id === integration.google_calendar_id) || (Number.isFinite(Date.parse(appointment.start_at)) && getZurichDateKeyFromIso(appointment.start_at) >= calendarTodayInZurich()));
  const calendarId = integration.google_calendar_id!;
  if (!eligible) {
    if (!mapping || mapping.google_calendar_id !== calendarId || mapping.sync_status === "deleted") return;
    await valid();const external = await provider.get(calendarId, mapping.google_event_id);
    if (external && external.status !== "cancelled") {
      if (!ownsEvent(external, integration.id, job.appointment_id)) throw new CalendarFailure("ownership_conflict");
      await valid();await provider.remove(calendarId, mapping.google_event_id, external.etag);
    }
    await valid();await writeMapping(db, { ...mapping, sync_status: "deleted", external_deleted_at: new Date().toISOString(), last_error_code: null } as EventMapping);
    return;
  }
  if (!appointment || !Number.isFinite(Date.parse(appointment.start_at)) || !Number.isFinite(Date.parse(appointment.end_at)) || Date.parse(appointment.end_at) <= Date.parse(appointment.start_at)) throw new CalendarFailure("malformed");
  const [service, customer] = await Promise.all([
    db.from("services").select("name,name_de").eq("id", appointment.service_id).maybeSingle(),
    integration.include_customer_name && appointment.customer_id ? db.from("customers").select("full_name").eq("id", appointment.customer_id).maybeSingle() : Promise.resolve({ data: null, error: null }),
  ]);
  if (service.error || customer.error) throw new Error("storage");
  if (!service.data?.name) throw new CalendarFailure("malformed");
  const body = appointmentEvent(integration, appointment, service.data, customer.data?.full_name ?? null, config.origin);
  const hash = managedHash(body);
  if (!mapping) {
    mapping = { integration_id: integration.id, appointment_id: appointment.id, google_calendar_id: calendarId, google_event_id: eventId(integration.id, appointment.id, 1), event_generation: 1, sync_status: "pending" };
    await writeMapping(db, mapping);
  }
  if (mapping.google_calendar_id !== calendarId) {
    mapping = { ...mapping, google_calendar_id: calendarId, google_event_id: eventId(integration.id, appointment.id, mapping.event_generation), sync_status: "pending", external_deleted_at: null };
    await writeMapping(db, mapping);
  }
  // Event-driven no-op: periodic verification jobs still read Google to detect external edits.
  if (job.verify_external === false && mapping.sync_status === "synced" && mapping.last_synced_payload_hash === hash) { await valid();return; }
  await valid();let external = await provider.get(calendarId, mapping.google_event_id);
  if (external?.status === "cancelled" || (!external && (mapping.external_deleted_at || (mapping.sync_status === "synced" && mapping.last_synced_at)))) {
    mapping = { ...mapping, event_generation: mapping.event_generation + 1, google_event_id: eventId(integration.id, appointment.id, mapping.event_generation + 1), sync_status: "pending", last_synced_at: null, last_synced_payload_hash: null, google_event_etag: null, external_deleted_at: null };
    await writeMapping(db, mapping);external = null;
  }
  if (!external) {
    await valid();
    try { external = await provider.insert(calendarId, mapping.google_event_id, body); }
    catch (error) {
      if (failure(error).code !== "conflict") throw error;
      external = await provider.get(calendarId, mapping.google_event_id);
      if (!external || external.status === "cancelled") throw new CalendarFailure("conflict", true);
    }
  }
  if (!ownsEvent(external, integration.id, appointment.id)) throw new CalendarFailure("ownership_conflict");
  if (managedHash(external) !== hash) { await valid();external = await provider.patch(calendarId, mapping.google_event_id, body, external.etag); }
  if (!ownsEvent(external, integration.id, appointment.id) || external.id !== mapping.google_event_id) throw new CalendarFailure("malformed");
  await valid();
  await writeMapping(db, { ...mapping, sync_status: "synced", google_event_etag: external.etag, last_synced_payload_hash: hash, last_synced_at: new Date().toISOString(), external_deleted_at: null, last_error_code: null } as EventMapping);
}
export async function processCalendarJobs(wakeSeconds?: number) {
  const config = configuration();if (!config) return { processed: 0, disabled: true };
  const db = createAdminClient(), integration = await integrationFor(db, config.environment);
  if (!integration || integration.status !== "connected" || !integration.sync_enabled || !integration.google_calendar_id) return { processed: 0, disabled: true };
  if (wakeSeconds !== undefined && !await rpc<boolean>(db, "gc_accept_wake", { p_environment: config.environment, p_seconds: wakeSeconds })) return { processed: 0, replayed: true };
  let provider: CalendarProvider;
  try {
    const cipher = await credentialFor(db, integration.id);if (!cipher) throw new Error("configuration");
    provider = new CalendarProvider(config, decrypt(cipher, `token:${config.environment}:${integration.id}`));
  } catch {
    await rpc(db, "gc_problem", { p_id: integration.id, p_environment: config.environment, p_epoch: integration.epoch, p_code: "configuration", p_pause: true });
    return { processed: 0, failed: true };
  }
  await db.from("google_calendar_integrations").update({ last_sync_attempt_at: new Date().toISOString() }).eq("id", integration.id).eq("environment", config.environment);
  const deadline = Date.now() + 40000;
  await rpc(db, "gc_scan", { p_id: integration.id, p_environment: config.environment, p_test_ids: config.testIds });
  let checkedHealth = false;
  let healthError: unknown = null;
  const results = await drainCalendarJobs(
    () => rpc<SyncJob[]>(db, "gc_claim", { p_environment: config.environment }),
    async jobs => {
  // Health failures belong to the claimed jobs: honor Retry-After/backoff and
  // exhaustion rather than probing Google on every idle scheduler invocation.
  if (!checkedHealth) {
    checkedHealth = true;
    try { await provider.validateCalendar(integration.google_calendar_id!, integration); }
    catch (error) { healthError = error; }
  }
  return Promise.all(jobs.map(async job => {
    let code: string | null = null, retry: number | null = null;
    try { if (healthError) throw healthError;await reconcileJob(db, config, integration, job, provider, deadline); }
    catch (error) {
      const f = failure(error);code = f.code;
      // Database writes after an accepted event are safe to retry using its deterministic identity.
      retry = f.retry ? Math.max(f.wait, Math.min(3600, 15 * 2 ** Math.min(job.attempts, 8)) + randomInt(0, 16)) : null;
      if (["authorization", "calendar_missing"].includes(code)) await rpc(db, "gc_problem", { p_id: integration.id, p_environment: config.environment, p_epoch: integration.epoch, p_code: code, p_pause: true });
    }
    try {
      const status = await rpc<string>(db, "gc_finish", { p_job: job.id, p_lock: job.locked_by, p_revision: job.revision, p_error: code, p_retry_seconds: retry });
      // Superseded revisions and pause/epoch fences are not actionable failures.
      if (status === "failed" && code && !["authorization", "calendar_missing"].includes(code)) await rpc(db, "gc_problem", { p_id: integration.id, p_environment: config.environment, p_epoch: integration.epoch, p_code: code === "ownership_conflict" ? code : "repeated_failure" });
    }
    catch (error) { console.error("CALENDAR RESULT PERSISTENCE FAILED", safeLogDetails(error)); }
    return code;
  }));
  }, deadline);
  const { count: failures } = await db.from("google_calendar_sync_jobs").select("id", { count: "exact", head: true }).eq("integration_id", integration.id).eq("status", "failed");
  if (results.some(x => !x)) {
    await db.from("google_calendar_integrations").update({ last_successful_sync_at: new Date().toISOString(), last_sync_attempt_at: new Date().toISOString(), ...(failures === 0 ? { last_error_code: null } : {}) }).eq("id", integration.id).eq("environment", config.environment).eq("epoch", integration.epoch).eq("status", "connected");
  }
  return { processed: results.length, successful: results.filter(x => !x).length, failed: results.filter(Boolean).length };
}
