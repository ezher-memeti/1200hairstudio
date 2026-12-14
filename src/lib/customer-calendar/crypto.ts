import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { hash } from "./config";
function key(version: string) {
  const active = process.env.CUSTOMER_CALENDAR_KEY_VERSION?.trim() || "v1";
  const value =
    version === active
      ? process.env.CUSTOMER_CALENDAR_TOKEN_ENCRYPTION_KEY
      : JSON.parse(
          process.env.CUSTOMER_CALENDAR_PREVIOUS_ENCRYPTION_KEYS || "{}",
        )[version];
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9+/]{43}=$/.test(value.trim()) ||
    Buffer.from(value, "base64").length !== 32
  )
    throw new Error("configuration");
  return Buffer.from(value, "base64");
}
export function encryptCustomerSecret(value: string, aad: string) {
  const version = process.env.CUSTOMER_CALENDAR_KEY_VERSION?.trim() || "v1";
  if (!/^[A-Za-z0-9_-]{1,20}$/.test(version)) throw new Error("configuration");
  const iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key(version), iv);
  cipher.setAAD(Buffer.from(aad));
  const ciphertext = Buffer.concat([
    cipher.update(value, "utf8"),
    cipher.final(),
  ]);
  return [
    version,
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}
export function decryptCustomerSecret(value: string, aad: string) {
  try {
    const parts = value.split(".");
    if (parts.length !== 4) throw new Error();
    const [version, iv, tag, ciphertext] = parts,
      nonce = Buffer.from(iv, "base64url"),
      authTag = Buffer.from(tag, "base64url");
    if (nonce.length !== 12 || authTag.length !== 16) throw new Error();
    const cipher = createDecipheriv("aes-256-gcm", key(version), nonce);
    cipher.setAAD(Buffer.from(aad));
    cipher.setAuthTag(authTag);
    return Buffer.concat([
      cipher.update(Buffer.from(ciphertext, "base64url")),
      cipher.final(),
    ]).toString("utf8");
  } catch {
    throw new Error("configuration");
  }
}
export function subscriptionToken() {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hash(token) };
}
export const validSubscriptionToken = (value: string) =>
  /^[A-Za-z0-9_-]{43}$/.test(value);
export const secretContext = (
  kind: "google" | "state" | "subscription",
  environment: string,
  customer: string,
  reference: string,
) =>
  `1200-customer-calendar-v1:${kind}:${environment}:${customer}:${reference}`;
