import "server-only";
export function smsReply(body:object,status=200){return Response.json(body,{status,headers:{"Cache-Control":"private, no-store"}});}
export async function smsBody(request:Request){
 const origin=request.headers.get("origin");if(request.headers.get("x-sms-request")!=="1"||request.headers.get("sec-fetch-site")==="cross-site"||(origin&&origin!==new URL(request.url).origin)||request.headers.get("content-type")?.split(";")[0]!=="application/json")throw new Error("invalid_request");
 const reader=request.body?.getReader();if(!reader)throw new Error("invalid_request");const parts:Uint8Array[]=[];let size=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>4096){await reader.cancel();throw new Error("invalid_request");}parts.push(value);}}finally{reader.releaseLock();}
 const value=JSON.parse(Buffer.concat(parts).toString("utf8"));if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("invalid_request");return value as Record<string,unknown>;
}
