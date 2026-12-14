import "server-only";
import { google, type calendar_v3 } from "googleapis";
import { CALENDAR_NAME, type CalendarConfig } from "./config";
import { calendarMarker } from "./events";
import type { CalendarIntegration } from "./types";
export class CalendarFailure extends Error {
  constructor(public code: string, public retry: boolean = false, public wait = 0) { super(code); }
}
export function failure(error: unknown): CalendarFailure {
  if (error instanceof CalendarFailure) return error;
  const e = error as { code?: unknown; message?: string; response?: { status?: number; headers?: { get?: (name: string) => string | null; [name: string]: unknown }; data?: { error?: string | { errors?: { reason?: string }[] } } } };
  const status = e?.response?.status ?? (typeof e?.code === "number" ? e.code : 0);
  const providerError = e?.response?.data?.error;
  if (providerError === "invalid_grant" || e?.message?.includes("invalid_grant") || status === 401) return new CalendarFailure("authorization");
  const reasons = typeof providerError === "object" ? providerError?.errors?.map(x => x.reason) : [];
  const header = e?.response?.headers;
  const raw = header?.get?.("retry-after") ?? header?.["retry-after"];
  const wait = typeof raw === "string" ? Math.min(86400, Math.max(0, /^\d+$/.test(raw) ? Number(raw) : Math.ceil((Date.parse(raw) - Date.now()) / 1000) || 0)) : 0;
  if (status === 429 || reasons?.some(x => ["rateLimitExceeded", "userRateLimitExceeded"].includes(x ?? ""))) return new CalendarFailure("rate_limited", true, wait);
  if (status === 403) return new CalendarFailure("authorization");
  if (status === 404 || status === 410) return new CalendarFailure("missing");
  if (status === 409 || status === 412) return new CalendarFailure("conflict", true);
  if (status >= 500) return new CalendarFailure("provider", true, wait);
  if (!status) return new CalendarFailure("network", true);
  return new CalendarFailure("malformed");
}
export function oauthClient(config: CalendarConfig) {
  const client = new google.auth.OAuth2(config.clientId, config.clientSecret, config.redirect);
  client.transporter.defaults = { ...client.transporter.defaults, timeout: 8000, retry: false };
  return client;
}
export class CalendarProvider {
  private api: calendar_v3.Calendar;
  constructor(config: CalendarConfig, token: string) {
    const auth = oauthClient(config);auth.setCredentials({ refresh_token: token });
    this.api = google.calendar({ version: "v3", auth });
  }
  private options() { return { timeout: 8000, retry: false, signal: AbortSignal.timeout(8000) }; }
  async validateCalendar(id: string, integration: CalendarIntegration) {
    try {
      const { data } = await this.api.calendars.get({ calendarId: id }, this.options());
      if (data.id !== id || !data.description?.includes(calendarMarker(integration))) throw new CalendarFailure("ownership_conflict");
    } catch (error) { const f = failure(error);throw f.code === "missing" ? new CalendarFailure("calendar_missing") : f; }
  }
  async createCalendar(integration: CalendarIntegration) {
    // calendars.insert has no idempotency key. Caller durably marks uncertainty BEFORE this call.
    const { data } = await this.api.calendars.insert({ requestBody: { summary: CALENDAR_NAME, timeZone: "Europe/Zurich", description: `Automatically synchronized appointments from 1200hairstudio.ch. Manage appointments through the official administration dashboard. ${calendarMarker(integration)}` } }, this.options());
    if (!data.id || !data.id.endsWith("@group.calendar.google.com")) throw new CalendarFailure("provisioning_unknown");
    return data.id;
  }
  async get(calendarId: string, id: string) {
    try { return (await this.api.events.get({ calendarId, eventId: id }, this.options())).data; }
    catch (error) { if (failure(error).code === "missing") { const status = (error as {response?:{status?:number};code?:number}).response?.status ?? (error as {code?:number}).code;return status === 410 ? { id, status: "cancelled" } : null; }throw error; }
  }
  async insert(calendarId: string, id: string, body: calendar_v3.Schema$Event) {
    return (await this.api.events.insert({ calendarId, sendUpdates: "none", requestBody: { ...body, id } }, this.options())).data;
  }
  async patch(calendarId: string, id: string, body: calendar_v3.Schema$Event, etag?: string | null) {
    return (await this.api.events.patch({ calendarId, eventId: id, sendUpdates: "none", requestBody: body }, { ...this.options(), ...(etag ? { headers: { "If-Match": etag } } : {}) })).data;
  }
  async remove(calendarId: string, id: string, etag?: string | null) {
    try { await this.api.events.delete({ calendarId, eventId: id, sendUpdates: "none" }, { ...this.options(), ...(etag ? { headers: { "If-Match": etag } } : {}) }); }
    catch (error) { if (failure(error).code !== "missing") throw error; }
  }
}
