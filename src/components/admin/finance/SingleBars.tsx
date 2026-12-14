"use client";
import { useFinanceFormatters } from "./use-finance-formatters";
import { useTranslations } from "next-intl";
export default function SingleBars({rows,integer=false}:{rows:Array<{label:string;value:number}>;integer?:boolean}) {
  const { formatMoney } = useFinanceFormatters();
const max=Math.max(...rows.map((item)=>Math.abs(item.value)),1);if(!rows.some((item)=>item.value))return <EmptyState/>;return <div className="mt-5 space-y-3">{rows.map((item)=><div key={item.label} className="grid grid-cols-[90px_1fr_auto] items-center gap-3 text-xs"><span className="truncate text-foreground-secondary">{item.label}</span><div className="h-2 bg-background-secondary"><div className="h-full bg-accent/75" style={{width:`${Math.abs(item.value)/max*100}%`}}/></div><span className="text-foreground">{integer?Math.round(item.value):formatMoney(item.value)}</span></div>)}</div>}

function EmptyState(){const t=useTranslations("ui");return <div className="flex min-h-24 items-center justify-center py-5 text-sm text-foreground-muted sm:min-h-32">{t("m65860a3fe1fd")}</div>;}
