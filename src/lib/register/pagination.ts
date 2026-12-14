import "server-only";
import { requireAdminUser } from "@/lib/auth/customer";
import { createAdminClient } from "@/lib/supabase/admin";
import { getFinanceSettings } from "@/lib/admin/runtime-settings";
import { parsePage, type PageResult, type PageSearchParams } from "@/lib/pagination";
import type { RegisterActivityItem, RegisterPageData, RegisterSessionDetail } from "./types";

export function registerFilters(params: PageSearchParams) {
  const text=(key:string)=>typeof params[key]==="string"?(params[key] as string).slice(0,100):"";
  const date=(key:string)=>/^\d{4}-\d{2}-\d{2}$/.test(text(key))&&Number.isFinite(Date.parse(text(key)))&&new Date(text(key)).toISOString().slice(0,10)===text(key)?text(key):"";
  return {from:date("from"),to:date("to"),admin:text("admin"),status:["balanced","discrepancy"].includes(text("status"))?text("status"):"all"};
}
export async function getRegisterPagedData(params: PageSearchParams): Promise<RegisterPageData & {historyPage:PageResult<RegisterSessionDetail>;filters:ReturnType<typeof registerFilters>;previousClosed:RegisterSessionDetail|null}> {
  await requireAdminUser();const db=createAdminClient(),settings=await getFinanceSettings(),request=parsePage(params),filters=registerFilters(params);
  const [open,previous,history]=await Promise.all([
    db.from("register_sessions").select("id").eq("status","open").order("opened_at",{ascending:false}).order("id",{ascending:false}).limit(1).maybeSingle(),
    db.from("register_sessions").select("id").eq("status","closed").order("opened_at",{ascending:false}).order("id",{ascending:false}).limit(1).maybeSingle(),
    db.rpc("dashboard_register_sessions",{p_filters:filters,p_page:request.page,p_size:request.pageSize,p_methods:settings.enabledPaymentMethods}),
  ]);
  if(open.error||previous.error||history.error)throw new Error("Unable to load register sessions.");
  const summary=async(id:string)=>{const {data,error}=await db.rpc("dashboard_register_summary",{p_session:id,p_methods:settings.enabledPaymentMethods});if(error||!data)throw new Error("Unable to load register summary.");return data as RegisterSessionDetail;};
  const page=history.data as PageResult<RegisterSessionDetail>;
  const previousId=previous.data?.id;
  const [current,previousClosed]=await Promise.all([open.data?summary(open.data.id):null,previousId?(page.items.find(row=>row.session.id===previousId)??summary(previousId)):null]);
  return {current,previousClosed,history:page.items,historyPage:page,filters,enabledPaymentMethods:settings.enabledPaymentMethods};
}
export async function getRegisterActivityPage(sessionId:string,page=1,pageSize=20) {
  await requireAdminUser();if(!/^[a-f0-9-]{36}$/i.test(sessionId))throw new Error("Invalid session.");
  const request=parsePage({page:String(page),pageSize:String(pageSize)});
  const {data,error}=await createAdminClient().rpc("dashboard_register_activity",{p_session:sessionId,p_page:request.page,p_size:request.pageSize});
  if(error||!data)throw new Error("Unable to load register activity.");return data as PageResult<RegisterActivityItem>;
}
