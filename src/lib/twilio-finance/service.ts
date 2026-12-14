import 'server-only';
import { createHash } from 'node:crypto';
import { createAdminClient } from '@/lib/supabase/admin';
import { safeLogDetails } from '@/lib/logging';
import { financialConfiguration,readBalance,readUsage,readHistoricalRates,FinanceProviderError } from './provider';
import { amount,decimal,multiply,totals,units,validatePeriod,balanceState,type Resource,type Usage,type Balance,type TwilioExpense,type ExpenseLine } from './model';
const inflight=new Map<string,Promise<Resource<unknown>>>();
async function cached<T>(key:string,load:()=>Promise<T>,force=false,ttl=300):Promise<Resource<T>>{
 const c=financialConfiguration();if(!c.enabled)return{data:null,fetchedAt:null,freshness:'disabled'};if(!c.configured)return{data:null,fetchedAt:null,freshness:'unavailable',error:'financial_credentials_missing'};
 const scope=createHash('sha256').update(`${c.environment}:${c.account}`).digest('hex'),flight=scope+key;
 if(inflight.has(flight))return inflight.get(flight)! as Promise<Resource<T>>;
 const work=(async():Promise<Resource<T>>=>{
  let old:{payload:T|null;fetched_at:string|null;expires_at:string|null;last_error:string|null}|null=null;
  try{
   const db=createAdminClient(),{data,error}=await db.from('twilio_financial_cache').select('payload,fetched_at,expires_at,last_error').eq('scope',scope).eq('cache_key',key).maybeSingle();if(error)throw error;old=data;
   const dto=(error?:string):Resource<T>=>({data:old?.payload??null,fetchedAt:old?.fetched_at??null,freshness:old?.payload?(error||old.last_error||Date.parse(old.expires_at??'')<Date.now()?'stale':'fresh'):'unavailable',...error||old?.last_error?{error:error??old?.last_error??undefined}:{}});
   if(!force&&old?.expires_at&&Date.parse(old.expires_at)>Date.now())return dto();
   const {data:token,error:claimError}=await db.rpc('twilio_finance_claim',{p_scope:scope,p_key:key,p_force:force});if(claimError){console.warn('TWILIO FINANCIAL CACHE CLAIM RPC FAILED',safeLogDetails(claimError));throw claimError;}if(!token)return dto();
   try{
    const payload=await load(),{error:saveError}=await db.rpc('twilio_finance_finish',{p_scope:scope,p_key:key,p_token:token,p_payload:payload,p_ttl:ttl,p_error:null});if(saveError){console.warn('TWILIO FINANCIAL CACHE SAVE RPC FAILED',safeLogDetails(saveError));throw saveError;}
    return{data:payload,fetchedAt:new Date().toISOString(),freshness:'fresh'};
   }catch(error){const code=error instanceof FinanceProviderError?error.code:'financial_cache_unavailable';await db.rpc('twilio_finance_finish',{p_scope:scope,p_key:key,p_token:token,p_payload:null,p_ttl:30,p_error:code});return dto(code);}
  }catch(error){console.warn('TWILIO FINANCIAL CACHE UNAVAILABLE',safeLogDetails(error));return{data:old?.payload??null,fetchedAt:old?.fetched_at??null,freshness:old?.payload?'stale':'unavailable',error:'financial_cache_unavailable'};}
 })();inflight.set(flight,work as Promise<Resource<unknown>>);try{return await work;}finally{inflight.delete(flight);}
}
export function utcToday(){return new Date().toISOString().slice(0,10);}
export function monthStart(offset=0){const d=new Date();return new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+offset,1)).toISOString().slice(0,10);}
export async function financialUsage(start:string,end:string,force=false){
 validatePeriod(start,end);const today=utcToday();if(end>today)end=today;if(end<start)return{data:null,fetchedAt:null,freshness:'unavailable',error:'financial_future_period'} as Resource<Usage>;
 // All current dashboard/settings/finance ranges reuse one rolling provider resource.
 const recent=monthStart(-11),from=start>=recent?recent:start,to=start>=recent?today:end;
 return cached(`usage:${from}:${to}`,()=>readUsage(from,to),force,end<new Date(Date.now()-7*86400000).toISOString().slice(0,10)?86400:300);
}
async function loadTwilioExpense(start:string,end:string,force=false):Promise<TwilioExpense>{
 validatePeriod(start,end);const [usage,balance]=await Promise.all([financialUsage(start,end,force),cached<Balance>('balance',readBalance,force)]);
 const base={version:1 as const,start,end,basis:'Twilio SMS usage / UTC' as const,throughDate:usage.data?[end,usage.data.end??utcToday(),utcToday()].sort()[0]:undefined,balance,syncedAt:usage.fetchedAt,freshness:usage.freshness,original:{},accountTotal:{},usage:{},outbound:{},lines:[] as ExpenseLine[],chf:null};
 if(!usage.data)return{...base,status:usage.freshness==='disabled'?'disabled':'incomplete',error:usage.error};
 const filter=(rows:Usage['sms'])=>rows.filter(r=>r.date>=start&&r.date<=end),sms=filter(usage.data.sms),outbound=filter(usage.data.outbound),total=filter(usage.data.total);
 const knownCurrency=balance.data?.currency??[...usage.data.sms,...usage.data.total].find(r=>r.currency)?.currency??undefined;
 const original=totals(sms,knownCurrency),issues:string[]=[];
 if(!original.complete)issues.push('financial_missing_price_or_currency');
 if(usage.freshness!=='fresh')issues.push('financial_stale_usage');
 // A current period ending in the future is provisional-to-date, not missing history.
 const currencies=[...new Set(sms.filter(r=>r.price!==null&&decimal(r.price)!==0n).map(r=>r.currency).filter((x):x is string=>!!x&&x!=='CHF'))];
 const fxStart=start>=monthStart(-11)?monthStart(-11):start,fxEnd=start>=monthStart(-11)?utcToday():end;
 // Versioned parser cache: do not reuse failures from the rejected carry-in response.
 const rates=await Promise.all(currencies.map(async c=>[c,await cached(`fx:v2:${c}:${fxStart}:${fxEnd}`,()=>readHistoricalRates(c,fxStart,fxEnd),force,86400)] as const));
 let converted=0n;const lines:ExpenseLine[]=[];
 for(const row of sms){
  if(row.price===null)continue;
  const zero=decimal(row.price)===0n,currency=row.currency??(zero?knownCurrency:undefined);
  if(!currency)continue;
  if(zero){lines.push({date:row.date,original:row.price,currency,chf:amount(0n),rate:currency==='CHF'?'1':null,rateDate:currency==='CHF'?row.date:null,rateSource:currency==='CHF'?'CHF':null});continue;}
  const rate=currency==='CHF'?{rate:'1',date:row.date,source:'CHF'}:rates.find(([c])=>c===currency)?.[1].data?.filter(r=>r.date<=row.date&&Date.parse(row.date)-Date.parse(r.date)<=7*86400000).at(-1);
  const value=rate?multiply(decimal(row.price),decimal(rate.rate)):null;if(value===null&&!issues.includes('financial_fx_unavailable')){issues.push('financial_fx_unavailable');console.warn('TWILIO FINANCIAL HISTORICAL RATE MISSING',safeLogDetails({}));}else if(value!==null)converted+=value;
  lines.push({date:row.date,original:row.price,currency,chf:value===null?null:amount(value),rate:rate?.rate??null,rateDate:rate?.date??null,rateSource:rate?.source??null});
 }
 const complete=issues.length===0,accountTotals=totals(total,knownCurrency),optionalUnavailable=[...new Set([...(usage.data.unavailable??[]),...(!accountTotals.complete?['total']:[]),...(sms.some(r=>r.usage===null)?['sms_quantity']:[]),...(outbound.some(r=>r.usage===null)?['outbound_quantity']:[])])];
 return{...base,providerAsOf:sms.map(r=>r.updatedAt).filter((v):v is string=>!!v).sort()[0]??null,original:original.values,accountTotal:optionalUnavailable.includes('total')?{}:accountTotals.values,optionalUnavailable,usage:units(sms),outbound:units(outbound),lines,chf:complete?amount(converted,2):null,status:!complete?'incomplete':end>=new Date(Date.now()-7*86400000).toISOString().slice(0,10)?'provisional':'reconciled',...!complete?{error:issues[0],issues}:{}};
}
export async function getTwilioOverview(start:string,end:string,detail=false,force=false){
 const expense=await getTwilioExpense(start,end,force),low=process.env.TWILIO_LOW_BALANCE_USD??'10',critical=process.env.TWILIO_CRITICAL_BALANCE_USD??'5';
 let lifetime:Resource<Usage>|null=null;if(detail)lifetime=await cached('usage:alltime',()=>readUsage(),force);
 return{expense,balanceState:balanceState(expense.balance.data,low,critical),lifetime:lifetime?{freshness:lifetime.freshness,syncedAt:lifetime.fetchedAt,sms:lifetime.data?totals(lifetime.data.sms,expense.balance.data?.currency).values:null,total:lifetime.data&&!lifetime.data.unavailable?.includes('total')?totals(lifetime.data.total,expense.balance.data?.currency).values:null}:null};
}

export async function getTwilioExpense(start:string,end:string,force=false):Promise<TwilioExpense>{
 try{return await loadTwilioExpense(start,end,force);}catch(error){console.warn('TWILIO FINANCIAL EXPENSE UNAVAILABLE',safeLogDetails(error));return{version:1,start,end,basis:'Twilio SMS usage / UTC',status:'incomplete',freshness:'unavailable',syncedAt:null,original:{},chf:null,lines:[],usage:{},outbound:{},accountTotal:{},balance:{data:null,fetchedAt:null,freshness:'unavailable'},error:'financial_incomplete'};}
}
export async function getTwilioOperations(start:string,end:string){
 const c=financialConfiguration();if(!c.enabled)return null;try{const {data,error}=await createAdminClient().rpc('twilio_finance_operations',{p_start:start+'T00:00:00Z',p_end:new Date(Date.parse(end+'T00:00:00Z')+86400000).toISOString(),p_environment:c.environment});if(error){console.warn('TWILIO FINANCIAL OPERATIONS UNAVAILABLE',safeLogDetails(error));return null;}return data;}catch(error){console.warn('TWILIO FINANCIAL OPERATIONS UNAVAILABLE',safeLogDetails(error));return null;}
}
