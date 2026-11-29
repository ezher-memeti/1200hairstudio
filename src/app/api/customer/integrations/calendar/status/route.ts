import { customerCalendarApi } from "@/lib/customer-calendar/api";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export function GET(request: Request) {
  return customerCalendarApi(request, "status");
}
