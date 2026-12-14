'use client';
import { useTranslations,useLocale } from 'next-intl';
import { expenseSummary,marginNotApplicable,reportingCutoff,type Operating } from '@/lib/twilio-finance/reporting';
import type { TwilioExpense } from '@/lib/twilio-finance/model';
export default function ExpenseSummary({expense,operating}:{expense:TwilioExpense;operating?:Operating}){
 const t=useTranslations('twilioFinance'),locale=useLocale(),language=locale==='de'?'de-CH':'en-CH';
 const timestamp=(value:string)=>new Intl.DateTimeFormat(language,{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/Zurich'}).format(new Date(value));
 const money=(value:string|null|undefined,currency='CHF')=>value==null?t('unavailable'):new Intl.NumberFormat(language,{style:'currency',currency,currencyDisplay:'code',minimumFractionDigits:2,maximumFractionDigits:2}).format(Number(value));
 const rows=[
 [t('original'),Object.entries(expense.original).map(([c,n])=>money(n,c)).join(' / ')||(expense.chf==='0.00'?money('0'):t('unavailable'))],
 [t('smsExpenseChf'),money(expense.chf)],[t('netSales'),money(operating?.netSalesChf)],[t('netIncome'),money(operating?.netIncomeChf)],
 [t('margin'),marginNotApplicable(operating)?t('notApplicable'):operating?.margin==null?t('unavailable'):`${Number(operating.margin).toLocaleString(language,{minimumFractionDigits:2,maximumFractionDigits:2})}%`],
 [t('cutoff'),reportingCutoff(expense)??t('unavailable')],[t('synced'),expense.syncedAt?timestamp(expense.syncedAt):t('unavailable')],
 ];
 return <section className="min-w-0 space-y-4 border-t border-border pt-5"><h3 className="text-sm uppercase tracking-wider text-accent">{t('operatingSection')}</h3><dl className="grid min-w-0 gap-4 sm:grid-cols-2">{rows.map(([label,value])=><div key={label} className="min-w-0"><dt className="text-xs text-foreground-muted">{label}</dt><dd className="mt-1 break-words text-sm text-foreground-secondary">{value}</dd></div>)}</dl><details><summary className="min-h-11 cursor-pointer py-3 text-xs text-accent focus-visible:outline focus-visible:outline-accent">{t('audit')}</summary><dl className="grid min-w-0 gap-4 pt-3 sm:grid-cols-2">{expenseSummary(expense,operating,t,timestamp).map(([label,value])=><div key={label} className="min-w-0"><dt className="text-xs text-foreground-muted">{label}</dt><dd className="mt-1 break-words text-xs text-foreground-secondary">{value}</dd></div>)}</dl></details></section>;
}
