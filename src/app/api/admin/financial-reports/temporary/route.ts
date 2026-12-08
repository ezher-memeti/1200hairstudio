import { readReportPreview } from "@/lib/twilio-finance/report-snapshots";
import { getTranslations } from "next-intl/server";
import { safeLogDetails } from "@/lib/logging";
import { requestLocale } from "@/i18n/http";
import { textFor } from "@/i18n/text";
import { requireAdminUser } from "@/lib/auth/customer";
import { calculateFinancialReport, generateFinancialReportCsv, generateFinancialReportPdf, reportUtcBounds, validateFinancialReportInput } from "@/lib/finance/reports";
import { getRuntimeSettings } from "@/lib/admin/runtime-settings";
import type { FinancialReportRecord } from "@/lib/finance/report-types";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const locale = requestLocale(request);
  const t = (value: string) => textFor(locale, value.split(" / ")[0]);
  try {
    const { supabase, user } = await requireAdminUser();
    const params = new URL(request.url).searchParams;
    const input = validateFinancialReportInput({
      periodType: params.get("periodType") ?? "",
      startDate: params.get("startDate") ?? "",
      endDate: params.get("endDate") ?? "",
      groupBy: params.get("groupBy") ?? "",
    });
    const settings = await getRuntimeSettings();
    const previewId=params.get("previewId");
    const snapshot = previewId?await readReportPreview(user.id,previewId,input):await calculateFinancialReport(supabase, input, settings);
    const bounds = reportUtcBounds(input.startDate, input.endDate);
    const report: FinancialReportRecord = {
      id: "temporary",
      report_number: "FINANCIAL SUMMARY · TEMPORARY / UNSAVED",
      period_type: input.periodType,
      period_start: bounds.start,
      period_end: bounds.storedEnd,
      group_by: input.groupBy,
      currency: settings.finance.currency,
      snapshot,
      generated_by: user.id,
      generated_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
    };
    const format = params.get("format");
    const filename = `1200-financial-summary-${input.startDate}-to-${input.endDate}`;
    if (format === "pdf") return new Response(Buffer.from(await generateFinancialReportPdf(report, locale)), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${filename}.pdf"`, "Cache-Control": "private, no-store" } });
    if (format === "csv") return new Response(generateFinancialReportCsv(report, locale), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}.csv"`, "Cache-Control": "private, no-store" } });
    return new Response("Choose PDF or CSV format.", { status: 400 });
  } catch (error) {
    console.error("TEMPORARY FINANCIAL REPORT EXPORT ERROR", safeLogDetails(error));
    if(error instanceof Error&&error.message==="financial_preview_expired")return new Response((await getTranslations({locale,namespace:"twilioFinance"}))("previewExpired"),{status:409});
    return new Response("The temporary report could not be generated.", { status: 400 });
  }
}
