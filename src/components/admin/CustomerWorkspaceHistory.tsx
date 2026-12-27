"use client";
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ChevronRight } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { useUiText } from "@/i18n/use-ui-text";
import { formatDateForLocale, intlLocale } from "@/i18n/config";
import { getZurichDateKeyFromIso } from "@/lib/appointments/date-utils";
import { loadCustomerWorkspace, loadCustomerRecurring } from "@/app/actions/customer-workspace";
import type { AdminCustomerAppointment } from "@/lib/customers/types";
import type { WorkspaceActivity } from "@/lib/customers/pagination";
import type { PageResult } from "@/lib/pagination";
import type { RecurringBookingRecord } from "@/lib/recurring-bookings/types";
import Pagination from "@/components/shared/Pagination";
import RecurringBookingManager from "@/components/recurring-bookings/RecurringBookingManager";

// Reuse in-flight reads during Strict Mode effect replays; never cache settled history.
const inFlight = new Map<string, Promise<unknown>>();
function once<T>(key: string, load: () => Promise<T>): Promise<T> {
  if (inFlight.has(key)) return inFlight.get(key) as Promise<T>;
  const promise = load().finally(() => inFlight.delete(key)); inFlight.set(key,promise); return promise;
}
export default function CustomerWorkspaceHistory({ customerId, kind, title }: { customerId: string; kind: "history" | "upcoming" | "activity"; title: string }) {
  const locale = useLocale(), text = useUiText(), t = useTranslations("pagination");
  const [request,setRequest] = useState({page:1,pageSize:20}),[result,setResult] = useState<PageResult<AdminCustomerAppointment | WorkspaceActivity> | null>(null),[loading,setLoading] = useState(true),[error,setError] = useState(false),[revision,setRevision] = useState(0);
  useEffect(() => { let active=true;setLoading(true);setError(false);
    void once(`${customerId}:${kind}:${request.page}:${request.pageSize}`,()=>loadCustomerWorkspace(customerId,kind,request.page,request.pageSize)).then(value=>{if(active)setResult(value);}).catch(()=>{if(active)setError(true);}).finally(()=>{if(active)setLoading(false);});return()=>{active=false;};
  },[customerId,kind,request,revision]);
  return <section aria-busy={loading}><div className="flex items-center justify-between border-b border-border pb-3"><h3 className="text-[10px] uppercase tracking-[.2em] text-foreground-muted">{text(title)}</h3><span className="text-xs text-accent">{result?.total ?? "—"}</span></div>
    {error ? <button type="button" onClick={()=>setRevision(value=>value+1)} className="min-h-11 text-sm text-error">{t("loadError")} {t("retry")}</button> : loading ? <p role="status" className="py-5 text-sm text-foreground-muted">{t("loading")}</p> : <div className="divide-y divide-border">{result?.items.map(item=>kind==="activity" ? <div key={item.id} className="py-4"><p className="text-[10px] text-foreground-muted">{new Intl.DateTimeFormat(intlLocale(locale),{dateStyle:"medium",timeStyle:"short",timeZone:"Europe/Zurich"}).format(new Date((item as WorkspaceActivity).timestamp))}</p><p className="mt-1 text-sm">{text((item as WorkspaceActivity).title)}</p><p className="mt-1 text-xs text-foreground-secondary">{item.id.startsWith("customer-") ? text((item as WorkspaceActivity).detail) : (item as WorkspaceActivity).detail}</p></div> : <AppointmentRow key={item.id} appointment={item as AdminCustomerAppointment}/>)}</div>}
    {!loading&&!error&&result?.total===0 ? <p className="py-6 text-sm text-foreground-muted">{t("empty")}</p> : null}
    {result ? <Pagination {...result} loading={loading} onChange={(page,pageSize)=>setRequest({page,pageSize})}/> : null}
  </section>;
}
function AppointmentRow({appointment:a}:{appointment:AdminCustomerAppointment}) {
  const locale=useLocale(),text=useUiText(),audit=useTranslations("audit");
  return <Link href={`/admin/appointments?view=day&date=${getZurichDateKeyFromIso(a.start_at)}&appointmentId=${encodeURIComponent(a.id)}`} className="group grid min-h-16 gap-2 py-4 sm:grid-cols-[1fr_1fr_auto_auto] sm:items-center"><p className="text-sm">{formatDateForLocale(a.start_at,locale)} · {a.time_label}</p><p className="text-sm text-foreground-secondary">{a.service_name}{Boolean(a.outstanding) && <span className="block text-xs text-accent">{audit("outstandingAmount",{amount:new Intl.NumberFormat(intlLocale(locale),{style:"currency",currency:"CHF"}).format(a.outstanding!)})}</span>}</p><span className={`w-fit border px-2 py-1 text-[9px] uppercase ${a.status==="completed"?"border-sky-500/30 text-sky-200":a.status==="cancelled"?"border-rose-500/30 text-rose-200":a.status==="no_show"?"border-amber-500/30 text-amber-200":"border-emerald-500/30 text-emerald-200"}`}>{text(a.status.replaceAll("_"," "))}</span><ChevronRight size={15} className="hidden text-foreground-muted sm:block"/></Link>;
}
export function CustomerWorkspaceRecurring({customerId,customer,services}:{customerId:string;customer:{id:string;full_name:string;email:string};services:{id:string;name:string}[]}) {
  const t=useTranslations("pagination");
  const [requests,setRequests]=useState({current:{page:1,pageSize:20},history:{page:1,pageSize:20}}),[pages,setPages]=useState<{current:PageResult<RecurringBookingRecord>;history:PageResult<RecurringBookingRecord>}|null>(null),[error,setError]=useState(false),[loading,setLoading]=useState(true),[revision,setRevision]=useState(0);
  useEffect(()=>{let active=true;setLoading(true);setError(false);void Promise.all(([false,true] as const).map(history=>{const r=history?requests.history:requests.current;return once(`${customerId}:regular:${history}:${r.page}:${r.pageSize}`,()=>loadCustomerRecurring(customerId,r.page,r.pageSize,history));})).then(([current,history])=>{if(active)setPages({current,history});}).catch(()=>{if(active)setError(true);}).finally(()=>{if(active)setLoading(false);});return()=>{active=false;};},[customerId,requests,revision]);
  if(error)return <button type="button" onClick={()=>setRevision(n=>n+1)} className="min-h-11 text-error">{t("loadError")} {t("retry")}</button>;
  if(!pages)return <p role="status">{t("loading")}</p>;
  return <div aria-busy={loading}><RecurringBookingManager mode="admin" customers={[customer]} services={services} series={[...pages.current.items,...pages.history.items]} pages={pages} onRefresh={()=>setRevision(n=>n+1)} onPageChange={(history,page,pageSize)=>setRequests(r=>({...r,[history?"history":"current"]:{page,pageSize}}))}/></div>;
}
