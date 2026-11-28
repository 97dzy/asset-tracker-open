import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {inferCategory as sourceInfer,resolveCategory as sourceResolve,categoryMeta} from '../src/categories.js';
let inferCategory=sourceInfer,resolveCategory=sourceResolve;
if(process.argv[3]){
  const bundle=readFileSync(process.argv[3],'utf8'),start=bundle.indexOf('// src/categories.js'),end=bundle.indexOf('// src/accounting.js',start);
  assert(start>=0&&end>start);
  const c=vm.createContext({__name:f=>f,__esm:definitions=>Object.values(definitions)[0]});
  vm.runInContext(bundle.slice(start,end)+';init_categories();',c);
  inferCategory=c.inferCategory;resolveCategory=c.resolveCategory;
}
assert.equal(inferCategory({market:'CN_FUND',symbol:'000043',name:'000043'}),'US_GROWTH');
assert.equal(inferCategory({market:'CN_FUND',symbol:'017641',name:'017641'}),'SP500');
assert.equal(inferCategory({market:'CRYPTO',symbol:'MSTRB',name:'MSTRB'}),'CRYPTO_OTHER');
assert.equal(inferCategory({market:'CN_FUND',name:'纳斯达克科技ETF'}),'TECH');
assert.equal(inferCategory({market:'CN_FUND',name:'纳斯达克生物科技ETF'}),'MEDICAL');
assert.notEqual(inferCategory({market:'CN_FUND',name:'标普全球清洁能源'}),'SP500');
assert.equal(inferCategory({market:'CN_FUND',name:'NASDAQ-100 Index'}),'NASDAQ100');
assert.equal(inferCategory({market:'CN_FUND',name:'S&P 500 Index'}),'SP500');
assert.equal(resolveCategory({market:'CN_FUND',symbol:'000043',category:'TECH'}),'TECH','Manual choice remains authoritative');
const app=readFileSync(process.argv[2]||new URL('../public/app.js',import.meta.url),'utf8');
const extract=name=>{const start=app.indexOf('function '+name+'(');assert(start>=0,name);return app.slice(start,app.indexOf('\n}',start)+2);};
const p=(assetId,category,value,extra={})=>({assetId,market:'CN_FUND',symbol:String(assetId).padStart(6,'0'),name:'基金'+assetId,category,categoryLabel:categoryMeta(category).label,categoryShort:categoryMeta(category).short,marketValueBase:value,hasPosition:true,...extra});
const positions=[
 p(1,'BTC',400,{market:'CRYPTO',symbol:'BTC',name:'比特币'}),
 p(2,'NASDAQ100',200,{name:'南方纳斯达克100'}),p(3,'NASDAQ100',100,{name:'天弘纳斯达克100'}),
 p(4,'US_GROWTH',100,{name:'嘉实美国成长股票(QDII)人民币',symbol:'000043'}),
 p(5,'SP500',100,{name:'摩根标普500指数(QDII)人民币A',symbol:'017641'}),
 p(6,'CRYPTO_OTHER',100,{market:'CRYPTO',symbol:'MSTRB',name:'MSTRB',priceMissing:true}),
 p(7,'CRYPTO_OTHER',100,{market:'CRYPTO',symbol:'SOL',name:'Solana'}),
 p(8,'OTHER',100,{name:'名称很长的未归类基金'}),
 p(9,'TECH',9000,{hasPosition:false}),p(10,'OTHER',0),
];
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const context=vm.createContext({S:{positions,overview:{totalValue:999999,allocation:[{key:'OTHER',value:999999}]}},WB_UI:{allocation:'categories'},num:v=>Number.isFinite(Number(v))?Number(v):0,esc,money:v=>'¥'+v.toFixed(2),wbSection:(_,title,body)=>title+body,matchMedia:()=>({matches:false})});
vm.runInContext(['wbAllocationColor','holdingShortName','wbAllocationSegments','allocationRankData','wbAllocationMap','allocationProfileData','wbAllocationProfile','wbAllocation'].map(extract).join('\n'),context);
const groups=context.wbAllocationSegments('categories'),holdings=context.wbAllocationSegments('holdings');
assert.equal(groups.find(x=>x.key==='NASDAQ100').value,300);
assert.equal(groups.find(x=>x.label==='MSTRB').value,100);
assert.equal(groups.find(x=>x.label==='SOL').value,100);
assert(!groups.some(x=>x.label==='其他'),'Unidentified instruments remain named instead of pooled into Other');
assert.equal(groups.reduce((s,x)=>s+x.value,0),1200);
for(const rows of [groups,holdings])assert(Math.abs(rows.reduce((s,x)=>s+x.pct,0)-100)<1e-9);
assert.equal(holdings.find(x=>x.id===1).pct,groups.find(x=>x.key==='BTC').pct);
assert.equal(holdings.find(x=>x.id===1).color,groups.find(x=>x.key==='BTC').color);
assert.equal(context.holdingShortName(positions[3]),'嘉实美国成长');
assert.equal(context.holdingShortName({...positions[7],category:'OTHER'}),'000008','No internal category key in a fund name');
const map=context.wbAllocation('dial');
assert(map.includes('投资方向')&&map.includes('持仓标的'));
assert(map.includes('参考估值'));
assert(map.includes('title="名称很长的未归类基金'),'Full name survives clipping');
const list=context.wbAllocation('list','holdings');
assert(!list.includes('999999'),'List does not use a net-worth or stale overview denominator');
context.S.positions=[];assert.equal(context.wbAllocationSegments('categories').length,0);
console.log('Allocation: exact fund identities, conservative index matching, crypto separation, readable names, consistent denominator, manual overrides and reference prices passed');
