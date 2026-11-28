import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {dirname,join} from 'node:path';
import vm from 'node:vm';
import {createCloudDbAdapter as sourceAdapter} from '../src/db-cloud.js';
const bundle=process.argv[2]?readFileSync(process.argv[2],'utf8'):null;
function extract(text,name){const start=text.indexOf('function '+name+'(');assert(start>=0,name);return text.slice(start,text.indexOf('\n}',start)+2);}
const createCloudDbAdapter=bundle?(await import('data:text/javascript,'+encodeURIComponent('const __name=fn=>fn;export '+extract(bundle,'createCloudDbAdapter')))).createCloudDbAdapter:sourceAdapter;
const nativeNow=Date.now;
let clock=nativeNow(), reads=0, returnedRows=0;
Date.now=()=>clock;
function fixture(){
  const db=new DatabaseSync(':memory:');
  const schema=bundle?join(dirname(process.argv[2]),readdirSync(dirname(process.argv[2])).find(f=>f.endsWith('-schema.sql'))):new URL('../src/schema.sql',import.meta.url);
  db.exec(readFileSync(schema,'utf8'));
  db.exec('PRAGMA foreign_keys=ON');
  return {db,sql:{exec(query,...params){
    const stmt=db.prepare(query), rows=stmt.all(...params);
    if(/^\s*SELECT/i.test(query)){reads++;returnedRows+=rows.length;}
    return {toArray:()=>rows,rowsWritten:db.prepare('SELECT changes() n').get().n};
  }},transactionSync(fn){db.exec('BEGIN');try{const value=fn();db.exec('COMMIT');return value;}catch(e){db.exec('ROLLBACK');throw e;}}};
}
const store=fixture(),other=fixture(),adapter=createCloudDbAdapter();
for(const [sql,params,index] of [
  ["SELECT quantity,price,amount,fee,trade_date FROM transactions WHERE dca_plan_id=? AND type='BUY'",[1],'idx_tx_dca_type'],
  ['SELECT * FROM dca_executions WHERE planned_date>=? AND planned_date<=?',['2026-11-01','2026-11-30'],'idx_dcaex_date'],
  ["SELECT * FROM dca_executions WHERE status IN ('AWAITING_NAV','PENDING') AND transaction_id IS NULL",[],'idx_dcaex_status_date'],
])assert(store.db.prepare('EXPLAIN QUERY PLAN '+sql).all(...params).some(row=>row.detail.includes('SEARCH')&&row.detail.includes(index)),index+' replaces full-table scan');
globalThis.__ASSET_TRACKER_DB_STORAGE__=store;
const {all,get,run,tx}=adapter;
run("INSERT INTO assets(market,symbol,name,currency,created_at) VALUES('CRYPTO','BTC','BTC','USD','2026-11-14')");
run("INSERT INTO transactions(asset_id,type,trade_date,quantity,price,amount,created_at) VALUES(1,'BUY','2026-11-14',1,100,100,'2026-11-14')");
const query='SELECT * FROM assets';
const first=all(query);first[0].name='tampered';first.push({});
const before=reads;assert.equal(all(query)[0].name,'BTC');assert.equal(reads,before);
run("UPDATE assets SET name='Bitcoin' WHERE id=1");assert.equal(get(query).name,'Bitcoin');
clock+=60001;const expired=reads;all(query);assert.equal(reads,expired+1);
globalThis.__ASSET_TRACKER_DB_STORAGE__=other;assert.equal(all(query).length,0);
globalThis.__ASSET_TRACKER_DB_STORAGE__=store;assert.equal(all(query).length,1);
all('SELECT * FROM transactions');
assert.throws(()=>tx(()=>{run("UPDATE assets SET name='rollback' WHERE id=1");assert.equal(get(query).name,'rollback');throw Error('rollback');}));
assert.equal(get(query).name,'Bitcoin');
tx(()=>{run("UPDATE assets SET name='committed' WHERE id=1");assert.equal(get(query).name,'committed');});
assert.equal(get(query).name,'committed');
run("INSERT INTO settings(key,value) VALUES('auth_enabled','1')");
assert.equal(get('SELECT * FROM settings').value,'1');
run("UPDATE settings SET value='0'");assert.equal(get('SELECT * FROM settings').value,'0');
for(const q of ['SELECT * FROM quotes_cache','SELECT * FROM price_history','SELECT a.* FROM assets a JOIN transactions t ON t.asset_id=a.id','SELECT * FROM assets WHERE id IN (SELECT asset_id FROM transactions)']){
  const n=reads;all(q);all(q);assert.equal(reads,n+2,q+' must not be cached');
}
// A quote-only transaction must NOT invalidate unchanged ledger data.
all(query);const warmed=reads;
tx(()=>run("INSERT INTO price_history(market,symbol,date,price) VALUES('CRYPTO','BTC','2026-11-14',101)"));
all(query);assert.equal(reads,warmed+1,'Only last_insert_rowid is read by the write');
run('DELETE FROM assets WHERE id=1');assert.equal(all('SELECT * FROM transactions').length,0,'Cascade invalidates child reads');
// Bound parameterized entries: old keys are evicted rather than growing forever.
all(query);for(let i=0;i<70;i++)all('SELECT * FROM assets WHERE id=?',i);
const evicted=reads;all(query);assert.equal(reads,evicted+1);

