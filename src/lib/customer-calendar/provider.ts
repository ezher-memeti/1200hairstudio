import "server-only";
import { google, type calendar_v3 } from "googleapis";
import {
  CalendarFailure,
  failure,
  oauthClient,
} from "@/lib/google-calendar/provider";
import { googleConfiguration, type CustomerCalendarConfig } from "./config";
import { customerCalendarMarker } from "./events";
import type { CustomerIntegration } from "./types";
export { CalendarFailure, failure };
export function customerOAuthClient(config: CustomerCalendarConfig) {
  return oauthClient(googleConfiguration(config));
}
export class CustomerCalendarProvider {
  private api: calendar_v3.Calendar;
  constructor(config: CustomerCalendarConfig, token: string) {
    const auth = customerOAuthClient(config);
    auth.setCredentials({ refresh_token: token });
    this.api = google.calendar({ version: "v3", auth });
  }
  private options() {
    return { timeout: 8000, retry: false, signal: AbortSignal.timeout(8000) };
  }
  async validateCalendar(id: string, integration: CustomerIntegration) {
    try {
      const { data } = await this.api.calendars.get(
        { calendarId: id },
        this.options(),
      );
      if (
        data.id !== id ||
        !data.description?.includes(customerCalendarMarker(integration))
      )
        throw new CalendarFailure("ownership_conflict");
    } catch (error) {
      const f = failure(error);
      throw f.code === "missing" ? new CalendarFailure("calendar_missing") : f;
    }
  }
  async createCalendar(integration: CustomerIntegration) {
    const { data } = await this.api.calendars.insert(
      {
        requestBody: {
          summary: "1200 HAIRSTUDIO",
          timeZone: "Europe/Zurich",
          description: `Your appointments at 1200 HAIRSTUDIO. Manage bookings through 1200hairstudio.ch. ${customerCalendarMarker(integration)}`,
        },
      },
      this.options(),
    );
    if (!data.id?.endsWith("@group.calendar.google.com"))
      throw new CalendarFailure("provisioning_unknown");
    return data.id;
  }
  async get(calendarId: string, id: string) {
    try {
      return (
        await this.api.events.get({ calendarId, eventId: id }, this.options())
      ).data;
    } catch (error) {
      if (failure(error).code === "missing") {
        const e = error as { response?: { status?: number }; code?: number };
        return (e.response?.status ?? e.code) === 410
          ? { id, status: "cancelled" }
          : null;
      }
      throw error;
    }
  }
  async insert(calendarId: string, id: string, body: calendar_v3.Schema$Event) {
    return (
      await this.api.events.insert(
        { calendarId, sendUpdates: "none", requestBody: { ...body, id } },
        this.options(),
      )
    ).data;
  }
  async patch(
    calendarId: string,
    id: string,
    body: calendar_v3.Schema$Event,
    etag?: string | null,
  ) {
    return (
      await this.api.events.patch(
        { calendarId, eventId: id, sendUpdates: "none", requestBody: body },
        {
          ...this.options(),
          ...(etag ? { headers: { "If-Match": etag } } : {}),
        },
      )
    ).data;
  }
  async remove(calendarId: string, id: string, etag?: string | null) {
    try {
      await this.api.events.delete(
        { calendarId, eventId: id, sendUpdates: "none" },
        {
          ...this.options(),
          ...(etag ? { headers: { "If-Match": etag } } : {}),
        },
      );
    } catch (error) {
      if (failure(error).code !== "missing") throw error;
    }
  }
}
