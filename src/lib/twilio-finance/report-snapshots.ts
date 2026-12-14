import 'server-only';
import { createHash,randomUUID } from 'node:crypto';
import { createAdminClient } from '@/lib/supabase/admin';
import { financialConfiguration } from './provider';
import type { FinancialReportSnapshot } from '@/lib/finance/report-types';
const scope=(user:string)=>{const c=financialConfiguration();return createHash('sha256').update(`report:${c.environment}:${c.account??'unconfigured'}:${user}`).digest('hex');};
export async function storeReportPreview(user:string,snapshot:FinancialReportSnapshot){
 if(!financialConfiguration().enabled)return null;
 const id=randomUUID(),now=new Date(),{error}=await createAdminClient().from('twilio_financial_cache').insert({scope:scope(user),cache_key:'report:'+id,payload:snapshot,fetched_at:now.toISOString(),expires_at:new Date(now.getTime()+15*60000).toISOString()});if(error)throw new Error('financial_preview_unavailable');return id;
}
export async function readReportPreview(user:string,id:string,input:{startDate:string;endDate:string;groupBy:string;periodType:string}):Promise<FinancialReportSnapshot>{
 if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id))throw new Error('financial_preview_expired');
 const {data,error}=await createAdminClient().from('twilio_financial_cache').select('payload').eq('scope',scope(user)).eq('cache_key','report:'+id).gt('expires_at',new Date().toISOString()).maybeSingle();const s=data?.payload as FinancialReportSnapshot|undefined;
 if(error||!s||s.periodStartDate!==input.startDate||s.periodEndDate!==input.endDate||s.groupBy!==input.groupBy||s.periodType!==input.periodType)throw new Error('financial_preview_expired');return s;
}
