import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const app=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const css=readFileSync(new URL('../public/styles.css',import.meta.url),'utf8');
const terminalCss=readFileSync(new URL('../public/terminal-theme.css',import.meta.url),'utf8');
const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const ctx=vm.createContext({});
const colorStart=app.indexOf('function wbAllocationColor('),colorEnd=app.indexOf('function wbAllocation(',colorStart);
assert.ok(colorStart>=0&&colorEnd>colorStart,'Semantic color helper is bounded before the allocation renderer');
vm.runInContext(app.slice(colorStart,colorEnd)+';globalThis.color=wbAllocationColor;',ctx);
const keys=['NASDAQ100','SP500','BTC','ETH','DIVIDEND','GOLD','TECH','CONSUMER','MEDICAL','FINANCE','BOND','CN_BROAD','HK','OTHER'];
assert.equal(new Set(keys.map(ctx.color)).size,14,'User-requested category colors remain distinct and stable');
for(const key of [...keys,'MEDICAL','OTHER','__proto__','constructor','',null,'<unsafe>']){
  assert.match(ctx.color(key),/^var\(--allocation-tone-(?:[0-9]|1[0-3])\)$/);
  assert.equal(ctx.color(key),ctx.color(key));
}
ctx.S={positions:[{assetId:1,market:'CRYPTO',symbol:'BTC',category:'BTC',name:'BTC',categoryLabel:'BTC',marketValueBase:100,hasPosition:true}]};
ctx.num=v=>Number(v)||0;ctx.holdingShortName=p=>p.symbol;
assert.equal(vm.runInContext("wbAllocationSegments('holdings')[0].color",ctx),vm.runInContext("wbAllocationSegments('categories')[0].color",ctx),'Both views use the same semantic identity');
assert.match(css,/\.wb-allocation-detail \.seg button\[aria-pressed="true"\] \{[^}]*border-bottom-color: var\(--ink\)/,'Popup selection keeps a visible active underline');
assert.match(terminalCss,/\.tl-header \{[^}]*background:var\(--bg\)/);
assert.match(terminalCss,/\.terminal-shell \.wb-nav \{[^}]*flex-direction:row/);
assert.match(terminalCss,/\.tl-brand>span \{[^}]*var\(--tl-number\)/);
assert.ok(html.indexOf('./terminal-theme.css')>html.indexOf('./styles.css'),'Terminal theme loads after the shared styles');
assert.match(terminalCss,/html\[data-theme="dark"\] \{[^}]*--bg:#000;[^}]*--accent:#ffad21;/,'Dark terminal uses black surfaces and amber controls');
assert.match(css,/@container\(max-width:560px\)[\s\S]*?\.pc-readout strong\{font-size:20px/,'Narrow chart containers get readable two-column summaries instead of shrinking three figures');
for(const key of ['value','cost']){
  assert.ok(css.includes(`.pc-end-label.pc-${key}{color:var(--pc-${key})}`)&&css.includes(`.pc-point-label.pc-${key}{color:var(--pc-${key})}`),`${key} endpoint and moving amounts match the series color`);
}
assert.ok(!/\[data-inspecting="true"\]\s+\.pc-end-label\s*\{[^}]*opacity\s*:\s*0/.test(css),'Latest endpoint amounts remain visible while inspecting history');
console.log('Taste polish: stable semantic tones, safe fallback, theme-matched navigation and tablet readout rules passed');
