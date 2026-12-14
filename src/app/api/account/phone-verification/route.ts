import { phoneVerificationRequest } from "@/lib/auth/phone/handler";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = phoneVerificationRequest;
export const POST = phoneVerificationRequest;
