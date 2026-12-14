export type CalendarIntegration = {
  id: string; environment: string; epoch: number; status: string; sync_enabled: boolean;
  google_account_identifier: string | null; google_account_email: string | null; oauth_client_hash: string | null;
  google_calendar_id: string | null; google_calendar_name: string; provision_state: string;
  event_locale: "de" | "en"; include_customer_name: boolean; last_error_code: string | null;
  last_successful_sync_at: string | null; last_sync_attempt_at?: string | null; last_scan_at: string | null; scan_cursor?: string | null;
};
export type SyncJob = { verify_external?: boolean; id: string; integration_id: string; appointment_id: string; revision: number; attempts: number; locked_by: string; max_attempts: number };
export type EventMapping = { id?: string; integration_id: string; appointment_id: string; google_calendar_id: string; google_event_id: string; event_generation: number; sync_status: string; google_event_etag?: string | null; last_synced_payload_hash?: string | null; last_synced_at?: string | null; external_deleted_at?: string | null; last_error_code?: string | null };
export type CalendarAppointment = { id: string; start_at: string; end_at: string; status: string; service_id: string; customer_id: string | null; customer_name: string | null; guest_name: string | null; booking_reference: string | null };
