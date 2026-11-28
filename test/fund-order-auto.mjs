// Fake clock + isolated ledger. Never touches an owner ledger or real providers.
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
process.env.TRACKER_DB=join(mkdtempSync(join(tmpdir(),'fund-order-auto-')),'test.db');
const NativeDate=Date;let clock='2026-10-20T06:00:00Z';
globalThis.Date=class extends NativeDate{constructor(...args){super(...(args.length?args:[clock]));}static now(){return new NativeDate(clock).getTime();}};
let upstreamRows=[],networkCalls=0,releaseNav=null,delay=false;
globalThis.fetch=async()=>{
  networkCalls++;if(delay)await new Promise(resolve=>{releaseNav=resolve;});
  return new Response(`var Data_netWorthTrend=${JSON.stringify(upstreamRows.map(r=>({x:NativeDate.parse(r.date+'T00:00:00Z')-8*3600000,y:r.price})))};`);
};
const db=await import('../src/db.js');
const orders=await import('../src/fund-orders.js');
const {fundOrderSchedule,describeFundOrder,processFundOrders}=await import('../src/fund-order-auto.js');
const {computeOverview}=await import('../src/accounting.js');
const {addTransaction}=await import('../src/accounting.js');
let sequence=0;
function asset(name='测试A股基金'){
  sequence++;const symbol=String(990000+sequence),id=Number(db.run("INSERT INTO assets(market,symbol,name,currency,created_at) VALUES('CN_FUND',?,?,'CNY',?)",symbol,name,new Date().toISOString()).lastInsertRowid);
  return db.get('SELECT * FROM assets WHERE id=?',id);
}
function create(a,extra={}){return orders.createFundOrder({assetId:a.id,grossAmount:100,fee:0,deducted:true,applicationDate:'2026-10-15',applicationTime:'14:59',...extra});}
const raw=id=>db.get('SELECT * FROM manual_fund_orders WHERE id=?',id);
const count=id=>db.get('SELECT COUNT(*) AS n FROM transactions WHERE asset_id=?',id).n;
function nav(a,date,price,estimate=0){db.run('INSERT OR REPLACE INTO price_history(market,symbol,date,price,is_estimate) VALUES(?,?,?,?,?)','CN_FUND',a.symbol,date,price,estimate);}
function idle(){db.run("UPDATE manual_fund_orders SET auto_confirm=0 WHERE status='DEDUCTED'");}
const cn=asset(),us=asset('南方纳斯达克100(QDII)');
assert.deepEqual(fundOrderSchedule({application_date:'2026-10-15',application_time:'14:59'},cn),{tradeDate:'2026-10-15',settleDate:'2026-10-16'});
assert.deepEqual(fundOrderSchedule({application_date:'2026-10-15',application_time:'15:00'},cn),{tradeDate:'2026-10-16',settleDate:'2026-10-19'});
assert.equal(fundOrderSchedule({application_date:'2026-10-16',application_time:'15:01'},cn).tradeDate,'2026-10-19');
assert.equal(fundOrderSchedule({application_date:'2026-10-17',application_time:'10:00'},cn).tradeDate,'2026-10-19');
assert.equal(fundOrderSchedule({application_date:'2026-09-30',application_time:'15:00'},cn).tradeDate,'2026-10-08');
assert.equal(fundOrderSchedule({application_date:'2026-09-24',application_time:'15:00'},cn).tradeDate,'2026-09-28');
assert.equal(fundOrderSchedule({application_date:'2026-10-15',application_time:'14:59'},us).settleDate,'2026-10-19');
assert.throws(()=>fundOrderSchedule({application_date:'2026-07-03',application_time:'12:00'},us),/海外休市/);
assert.throws(()=>fundOrderSchedule({application_date:'2027-01-04',application_time:'10:00'},cn),/日历/);
const rate=create(cn,{fee:null,feeRate:0.15});assert.equal(raw(rate).fee,0.15);assert.equal(raw(rate).fee_rate,0.15);
idle();
const pending=create(us,{fee:1});nav(us,'2026-10-14',99);nav(us,'2026-10-15',2,1);
assert.equal(describeFundOrder(raw(pending)).state,'WAIT_NAV');
await processFundOrders({fetchMissing:false});assert.equal(count(us.id),0,'Estimate and previous NAV cannot book');
nav(us,'2026-10-15',2);
await Promise.all([processFundOrders({fetchMissing:false}),processFundOrders({fetchMissing:false})]);
assert.equal(count(us.id),1);assert.equal(raw(pending).status,'CONFIRMED');
const trade=db.get('SELECT * FROM transactions WHERE id=?',raw(pending).transaction_id);
assert.equal(trade.quantity,49.5);assert.equal(trade.price,2);assert.equal(trade.fee,1);assert.equal(trade.trade_date,'2026-10-15');assert.equal(trade.settle_date,'2026-10-19');assert.match(trade.note,/非平台回执/);
await processFundOrders({fetchMissing:false});assert.equal(count(us.id),1,'A changed NAV does not rebook a confirmed order');
const unknown=create(cn,{fee:null});nav(cn,'2026-10-15',2);
assert.equal(describeFundOrder(raw(unknown)).state,'WAIT_FEE');await processFundOrders({fetchMissing:false});assert.equal(count(cn.id),0);
orders.updateFundOrder(unknown,{feeRate:0});await processFundOrders({fetchMissing:false});assert.equal(raw(unknown).status,'CONFIRMED');
const notPaid=create(cn,{deducted:false});assert.equal(describeFundOrder(raw(notPaid)).state,'WAIT_DEBIT');
const noAuto=create(cn,{autoConfirm:false});await processFundOrders({fetchMissing:false});assert.equal(raw(noAuto).status,'DEDUCTED');
const next=asset('纳斯达克100 QDII'),wait=create(next,{applicationDate:'2026-10-19'});nav(next,'2026-10-19',2);
assert.equal(describeFundOrder(raw(wait)).state,'WAIT_SETTLEMENT');await processFundOrders({fetchMissing:false});assert.equal(count(next.id),0,'A NAV alone does not settle early');
idle();const remote=asset(),auto=create(remote);upstreamRows=[{date:'2026-10-15',price:2.5}];
await processFundOrders();assert.equal(raw(auto).status,'CONFIRMED');assert.equal(db.get('SELECT quantity FROM transactions WHERE id=?',raw(auto).transaction_id).quantity,40);
const raced=asset(),cancelled=create(raced);delay=true;
const run=processFundOrders();await new Promise(resolve=>setImmediate(resolve));assert.ok(releaseNav);
orders.cancelFundOrder(cancelled,{refundConfirmed:true});releaseNav();await run;assert.equal(count(raced.id),0,'Cancelled during provider fetch must not book');delay=false;
const missing=asset(),missingId=create(missing);upstreamRows=[];
await processFundOrders();const before=networkCalls;await processFundOrders();assert.equal(networkCalls,before,'Missing NAV retry is throttled');assert.equal(raw(missingId).status,'DEDUCTED');
const stale=asset(),staleId=create(stale);nav(stale,'2026-10-15',2);const prior=raw(staleId);
orders.updateFundOrder(staleId,{fee:2});await assert.rejects(()=>orders.confirmFundOrder(staleId,{automatic:true,expectedUpdatedAt:prior.updated_at,quantity:50,price:2,fee:0,tradeDate:'2026-10-15',settleDate:'2026-10-16'}),/设置已变化/);
assert.ok(computeOverview().totalValue>0);
idle();const duplicate=asset();nav(duplicate,'2026-10-15',1);
addTransaction({assetId:duplicate.id,type:'BUY',quantity:100,price:1,fee:0,tradeDate:'2026-10-15',settleDate:'2026-10-16'});
const duplicateOrder=create(duplicate);await processFundOrders({fetchMissing:false});assert.equal(count(duplicate.id),1);assert.match(raw(duplicateOrder).auto_message,/可能已手动入账/);
idle();const repeated=asset();nav(repeated,'2026-10-15',1);const first=create(repeated),second=create(repeated);
await processFundOrders({fetchMissing:false});assert.equal(count(repeated.id),2,'Two distinct purchases of the same amount remain two distinct linked orders');
assert.notEqual(raw(first).transaction_id,raw(second).transaction_id);
console.log('Auto fund orders: cutoff, holidays, exact official NAV, fees, T+N, rate, remote fetch, races and idempotency passed');
