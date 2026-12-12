import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { safeLogDetails } from "@/lib/logging";

function encryptionKey() {
  const value = process.env.BOOKING_MANAGEMENT_ENCRYPTION_KEY?.trim();
  if (!value || !/^[A-Za-z0-9+/]{43}=$/.test(value) || Buffer.from(value,"base64").length !== 32) throw new Error("management_key_unavailable");
  return Buffer.from(value,"base64");
}
/** Optional retention of the existing credential, never a second authorization system. */
export function retainManagementToken(token: string, tokenHash: string): string | null {
  if (!process.env.BOOKING_MANAGEMENT_ENCRYPTION_KEY) return null;
  try {
    const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm",encryptionKey(),iv);
    cipher.setAAD(Buffer.from(`booking-management:v1:${tokenHash}`));
    const body = Buffer.concat([cipher.update(token,"utf8"),cipher.final()]);
    return ["v1",iv.toString("base64url"),cipher.getAuthTag().toString("base64url"),body.toString("base64url")].join(".");
  } catch(error) { console.warn("BOOKING MANAGEMENT TOKEN RETENTION UNAVAILABLE",safeLogDetails(error)); return null; }
}
export function recoverManagementToken(value: string, tokenHash: string) {
  if(value.length>256)throw new Error("management_link_unavailable");
  const [version,iv,tag,body,...rest] = value.split(".");
  if (version!=="v1"||!iv||!tag||!body||rest.length||Buffer.from(iv,"base64url").length!==12||Buffer.from(tag,"base64url").length!==16) throw new Error("management_link_unavailable");
  const cipher=createDecipheriv("aes-256-gcm",encryptionKey(),Buffer.from(iv,"base64url"));
  cipher.setAAD(Buffer.from(`booking-management:v1:${tokenHash}`));cipher.setAuthTag(Buffer.from(tag,"base64url"));
  return Buffer.concat([cipher.update(Buffer.from(body,"base64url")),cipher.final()]).toString("utf8");
}
