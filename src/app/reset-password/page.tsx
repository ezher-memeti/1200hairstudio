import { getLocale } from "next-intl/server";
import { redirect } from "next/navigation";
import { localizedPath, resolveLocale } from "@/i18n/config";

// Discontinue old email links without reading/exchanging any credential. The
// fixed localized destination drops all legacy query parameters and fragments.
export default async function ResetPasswordPage() {
  redirect(localizedPath("/forgot-password", resolveLocale(await getLocale())) + "#");
}
