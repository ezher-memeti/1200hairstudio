import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
function key(version: string) {
  const active = process.env.GOOGLE_CALENDAR_KEY_VERSION?.trim() || "v1";
  const text = version === active ? process.env.GOOGLE_CALENDAR_TOKEN_ENCRYPTION_KEY : JSON.parse(process.env.GOOGLE_CALENDAR_PREVIOUS_ENCRYPTION_KEYS || "{}")[version];
  if (typeof text !== "string" || Buffer.from(text, "base64").length !== 32) throw new Error("configuration");
  return Buffer.from(text, "base64");
}
export function encrypt(value: string, context: string) {
  const version = process.env.GOOGLE_CALENDAR_KEY_VERSION?.trim() || "v1";
  if (!/^[a-zA-Z0-9_-]{1,20}$/.test(version)) throw new Error("configuration");
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key(version), iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [version, iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}
export function decrypt(value: string, context: string) {
  try {
    const parts = value.split(".");if (parts.length !== 4) throw new Error();
    const [version, iv, tag, body] = parts;
    const decipher = createDecipheriv("aes-256-gcm", key(version), Buffer.from(iv, "base64url"));
    decipher.setAAD(Buffer.from(context));decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
  } catch { throw new Error("configuration"); }
}
