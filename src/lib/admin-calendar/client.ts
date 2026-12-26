export const googleCalendarRoot = "/api/admin/integrations/google-calendar";
export async function calendarRequest(
  action: string,
  body?: object,
  query = "",
  base = googleCalendarRoot,
) {
  const response = await fetch(`${base}/${action}${query}`, {
    method: body ? (action === "settings" ? "PATCH" : "POST") : "GET",
    credentials: "same-origin",
    cache: "no-store",
    headers: body
      ? { "Content-Type": "application/json", "x-calendar-admin": "1" }
      : {},
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (!response.ok || !data.success)
    throw new Error(data.code || "unavailable");
  return data;
}
