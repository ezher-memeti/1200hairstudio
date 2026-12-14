import { createHmac, timingSafeEqual } from "node:crypto";
import { safeLogDetails } from "@/lib/logging";
import { processCalendarJobs } from "@/lib/google-calendar/worker";
export const runtime = "nodejs";
export const maxDuration = 60;
export async function POST(request: Request) {
  const secret = process.env.GOOGLE_CALENDAR_JOB_SECRET?.trim();
  const stamp = request.headers.get("x-calendar-timestamp") ?? "", signature = request.headers.get("x-calendar-signature") ?? "";
  if (!secret || secret.length < 32 || !/^\d{10,11}$/.test(stamp) || Math.abs(Date.now() / 1000 - Number(stamp)) > 90 || !/^[a-f0-9]{64}$/.test(signature)) return Response.json({ success: false }, { status: 401 });
  const expected = createHmac("sha256", secret).update(`POST\n/api/internal/jobs/google-calendar-sync\n${stamp}`).digest();
  if (!timingSafeEqual(Buffer.from(signature, "hex"), expected)) return Response.json({ success: false }, { status: 401 });
  try { return Response.json({ success: true, ...await processCalendarJobs(Number(stamp)) }, { headers: { "Cache-Control": "no-store" } }); }
  catch (error) { console.error("CALENDAR WORKER FAILED", safeLogDetails(error));return Response.json({ success: false, code: "unavailable" }, { status: 503 }); }
}
