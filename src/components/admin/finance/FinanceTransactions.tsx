"use client";
import { useFinanceFormatters } from "./use-finance-formatters";
import { useUiText } from "@/i18n/use-ui-text";

import { useTranslations } from "next-intl";


import { Download } from "lucide-react";
import { useEffect, useRef, useTransition } from "react";
import { useSearchParams } from "next/navigation";
import { useRouter, usePathname } from "@/i18n/navigation";
import { exportTransactions } from "@/app/actions/transaction-export";
import { toast } from "@/lib/notifications/toast";
import AdminSelect from "@/components/admin/AdminSelect";
import DateTimePicker from "@/components/admin/ui/DateTimePicker";
import type { FinanceTransaction } from "@/lib/finance/types";
import type { ServiceRecord } from "@/lib/services/types";
import { dateKey, displayDate, downloadTransactionsCsv, formatMoney } from "./shared";

const METHODS = [{ value: "all", label: "All Methods" }, { value: "cash", label: "Cash" }, { value: "twint", label: "TWINT" }, { value: "card", label: "Card" }, { value: "bank_transfer", label: "Bank Transfer" }, { value: "other", label: "Other" }];

export default function FinanceTransactions({ transactions, services, filters, total }: { transactions: FinanceTransaction[]; services: ServiceRecord[]; filters: { from: string; to: string; method: string; status: string; service: string; type: string }; total: number }) {
  const { formatMoney, displayDate, locale } = useFinanceFormatters();

  const uiText = useUiText();

  const ui = useTranslations("ui");
  const pagination = useTranslations("pagination");

  const { from, to, method, status, service, type } = filters;
  const router = useRouter(); const pathname = usePathname(); const params = useSearchParams();
  const queryString = params.toString();
  const latestQuery = useRef(queryString);
  useEffect(() => { latestQuery.current = queryString; }, [queryString]);
  const [exporting, startExport] = useTransition();
  function update(key: string, value: string) { const next = new URLSearchParams(latestQuery.current); next.set(key, value); next.delete("page"); latestQuery.current = next.toString(); router.push(`${pathname}?${next}`, { scroll: false }); }
  const setFrom = (value: string) => update("from", value), setTo = (value: string) => update("to", value), setMethod = (value: string) => update("method", value), setStatus = (value: string) => update("status", value), setService = (value: string) => update("service", value), setType = (value: string) => update("type", value);
  const filtered = transactions;
  function download() { startExport(async () => { try { downloadTransactionsCsv(await exportTransactions(Object.fromEntries(params)), locale); } catch { toast.error(pagination("exportError")); } }); }
  return <div className="space-y-6">
    <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between"><div><h2 className="font-admin-display text-3xl uppercase text-foreground">{ui("m1e3281a962e6")}</h2><p className="mt-2 text-sm text-foreground-muted">{ui("m303b0f174c87")}</p></div><button type="button" disabled={exporting} onClick={download} className="inline-flex min-h-11 items-center justify-center gap-2 border border-border px-5 text-xs uppercase tracking-[0.17em] text-foreground-secondary hover:text-accent"><Download size={15}/>{ui("m5755f9ac0aa1")}</button></div>
    <div className="grid gap-4 border border-border bg-surface p-4 sm:grid-cols-2 xl:grid-cols-6"><DateTimePicker mode="date" label={ui("m3f66052a107e")} value={from} onChange={setFrom} placeholder={ui("m1d6db9d23a9c")}/><DateTimePicker mode="date" label={ui("mae79ea1e9c63")} value={to} onChange={setTo} placeholder={ui("m1d6db9d23a9c")}/><AdminSelect label={ui("m88306943fea7")} value={method} onChange={setMethod} options={METHODS}/><AdminSelect label={ui("mbae7d5be7082")} value={status} onChange={setStatus} options={[{value:"all",label:"All Statuses"},{value:"completed",label:"Completed"},{value:"pending",label:"Pending"},{value:"failed",label:"Failed"},{value:"voided",label:"Voided"}]}/><AdminSelect label={ui("m329cb8b6ba8c")} value={service} onChange={setService} searchable options={[{value:"all",label:"All Services"},...services.map((item)=>({value:item.id,label:item.name}))]}/><AdminSelect label={ui("m3deb74565196")} value={type} onChange={setType} options={[{value:"all",label:"All Types"},{value:"payment",label:"Payments"},{value:"refund",label:"Refunds"}]}/></div>
    <article className="overflow-hidden border border-border bg-surface"><div className="border-b border-border p-4 sm:p-5"><p className="text-sm text-foreground-muted">{uiText(total)} {" "}{ui("mc68cab551524")}</p></div><div className="grid gap-3 p-3 md:hidden">{filtered.map((item)=><article key={item.id} className="min-w-0 border border-border bg-background/30 p-4"><div className="flex min-w-0 items-start justify-between gap-3"><div className="min-w-0"><p className="truncate text-xs uppercase tracking-[.14em] text-accent">{item.booking_reference}</p><p className="mt-2 break-words text-sm text-foreground">{item.customer_name}</p><p className="mt-1 break-words text-xs text-foreground-muted">{item.service_name} · {displayDate(item.paid_at)}</p></div><strong className={`shrink-0 text-sm ${item.transaction_type === "refund" ? "text-rose-300" : "text-emerald-300"}`}>{uiText(item.transaction_type === "refund" ? "−" : "+")}{formatMoney(item.amount)}</strong></div><div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 border-t border-border pt-3 text-[10px] uppercase tracking-[.12em] text-foreground-muted"><span>{uiText(item.payment_method.replaceAll("_", " "))}</span><span>{uiText(item.transaction_type)}</span><span>{uiText(item.status)}</span><span>{uiText(item.appointment_status)}</span></div></article>)}{!filtered.length?<p className="p-6 text-center text-sm text-foreground-muted">{ui("m4913c63877be")}</p>:null}</div><div className="hidden overflow-x-auto md:block"><table className="w-full min-w-[980px] text-left"><thead className="text-[10px] uppercase tracking-[0.16em] text-foreground-muted"><tr>{["Date","Reference","Customer","Service","Type","Amount","Method","Status","Appointment"].map((head)=><th key={head} className="px-4 py-3 font-normal">{uiText(head)}</th>)}</tr></thead><tbody>{filtered.map((item)=><tr key={item.id} className="border-t border-border/70 text-sm text-foreground-secondary"><td className="px-4 py-4">{displayDate(item.paid_at)}</td><td className="px-4 py-4 text-foreground">{item.booking_reference}</td><td className="px-4 py-4">{item.customer_name}</td><td className="px-4 py-4">{item.service_name}</td><td className="px-4 py-4 uppercase">{uiText(item.transaction_type)}</td><td className={item.transaction_type === "refund" ? "px-4 py-4 text-rose-300" : "px-4 py-4 text-emerald-300"}>{uiText(item.transaction_type === "refund" ? "−" : "+")}{formatMoney(item.amount)}</td><td className="px-4 py-4 uppercase">{uiText(item.payment_method.replaceAll("_", " "))}</td><td className="px-4 py-4 uppercase">{uiText(item.status)}</td><td className="px-4 py-4 uppercase">{uiText(item.appointment_status)}</td></tr>)}</tbody></table>{!filtered.length?<p className="p-10 text-center text-sm text-foreground-muted">{ui("m4913c63877be")}</p>:null}</div></article>
  </div>;
}
