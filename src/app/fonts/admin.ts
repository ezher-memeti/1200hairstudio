import localFont from "next/font/local";

export const adminDisplayFont = localFont({
  src: [
    { path: "./dmsans-13971731025ec697-s.p.woff2", weight: "500", style: "normal" },
    { path: "./dmsans-13971731025ec697-s.p.woff2", weight: "600", style: "normal" },
    { path: "./dmsans-13971731025ec697-s.p.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-admin-display",
  display: "swap",
  adjustFontFallback: false,
  fallback: ["DM Sans Subsets", "DM Sans Fallback"],
});

export const adminPrimaryFont = localFont({
  src: [
    { path: "./manrope-8760c4774489e4ba-s.p.woff2", weight: "400", style: "normal" },
    { path: "./manrope-8760c4774489e4ba-s.p.woff2", weight: "500", style: "normal" },
    { path: "./manrope-8760c4774489e4ba-s.p.woff2", weight: "600", style: "normal" },
    { path: "./manrope-8760c4774489e4ba-s.p.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-admin-primary",
  display: "swap",
  adjustFontFallback: false,
  fallback: ["Manrope Subsets", "Manrope Fallback"],
});
