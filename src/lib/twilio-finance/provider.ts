import 'server-only';
import { safeLogDetails } from '@/lib/logging';
import { decimal,amount,type Balance,type Usage,type UsageDay } from './model';
export class FinanceProviderError extends Error{constructor(public code:string,public status?:number){super(code);}}
export function financialConfiguration(){
 const account=process.env.TWILIO_ACCOUNT_SID?.trim(),key=process.env.TWILIO_API_KEY_SID?.trim(),secret=process.env.TWILIO_API_KEY_SECRET?.trim();
 const local=process.env.NODE_ENV==='development'&&!process.env.VERCEL&&!process.env.VERCEL_ENV;
 const production=process.env.NODE_ENV==='production'&&process.env.VERCEL_ENV==='production';
 return{enabled:process.env.TWILIO_FINANCIAL_DATA_ENABLED==='true'&&(local||production),environment:production?'production':'development',account,key,secret,configured:/^AC[a-f0-9]{32}$/i.test(account??'')&&/^SK[a-f0-9]{32}$/i.test(key??'')&&!!secret};
}
async function read(path:string,balance=false){
 const c=financialConfiguration();if(!c.enabled||!c.configured)throw new FinanceProviderError('financial_disabled');
 // Optional, explicit owner opt-in for Accounts/Balance permission. No fallback.
 const authToken=balance&&process.env.TWILIO_FINANCIAL_BALANCE_AUTH_TOKEN_ENABLED==='true';
 const username=authToken?c.account:c.key,password=authToken?process.env.TWILIO_AUTH_TOKEN?.trim():c.secret;if(!password)throw new FinanceProviderError('financial_credentials_missing');
 try{const r=await fetch(`https://api.twilio.com/2010-04-01/Accounts/${c.account}/${path}`,{method:'GET',headers:{Authorization:'Basic '+Buffer.from(`${username}:${password}`).toString('base64')},signal:AbortSignal.timeout(10000),cache:'no-store',redirect:'error'});
 if(!r.ok){console.warn('TWILIO FINANCIAL PROVIDER HTTP FAILED',safeLogDetails({status:r.status}));throw new FinanceProviderError(r.status===401||r.status===403?'financial_permission_denied':r.status===429?'financial_provider_rate_limited':'financial_provider_unavailable',r.status);}try{return await r.json();}catch{console.warn('TWILIO FINANCIAL PROVIDER INVALID JSON',safeLogDetails({status:r.status}));throw new FinanceProviderError('financial_invalid_response',r.status);}
 }catch(error){if(error instanceof FinanceProviderError)throw error;throw new FinanceProviderError('financial_provider_unavailable');}
}
function currency(value:unknown){return typeof value==='string'&&/^[a-z]{3}$/i.test(value)?value.toUpperCase():null;}
function numeric(value:unknown){try{return value===null||value===undefined||value===''?null:amount(decimal(value));}catch{return null;}}
export async function readBalance():Promise<Balance>{const r=await read('Balance.json',true),n=numeric(r.balance),c=currency(r.currency);if(n===null||!c)throw new FinanceProviderError('financial_missing_value');return{amount:n,currency:c};}
async function category(category:'sms'|'sms-outbound'|'totalprice',start?:string,end?:string):Promise<UsageDay[]>{
 const query=new URLSearchParams({Category:category,PageSize:'1000'});if(start)query.set('StartDate',start);if(end)query.set('EndDate',end);
 const records:UsageDay[]=[],seen=new Map<string,string>();let page=0;do{query.set('Page',String(page));const r=await read(`Usage/Records/${start?'Daily':'AllTime'}.json?${query}`);if(!Array.isArray(r.usage_records))throw new FinanceProviderError('financial_missing_value');
 for(const v of r.usage_records){if(v.category!==category)throw new FinanceProviderError('financial_category_mismatch');const date=typeof v.start_date==='string'?v.start_date.slice(0,10):'';if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||(start&&date<start)||(end&&date>end))throw new FinanceProviderError('financial_missing_value');const normalized={date,price:numeric(v.price),currency:currency(v.price_unit),usage:numeric(v.usage),unit:typeof v.usage_unit==='string'&&/^[a-z -]{1,30}$/i.test(v.usage_unit)?v.usage_unit:null,count:numeric(v.count),updatedAt:typeof v.as_of==='string'&&Number.isFinite(Date.parse(v.as_of))?new Date(v.as_of).toISOString():null};const identity=date+':'+normalized.currency,encoded=JSON.stringify(normalized);if(seen.has(identity)){if(seen.get(identity)!==encoded)throw new FinanceProviderError('financial_duplicate_usage');}else{seen.set(identity,encoded);records.push(normalized);}}
 // Do not follow arbitrary provider next URLs or leak Basic auth to another host.
 if(!r.next_page_uri)return records;if(++page>=5)throw new FinanceProviderError('financial_period_too_large');
 }while(true);
}
export async function readUsage(start?:string,end?:string):Promise<Usage>{
 const [sms,outbound,total]=await Promise.allSettled([category('sms',start,end),category('sms-outbound',start,end),category('totalprice',start,end)]);
 if(sms.status==='rejected'){console.warn('TWILIO FINANCIAL PRIMARY USAGE FAILED',safeLogDetails(sms.reason));throw sms.reason;}
 const unavailable:Array<'outbound'|'total'>=[];if(outbound.status==='rejected')unavailable.push('outbound');if(total.status==='rejected')unavailable.push('total');
 return{sms:sms.value,outbound:outbound.status==='fulfilled'?outbound.value:[],total:total.status==='fulfilled'?total.value:[],...unavailable.length?{unavailable}:{},start:start??null,end:end??null};
}
export async function readHistoricalRates(currency:string,start:string,end:string){
 if(!/^[A-Z]{3}$/.test(currency))throw new FinanceProviderError('financial_fx_unavailable');
 const from=new Date(Date.parse(start+'T12:00:00Z')-7*86400000).toISOString().slice(0,10);
 const carryFrom=new Date(Date.parse(from+'T12:00:00Z')-7*86400000).toISOString().slice(0,10);
 try{const query=new URLSearchParams({base:currency.toLowerCase(),quotes:'chf',from,to:end});
 const r=await fetch(`https://api.frankfurter.dev/v2/providers/ecb/rates?${query}`,{method:'GET',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000)});if(!r.ok){console.warn('TWILIO FINANCIAL FX HTTP FAILED',safeLogDetails({status:r.status}));throw new FinanceProviderError('financial_fx_unavailable',r.status);}const values=await r.json();if(!Array.isArray(values))throw new FinanceProviderError('financial_fx_invalid_response');
 // The time-series API includes the previous publication when `from` is a holiday.
 // Keep that carry-in; each expense date independently enforces a <=7-day lookback.
 return values.map(v=>{const rate=numeric(v.rate);if(v.base?.toUpperCase()!==currency||v.quote?.toUpperCase()!=='CHF'||!/^\d{4}-\d{2}-\d{2}$/.test(v.date)||v.date<carryFrom||v.date>end||rate===null||decimal(rate)<=0n)throw new FinanceProviderError('financial_fx_invalid_response');return{rate,date:String(v.date),source:'Frankfurter / ECB'};}).sort((a,b)=>a.date.localeCompare(b.date));
 }catch(error){if(error instanceof FinanceProviderError){if(error.code==='financial_fx_invalid_response')console.warn('TWILIO FINANCIAL FX INVALID RESPONSE',safeLogDetails(error));else console.warn('TWILIO FINANCIAL FX RESPONSE UNAVAILABLE',safeLogDetails(error));throw error;}console.warn('TWILIO FINANCIAL FX REQUEST FAILED',safeLogDetails(error));throw new FinanceProviderError(error instanceof Error&&['TimeoutError','AbortError'].includes(error.name)?'financial_fx_timeout':'financial_fx_unavailable');}
}
