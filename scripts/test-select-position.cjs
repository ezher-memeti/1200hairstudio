// Pure geometry: no browser/credentials/services.
const fs=require('node:fs'),assert=require('node:assert/strict'),ts=require('typescript');
const m={exports:{}};new Function('module','exports',ts.transpileModule(fs.readFileSync('src/lib/ui/select-position.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText)(m,m.exports);
const {selectPosition}=m.exports;
for(const width of [280,320,375,390,430,768,1440])for(const height of [160,240,320,844])for(const top of [0,60,120])for(const anchorTop of [-100,0,150,350,700])for(const preferred of [null,'above','below']){
 const v={left:12,top,width,height},a={left:width-30,top:anchorTop,bottom:anchorTop+44,width:240};const result=selectPosition(a,v,900,240,preferred,102);
 assert(result.top>=v.top+8);assert(result.top+result.height<=v.top+v.height-8+0.01);assert(result.left>=v.left+8);assert(result.left+result.width<=v.left+v.width-8+0.01);assert(result.maxHeight>=0&&result.maxHeight<=320);
 assert.equal(selectPosition(a,v,900,240,result.side,102).side,result.side,'stable side for unchanged viewport');
}
console.log('PASS dropdown geometry: keyboard-height/offset bounds, offscreen anchors, safe viewport sizes, stable placement, narrow widths and no overflow.');
