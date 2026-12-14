import "server-only";
import { sameOrigin } from "@/lib/google-calendar/http";
export function customerJson(body: object, status = 200) {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}
export async function customerInput(request: Request) {
  sameOrigin(request);
  if (
    request.headers.get("x-customer-calendar") !== "1" ||
    request.headers.get("content-type")?.split(";")[0].trim() !==
      "application/json"
  )
    throw new Error("forbidden");
  const reader = request.body?.getReader();
  if (!reader) throw new Error("invalid_request");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 2048) {
        await reader.cancel();
        throw new Error("invalid_request");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new Error();
    return body as Record<string, unknown>;
  } catch {
    throw new Error("invalid_request");
  }
}
export function customerError(error: unknown) {
  const known = [
    "unauthenticated",
    "forbidden",
    "disabled",
    "configuration",
    "invalid_request",
    "storage",
    "rate_limited",
    "draining",
    "wrong_account",
    "stale_connection",
    "missing_refresh_token",
    "not_connected",
    "provisioning_unknown",
    "calendar_missing",
    "ownership_conflict",
    "rotate_required",
  ];
  const code =
    error instanceof Error && known.includes(error.message)
      ? error.message
      : "unavailable";
  return customerJson(
    { success: false, code },
    code === "unauthenticated"
      ? 401
      : code === "forbidden"
        ? 403
        : code === "invalid_request"
          ? 400
          : code === "rate_limited"
            ? 429
            : code === "disabled" || code === "configuration"
              ? 503
              : 409,
  );
}