// Real dashboard SQL against a synthetic SQLite ledger, no external requests.
store.db.exec("INSERT INTO assets(market,symbol,name,currency,created_at) VALUES('CRYPTO','BTC','BTC','USD','2026-11-14')");
for(let i=0;i<100;i++)run("INSERT INTO transactions(asset_id,type,trade_date,quantity,price,amount,created_at) VALUES(2,'BUY','2026-11-01',1,100,100,'2026-11-01')");
globalThis.__ASSET_TRACKER_DB_ADAPTER__=adapter;
globalThis.fetch=async()=>{throw Error('No network permitted');};
const {dashboardPayload}=await import('../src/api.js');
const quotes=await import('../src/quotes.js');
const singleQuote=bundle?vm.runInNewContext('('+extract(bundle,'getQuote')+')',{get,num:v=>Number(v)||0}):quotes.getQuote;
run("INSERT INTO quotes_cache(market,symbol,name,price,prev_close,change_pct,is_estimate,is_stale,updated_at) VALUES('CRYPTO','BTC','BTC',100,99,1,0,0,'2026-11-14')");
assert.equal(JSON.stringify(singleQuote('CRYPTO','BTC')),JSON.stringify(quotes.getQuotesMap().get('CRYPTO:BTC')));
run("UPDATE quotes_cache SET price=101 WHERE symbol='BTC'");
assert.equal(singleQuote('CRYPTO','BTC').price,101,'Individual quotes remain live');
assert.equal(singleQuote('CRYPTO','absent'),null);
function measure(cold){
  reads=0;returnedRows=0;
  for(let i=0;i<3;i++){
    clock+=cold?61000:15000;
    dashboardPayload(false);
    tx(()=>run("UPDATE price_history SET price=price+1 WHERE symbol='BTC'"));
  }
  return {selectCalls:reads,returnedRows};
}
const uncached=measure(true),cached=measure(false);
assert(cached.returnedRows<uncached.returnedRows*.7,JSON.stringify({uncached,cached}));

const source=readFileSync(process.argv[3]||new URL('../public/app.js',import.meta.url),'utf8');
const fn=source.slice(source.indexOf('function startQuotePolling()'),source.indexOf('\n}',source.indexOf('function startQuotePolling()'))+2);
const listeners={},refreshes=[];
const context=vm.createContext({Date:{now:()=>clock},document:{hidden:false,addEventListener:(k,f)=>listeners[k]=f},navigator:{onLine:true},window:{addEventListener:(k,f)=>listeners[k]=f},S:{positions:[{market:'CRYPTO',hasPosition:true}],settings:{},auth:{enabled:true,authenticated:true}},setInterval:f=>context.tick=f,refreshQuotes:()=>{refreshes.push(clock);vm.runInContext('lastAutoRefresh=Date.now()',context);}});
vm.runInContext('let pollingStarted=false,lastAutoRefresh=0;'+fn+';startQuotePolling();startQuotePolling();',context);
context.tick();const n=refreshes.length;clock+=5000;context.tick();assert.equal(refreshes.length,n);
clock+=10000;context.tick();assert.equal(refreshes.length,n+1);
context.document.hidden=true;clock+=60000;context.tick();assert.equal(refreshes.length,n+1);
context.document.hidden=false;listeners.visibilitychange();assert.equal(refreshes.length,n+2);
const curveStart=source.indexOf('async function loadCurve(');
const curveFn=source.slice(curveStart,source.indexOf('\n}',curveStart)+2);
let curveRequests=0, curveUnavailable=false;
const curveContext=vm.createContext({Date:{now:()=>clock},S:{curve:{points:[],loadedAt:clock-300000}},render:()=>{},api:async()=>{curveRequests++;if(curveUnavailable)throw Error('offline');return {points:[]};}});
vm.runInContext(curveFn,curveContext);
await curveContext.loadCurve();assert.equal(curveRequests,0,'Five-minute live polling does not reread daily history');
clock+=600000;await curveContext.loadCurve();assert.equal(curveRequests,1);
await curveContext.loadCurve({force:true});assert.equal(curveRequests,2,'Explicit refresh still updates history');
curveContext.S.curve.loadedAt=0;await curveContext.loadCurve();assert.equal(curveRequests,3,'Ledger mutation invalidation still updates history');
curveUnavailable=true;
const previousPoints=curveContext.S.curve.points;
await curveContext.loadCurve({force:true});
assert.equal(curveContext.S.curve.error,true);
assert.equal(curveContext.S.curve.points,previousPoints,'A failed refresh preserves loaded chart data');
curveContext.S.curve.loadedAt=0;
await curveContext.loadCurve();assert.equal(curveRequests,4,'Transient errors back off');
curveUnavailable=false;
await curveContext.loadCurve({force:true});assert.equal(curveRequests,5,'Manual retry bypasses backoff');
assert.equal(curveContext.S.curve.error,false);
Date.now=nativeNow;
console.log('Cloud read budget: isolation, clones, TTL, writes, cascades, rollback, quote freshness, bounded cache, visible/hidden polling passed',JSON.stringify({uncached,cached}));

