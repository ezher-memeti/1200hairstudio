import 'server-only';
import { getCurrentUserRole } from '@/lib/auth/customer';
import { createAdminClient } from '@/lib/supabase/admin';
import { smsBody,smsReply } from '@/lib/sms/http';
import { safeLogDetails } from '@/lib/logging';
import { getTwilioOverview,getTwilioExpense,getTwilioOperations,monthStart,utcToday } from './service';
import { amount,decimal,validatePeriod } from './model';
import { calculateFinancialReport } from '@/lib/finance/reports';
export async function handleTwilioFinance(request:Request){
 try{
  const {user,role}=await getCurrentUserRole();if(!user)return smsReply({success:false,code:'unauthenticated'},401);if(role!=='admin')return smsReply({success:false,code:'forbidden'},403);
  const force=request.method==='POST';if(force){let b;try{b=await smsBody(request);}catch{return smsReply({success:false,code:'invalid_request'},400);}if(Object.keys(b).length)return smsReply({success:false,code:'invalid_request'},400);}
  const p=new URL(request.url).searchParams,start=p.get('start')??monthStart(),end=p.get('end')??utcToday(),view=p.get('view')??'compact';
  try{validatePeriod(start,end);if(p.has('previousStart')!==p.has('previousEnd'))throw new Error();if(p.has('previousStart'))validatePeriod(p.get('previousStart')!,p.get('previousEnd')!);if(!['compact','settings','finance'].includes(view)||[...p.keys()].some(k=>!['start','end','view','previousStart','previousEnd'].includes(k)))throw new Error();}catch{return smsReply({success:false,code:'invalid_request'},400);}
  const {data:wait,error}=await createAdminClient().rpc('consume_auth_form_bucket',{p_key:`twilio-finance:${force?'refresh':'read'}:${user.id}`,p_limit:force?3:60});if(error||typeof wait!=='number')throw new Error('unavailable');if(wait>0)return smsReply({success:false,code:'rate_limited',retryAfterSeconds:wait},429);
  const overview=await getTwilioOverview(start,end,view==='settings',force);
  const length=Date.parse(end)-Date.parse(start)+86400000,previousEnd=p.get('previousEnd')??new Date(Date.parse(start)-86400000).toISOString().slice(0,10),previousStart=p.get('previousStart')??new Date(Date.parse(start)-length).toISOString().slice(0,10);
  const [previous,operations,history,today,lastMonth,thisMonth]=await Promise.all([
   view==='compact'?null:getTwilioExpense(previousStart,previousEnd),view==='compact'?null:getTwilioOperations(start,end),view==='settings'?getTwilioExpense(monthStart(-11),utcToday()):null,view==='settings'?getTwilioExpense(utcToday(),utcToday()):null,view==='settings'?getTwilioExpense(monthStart(-1),new Date(Date.parse(monthStart())-86400000).toISOString().slice(0,10)):null,view==='settings'?getTwilioExpense(monthStart(),utcToday()):null
  ]);
  let operating=null;
  if(view==='finance'&&overview.expense.status!=='disabled'){const {supabase}=await import('@/lib/auth/customer').then(m=>m.requireAdminUser());const report=await calculateFinancialReport(supabase,{periodType:'custom',startDate:start,endDate:end,groupBy:'month'},undefined,overview.expense);operating=report.operating??null;}
  const change=overview.expense.chf!==null&&previous?.chf!==null&&previous?.chf!==undefined?amount(decimal(overview.expense.chf)-decimal(previous.chf),2):null;
  const changePercent=change!==null&&previous?.chf&&decimal(previous.chf)>0n?amount(decimal(change)*100n*1000000000000n/decimal(previous.chf),2):null;
  return smsReply({success:true,...overview,previous,change,changePercent,operations,history,today,lastMonth,thisMonth,operating});
 }catch(error){console.warn('TWILIO FINANCIAL REQUEST FAILED',safeLogDetails(error));return smsReply({success:false,code:'financial_unavailable'},503);}
}
