import type { SeriesSummary } from "../recurring-bookings/notification";
export type NotificationKind = "customer_registered" | "appointment_confirmed" | "appointment_completed" | "appointment_rescheduled" | "appointment_cancelled" | "series_event" | "calendar_integration_issue";
export type AdminNotification = {
  id: string;
  kind: NotificationKind;
  series_summary?: SeriesSummary | null;
  entity_id: string | null;
  starts_at: string | null;
  booking_source: string | null;
  created_at: string;
  read_at: string | null;
};
export type NotificationPage = { items: AdminNotification[]; nextCursor: string | null };
