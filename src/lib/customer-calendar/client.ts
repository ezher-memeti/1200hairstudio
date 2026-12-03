const root = "/api/customer/integrations/calendar";
export async function customerCalendarRequest<T>(
  action: string,
  body?: object,
  base = root,
): Promise<T> {
  const response = await fetch(`${base}/${action}`, {
    method: body ? (action === "settings" ? "PATCH" : "POST") : "GET",
    credentials: "same-origin",
    cache: "no-store",
    headers: body
      ? { "Content-Type": "application/json", "x-customer-calendar": "1" }
      : {},
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (!response.ok || !data.success)
    throw new Error(data.code || "unavailable");
  return data as T;
}
export type CustomerCalendarStatus = {
  available: boolean;
  googleEnabled: boolean;
  appleEnabled: boolean;
  reminderMinutes: number;
  google: {
    status: string;
    enabled: boolean;
    canReplace: boolean;
    canResume?: boolean;
    delayed?: boolean;
  } | null;
  apple: { active: boolean; confirmed?: boolean };
};
