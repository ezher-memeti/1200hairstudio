const fs=require('node:fs'),assert=require('node:assert/strict'),ts=require('typescript');
function load(file){const m={exports:{}};new Function('require','module','exports',ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(n=>n.startsWith('@/')?load('src/'+n.slice(2)+'.ts'):n.startsWith('.')?load(require('node:path').join(require('node:path').dirname(file),n+'.ts')):require(n),m,m.exports);return m.exports;}
const core=load('src/lib/sms/core.ts'),{compactSeriesSms,seriesMessage}=load('src/lib/recurring-bookings/notification.ts');
const url='https://1200hairstudio.ch/s/'+'A'.repeat(22),links={managementUrl:url,bookingUrl:url,preferencesUrl:url};
for(const locale of ['de','en']){
 for(const kind of ['confirmation','reminder','rescheduled','cancelled','thank_you']){
 const text=core.smsText(kind,'2030-01-01T12:00:00Z',locale,links),metrics=core.smsSegments(text);
 assert.equal(metrics.encoding,'GSM-7');assert.equal(metrics.segments,1);assert(text.includes(url));console.log(locale,kind,metrics.units,'units, 1 segment');
 }
 for(const action of ['created','paused','resumed','cancelled','rescheduled']){
 const text=compactSeriesSms({action,frequency:'biweekly',weekday:1,time:'12:00',first:'2030-01-01',last:'2032-01-01',count:100},locale,url),metrics=core.smsSegments(text);
 const old=seriesMessage({action,frequency:'biweekly',weekday:1,time:'12:00',first:'2030-01-01',last:'2032-01-01',count:100},locale);
 const before=core.smsSegments('1200 HAIRSTUDIO\n\n'+old.title+'\n'+old.body+'\n\n'+(locale==='de'?'SMS abbestellen':'SMS opt-out')+': https://1200hairstudio.ch/'+locale+'/sms#'+'A'.repeat(22));
 console.log('before',locale,action,before.units,before.segments);
 assert.equal(metrics.encoding,'GSM-7');assert.equal(metrics.segments,1);console.log(locale,action,metrics.units,'units, 1 segment');
 }
}
assert.equal(core.smsSegments(core.compactSms('A'.repeat(161),'Short')).segments,1);
assert.throws(()=>core.smsText('confirmation','2030-01-01','en',{...links,managementUrl:url+'A'.repeat(200)}));
