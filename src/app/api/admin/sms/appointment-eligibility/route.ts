import { getCurrentUserRole } from "@/lib/auth/customer";
import { appointmentSmsEligibility } from "@/lib/sms/appointment";
import { smsBody, smsReply } from "@/lib/sms/http";
import { uuidPattern } from "@/lib/sms/core";
import { safeLogDetails } from "@/lib/logging";
export async function POST(request: Request) {
  const {user, role} = await getCurrentUserRole();
  if (!user) return smsReply({success:false,code:"unauthenticated"},401);
  if (role !== "admin") return smsReply({success:false,code:"forbidden"},403);
  let body;
  try { body = await smsBody(request); } catch { return smsReply({success:false,code:"invalid_request"},400); }
  if (Object.keys(body).some(k => !["customerId","phone"].includes(k)) || (body.customerId !== null && (typeof body.customerId !== "string" || !uuidPattern.test(body.customerId))) || typeof body.phone !== "string" || body.phone.length > 80) return smsReply({success:false,code:"invalid_request"},400);
  try { return smsReply({success:true,...await appointmentSmsEligibility(body.customerId as string|null,body.phone)}); }
  catch(error) { console.warn("SMS ELIGIBILITY LOOKUP FAILED",safeLogDetails(error)); return smsReply({success:false,code:"unavailable"},503); }
}
