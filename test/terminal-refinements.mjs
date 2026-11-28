import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const src=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const body=src.slice(src.indexOf('function terminalSemiArc('),src.indexOf('function terminalTrendPoints('));
const c=vm.createContext({num:v=>Number(v)||0,money:v=>'¥'+Number(v).toFixed(2),pct:v=>(v>0?'+':'')+v.toFixed(2)+'%',clsOf:v=>v>0?'up':v<0?'down':'flat'});
vm.runInContext(body+';globalThis.widgets=terminalSignalWidgets',c);
const empty=c.widgets([],{});
assert(!/NaN|Infinity/.test(empty));
assert(empty.includes('<strong class="flat">—</strong>'));
assert(!empty.includes('tl-gauge-gain'));
const mixed=c.widgets([
 {unrealizedBase:10,marketValueBase:300},
 {unrealizedBase:-5,marketValueBase:100},
 {unrealizedBase:0,marketValueBase:50},
 {unrealizedBase:null,marketValueBase:100},
 {unrealizedBase:20,priceMissing:true,marketValueBase:100},
],{totalValue:600,totalCost:500,totalUnrealized:100,confirmValue:200});
assert(mixed.includes('持平 1 · 待核算 2'));
assert(mixed.includes('<strong class="up">+20.00%</strong>'));
assert(!mixed.includes('资金确认比例'));
assert(mixed.includes('75.0%</b><i>/</i><b class="down">25.0%'));
assert(!mixed.includes('stroke-dasharray'));
assert(mixed.includes('tl-gauge-gain'));
assert(mixed.includes('tl-gauge-loss'));
assert(!mixed.includes('tl-gauge-track'),'No underlying arc behind the colors');
const winners=c.widgets([{unrealizedBase:1,marketValueBase:100}],{});
assert(!winners.includes('tl-gauge-loss'),'All winners must have no green path');
const losers=c.widgets([{unrealizedBase:-1,marketValueBase:100}],{});
assert(!losers.includes('tl-gauge-gain'),'All losers must have no red path');
assert(!src.includes('class="tl-page-currency"'));
assert(src.includes('class="tl-icon-btn tl-settings-btn"'));
assert(!src.includes('data-terminal-history'));
assert(!src.includes("import('./portfolio-chart"));
assert(src.includes("timeZone:'Asia/Shanghai'"));
assert(!src.includes('演示 · — ms'));
assert(!src.includes('class="tl-method-note"'));
Object.assign(c,{WB_UI:{terminalRange:0},S:{curve:{}},esc:s=>s,signed:v=>String(v),wbIcon:s=>`<svg>${s}</svg>`});
vm.runInContext(src.slice(src.indexOf('function terminalTrendPoints('),src.indexOf('function mountTerminalTrends('))+';globalThis.panels=terminalTrendPanels',c);
for(const amounts of [[120,150],[80,60],[80,120]]){
 const rows=amounts.map((value,i)=>({date:`2026-10-${10+i}`,value:value*1000,cost:100000}));
 const html=c.panels(rows);
 assert(!html.includes('万'));
 assert(html.includes('K</text>'));
 assert(html.includes('tl-pnl-positive'));
 assert(html.includes('tl-zero-axis'));
 assert(html.includes('tl-trend up" data-trend-key="value"'));
 assert(!/NaN|Infinity/.test(html));
 const pnl=html.match(/data-trend-key="pnl" data-trend-min="([^"]+)" data-trend-max="([^"]+)"/);
 assert(Number(pnl[1])<0&&Number(pnl[2])>0,'Zero always inside profit chart');
}
console.log('Terminal refinements: zero/unknown/mixed data, truthful indicators, removed history, clock semantics passed');
vm.runInContext(src.slice(src.indexOf('function overviewMiniAssets('),src.indexOf('const holdingMiniCache='))+';globalThis.miniPlot=miniPricePlot;globalThis.miniAssets=overviewMiniAssets',c);
const bars=[{open:10,close:12,low:9,high:13},{open:12,close:11,low:10,high:14}];
assert(!c.miniPlot({bars,kind:'candles'}).includes('<rect'),'All mini charts are close-price lines');
assert(c.miniPlot({bars,kind:'candles'}).includes('<circle'));
assert(!c.miniPlot({bars,kind:'nav'}).includes('<rect'),'NAV never invents candles');
assert(!c.miniPlot({bars:[{close:1},{close:2}]}).includes('<rect'),'Close-only data uses actual line');
assert(c.miniPlot({bars:[]}).includes('历史数据不足'));
assert(!/NaN|Infinity/.test(c.miniPlot({bars:[{close:10},{close:10}],kind:'nav'})));
const chosen=c.miniAssets([{category:'a',marketValueBase:100},{category:'a',marketValueBase:90},{category:'b',marketValueBase:80},{category:'c',marketValueBase:70},{category:'d',marketValueBase:60},{category:'e',marketValueBase:50}]);
assert.equal(chosen.length,6);assert.equal(new Set(chosen.map(p=>p.category)).size,5);
const many=Array.from({length:14},(_,i)=>({assetId:i+1,category:i<9?'NASDAQ100':'class'+i,marketValueBase:100-i}));
const expanded=c.miniAssets(many);assert.equal(expanded.length,8);assert.equal(new Set(expanded.map(p=>p.assetId)).size,8);assert.equal(new Set(expanded.map(p=>p.category)).size,6,'Diverse holdings precede filling repeat categories');
assert(!src.includes('class="tl-trend-toolbar"'));
console.log('Holding minis: real candles/NAV/missing/flat data and representative selection passed');
vm.runInContext('globalThis.short=holdingShortName',c);
assert.equal(c.short({market:'CRYPTO',symbol:'BTC',name:'比特币'}),'BTC');
assert.equal(c.short({market:'CN_FUND',symbol:'021000',name:'南方纳斯达克100指数发起(QDII)A'}),'南方纳指100');
assert.equal(c.short({market:'CN_FUND',symbol:'123456',name:'华安标普500指数(QDII)A'}),'华安标普500');
assert(!src.includes('recentTradeChart')&&!src.includes('scheduledPlanChart')&&!src.includes('./dca-daily-chart.js'),'Removed charts should not load code on the home page');
assert(!src.includes('查看全部交易'));
assert(!src.includes('class="tl-bottom-grid"'));
assert(src.includes('class="tl-command-prompt"'));
vm.runInContext(src.slice(src.indexOf('function allocationRankData('),src.indexOf('function wbAllocationMap('))+';globalThis.rank=allocationRankData',c);
for(const weights of [[100],[60,30,10],[36,18,10,9,7,5,4,3,3,2,1,1,1],Array.from({length:30},()=>1)]){
 const ranked=c.rank(weights.map((value,i)=>({label:String(i),value})));
 assert.equal(ranked.all.length,weights.length);
 assert(ranked.rows.length<=5);
 assert.equal(ranked.rows.reduce((s,x)=>s+x.value,0)+ranked.remainingValue,ranked.total);
 assert.equal(ranked.total,weights.reduce((a,b)=>a+b,0));
}
assert.equal(c.rank([{value:0},{value:-1}]).all.length,0);
assert(!src.includes('function allocationMapLayout('),'Removed the old large mosaic layout');