// Execute the actual maintenance method with synthetic, network-free services.
const worker=bundle||readFileSync(new URL('../src/worker.js',import.meta.url),'utf8');
const start=worker.search(/  async maintenance\(\w+\)/),end=worker.indexOf('\n  async fetch(request)',start);
assert(start>=0&&end>start,'Maintenance method must be present in source or compiled bundle');
const method=worker.slice(start,end).replace(/async maintenance\((\w+)\)/,'async function maintenance($1)').replaceAll(/await import\('[^']+'\)/g,'await services()').replaceAll(/await init_[a-z_]+\(\)\.then\(\(\) => [a-z_]+\)/g,'await services()');
const calls={quotes:0,orders:0,dca:0,digest:0,snapshot:0,move:0,history:0};
let marketFailure=false, quotaFailure=false;
const memory=new Map(),mock={
  processWalletBenefits:async()=>{},
  notifyQuoteFailures:async()=>{},maybeWalletSpending:async()=>{},maybeSubscriptionReminder:async()=>{},maybeLifeReminder:async()=>{},maybeDailyDigest:async()=>calls.digest++,notifyMarketMoves:async()=>calls.move++,maybeNasdaqQuotaDigest:async()=>{},
  processFundOrders:async()=>calls.orders++,maybeScheduledAdvice:async()=>{},notifyAdviceSignals:async()=>{},checkMajorEvents:async()=>{},
};
const m=vm.createContext({Date:{now:()=>clock},Number,console:{warn(){}},isCloudQuotaError:error=>error.message==='quota',services:async()=>mock});
vm.runInContext(method,m);
const instance={ctx:{storage:{get:async k=>memory.get(k),put:async(k,v)=>memory.set(k,v)}},runtime:async()=>({
  quotes:{refreshFx:async()=>{if(quotaFailure)throw Error('quota');if(marketFailure)throw Error('offline');},refreshQuotes:async()=>{calls.quotes++;return {failed:[]};},backfillAllHistory:async()=>calls.history++},
  dca:{runDuePlans:async()=>calls.dca++},accounting:{recordSnapshot:()=>calls.snapshot++},
})};
await m.maintenance.call(instance,'regular');assert.equal(calls.quotes,1);
for(let i=0;i<5;i++){clock+=300000;delete instance.lastForegroundAt;await m.maintenance.call(instance,'regular');}
assert.equal(calls.quotes,1);assert.equal(calls.dca,6);assert.equal(calls.orders,6);assert.equal(calls.digest,6);assert.equal(calls.move,6);
clock+=300000;await m.maintenance.call(instance,'regular');assert.equal(calls.quotes,2);
clock+=300000;instance.lastForegroundAt=clock;await m.maintenance.call(instance,'regular');assert.equal(calls.quotes,3);
await m.maintenance.call(instance,'history');assert.equal(calls.history,1);
const beforeFailure={...calls};
marketFailure=true;
const partial=await m.maintenance.call(instance,'regular');
assert.equal(partial.failures.join(','),'market-inputs');
assert.equal(calls.digest,beforeFailure.digest+1,'An upstream outage does not block daily reminders');
assert.equal(calls.dca,beforeFailure.dca,'Settlement is deferred when required inputs fail');
assert.equal(calls.snapshot,beforeFailure.snapshot,'Do not snapshot after incomplete settlement');
quotaFailure=true;
await assert.rejects(m.maintenance.call(instance,'regular'),/quota/);
assert.equal(calls.digest,beforeFailure.digest+1,'An exhausted database quota stops downstream calls');
assert(worker.search(/request.headers.get\(['"]X-Ledger-Visibility['"]\)/)>worker.indexOf('!auth.isAuthenticated(req)'),'Activity is marked after authentication');
console.log('Background schedule passed: idle quotes 30 minutes, visible activity 5 minutes; settlement, scheduled notifications and history preserved');
