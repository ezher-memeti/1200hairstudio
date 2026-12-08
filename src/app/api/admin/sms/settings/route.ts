import { handleSmsAdmin } from "@/lib/sms/admin";
export const runtime="nodejs";
export const maxDuration=60;
export async function GET(request:Request){return handleSmsAdmin(request,"settings");}
export async function POST(request:Request){return handleSmsAdmin(request,"settings");}
