import { customerCalendarAdminApi } from "@/lib/customer-calendar/api";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export function POST(request: Request) {
  return customerCalendarAdminApi(request, "retry");
}
