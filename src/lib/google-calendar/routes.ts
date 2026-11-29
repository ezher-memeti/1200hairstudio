// Page routes only; the Google OAuth callback and all API endpoints stay unchanged.
export const CALENDAR_SETTINGS_PATH = "/admin/settings/integrations";
export function calendarSettingsReturnPath(value: string): string | null {
  const match = /^\/(en|de)\/admin\/(?:site-settings|settings)\/integrations$/.exec(value);
  return match ? `/${match[1]}${CALENDAR_SETTINGS_PATH}` : null;
}
export function legacyCalendarSettingsDestination(params: Record<string, string | string[] | undefined>) {
  const allowed = ["connected", "authorization", "invalid_state", "wrong_account", "missing_refresh_token", "configuration", "stale_connection", "connection_unavailable", "calendar_missing", "ownership_conflict", "provisioning_unknown"];
  const code = params.calendar;
  return CALENDAR_SETTINGS_PATH + (typeof code === "string" && allowed.includes(code) ? `?calendar=${encodeURIComponent(code)}` : "");
}
