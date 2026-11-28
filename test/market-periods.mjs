import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PERIODS,PERIOD_GROUPS,periodSpec,periodAllowed,barBucket,providerInterval} from '../public/market-periods.js';
assert.equal(PERIODS.length,23);
assert.deepEqual(PERIOD_GROUPS.map(g=>g.keys.length),[4,8,6,2,1,2]);
assert.deepEqual(periodSpec('45m'),{type:'minute',span:45});
assert.equal(periodSpec('bogus'),null);
for(const market of ['INDEX','US_STOCK','HK_STOCK','CN_STOCK','CN_FUND'])assert.equal(periodAllowed(market,'1s'),false);
assert.ok(periodAllowed('CRYPTO','1s'));
assert.equal(periodAllowed('CN_FUND','12h'),false);assert.ok(periodAllowed('CN_FUND','3mo'));
const ts=d=>Date.parse(d)/1000;
assert.equal(barBucket(ts('2026-11-01'),'1wk'),ts('2026-10-26'));
assert.equal(barBucket(ts('2026-11-01'),'3mo'),ts('2026-10-01'));
assert.equal(barBucket(ts('2026-02-28'),'1mo'),ts('2026-02-01'));
assert.equal(providerInterval('binance','45m'),'15m');
assert.equal(providerInterval('binance','3mo'),'1M');
assert.equal(providerInterval('kraken','3d'),1440);
assert.equal(providerInterval('yahoo','6h'),'60m');
assert.equal(providerInterval('yahoo','5s'),null);
// Generator is copied into static exports using toString; it must run standalone.
const text=readFileSync(new URL('../tools/ui-preview.mjs',import.meta.url),'utf8');
const generator=text.slice(text.indexOf('function syntheticChart('),text.indexOf('\nasync function api('));
const synthetic=Function(`return (${generator})`)();
for(const [key] of PERIODS) {
  const bars=synthetic('CRYPTO','BTC',key,Date.parse('2026-10-31')).bars;
  assert.equal(bars.length,320);assert.ok(bars.every((b,i)=>i===0||b.time>bars[i-1].time));
  if(key.endsWith('mo'))assert.ok(bars.every(b=>new Date(b.time*1000).getUTCDate()===1));
}
assert.throws(()=>synthetic('US_STOCK','AAPL','1s'));
assert.throws(()=>synthetic('CN_FUND','008749','1h'));
console.log('market-periods: grouped intervals, market restrictions, provider mapping and standalone preview passed');
