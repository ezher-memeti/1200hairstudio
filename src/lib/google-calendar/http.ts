import "server-only";
export function requestOrigin(request: Request) {
  const url = new URL(request.url), host = request.headers.get("host");
  if (!host) return url.origin;
  const parsed = new URL(`${url.protocol}//${host}`);
  if (parsed.host !== host.toLowerCase() || parsed.pathname !== "/" || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error("forbidden");
  return parsed.origin;
}
export function sameOrigin(request: Request, navigation = false) {
  const origin = requestOrigin(request), supplied = request.headers.get("origin"), referer = request.headers.get("referer");
  if (request.headers.get("sec-fetch-site") === "cross-site" || (supplied && supplied !== origin)) throw new Error("forbidden");
  if (navigation && !supplied && (!referer || new URL(referer).origin !== origin)) throw new Error("forbidden");
}
export async function input(request: Request) {
  sameOrigin(request);
  if (request.headers.get("x-calendar-admin") !== "1" || request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") throw new Error("forbidden");
  const reader = request.body?.getReader();if (!reader) throw new Error("invalid_request");
  let length = 0;const chunks: Uint8Array[] = [];
  try { while (true) { const { value, done } = await reader.read();if (done) break;length += value.length;if (length > 2048) { await reader.cancel();throw new Error("invalid_request"); }chunks.push(value); } } finally { reader.releaseLock(); }
  let body: unknown;
  try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new Error("invalid_request"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("invalid_request");
  return body as Record<string, unknown>;
}
export function json(body: object, status = 200) { return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } }); }
