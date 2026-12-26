import localFont from "next/font/local";

export const displayFont = localFont({
  src: [
    { path: "./cormorantgaramond-f2b90c6913848529.p.woff2", weight: "500", style: "normal" },
  ],
  variable: "--font-display",
  display: "swap",
  adjustFontFallback: false,
  fallback: ["Cormorant Garamond Subsets"],
});

export const primaryFont = localFont({
  src: [
    { path: "./inter-56da557e531d1081-s.p.woff2", weight: "400", style: "normal" },
  ],
  variable: "--font-primary",
  display: "swap",
  adjustFontFallback: false,
  fallback: ["Inter Subsets", "Inter Fallback"],
});
