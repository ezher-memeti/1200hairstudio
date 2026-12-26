export const feedHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'",
  "X-Content-Type-Options": "nosniff",
};

export function subscriptionUrls(
  origin: string,
  scope: "customer" | "admin",
  token: string,
) {
  const https = `${origin}/api/calendar/${scope}-feed/${token}`;
  return { https, webcal: https.replace(/^https?:/, "webcal:") };
}
