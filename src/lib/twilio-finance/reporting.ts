import { decimal,type TwilioExpense } from './model';
export type Operating={netSalesChf?:string;expensesChf:string|null;netIncomeChf:string|null;margin:string|null};
export function reportingCutoff(expense:TwilioExpense){return expense.throughDate??(expense.syncedAt?[expense.end,expense.syncedAt.slice(0,10)].sort()[0]:null);}
export function marginNotApplicable(operating:Operating|undefined|null){return operating?.netSalesChf!==undefined&&decimal(operating.netSalesChf)<=0n;}
export function expenseSummary(expense:TwilioExpense,operating:Operating|undefined,t:(key:string)=>string,formatTimestamp:(value:string)=>string=value=>value){
 const unavailable=t('unavailable');
 return[
 [t('category'),t('categoryName')],[t('cutoff'),reportingCutoff(expense)??unavailable],[t('period'),`${expense.start} - ${expense.end} / UTC`],[t('source'),t('sourceNote')],
 [t('providerUsage'),expense.optionalUnavailable?.includes('sms_quantity')?unavailable:Object.entries(expense.usage).map(([unit,value])=>`${value} ${unit==='messages'?t('unitMessages'):unit==='segments'?t('unitSegments'):unit==='unspecified'?t('unitUnspecified'):unit}`).join(' / ')||t('noUsage')],
 [t('outbound'),expense.optionalUnavailable?.some(key=>key==='outbound'||key==='outbound_quantity')?unavailable:Object.entries(expense.outbound).map(([unit,value])=>`${value} ${unit==='messages'?t('unitMessages'):unit==='segments'?t('unitSegments'):unit==='unspecified'?t('unitUnspecified'):unit}`).join(' / ')||t('noUsage')],
 [t('providerSegments'),t('providerSegmentsUnavailable')],
 [t('original'),Object.entries(expense.original).map(([c,n])=>`${n} ${c}`).join(' / ')||unavailable],
 [t('expenses'),operating?.expensesChf===null||operating?.expensesChf===undefined?unavailable:`${operating.expensesChf} CHF`],
 [t('netIncome'),operating?.netIncomeChf===null||operating?.netIncomeChf===undefined?unavailable:`${operating.netIncomeChf} CHF`],
 [t('margin'),marginNotApplicable(operating)?t('notApplicable'):operating?.margin===null||operating?.margin===undefined?unavailable:`${operating.margin}%`],
 [t('resultBasis'),t('knownOnly')],[t('status'),t(expense.status)],[t('freshness'),t(expense.freshness)],
 [t('synced'),expense.syncedAt?formatTimestamp(expense.syncedAt):unavailable],[t('providerAsOf'),expense.providerAsOf?formatTimestamp(expense.providerAsOf):unavailable],[t('fxMethod'),t('fxNote')],
 [t('balanceAtSync'),expense.balance.data?`${expense.balance.data.amount} ${expense.balance.data.currency} / ${expense.balance.fetchedAt?formatTimestamp(expense.balance.fetchedAt):unavailable}`:unavailable],
 [t('balanceNote'),t('balanceSeparate')],
 ];
}
