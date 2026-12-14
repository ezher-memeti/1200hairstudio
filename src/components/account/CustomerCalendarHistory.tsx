"use client";
import { useEffect,useState } from "react";
import { useLocale,useTranslations } from "next-intl";
import { ChevronDown } from "lucide-react";
import { intlLocale } from "@/i18n/config";
import type { PageResult } from "@/lib/pagination";
import Pagination from "@/components/shared/Pagination";
import AdminSelect from "@/components/admin/AdminSelect";

type Job={id:string;operation:string;status:string;updated_at:string};
export default function CustomerCalendarHistory(){
  const [open,setOpen]=useState(false),t=useTranslations("pagination");
  return <section className="border-t border-border pt-4"><button type="button" aria-expanded={open} aria-controls="customer-calendar-history" className="flex min-h-11 w-full items-center justify-between gap-3 text-left text-xs text-foreground-secondary hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" onClick={()=>setOpen(value=>!value)}>{t("syncHistory")}<ChevronDown aria-hidden size={15} className={open?"rotate-180":""}/></button>{open?<div id="customer-calendar-history"><HistoryRows/></div>:null}</section>;
}
function HistoryRows(){
  const t=useTranslations("pagination"),locale=useLocale(),[request,setRequest]=useState({page:1,pageSize:20,status:"all"}),[result,setResult]=useState<PageResult<Job>|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState(false),[retry,setRetry]=useState(0);
  useEffect(()=>{const controller=new AbortController();setLoading(true);setError(false);void fetch(`/api/customer/integrations/calendar/history?${new URLSearchParams({page:String(request.page),pageSize:String(request.pageSize),status:request.status})}`,{signal:controller.signal,credentials:"same-origin",cache:"no-store"}).then(async response=>{const data=await response.json();if(!response.ok||!data.success)throw Error("unavailable");if(!controller.signal.aborted)setResult(data);}).catch(()=>{if(!controller.signal.aborted)setError(true);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});return()=>controller.abort();},[request,retry]);
  return <div aria-busy={loading}><div className="my-3 max-w-xs"><AdminSelect aria-label={t("status")} variant="public" value={request.status} onChange={status=>setRequest(r=>({...r,page:1,status}))} options={["all","pending","processing","completed","failed","superseded"].map(value=>({value,label:value==="all"?t("all"):t(`statuses.${value}`),localize:false}))}/></div>{loading?<p role="status" className="py-3 text-xs text-foreground-muted">{t("loading")}</p>:null}{error?<button type="button" className="min-h-11 text-error" onClick={()=>setRetry(n=>n+1)}>{t("loadError")} {t("retry")}</button>:null}<ul className="divide-y divide-border">{result?.items.map(job=><li key={job.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs"><span>{t(`operations.${job.operation==="delete"?"delete":"reconcile"}`)} · {t(`statuses.${job.status}`)}</span><time className="text-foreground-muted">{new Intl.DateTimeFormat(intlLocale(locale),{timeZone:"Europe/Zurich",dateStyle:"medium",timeStyle:"short"}).format(new Date(job.updated_at))}</time></li>)}</ul>{result?.total===0&&!loading?<p className="py-4 text-xs text-foreground-muted">{t("empty")}</p>:null}{result?<Pagination {...result} loading={loading} onChange={(page,pageSize)=>setRequest(r=>({...r,page,pageSize}))}/>:null}</div>;
}
