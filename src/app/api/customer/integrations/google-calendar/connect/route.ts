import { customerCalendarConnect } from "@/lib/customer-calendar/oauth";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export function GET(request: Request) {
  return customerCalendarConnect(request);
}
