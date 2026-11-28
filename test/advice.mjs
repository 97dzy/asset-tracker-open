import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ema,rsi,atr,adviceTarget,closedBars,closedHours,completedDate,analyzeSeries,applyExposure,PROFILES } from '../src/advice-engine.js';

let checks=0;
const equal=(a,b)=>{assert.deepEqual(a,b);checks++;};
const ok=v=>{assert.ok(v);checks++;};
equal(ema([1,2,3,4,5],3),[null,null,2,3,4]);
equal(rsi(new Array(30).fill(100)).at(-1),50);
equal(rsi(Array.from({length:30},(_,i)=>i+1)).at(-1),100);
equal(rsi(Array.from({length:30},(_,i)=>100-i)).at(-1),0);
equal(atr(Array(20).fill({open:100,high:102,low:98,close:100})),4);
equal(atr(Array(20).fill({close:100})),null);
ok(Math.abs(rsi([44.34,44.09,44.15,43.61,44.33,44.83,45.10,45.42,45.84,46.08,45.89,46.03,45.61,46.28,46.28])[14]-70.4641350211)<1e-8);
const crypto=adviceTarget({market:'CRYPTO',symbol:'BTC',name:'比特币',category:'BTC'});
const nasdaq=adviceTarget({market:'CN_FUND',symbol:'018043',name:'纳指',category:'NASDAQ100'});
equal(nasdaq.symbol,'^NDX');
equal(adviceTarget({market:'US_STOCK',symbol:'AAPL',name:'苹果',category:'NASDAQ100'}).symbol,'AAPL');
equal(completedDate(new Date('2026-10-02T00:00:00Z'),'CN_FUND'),'2026-09-30');
equal(completedDate(new Date('2026-07-03T20:00:00Z'),'US_STOCK'),'2026-07-02');
equal(completedDate(new Date('2026-11-27T17:59:00Z'),'US_STOCK'),'2026-11-25');
equal(completedDate(new Date('2026-11-27T18:00:00Z'),'US_STOCK'),'2026-11-27');
equal(completedDate(new Date('2026-06-01T19:59:00Z'),'US_STOCK'),'2026-05-29');
equal(completedDate(new Date('2026-06-01T20:00:00Z'),'US_STOCK'),'2026-06-01');
equal(completedDate(new Date('2026-12-01T20:59:00Z'),'US_STOCK'),'2026-11-30');
equal(completedDate(new Date('2026-12-01T21:00:00Z'),'US_STOCK'),'2026-12-01');
equal(completedDate(new Date('2029-06-01T21:00:00Z'),'US_STOCK'),null);
equal(completedDate(new Date('2026-10-02T04:00:00Z'),'CRYPTO'),'2026-10-01');
const now=new Date('2026-10-02T08:00:00Z');
function series(prices,date='2026-10-01') {
  const end=Date.parse(date+'T00:00:00Z')/1000;
  const hours=Array.from({length:100},(_,i)=>100+Math.sin(i)*1.5);
  for(let i=0;i<8;i++)hours.push(hours.at(-1)*.998);
  for(let i=0;i<8;i++)hours.push(hours.at(-1)*1.002);
  const boundary=now.getTime()/1000,scale=prices.at(-1)/hours.at(-1);
  return {bars:prices.map((close,i)=>({time:end-(prices.length-1-i)*86400,close})),kind:'candles',source:'ISOLATED_TEST',currency:'USDT',adjusted:true,
    hourlyBars:hours.map((close,i)=>({time:boundary-(hours.length-i)*3600,close:close*scale,volume:100})),hourlySource:'ISOLATED_HOUR',hourlyUpdatedAt:now.toISOString()};
}
const flat=series(Array(600).fill(100));
const notClosed={...flat,bars:[...flat.bars,{time:Date.parse('2026-10-02T00:00Z')/1000,close:1}]};
equal(closedBars(notClosed,crypto,now).bars.at(-1).close,100);
equal(analyzeSeries(flat,crypto,now).tier,'watch');
equal(analyzeSeries({...flat,hourlyBars:[]},crypto,now).tier,'unavailable');
equal(analyzeSeries({...flat,hourlyStale:true},crypto,now).tier,'unavailable');
equal(analyzeSeries({...flat,hourlyUpdatedAt:'2026-10-02T07:59:59Z'},crypto,now).tier,'unavailable');
equal(analyzeSeries({...flat,hourlyBars:flat.hourlyBars.slice(0,-1)},crypto,now).tier,'unavailable');
equal(analyzeSeries({...flat,hourlyBars:flat.hourlyBars.filter((_,i)=>i!==100)},crypto,now).tier,'unavailable');
equal(closedHours([...flat.hourlyBars,{time:now.getTime()/1000,close:1},{time:now.getTime()/1000-60,close:1}],now).length,flat.hourlyBars.length);
equal(analyzeSeries({...flat,stale:true},crypto,now).tier,'unavailable');
equal(analyzeSeries(series([100,90]),crypto,now).tier,'unavailable');
equal(analyzeSeries(series(Array.from({length:600},(_,i)=>1000*Math.exp(-i*.006))),crypto,now).tier,'avoid');
const old=analyzeSeries(series(Array(600).fill(100),'2026-09-29'),crypto,now);
equal(old.tier,'unavailable');
const fund=adviceTarget({market:'CN_FUND',symbol:'008749',name:'科技',category:'TECH'});
const f=analyzeSeries({...series(Array(600).fill(100),'2026-09-30'),kind:'nav',adjusted:false},fund,now);
equal(f.tier,'watch'); ok(f.risks.some(r=>r.includes('复权')));
equal(analyzeSeries(null,adviceTarget({market:'CN_FUND',symbol:'000001',name:'债券',category:'BOND'}),now).tier,'manual');
// Find deterministic, genuinely low-volatility correction/recovery series.
// Do not stub the decision: the same engine must produce a positive AND reject
// it when stale or unadjusted, without portfolio concentration vetoes.
let candidate=null;
for(const fall of [.008,.010,.012]) for(const bounce of [.002,.004,.006]) {
  const prices=Array.from({length:570},(_,i)=>100+i*.05+Math.sin(i)*1.5);
  for(let i=0;i<22;i++) prices.push(prices.at(-1)*(1-fall+(i%2 ? .004 : -.004)));
  for(let i=0;i<8;i++) prices.push(prices.at(-1)*(1+bounce+(i%2 ? .002 : -.002)));
  const test=analyzeSeries(series(prices),crypto,now);
  if(test.tier==='ready') candidate={test,prices};
}
ok(candidate);
const volumeData=series(candidate.prices);
volumeData.hourlyBars.at(-1).volume=20;
equal(analyzeSeries(volumeData,crypto,now).tier,'watch');
equal(analyzeSeries({...series(candidate.prices),hourlyBars:series(candidate.prices).hourlyBars.map(b=>({...b,volume:null}))},crypto,now).tier,'watch');
const liveHour=series(candidate.prices);
liveHour.hourlyBars.at(-1).close*=.94;
equal(analyzeSeries(liveHour,crypto,now).tier,'avoid');
equal(analyzeSeries(series(candidate.prices),crypto,now).priceAsOf,now.toISOString());
equal(analyzeSeries({...series(candidate.prices),stale:true},crypto,now).tier,'unavailable');
const p={assetId:1,hasPosition:true,market:'CRYPTO',marketValueBase:100,pendingAmountBase:0};
const q={assetId:2,hasPosition:true,market:'CN_FUND',marketValueBase:900,pendingAmountBase:0};
equal(applyExposure(candidate.test,crypto,[p],[p,q]).tier,'ready');
equal(applyExposure(candidate.test,crypto,[p],[p]).tier,'ready');
equal(applyExposure(candidate.test,crypto,[p],[p,{...q,priceMissing:true}]).tier,'ready');
equal(applyExposure(candidate.test,crypto,[p],[p,{...p,assetId:3,marketValueBase:200},q]).tier,'ready');
equal(applyExposure(candidate.test,crypto,[{...p,pendingAmountBase:100}],[{...p,pendingAmountBase:100},q]).weight,200/1100*100);
ok(!applyExposure(candidate.test,crypto,[p],[p]).risks.some(r=>/集中度|仓位/.test(r)));
equal(applyExposure({...candidate.test,tier:'trial'},crypto,[p],[p]).tier,'trial');
equal(applyExposure({...candidate.test,tier:'avoid'},crypto,[p],[p]).tier,'avoid');
for(const profile of Object.keys(PROFILES)){
  equal(applyExposure(candidate.test,{...crypto,profile},[p],[p]).tier,'ready');
  equal(PROFILES[profile].cap,undefined);
}
ok(PROFILES.CRYPTO.dip>PROFILES.DIVIDEND.dip);

