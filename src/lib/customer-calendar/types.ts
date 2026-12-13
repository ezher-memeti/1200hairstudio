export type CustomerCalendarSettings = {
  id: string;
  environment: string;
  enabled: boolean;
  google_enabled: boolean;
  apple_enabled: boolean;
  reminder_minutes: 0 | 60 | 120 | 720 | 1440 | 2880;
  epoch: number;
  updated_at: string;
};
export type CustomerIntegration = {
  id: string;
  customer_id: string;
  bound_profile_id: string | null;
  environment: string;
  google_account_identifier: string | null;
  google_account_email: string | null;
  oauth_client_hash: string | null;
  google_calendar_id: string | null;
  google_calendar_name: string;
  status: string;
  sync_enabled: boolean;
  provision_state: string;
  epoch: number;
  last_error_code: string | null;
  last_successful_sync_at: string | null;
};
export type CustomerJob = {
  verify_external?: boolean;
  id: string;
  integration_id: string;
  appointment_id: string;
  revision: number;
  attempts: number;
  max_attempts: number;
  locked_by: string;
};
export type CustomerMapping = {
  id?: string;
  integration_id: string;
  appointment_id: string;
  google_calendar_id: string;
  google_event_id: string;
  event_generation: number;
  sync_status: string;
  google_event_etag?: string | null;
  last_synced_payload_hash?: string | null;
  last_synced_at?: string | null;
  last_error_code?: string | null;
  external_deleted_at?: string | null;
};
export type CalendarCustomer = {
  id: string;
  profile_id: string;
  is_registered: boolean;
  preferred_locale: "en" | "de" | null;
};
