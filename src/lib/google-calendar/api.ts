import { parsePage, pageRange } from "@/lib/pagination/index";
import { readPage } from "@/lib/pagination/query";
import "server-only";
import { syncCalendarIncrementally } from "@/lib/background/incremental-calendar";
import { getCurrentUserRole } from "@/lib/auth/customer";
import { createAdminClient } from "@/lib/supabase/admin";
import { isPushId } from "@/lib/push/preferences";
import { safeLogDetails } from "@/lib/logging";
import { configuration } from "./config";
import { decrypt } from "./crypto";
import { input, json } from "./http";
import { credentialFor, integrationFor, rpc } from "./store";
import { CalendarProvider, failure } from "./provider";
import { setupCalendar } from "./oauth";
export type CalendarAction = "status" | "settings" | "sync" | "verify" | "retry" | "disconnect" | "recover" | "replace";
export function googleEventLink(event: string, calendar: string) { return `https://calendar.google.com/calendar/event?eid=${Buffer.from(`${event} ${calendar}`).toString("base64url")}`; }
export async function handleCalendar(request: Request, action: CalendarAction) {
  try {
    const { user, role } = await getCurrentUserRole();
    if (!user) return json({ success: false, code: "unauthenticated" }, 401);
    if (role !== "admin") return json({ success: false, code: "forbidden" }, 403);
    // Local development intentionally excludes live Google credentials and calendars.
    if (action === "status" && process.env.NODE_ENV === "development" &&
        process.env.VERCEL_ENV !== "production" && process.env.GOOGLE_CALENDAR_ALLOW_NONPRODUCTION !== "true") {
      return json({ success: true, configured: false, localDisabled: true, integration: null, pending: 0, failed: 0, activity: [] });
    }
    const config = configuration();
    if (!config) return action === "status" ? json({ success: true, configured: false, integration: null, pending: 0, failed: 0, activity: [] }) : json({ success: false, code: "configuration" }, 503);
    const db = createAdminClient(), integration = await integrationFor(db, config.environment);
    if (action === "status") {
      const params = new URL(request.url).searchParams, appointmentId = params.get("appointmentId");
      if ([...params.keys()].some(k => !["appointmentId","page","pageSize","status"].includes(k)) || (appointmentId && !isPushId(appointmentId))) return json({ success: false, code: "invalid_request" }, 400);
      if (!integration) return json({ success: true, configured: true, integration: null, pending: 0, failed: 0, activity: [] });
      const requestPage = parsePage(Object.fromEntries(params)), status = params.get("status") ?? "all";
      if (!["all","pending","processing","completed","failed","superseded"].includes(status)) return json({ success: false, code: "invalid_request" }, 400);
      const [pending, failed, activity, mapping] = await Promise.all([
        db.from("google_calendar_sync_jobs").select("id", { count: "exact", head: true }).eq("integration_id", integration.id).in("status", ["pending", "processing"]),
        db.from("google_calendar_sync_jobs").select("id", { count: "exact", head: true }).eq("integration_id", integration.id).eq("status", "failed"),
        readPage<{ id:string; appointment_id:string; operation:string; status:string; attempts:number; last_error_code:string|null; updated_at:string }>(requestPage, page => {
          let query = db.from("google_calendar_sync_jobs").select("id,appointment_id,operation,status,attempts,last_error_code,updated_at", { count: "exact" }).eq("integration_id", integration.id);
          if (status !== "all") query = query.eq("status",status);
          return query.order("updated_at", { ascending:false }).order("id",{ascending:false}).range(...pageRange({...requestPage,page}));
        }),
        appointmentId ? db.from("google_calendar_event_mappings").select("sync_status,last_synced_at,google_event_id,google_calendar_id,last_error_code").eq("integration_id", integration.id).eq("appointment_id", appointmentId).maybeSingle() : Promise.resolve({ data: null, error: null }),
      ]);
      if (pending.error || failed.error || mapping.error) throw new Error("storage");
      // A bounded lookup supplies booking references only. Never serialize customers/notes/credentials.
      const ids = [...new Set(activity.items.map(row => row.appointment_id))];
      const references = ids.length ? await db.from("appointments").select("id,booking_reference").in("id", ids) : { data: [], error: null };
      if (references.error) throw new Error("storage");
      const refs = new Map((references.data ?? []).map(row => [row.id, row.booking_reference]));
      const ownJob = appointmentId ? await db.from("google_calendar_sync_jobs").select("status,last_error_code").eq("integration_id", integration.id).eq("appointment_id", appointmentId).maybeSingle() : { data: null, error: null };
      if (ownJob.error) throw new Error("storage");
      return json({ success: true, configured: true, environment: config.environment,
        integration: { id: integration.id, status: integration.status, sync_enabled: integration.sync_enabled, include_customer_name: integration.include_customer_name, event_locale: integration.event_locale, google_account_email: integration.google_account_email, google_calendar_id: integration.google_calendar_id, google_calendar_name: integration.google_calendar_name, provision_state: integration.provision_state, scanning: Boolean(integration.scan_cursor), last_successful_sync_at: integration.last_successful_sync_at, last_sync_attempt_at: integration.last_sync_attempt_at, last_error_code: integration.last_error_code },
        pending: pending.count ?? 0, failed: failed.count ?? 0,
        activityPage: { page:activity.page,pageSize:activity.pageSize,total:activity.total },
        activity: activity.items.map(row => ({ ...row, booking_reference: refs.get(row.appointment_id) ?? null })),
        appointment: appointmentId ? { status: !integration.sync_enabled ? "disabled" : ownJob.data?.status === "failed" ? "failed" : ["pending", "processing"].includes(ownJob.data?.status ?? "") ? "pending" : mapping.data?.sync_status === "synced" ? "synced" : "not_synced", last_synced_at: mapping.data?.last_synced_at, href: mapping.data?.sync_status === "synced" ? googleEventLink(mapping.data.google_event_id, mapping.data.google_calendar_id) : null } : undefined,
      });
    }
    const body = await input(request);
    if (!integration) return json({ success: false, code: "not_connected" }, 409);
    const allowed = action === "settings" ? ["enabled", "includeCustomerName", "locale"] : action === "retry" ? ["appointmentId"] : ["recover", "replace", "disconnect", "verify"].includes(action) ? ["confirm", ...(action === "recover" ? ["calendarId"] : [])] : [];
    if (Object.keys(body).some(k => !allowed.includes(k))) throw new Error("invalid_request");
    if (["disconnect", "recover", "replace", "verify"].includes(action) && body.confirm !== true) throw new Error("invalid_request");
    if (action === "settings") {
      if (Object.keys(body).length === 0 || (body.enabled !== undefined && typeof body.enabled !== "boolean") || (body.includeCustomerName !== undefined && typeof body.includeCustomerName !== "boolean") || (body.locale !== undefined && !["de", "en"].includes(String(body.locale)))) throw new Error("invalid_request");
      await rpc(db, "gc_control", { p_id: integration.id, p_environment: config.environment, p_action: "settings", p_enable: body.enabled ?? null, p_locale: body.locale ?? null, p_names: body.includeCustomerName ?? null });
      await rpc(db, "gc_scan", { p_id: integration.id, p_environment: config.environment, p_force: true, p_test_ids: config.testIds });
    } else if (action === "disconnect") {
      const status = await rpc<string>(db, "gc_control", { p_id: integration.id, p_environment: config.environment, p_action: "disconnect" });
      return json({ success: status === "disconnected", code: status }, status === "disconnected" ? 200 : 409);
    } else if (action === "sync") {
      return json({ success: true, ...await syncCalendarIncrementally(db, { kind: "admin", integration, environment: config.environment, user: user.id, origin: config.origin, testIds: config.testIds }) });
    } else if (action === "verify") {
      await rpc(db, "gc_control", { p_id: integration.id, p_environment: config.environment, p_action: "sync" });
      await rpc(db, "gc_scan", { p_id: integration.id, p_environment: config.environment, p_force: true, p_test_ids: config.testIds });
    } else if (action === "retry") {
      if (body.appointmentId !== undefined && (!isPushId(body.appointmentId) || (config.environment !== "production" && !config.testIds.includes(String(body.appointmentId))))) throw new Error("invalid_request");
      await rpc(db, "gc_control", { p_id: integration.id, p_environment: config.environment, p_action: "retry", p_appointment: body.appointmentId ?? null });
    } else {
      if (action === "recover" && (typeof body.calendarId !== "string" || body.calendarId.length > 256)) throw new Error("invalid_request");
      const state = await rpc<string>(db, "gc_control", { p_id: integration.id, p_environment: config.environment, p_action: action });
      if (state === "draining") return json({ success: false, code: state }, 409);
      const current = await integrationFor(db, config.environment);if (!current) throw new Error("storage");
      const cipher = await credentialFor(db, current.id);if (!cipher) throw new Error("reconnect_required");
      await setupCalendar(db, config, current, new CalendarProvider(config, decrypt(cipher, `token:${config.environment}:${current.id}`)), action === "recover" ? String(body.calendarId) : undefined);
    }
    return json({ success: true });
  } catch (error) {
    const f = failure(error);
    const code = error instanceof Error && ["forbidden", "invalid_request", "configuration", "storage", "paused", "rate_limited", "reconnect_required", "stale_connection", "wrong_account"].includes(error.message) ? error.message : ["authorization", "calendar_missing", "ownership_conflict", "provisioning_unknown"].includes(f.code) ? f.code : "unavailable";
    console.warn("CALENDAR ADMIN REQUEST FAILED", safeLogDetails(error));
    return json({ success: false, code }, code === "forbidden" ? 403 : code === "invalid_request" ? 400 : code === "rate_limited" ? 429 : 409);
  }
}
