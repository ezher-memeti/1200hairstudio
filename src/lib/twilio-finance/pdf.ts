import 'server-only';
import { rgb,type PDFDocument,type PDFFont,type PDFPage } from 'pdf-lib';
import type { FinancialReportRecord } from '@/lib/finance/report-types';
import en from '../../../messages/en.json';
import de from '../../../messages/de.json';
import { decimal } from './model';
import { marginNotApplicable,reportingCutoff } from './reporting';
export function appendSmsExpensePages(document:PDFDocument,report:FinancialReportRecord,locale:string,fonts:{regular:PDFFont;bold:PDFFont}){
 const e=report.snapshot.communicationExpense;if(!e)return;
 const labels=locale==='de'?de.twilioFinance:en.twilioFinance,t=(key:string)=>labels[key as keyof typeof labels]??key,language=locale==='de'?'de-CH':'en-CH';
 const money=(value:string|null|undefined,currency='CHF')=>value==null?t('unavailable'):new Intl.NumberFormat(language,{style:'currency',currency,currencyDisplay:'code',minimumFractionDigits:2,maximumFractionDigits:2}).format(Number(value));
 const number=(value:string,min=2)=>new Intl.NumberFormat(language,{minimumFractionDigits:min,maximumFractionDigits:12}).format(Number(value));
 const day=(value:string)=>new Intl.DateTimeFormat(language,{dateStyle:'medium',timeZone:'UTC'}).format(new Date(value+'T12:00:00Z'));
 const time=(value:string|null|undefined)=>value?new Intl.DateTimeFormat(language,{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/Zurich'}).format(new Date(value)):t('unavailable');
 const quantity=Object.keys(e.outbound).length?e.outbound:e.usage;
 const usage=Object.entries(quantity).map(([unit,n])=>`${number(n,0)} ${unit==='segments'?t(Number(n)===1?'unitSegment':'unitSegments'):unit==='messages'?t(Number(n)===1?'unitMessage':'unitMessages'):t('unitUnspecified')}`).join(' / ')||t(e.status==='incomplete'?'unavailable':'noUsage');
 const original=Object.entries(e.original).map(([c,n])=>money(n,c)).join(' / ')||(e.chf==='0.00'?money('0.00'):t('unavailable'));
 const width=1191,height=842,margin=36,usable=width-margin*2,{regular,bold}=fonts;let y=0;
 const wrap=(text:string,font:PDFFont,size:number,max:number)=>{const lines:string[]=[];let line='';for(const word of text.split(/\s+/)){const candidate=line?line+' '+word:word;if(line&&font.widthOfTextAtSize(candidate,size)>max){lines.push(line);line=word;}else line=candidate;}if(line)lines.push(line);return lines;};
 const begin=():PDFPage=>{const next=document.addPage([width,height]);next.drawText(report.snapshot.businessName,{x:margin,y:height-36,size:12,font:bold});next.drawText(report.snapshot.address.join(' · '),{x:margin,y:height-54,size:8,font:regular,color:rgb(.4,.4,.38)});const type=report.id==='temporary'?t('temporaryReport'):t('savedReport');const meta=type+(report.id==='temporary'?'':' · '+report.report_number)+' · '+time(report.generated_at);next.drawText(meta,{x:width-margin-regular.widthOfTextAtSize(meta,8),y:height-36,size:8,font:regular});next.drawText(t('operatingSection'),{x:margin,y:height-91,size:18,font:bold,color:rgb(.43,.32,.17)});next.drawText(day(e.start)+' – '+day(e.end),{x:margin,y:height-114,size:10,font:regular});next.drawLine({start:{x:margin,y:height-128},end:{x:width-margin,y:height-128},thickness:.7,color:rgb(.62,.56,.46)});y=height-155;return next;};let page=begin();
 const operating=report.snapshot.operating;
 const summary=[
 [t('original'),original],[t('smsExpenseChf'),money(e.chf)],[t('availableBalance'),money(e.balance.data?.amount,e.balance.data?.currency)],
 [t('smsUsage'),usage],[t('netSales'),money(operating?.netSalesChf??report.snapshot.totals.netRevenue.toFixed(2))],[t('netIncome'),money(operating?.netIncomeChf)],
 [t('margin'),marginNotApplicable(operating)||report.snapshot.totals.netRevenue===0?t('notApplicable'):operating?.margin==null?t('unavailable'):number(operating.margin)+'%'],
 [t('freshness'),t(e.status==='provisional'?'statusProvisional':e.status==='reconciled'?'statusReconciled':e.status==='disabled'?'statusDisabled':'statusIncomplete')],
 [t('cutoff'),reportingCutoff(e)?day(reportingCutoff(e)!):t('unavailable')],
 ];
 const columnWidth=(usable-48)/3;
 summary.forEach(([label,value],index)=>{const x=margin+(index%3)*(columnWidth+24),top=y-Math.floor(index/3)*70;page.drawText(label,{x,y:top,size:9,font:regular,color:rgb(.4,.4,.38)});wrap(value,bold,12,columnWidth).forEach((line,i)=>page.drawText(line,{x,y:top-21-i*15,size:12,font:bold}));});y-=Math.ceil(summary.length/3)*70+7;
 page.drawText(t('synced')+': '+time(e.syncedAt)+' · '+t('balanceSynced')+': '+time(e.balance.fetchedAt),{x:margin,y,size:8,font:regular,color:rgb(.4,.4,.38)});y-=32;
 const widths=[.14,.22,.10,.18,.18,.18].map(r=>r*usable),headers=[t('date'),t('original'),t('currency'),t('chf'),t('rate'),t('rateDate')];
 const header=()=>{page.drawText(t('dailyExpenses'),{x:margin,y,size:11,font:bold,color:rgb(.43,.32,.17)});y-=16;page.drawRectangle({x:margin,y:y-30,width:usable,height:30,color:rgb(.94,.93,.90)});let x=margin;headers.forEach((label,i)=>{wrap(label,bold,8,widths[i]-16).forEach((line,j)=>page.drawText(line,{x:x+8,y:y-12-j*9,size:8,font:bold}));x+=widths[i];});y-=30;};header();
 for(const [index,line]of [...e.lines].sort((a,b)=>a.date.localeCompare(b.date)||a.currency.localeCompare(b.currency)).entries()){
  if(y<margin+100){page=begin();header();}
  if(index%2===0)page.drawRectangle({x:margin,y:y-28,width:usable,height:28,color:rgb(.98,.977,.97)});
  const zero=decimal(line.original)===0n,values=[day(line.date),number(line.original),line.currency,line.chf===null?t('unavailable'):number(line.chf),line.rate===null?t(zero?'notRequired':'unavailable'):number(line.rate,4),line.rateDate?day(line.rateDate):t(zero?'notRequired':'unavailable')];let x=margin;
  values.forEach((value,i)=>{const right=i===1||i===3||i===4;page.drawText(value,{x:right?x+widths[i]-8-regular.widthOfTextAtSize(value,9):x+8,y:y-18,size:9,font:regular});x+=widths[i];});page.drawLine({start:{x:margin,y:y-28},end:{x:width-margin,y:y-28},thickness:.25,color:rgb(.83,.82,.79)});y-=28;
 }
 if(!e.lines.length){page.drawText(e.chf==='0.00'?t('zeroSpending'):t('unavailable'),{x:margin+8,y:y-18,size:9,font:regular});y-=28;}
 y-=25;
 for(const key of ['reportExpenseNote','reportResultNote','reportFxNote','reportBalanceNote']){const lines=wrap(t(key),regular,8,usable);if(y-lines.length*11<margin){page=begin();}for(const line of lines){page.drawText(line,{x:margin,y,size:8,font:regular,color:rgb(.4,.4,.38)});y-=11;}y-=5;}
}
