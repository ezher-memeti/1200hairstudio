import { appointmentCalendarExport } from "@/lib/customer-calendar/appointment-export";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export function POST(request: Request) {
  return appointmentCalendarExport(request);
}
