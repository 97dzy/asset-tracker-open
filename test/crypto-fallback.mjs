import assert from 'node:assert/strict';
import {hedgedSources} from '../src/crypto-fallback.js';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let backups=0;
assert.equal(await hedgedSources([async()=>({ok:true,name:'primary'}),async()=>{backups++;return {ok:true};}],v=>v.ok,{delay:10,timeout:100}).then(v=>v.name),'primary');
await sleep(20);assert.equal(backups,0,'Healthy primary avoids extra requests');
const started=Date.now();
const result=await hedgedSources([()=>new Promise(()=>{}),async()=>({ok:true,name:'backup'})],v=>v.ok,{delay:10,timeout:100});
assert.equal(result.name,'backup');assert(Date.now()-started<90,'Hung primary does not hold fallback');
assert.equal(await hedgedSources([async()=>{throw Error('offline');},async()=>({ok:false}),async()=>({ok:true,name:'third'})],v=>v.ok,{delay:30,timeout:150}).then(v=>v.name),'third');
await assert.rejects(()=>hedgedSources([async()=>{throw Error('offline');}],()=>true,{timeout:50}),/offline/);
await assert.rejects(()=>hedgedSources([()=>new Promise(()=>{})],()=>true,{timeout:20}),/超时/);
// Real parser contracts, no network or financial state.
const {cryptoBars}=await import('../src/crypto-chart.js');
const original=globalThis.fetch;
try{
 globalThis.fetch=async (url,options)=>{
   assert.equal(options.cache,'no-store','Realtime upstream bypasses intermediary fetch cache');
   if(String(url).includes('binance'))throw Error('Blocked exchange origin');
   if(String(url).includes('okx'))return new Response(JSON.stringify({code:'0',data:[[1767225660000,'11','13','10','12','3'],[1767225600000,'10','12','9','11','2']]}));
   throw Error('Unexpected source');
 };
 const normalizeBars=rows=>rows.sort((a,b)=>a.time-b.time);
 const d=await cryptoBars('BTC','1m',{normalizeBars,aggregateBars:rows=>rows});
 assert.equal(d.source,'OKX · USDT');assert.equal(d.currency,'USDT');assert.equal(d.bars.at(-1).close,12);assert.equal(d.liveProvider,'okx','Matching candle source advertises streaming capability, not connected state');
 const pinned=await cryptoBars('BTC','1m',{normalizeBars,aggregateBars:rows=>rows,provider:'okx'});assert.equal(pinned.liveProvider,'okx');
 await assert.rejects(()=>cryptoBars('BTC','1m',{normalizeBars,aggregateBars:rows=>rows,provider:'binance'}),/Blocked/,'Pinned source must not silently mix another venue');
 await assert.rejects(()=>cryptoBars('BTC','1m',{normalizeBars,aggregateBars:rows=>rows,avoid:['binance','okx','kraken','coinbase']}),/冷却/);
 await assert.rejects(()=>cryptoBars('BTC','1m',{normalizeBars,aggregateBars:rows=>rows,avoid:['binance','okx']}),/Unexpected/,'Unhealthy source is not selected again');
}finally{globalThis.fetch=original;}
console.log('Crypto fallback: primary, stalled/failed primary, multiple failures, deadline and OKX candle contract passed');
