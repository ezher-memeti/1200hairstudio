import { safeLogDetails } from "@/lib/logging";
import { timingSafeEqual } from "node:crypto";
import { processSms } from "@/lib/sms/worker";
export const runtime="nodejs";
export const maxDuration=60;
export async function POST(request:Request){
 const secret=process.env.ADMIN_PUSH_JOB_SECRET?.trim(),expected=Buffer.from(`Bearer ${secret??""}`),provided=Buffer.from(request.headers.get("authorization")??"");
 if(!secret||secret.length<32||provided.length!==expected.length||!timingSafeEqual(expected,provided))return Response.json({success:false},{status:401});
 try{return Response.json({success:true,...await processSms()},{headers:{"Cache-Control":"no-store"}});}catch(error){console.error("SMS WORKER FAILED",safeLogDetails(error));return Response.json({success:false,code:"queue_unavailable"},{status:503});}
}
