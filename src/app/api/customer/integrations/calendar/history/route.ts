import { customerCalendarHistory } from "@/lib/customer-calendar/history";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export function GET(request:Request){return customerCalendarHistory(request);}
