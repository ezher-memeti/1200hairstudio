'use client';
import { useActionToast } from '@/components/notifications/ActionFeedback';
import AdminSelect from '@/components/admin/AdminSelect';
import { useEffect,useState,useRef,useCallback } from 'react';
import { useLocale,useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import SingleBars from '@/components/admin/finance/SingleBars';
import { amount,decimal,monthlyHistory,type TwilioExpense } from '@/lib/twilio-finance/model';
import { marginNotApplicable,type Operating } from '@/lib/twilio-finance/reporting';
import ExpenseSummary from './ExpenseSummary';
import { ChevronDown } from 'lucide-react';
type Operations={live:number;delivered:number;failed:number;pending:number;segments:number;estimatedSegments:number;unpriced:number;tests:number;simulated:number;costs:Record<string,string>;pricedSegments:Record<string,string>};
type Data={expense:TwilioExpense;balanceState:string;previous:TwilioExpense|null;change:string|null;changePercent:string|null;today:TwilioExpense|null;lastMonth:TwilioExpense|null;history:TwilioExpense|null;thisMonth:TwilioExpense|null;operating:Operating|null;operations:Operations|null;lifetime:{sms:Record<string,string>|null;total:Record<string,string>|null;freshness:string;syncedAt?:string|null}|null};
const button='min-h-11 border border-border px-3 py-2 text-xs uppercase tracking-wider text-accent focus-visible:outline focus-visible:outline-accent disabled:opacity-40';
export default function TwilioFinancePanel({view='compact',startDate,endDate,previousStartDate,previousEndDate}:{view?:'compact'|'settings'|'finance';startDate?:string;endDate?:string;previousStartDate?:string;previousEndDate?:string}){
 const t=useTranslations('twilioFinance'),locale=useLocale(),[data,setData]=useState<Data|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[months,setMonths]=useState(6),[start,setStart]=useState(startDate??new Date().toISOString().slice(0,7)+'-01'),[end,setEnd]=useState(endDate??new Date().toISOString().slice(0,10));
 const sequence=useRef(0),active=useRef(true),refreshing=useRef(false);
 useEffect(()=>{if(startDate)setStart(startDate);if(endDate)setEnd(endDate);},[startDate,endDate]);
 useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
 const load=useCallback(async(force=false)=>{if(force&&refreshing.current)return;if(force)refreshing.current=true;const id=++sequence.current;setBusy(true);setError('');try{
 const params=new URLSearchParams({view,start,end});if(previousStartDate&&previousEndDate){params.set('previousStart',previousStartDate);params.set('previousEnd',previousEndDate);}const r=await fetch(`/api/admin/twilio-finance?${params}`,force?{method:'POST',headers:{'Content-Type':'application/json','x-sms-request':'1'},body:'{}'}:{cache:'no-store'}),body=await r.json();if(!body.success)throw new Error(body.code==='rate_limited'?'rateLimited':'unavailable');if(active.current&&id===sequence.current)setData(body);
 }catch(e){if(active.current&&id===sequence.current)setError(e instanceof Error&&e.message==='rateLimited'?'rateLimited':'unavailable');}finally{if(force)refreshing.current=false;if(active.current&&id===sequence.current)setBusy(false);}},[view,start,end,previousStartDate,previousEndDate]);
 useEffect(()=>{if(start&&end&&end>=start)void load();else setError('invalidPeriod');
 },[start,end,load]);
 const money=(value:string|null|undefined,currency='CHF')=>value===null||value===undefined?t('unavailable'):new Intl.NumberFormat(locale==='de'?'de-CH':'en-CH',{style:'currency',currency,currencyDisplay:'code',minimumFractionDigits:2,maximumFractionDigits:2}).format(Number(value));
 const costs=(values:Record<string,string>|null|undefined)=>values&&Object.keys(values).length?Object.entries(values).map(([c,n])=>money(n,c)).join(' / '):t('unavailable');
 const timestamp=(value:string|null|undefined)=>value?new Intl.DateTimeFormat(locale==='de'?'de-CH':'en-CH',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/Zurich'}).format(new Date(value)):t('unavailable');
 const spending=(expense:TwilioExpense|null|undefined)=>expense&&expense.chf==='0.00'&&!Object.keys(expense.original).length?money('0.00'):costs(expense?.original);
 const expenseCost=(expense:TwilioExpense|null|undefined)=>`${spending(expense)} · ${t(expense?.freshness??'unavailable')}`;
 const units=(values:Record<string,string>)=>Object.entries(values).map(([u,n])=>`${Number(n).toLocaleString(locale)} ${u==='messages'?t('messageUnits',{count:Number(n)}):u==='segments'?t('segmentUnits',{count:Number(n)}):u==='unspecified'?t('reportedUnits',{count:Number(n)}):u}`).join(' / ')||t('noUsage');
 const counter=(expense:TwilioExpense,key:'usage'|'outbound')=>expense.optionalUnavailable?.includes(key==='usage'?'sms_quantity':'outbound_quantity')||(key==='outbound'&&expense.optionalUnavailable?.includes('outbound'))?t('unavailable'):units(expense[key]);
 const e=data?.expense,b=e?.balance.data,ops=data?.operations;
 const history=months===0?data?.expense:data?.history,historyRows=monthlyHistory(history,months);
 useActionToast(error ? t(error) : "", "error");
  return <section id="twilio-finance" className="min-w-0 space-y-4 border border-border bg-surface p-4 sm:p-5" aria-busy={busy}><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-sm uppercase tracking-wider text-accent">{t('heading')}</h2><button type="button" className={button} disabled={busy} onClick={()=>void load(true)}>{t('refresh')}</button></div>
 {view==='settings'&&<div className="grid min-w-0 gap-3 sm:grid-cols-2">{(['start','end'] as const).map(k=><label key={k} className="min-w-0 text-xs text-foreground-muted">{t(k)}<input type="date" className="mt-1 min-h-11 w-full min-w-0 border border-border bg-background px-3 text-foreground" value={k==='start'?start:end} onChange={event=>(k==='start'?setStart:setEnd)(event.target.value)}/></label>)}</div>}
 {busy&&!data&&<p role="status" className="text-sm text-foreground-muted">{t('loading')}</p>}
 {e&&<>
 <dl className="grid min-w-0 gap-5 sm:grid-cols-2 xl:grid-cols-3">{[
 [t('balance'),money(b?.amount,b?.currency)],
 ...(view==='compact'?[[t('currentMonth'),spending(e)]]:view==='finance'?[[t('selectedSms'),spending(e)]]:[[t('currentMonth'),spending(data?.thisMonth)],[t('lifetime'),costs(data?.lifetime?.sms)],[t('selectedSms'),spending(e)]]),
 [t('smsUsage'),Object.keys(e.outbound).length&&!e.optionalUnavailable?.includes('outbound_quantity')?counter(e,'outbound'):counter(e,'usage')],
 ].map(([label,value])=><div key={label} className="min-w-0"><dt className="text-xs leading-5 text-foreground-muted">{label}</dt><dd className="mt-2 break-words font-admin-display text-2xl tracking-tight text-foreground">{value}</dd></div>)}</dl>
 <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border pt-3 text-xs text-foreground-secondary"><span>{t(data?.balanceState??'unavailable')}</span><span>{t('synced')}: {timestamp(e.syncedAt)}</span>{(e.freshness==='stale'||e.balance.freshness==='stale'||data?.thisMonth?.freshness==='stale'||data?.lifetime?.freshness==='stale')&&<span className="text-accent">{t('staleShort')}</span>}{e.status==='disabled'&&<span>{t('disabled')}</span>}</div>
 {e.balance.error&&<p className="text-xs text-accent">{t(e.balance.error==='financial_permission_denied'?'balancePermission':'balanceUnavailable')}</p>}
 {data?.balanceState==='low'||data?.balanceState==='critical'?<p role="status" className="border-l border-accent pl-3 text-sm text-accent">{t(data.balanceState)} · {t('noRecharge')}</p>:null}
 {e.chf===null&&e.status!=='disabled'&&<p className="text-xs leading-5 text-foreground-secondary">{t(e.error==='financial_fx_unavailable'?'conversionPending':'financePending')}</p>}
 {view==='finance'&&<div className="grid gap-4 border-t border-border pt-4 sm:grid-cols-2 xl:grid-cols-3">{[[t('expenses'),money(data?.operating?.expensesChf)],[t('netIncome'),money(data?.operating?.netIncomeChf)],[t('margin'),marginNotApplicable(data?.operating)?t('notApplicable'):data?.operating?.margin==null?t('unavailable'):`${Number(data.operating.margin).toLocaleString(locale,{minimumFractionDigits:2,maximumFractionDigits:2})}%`]].map(([label,value])=><div key={label}><p className="text-xs leading-5 text-foreground-muted">{label}</p><p className="mt-2 text-lg text-foreground">{value}</p></div>)}</div>}
 {view==='settings'&&<div className="space-y-3 border-t border-border pt-4"><label className="flex flex-wrap items-center justify-between gap-3 text-sm text-foreground-secondary">{t('history')}<AdminSelect aria-label={t('history')} className="min-w-0 sm:w-52" value={String(months)} onChange={value=>setMonths(Number(value))} options={[{value:"6",label:t('sixMonths'),localize:false},{value:"12",label:t('twelveMonths'),localize:false},{value:"0",label:t('selectedPeriod'),localize:false}]}/></label>{historyRows?.some(row=>row.value!==0)?<SingleBars rows={historyRows}/>:<p className="text-sm text-foreground-muted">{t(historyRows?'zeroSpending':'historyUnavailable')}</p>}</div>}
 <details className="group border-t border-border pt-3"><summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 text-xs uppercase tracking-wider text-foreground-secondary focus-visible:outline focus-visible:outline-accent [&::-webkit-details-marker]:hidden">{t('advanced')}<ChevronDown aria-hidden="true" size={15} className="shrink-0 transition-transform motion-reduce:transition-none group-open:rotate-180"/></summary><p className="mt-3 text-xs leading-5 text-foreground-muted">{t('accountSmsScope')}</p>
 <div className="space-y-4 pt-4 text-xs leading-5 text-foreground-muted">
 <p>{t('sourceNote')}</p><p>{t('preciseSpend')}: {Object.entries(e.original).map(([currency,value])=>`${value} ${currency}`).join(' / ')||t('unavailable')}</p><p>{t(e.status)} · {t(e.freshness)} · {e.start} – {e.end} {t('utc')}</p><p>{t('balanceSynced')}: {timestamp(e.balance.fetchedAt)} · {t(e.balance.freshness)}</p>
 {e.optionalUnavailable?.length?<p>{t('optionalUnavailable')}</p>:null}
 {e.error&&!e.issues?.includes(e.error)?<p>{t('diagnostic')}: {e.error}</p>:null}
 {e.issues?.map(issue=><p key={issue}>{t('diagnostic')}: {issue}</p>)}
 {view==='finance'&&<><ExpenseSummary expense={e} operating={data?.operating??undefined}/><p>{t('previous')}: {costs(data?.previous?.original)} · {t('expenseChange')}: {money(data?.change)} · {t('changePercent')}: {data?.changePercent==null?t('unavailable'):`${Number(data.changePercent).toLocaleString(locale,{maximumFractionDigits:2})}%`}</p></>}
 {view==='settings'&&<><dl className="grid min-w-0 gap-4 sm:grid-cols-2 xl:grid-cols-3">{[[t('today'),expenseCost(data?.today)],[t('previousMonth'),expenseCost(data?.lastMonth)],[t('providerUsage'),counter(e,'usage')],[t('accountTotal'),costs(e.accountTotal)],[t('lifetimeAccount'),costs(data?.lifetime?.total)],[t('outbound'),counter(e,'outbound')],[t('live'),ops?.live],[t('delivered'),ops?.delivered],[t('failed'),ops?.failed],[t('billableSegments'),ops?.segments],[t('estimatedSegments'),ops?.estimatedSegments],[t('simulated'),ops?.simulated],[t('adminTests'),ops?.tests],[t('unpriced'),ops?.unpriced],[t('successRate'),ops&&ops.delivered+ops.failed>0?`${(100*ops.delivered/(ops.delivered+ops.failed)).toLocaleString(locale,{maximumFractionDigits:1})}%`:t('unavailable')],[t('recordedPrices'),costs(ops?.costs)]].map(([label,value])=><div key={String(label)} className="min-w-0"><dt>{label}</dt><dd className="mt-1 break-words text-foreground-secondary">{value??t('unavailable')}</dd></div>)}</dl>
 <p>{t('lifetime')}: {t(data?.lifetime?.freshness??'unavailable')} · {t('synced')}: {timestamp(data?.lifetime?.syncedAt)}</p><p>{t('operationalNote')}</p>{ops&&Object.entries(ops.costs).map(([c,cost])=>{const segments=ops.pricedSegments[c];return <p key={c}>{t('averageCost')}: {segments&&decimal(segments)>0n?money(amount(decimal(cost)*1000000000000n/decimal(segments)),c):t('unavailable')}</p>;})}</>}
 <p>{t('cutoff')}: {e.throughDate??e.end}</p><p>{t('fxNote')}</p></div></details>
 </>}
 <nav className="flex flex-wrap gap-x-5 gap-y-3 text-xs text-accent"><Link href="/admin/settings/sms">{t('smsSettings')}</Link><Link href="/admin/finance#twilio-finance">{t('financeLink')}</Link><a href="https://console.twilio.com/" target="_blank" rel="noopener noreferrer">{t('console')}</a></nav>
 </section>;
}
