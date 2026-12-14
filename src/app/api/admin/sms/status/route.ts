import { handleSmsAdmin } from "@/lib/sms/admin";
export const runtime="nodejs";
export const maxDuration=30;
export async function POST(request:Request){return handleSmsAdmin(request,"status");}
