import { createHmac, timingSafeEqual } from "node:crypto";
import { processCustomerCalendarJobs } from "@/lib/customer-calendar/worker";
import { safeLogDetails } from "@/lib/logging";
export const runtime = "nodejs";
export const maxDuration = 60;
export async function POST(request: Request) {
  const key = process.env.CUSTOMER_CALENDAR_JOB_SECRET?.trim(),
    stamp = request.headers.get("x-customer-calendar-timestamp") ?? "",
    signature = request.headers.get("x-customer-calendar-signature") ?? "";
  if (
    !key ||
    key.length < 32 ||
    [
      process.env.GOOGLE_CALENDAR_JOB_SECRET,
      process.env.ADMIN_PUSH_JOB_SECRET,
    ].some((shared) => shared?.trim() === key) ||
    !/^\d{10,11}$/.test(stamp) ||
    Math.abs(Date.now() / 1000 - Number(stamp)) > 90 ||
    !/^[a-f0-9]{64}$/.test(signature)
  )
    return Response.json({ success: false }, { status: 401 });
  const expected = createHmac("sha256", key)
    .update(`POST\n/api/internal/jobs/customer-calendar-sync\n${stamp}`)
    .digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, "hex")))
    return Response.json({ success: false }, { status: 401 });
  try {
    return Response.json(
      { success: true, ...(await processCustomerCalendarJobs(Number(stamp))) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    console.error("CUSTOMER CALENDAR WORKER FAILED", safeLogDetails(error));
    return Response.json(
      { success: false, code: "unavailable" },
      { status: 503 },
    );
  }
}
