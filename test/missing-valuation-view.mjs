import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const src=readFileSync(process.argv[2]||new URL('../public/app.js',import.meta.url),'utf8');
const c=vm.createContext({WB_UI:{terminalRange:0},S:{curve:{}},esc:s=>String(s).replaceAll('<','&lt;'),num:v=>Number(v)||0,money:v=>v==null?'—':'¥'+Number(v).toFixed(2),signed:v=>v==null?'—':String(v),clsOf:v=>v>0?'up':v<0?'down':'flat',wbIcon:()=>''});
vm.runInContext(src.slice(src.indexOf('function terminalTrendPoints('),src.indexOf('function mountTerminalTrends(')),c);
const rows=[{date:'2026-11-10',value:100,cost:100},{date:'2026-11-11',value:null,cost:1100,missingSymbols:['MSTRB']},{date:'2026-11-12',value:1200,cost:1100}];
assert.equal(c.terminalTrendPoints(rows).length,3,'Keep gap date and its valid invested capital');
const html=c.terminalTrendPanels(rows);
assert(!/NaN|Infinity/.test(html));
const sections=html.split('<section').slice(1);
for(const section of sections){
 const line=section.match(/class="tl-data-line"[^>]*d="([^"]*)"/)[1];
 const cost=section.includes('data-trend-key="cost"');
 assert.equal((line.match(/M/g)||[]).length,cost?1:2,'Unknown market value cannot be bridged');
 assert.equal((line.match(/L/g)||[]).length,cost?2:0,'Known capital remains continuous');
}
const tail=c.terminalTrendPanels(rows.slice(0,2));
assert(tail.includes('历史报价待补全'));
assert(tail.includes('data-trend-value>—</strong>'));
assert.equal((tail.match(/tl-latest-dot/g)||[]).length,1,'Only invested capital has a known endpoint on a missing-price day');
assert(!/NaN|Infinity/.test(c.terminalTrendPanels([{date:'2026-11-11',value:null,cost:100}])));
assert(src.includes("x.reason?'（报价待补全）':'（无当日数据）'"));
assert(src.includes('前一记录日'));
// Exercise the actual keyboard/hover readout path, not just the SVG template.
const makeNode=()=>({attrs:{},textContent:'',setAttribute(k,v){this.attrs[k]=v;},toggleAttribute(k,v){this.attrs[k]=v;}});
const panels=['pnl','value','cost'].map(key=>{
  const circle=makeNode(),cursor=Object.assign(makeNode(),{querySelector:s=>s==='circle'?circle:makeNode()});
  const nodes={'[data-trend-value]':makeNode(),'[data-trend-date]':makeNode(),'.tl-trend-cursor':cursor,'[data-trend-announcement]':makeNode()};
  return {dataset:{trendKey:key,trendMin:'-100',trendMax:'1300'},circle,nodes,querySelector:s=>nodes[s]};
});
const host={dataset:{},querySelectorAll:()=>panels},event=key=>({key,preventDefault(){},target:{matches:()=>true,closest:()=>panels[0]}});
Object.assign(c,{root:{querySelector:()=>host},cancelAnimationFrame:()=>{}});c.S.curve.points=rows;
vm.runInContext(src.slice(src.indexOf('function mountTerminalTrends('),src.indexOf('function overviewMiniAssets(')),c);
c.mountTerminalTrends();host.onkeydown(event('ArrowLeft'));
assert.equal(panels[0].nodes['[data-trend-value]'].textContent,'—');
assert.equal(panels[0].circle.attrs.visibility,'hidden','Use native SVG visibility for an unknown point');
assert.equal(panels[2].nodes['[data-trend-value]'].textContent,'¥1100.00');
host.onkeydown(event('ArrowRight'));
assert.equal(panels[0].circle.attrs.visibility,'visible');
assert(Number.isFinite(panels[0].circle.attrs.cy));
console.log('Missing valuation view: honest gaps, retained cost, unknown hover/endpoints and calendar reasons passed');
