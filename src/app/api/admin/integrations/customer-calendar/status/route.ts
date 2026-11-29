import { customerCalendarAdminApi } from "@/lib/customer-calendar/api";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export function GET(request: Request) {
  return customerCalendarAdminApi(request, "status");
}
