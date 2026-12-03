// Public business link, using the studio's existing configured identifier.
// This is ordinary browser navigation; no API, credentials or billing are used.
export const DEFAULT_GOOGLE_REVIEW_URL = "https://search.google.com/local/writereview?placeid=ChIJ68IqBQX9mkcRyFR3XC5Yq9s";
export function configuredReviewUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    if (url.hostname === "search.google.com" && url.pathname === "/local/writereview") {
      const id = url.searchParams.get("placeid");
      return id && /^[A-Za-z0-9_-]{1,255}$/.test(id) ? `https://search.google.com/local/writereview?placeid=${encodeURIComponent(id)}` : null;
    }
    if (url.hostname === "g.page" && /^\/r\/[A-Za-z0-9_-]+\/review\/?$/.test(url.pathname)) return `https://g.page${url.pathname.replace(/\/$/, "")}`;
  } catch { /* Invalid or legacy search-results links use the verified studio link. */ }
  return null;
}
export function reviewUrl(value: string) { return configuredReviewUrl(value) ?? DEFAULT_GOOGLE_REVIEW_URL; }
