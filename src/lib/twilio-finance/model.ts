// Fixed 12-place decimal arithmetic. No binary floating-point accumulation.
const SCALE=1000000000000n;
export function decimal(value:unknown):bigint{
 const s=String(value??'');if(!/^-?\d{1,15}(?:\.\d{1,12})?$/.test(s))throw new Error('invalid_financial_value');
 const negative=s.startsWith('-'),[whole,fraction='']=s.replace(/^-/,'').split('.');return(BigInt(whole)*SCALE+BigInt(fraction.padEnd(12,'0')))*(negative?-1n:1n);
}
export function amount(n:bigint,places=12){const negative=n<0n;if(negative)n=-n;const divisor=10n**BigInt(12-places);n=(n+divisor/2n)/divisor;const s=n.toString().padStart(places+1,'0');return(negative?'-':'')+(places?s.slice(0,-places)+'.'+s.slice(-places):s);}
export function multiply(a:bigint,b:bigint){return a*b/SCALE;}
export function validDate(value:string){return /^\d{4}-\d{2}-\d{2}$/.test(value)&&new Date(value+'T12:00:00Z').toISOString().slice(0,10)===value;}
export function validatePeriod(start:string,end:string){if(!validDate(start)||!validDate(end)||end<start||(Date.parse(end)-Date.parse(start))/86400000>3660)throw new Error('invalid_period');return{start,end};}
export type Freshness='fresh'|'stale'|'unavailable'|'disabled';
export type Resource<T>={data:T|null;fetchedAt:string|null;freshness:Freshness;error?:string};
export type Balance={amount:string;currency:string};
export type UsageDay={date:string;price:string|null;currency:string|null;usage:string|null;unit:string|null;count:string|null;updatedAt:string|null};
export type Usage={sms:UsageDay[];outbound:UsageDay[];total:UsageDay[];unavailable?:Array<'outbound'|'total'>;start:string|null;end:string|null};
export type ExpenseLine={date:string;original:string;currency:string;chf:string|null;rate:string|null;rateDate:string|null;rateSource:string|null};
export type TwilioExpense={version:1;start:string;end:string;basis:'Twilio SMS usage / UTC';throughDate?:string;status:'provisional'|'reconciled'|'incomplete'|'disabled';freshness:Freshness;syncedAt:string|null;providerAsOf?:string|null;original:Record<string,string>;chf:string|null;lines:ExpenseLine[];usage:Record<string,string>;outbound:Record<string,string>;accountTotal:Record<string,string>;balance:Resource<Balance>;error?:string;issues?:string[];optionalUnavailable?:string[]};
export function totals(rows:UsageDay[],zeroCurrency?:string){
 const byCurrency:Record<string,bigint>={};let complete=true;
 for(const row of rows){if(row.price===null){complete=false;continue;}const n=decimal(row.price),currency=row.currency??(n===0n?zeroCurrency:undefined);if(!currency){if(n!==0n)complete=false;continue;}byCurrency[currency]=(byCurrency[currency]??0n)+n;}
 if(complete&&!Object.keys(byCurrency).length&&zeroCurrency)byCurrency[zeroCurrency]=0n;
 return{values:Object.fromEntries(Object.entries(byCurrency).map(([c,n])=>[c,amount(n)])),complete};
}
export function units(rows:UsageDay[]){const result:Record<string,bigint>={};for(const row of rows)if(row.usage!==null){const unit=row.unit||'unspecified';result[unit]=(result[unit]??0n)+decimal(row.usage);}return Object.fromEntries(Object.entries(result).map(([u,n])=>[u,amount(n,2)]));}
export function operatingResult(revenue:number,expense:TwilioExpense){if(expense.chf===null||expense.status==='disabled')return{netSalesChf:revenue.toFixed(2),expensesChf:null,netIncomeChf:null,margin:null};const r=decimal(revenue.toFixed(2)),e=decimal(expense.chf),net=r-e;return{netSalesChf:amount(r,2),expensesChf:amount(e,2),netIncomeChf:amount(net,2),margin:r>0n?amount(net*100n*SCALE/r,2):null};}
export function balanceState(balance:Balance|null,low='10',critical='5'){
 if(!balance||balance.currency!=='USD')return 'unavailable' as const;
 try{const l=decimal(low),c=decimal(critical);if(c<0n||l<c)return 'unavailable' as const;const n=decimal(balance.amount);return n<c?'critical':n<l?'low':'normal';}catch{return 'unavailable' as const;}
}
export function monthlyHistory(expense:TwilioExpense|null|undefined,months:number){
 if(!expense||expense.chf===null)return null;const buckets:Record<string,bigint>={};
 const first=months?new Date(Date.UTC(Number(expense.end.slice(0,4)),Number(expense.end.slice(5,7))-months,1)):new Date(expense.start.slice(0,7)+'-01T00:00:00Z');
 for(let d=new Date(first);d.toISOString().slice(0,7)<=expense.end.slice(0,7);d.setUTCMonth(d.getUTCMonth()+1))buckets[d.toISOString().slice(0,7)]=0n;
 for(const line of expense.lines){const key=line.date.slice(0,7);if(key in buckets){if(line.chf===null)return null;buckets[key]+=decimal(line.chf);}}
 return Object.entries(buckets).map(([label,n])=>({label,value:Number(amount(n,2))}));
}
