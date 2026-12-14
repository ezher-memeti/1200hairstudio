import { handleRecovery } from "@/lib/auth/recovery-handler";
export const runtime = "nodejs";
export const maxDuration = 60;
export async function POST(request: Request) { return handleRecovery(request, "password"); }
