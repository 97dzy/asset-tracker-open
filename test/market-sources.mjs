import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
process.env.TRACKER_DB=join(mkdtempSync(join(tmpdir(),'source-status-test-')),'synthetic.db');
const {marketSourceStatus}=await import('../src/market-chart.js');
const original=globalThis.fetch;let calls=0;
try{
 globalThis.fetch=async url=>{calls++;const u=String(url),rows=[[1800000000000,'100','110','90','105','10'],[1800000900000,'105','115','100','110','12']];
  if(u.includes('binance'))return Response.json(rows);
  if(u.includes('okx'))return Response.json({code:'0',data:rows});
  if(u.includes('kraken'))throw Error('synthetic outage');
  return Response.json([[1800000000,90,110,100,105,10],[1800000900,100,115,105,110,12]]);
 };
 await assert.rejects(()=>marketSourceStatus('BTC/../','15m'));
 await assert.rejects(()=>marketSourceStatus('ETHS','15m'));
 await assert.rejects(()=>marketSourceStatus('BTC','bad'));
 assert.equal(calls,0,'Invalid requests do not hit upstream');
 const [a,b]=await Promise.all([marketSourceStatus('BTC','15m'),marketSourceStatus('BTC','15m')]);
 assert.equal(a,b,'Concurrent probes share the same work');assert.equal(a.measurement,'server-http');
 assert.equal(a.sources.length,4);const binance=a.sources.find(s=>s.provider==='binance');assert(binance.available&&binance.currency==='USDT'&&Number.isFinite(binance.latencyMs));
 const kraken=a.sources.find(s=>s.provider==='kraken');assert.equal(kraken.available,false);assert.equal(kraken.latencyMs,null,'Failure is never shown as zero latency');
 const before=calls;assert.equal(await marketSourceStatus('BTC','15m'),a);assert.equal(calls,before,'Opening again within 30 seconds uses cached measurement');
 const seconds=await marketSourceStatus('ETH','1s');assert(seconds.sources.filter(s=>s.provider!=='binance').every(s=>!s.supported&&s.latencyMs===null));
 console.log('Market sources: validation, parallel/deduplicated probes, failure semantics, 30s cache and unsupported periods passed');
}finally{globalThis.fetch=original;}