// Integration always uses a new temp database and injected providers. No real
// account, server scheduler, external request, trade or push is involved.
const directory=mkdtempSync(join(tmpdir(),'advice-test-'));
process.env.TRACKER_DB=join(directory,'isolated.db');
const {run,all,db,setSettings}=await import('../src/db.js');
const {getAdvice,groupsFor,loadAdviceSeries,scheduledAdviceSlot,maybeScheduledAdvice,refreshDailyAdvice,adviceSlot,due}=await import('../src/advice.js');
try {
  setSettings({auth_enabled:'0',dca_auto_execute:'0'});
  equal((await getAdvice({now})).items.length,0);
  for (const [id,symbol,category] of [[1,'018043','NASDAQ100'],[2,'270042','NASDAQ100'],[3,'000001','BOND']]) {
    run('INSERT INTO assets(id,market,symbol,name,currency,category,created_at) VALUES (?,?,?,?,?,?,?)',id,'CN_FUND',symbol,'ISOLATED '+symbol,'CNY',category,now.toISOString());
    run("INSERT INTO transactions(asset_id,type,trade_date,settle_date,quantity,price,amount,created_at) VALUES (?,'BUY','2026-09-01','2026-09-02',10,100,1000,?)",id,now.toISOString());
  }
  equal((await getAdvice({now})).items.length,2);
  equal((await getAdvice({now})).items[0].members.length,2);
  let requests=0;
  const loader=async()=>{requests++;return {...flat,currency:'USD'};};
  const initial=all('SELECT * FROM transactions');
  const [a,b]=await Promise.all([getAdvice({assetId:1,now,loader}),getAdvice({assetId:2,now,loader})]);
  equal(requests,1); equal(a.item.key,b.item.key);
  equal((await getAdvice({assetId:1,now,refresh:true,loader})).item.analyzedAt,now.toISOString());
  equal(requests,1);
  await getAdvice({assetId:1,now:new Date(now.getTime()+3600000),loader}); equal(requests,1);
  const failure=await getAdvice({assetId:1,now:new Date(now.getTime()+3600000),refresh:true,loader:async()=>{throw new Error('offline');}});
  equal(failure.item.tier,'watch'); ok(failure.item.metrics);
  const nextClose=new Date('2026-10-02T21:05:00Z');
  const unavailable=await getAdvice({assetId:1,now:nextClose,loader:async()=>{throw new Error('offline');}});
  equal(unavailable.item.tier,'unavailable');ok(unavailable.item.metrics);
  equal((await getAdvice({now:nextClose})).items[0].tier,'unavailable');
  const retry=await getAdvice({assetId:1,now:new Date(nextClose.getTime()+60000),loader});equal(requests,1);equal(retry.item.tier,'unavailable');
  equal((await getAdvice({assetId:3,now,loader})).item.tier,'manual'); equal(requests,1);
  equal(all('SELECT * FROM transactions'),initial);
  equal(adviceSlot(nasdaq,now),'close:2026-10-01');
  equal(adviceSlot(crypto,now),scheduledAdviceSlot(now));
  equal(scheduledAdviceSlot(new Date('2026-10-02T00:24:00Z')),scheduledAdviceSlot(new Date('2026-10-02T00:59:59Z')));
  ok(scheduledAdviceSlot(new Date('2026-10-02T01:00:00Z'))!==scheduledAdviceSlot(new Date('2026-10-02T00:59:59Z')));
  equal(due(a.item,nasdaq,now),false);equal(due(a.item,nasdaq,nextClose),true);
  let daily=0;
  const refresh=async()=>{daily++;return {updated:1};};
  await Promise.all([maybeScheduledAdvice({now,refresh}),maybeScheduledAdvice({now,refresh})]); equal(daily,1);
  await maybeScheduledAdvice({now,refresh}); equal(daily,2);
  await assert.rejects(()=>maybeScheduledAdvice({now:new Date('2026-10-03T00:25:00Z'),refresh:async()=>{throw new Error('offline');}})); checks++;
  await maybeScheduledAdvice({now:new Date('2026-10-03T00:25:00Z'),refresh});equal(daily,3);
  // Repeated scheduler checks do not reload a completed close.
  const before=requests;
  await refreshDailyAdvice({now,loader});
  await refreshDailyAdvice({now:new Date(now.getTime()+1800000),loader});equal(requests,before+1);
  run("INSERT INTO assets(id,market,symbol,name,currency,category,created_at) VALUES (4,'CRYPTO','BTC','ISOLATED BTC','USD','BTC',?)",now.toISOString());
  run("INSERT INTO transactions(asset_id,type,trade_date,settle_date,quantity,price,amount,created_at) VALUES (4,'BUY','2026-09-01','2026-09-01',1,100,100,?)",now.toISOString());
  let hourlyRequests=0;
  const hourlyLoader=async()=>{hourlyRequests++;return flat;};
  await getAdvice({assetId:4,now,loader:hourlyLoader});
  await getAdvice({assetId:4,now:new Date(now.getTime()+1800000),refresh:true,loader:hourlyLoader});equal(hourlyRequests,1);
  await getAdvice({assetId:4,now:new Date(now.getTime()+3600000),loader:hourlyLoader});equal(hourlyRequests,2);
  await getAdvice({assetId:4,now:new Date(now.getTime()+3660000),loader:hourlyLoader});equal(hourlyRequests,2);
  await getAdvice({assetId:4,now:new Date(now.getTime()+3900000),loader:hourlyLoader});equal(hourlyRequests,3);
  await assert.rejects(()=>getAdvice({assetId:99,now,loader})); checks++;
  equal(groupsFor([{...p,symbol:'BTC',name:'BTC',category:'BTC',hasPosition:false,marketValueBase:0}]).length,0);
  // Rebuild dividend-aware series from official daily returns, not the NAV gap.
  const nativeFetch=globalThis.fetch;
  globalThis.fetch=async()=>new Response('var Data_netWorthTrend = '+JSON.stringify([
    {x:Date.parse('2026-09-28T00:00:00+08:00'),y:2,equityReturn:0},
    {x:Date.parse('2026-09-29T00:00:00+08:00'),y:1,equityReturn:0},
    {x:Date.parse('2026-09-30T00:00:00+08:00'),y:1.01,equityReturn:1},
  ])+';');
  try {
    const adjusted=await loadAdviceSeries(fund,now);
    equal(adjusted.adjusted,true); equal(adjusted.bars.map(b=>b.close),[1,1,1.01]);
  } finally {globalThis.fetch=nativeFetch;}
  console.log(`Advice: ${checks} assertions passed (isolated DB: ${directory}).`);
} finally { db.close(); }
