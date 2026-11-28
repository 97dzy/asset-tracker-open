// Dedicated holiday regressions. Temporary database, fake time, outbound blocked.
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
process.env.TRACKER_DB=join(mkdtempSync(join(tmpdir(),'tracker-holiday-')),'test.db');
const NativeDate=Date;
let clock='2026-10-01T06:00:00Z';
globalThis.Date=class extends NativeDate {
  constructor(...args){super(...(args.length?args:[clock]));}
  static now(){return new NativeDate(clock).getTime();}
};
globalThis.fetch=async()=>{throw new Error('No outbound requests in holiday test');};
const {run,get,all}=await import('../src/db.js');
const {createPlan,getPlan,updatePlan,runDuePlans,executeOccurrence,dcaSummary,awaitingNavPeriods,previewBackfill,confirmPending,pruneNonTradingExecutions}=await import('../src/dca.js');
const {isTradingDay,toBeijingDateStr}=await import('../src/util.js');
let checks=0;
const eq=(actual,expected,label)=>{assert.deepEqual(JSON.parse(JSON.stringify(actual)),expected,label);checks++;};
const asset=(market,symbol)=>Number(run('INSERT INTO assets (market,symbol,name,currency,created_at) VALUES (?,?,?,?,?)',market,symbol,'Holiday regression',market==='CRYPTO'?'USD':'CNY',new Date().toISOString()).lastInsertRowid);
const fund=asset('CN_FUND','990901'),coin=asset('CRYPTO','BTC');
const plans={};
for(const [market,id]of [['fund',fund],['coin',coin]])for(const frequency of ['DAILY','WEEKLY','MONTHLY']){
  plans[market+frequency]=createPlan({assetId:id,name:market+frequency,amount:100,frequency,weekday:4,dayOfMonth:1,startDate:'2026-10-01',mode:'AUTO_RECORD'});
}
run("INSERT INTO quotes_cache(market,symbol,name,price,prev_close,currency,quote_time,updated_at,is_stale,is_estimate) VALUES ('CRYPTO','BTC','BTC',50000,49000,'USD','2026-10-01',?,0,0)",new Date().toISOString());
const result=await runDuePlans();
eq(isTradingDay('2026-10-01'),false,'National Day closed');
eq(result.filter(r=>r.planName.startsWith('coin')).map(r=>r.status),['SUCCESS','SUCCESS','SUCCESS'],'Crypto runs across China holiday');
eq(all("SELECT * FROM transactions WHERE asset_id=?",fund).length,0,'Closed funds generate no trades');
eq(get("SELECT COUNT(*) n FROM dca_executions WHERE plan_id=?",plans.fundDAILY.id).n,0,'Daily fund has no holiday occurrence');
for(const frequency of ['WEEKLY','MONTHLY']){
 const id=plans['fund'+frequency].id;
 eq(get('SELECT status FROM dca_executions WHERE plan_id=?',id).status,'DEFERRED','Scheduled fund is deferred');
 eq(getPlan(id).next_run_at,'2026-10-08','Next displayed execution is reopening');
 eq(getPlan(id).next_planned_at,'2026-10-01','Original recurrence preserved');
 eq(get('SELECT last_run_at FROM dca_plans WHERE id=?',id).last_run_at,null,'Holiday scan is not actual execution');
 eq(previewBackfill(get('SELECT * FROM dca_plans WHERE id=?',id)).pending,0,'Backfill excludes future trade day');
}
eq(awaitingNavPeriods().length,0,'No phantom pending assets');
eq(dcaSummary().todayAmount,300,'Today scheduled amount counts crypto only');
// Model old erroneous state, preserving the same history row for audit.
run("UPDATE dca_executions SET status='AWAITING_NAV',amount=100,message='已扣款' WHERE plan_id=?",plans.fundMONTHLY.id);
await runDuePlans();
eq(get('SELECT status,amount FROM dca_executions WHERE plan_id=?',plans.fundMONTHLY.id),{status:'DEFERRED',amount:null},'Existing phantom awaiting is corrected without deleting trades');
eq(awaitingNavPeriods().length,0,'Corrected pending excluded from assets');
run("UPDATE dca_executions SET status='PENDING',price=1,quantity=100 WHERE plan_id=?",plans.fundMONTHLY.id);
assert.throws(()=>confirmPending(get('SELECT id FROM dca_executions WHERE plan_id=?',plans.fundMONTHLY.id).id),/休市期间不能确认/);checks++;
await runDuePlans();
const rawDaily=get('SELECT * FROM dca_plans WHERE id=?',plans.fundDAILY.id);
eq(executeOccurrence(rawDaily,'2026-10-01',{manual:true,price:1,priceDate:'2026-10-01'}).status,'SKIPPED','Manual bypass cannot invent a holiday daily buy');
// Before reopening, even an explicitly supplied future official NAV cannot book.
const rawMonth=get('SELECT * FROM dca_plans WHERE id=?',plans.fundMONTHLY.id);
eq(executeOccurrence(rawMonth,'2026-10-01',{price:1,priceDate:'2026-10-08'}).status,'DEFERRED','Future quote cannot book before market opens');
for(const date of ['2026-10-02','2026-10-03','2026-10-04','2026-10-05','2026-10-06','2026-10-07']){
 clock=date+'T06:00:00Z';await runDuePlans();
 eq(all('SELECT * FROM transactions WHERE asset_id=?',fund).length,0,'No holiday trades '+date);
 eq(awaitingNavPeriods().filter(r=>r.market==='CN_FUND').length,0,'No fund pending during '+date);
}
clock='2026-10-08T06:00:00Z';
run("INSERT INTO price_history(market,symbol,date,price) VALUES ('CN_FUND','990901','2026-10-08',1)");
await runDuePlans();
eq(all('SELECT trade_date FROM transactions WHERE asset_id=?',fund).map(r=>r.trade_date),['2026-10-08','2026-10-08','2026-10-08'],'Daily and deferred week/month book only reopening date');
eq(all('SELECT * FROM transactions WHERE asset_id=?',fund).length,3,'Three fund records');
await runDuePlans();
eq(all('SELECT * FROM transactions WHERE asset_id=?',fund).length,3,'Repeated scheduler is idempotent');
eq(dcaSummary(['DAILY','WEEKLY','MONTHLY'].map(f=>getPlan(plans['fund'+f].id))).todayAmount,300,'Reopening expected amount includes all three fund periods without stacking');
eq(dcaSummary().todayExecuted,3,'Execution count uses actual trading day');
eq(get("SELECT status FROM dca_executions WHERE plan_id=? AND planned_date='2026-10-08'",plans.fundWEEKLY.id).status,'SKIPPED','Overlapping weekly period is not double booked');
// Daily holidays directly protected, including compensatory weekend workdays.
eq(executeOccurrence(rawDaily,'2026-10-10',{price:1,priceDate:'2026-10-10'}).status,'SKIPPED','Working Saturday is not an exchange trading day');
const remind=createPlan({assetId:fund,name:'Holiday remind',amount:100,frequency:'WEEKLY',weekday:4,startDate:'2026-10-01',mode:'REMIND'});
await runDuePlans();
eq(get("SELECT COUNT(*) n FROM dca_executions WHERE plan_id=? AND status='PENDING'",remind.id).n,1,'Remind overlap also generates only one confirmation');
const pending=get("SELECT id FROM dca_executions WHERE plan_id=? AND status='PENDING'",remind.id);
eq(confirmPending(pending.id).ok,true,'Deferred remind confirms after reopening');
eq(get('SELECT trade_date FROM transactions WHERE dca_plan_id=?',remind.id).trade_date,'2026-10-08','Manual confirmation uses effective trade date');
clock='2026-10-01T06:00:00Z';
const changed=createPlan({assetId:fund,name:'Reschedule deferred',amount:100,frequency:'MONTHLY',dayOfMonth:1,startDate:'2026-10-01'});
executeOccurrence(get('SELECT * FROM dca_plans WHERE id=?',changed.id),'2026-10-01');
eq(getPlan(changed.id).deferredUntil,'2026-10-08','New deferred plan is visible');
updatePlan(changed.id,{dayOfMonth:15});
eq(get('SELECT status FROM dca_executions WHERE plan_id=?',changed.id).status,'SKIPPED','Changed schedule clears stale deferral');
eq(getPlan(changed.id).next_run_at,'2026-10-15','Changed schedule no longer displays old deferral');
const linked=createPlan({assetId:fund,name:'Linked history preservation',amount:100,frequency:'MONTHLY',dayOfMonth:1,startDate:'2026-10-01'});
const transaction=get('SELECT id FROM transactions WHERE asset_id=? LIMIT 1',fund);
run("INSERT INTO dca_executions(plan_id,planned_date,status,amount,transaction_id) VALUES (?,'2026-10-01','AWAITING_NAV',100,?)",linked.id,transaction.id);
const txCount=get('SELECT COUNT(*) n FROM transactions').n;
pruneNonTradingExecutions();
eq(get('SELECT transaction_id FROM dca_executions WHERE plan_id=?',linked.id).transaction_id,transaction.id,'Reconciliation preserves linked execution');
eq(get('SELECT COUNT(*) n FROM transactions').n,txCount,'No real transaction deleted by reconciliation');
const {addTransaction}=await import('../src/accounting.js');
const {planSettleDateFix}=await import('../src/settle-fix.js');
// Unknown calendar must not be interpreted as a weekday purchase, even with a price.
const future=createPlan({assetId:fund,name:'Unknown2027',amount:100,frequency:'DAILY',startDate:'2027-01-01'});
clock='2027-01-01T06:00:00Z';
const futureRaw=get('SELECT * FROM dca_plans WHERE id=?',future.id);
const beforeUnknown=get('SELECT COUNT(*) n FROM transactions').n;
eq(executeOccurrence(futureRaw,'2027-01-01',{price:1,priceDate:'2027-01-01'}).status,'DEFERRED','Unknown calendar cannot book a priced period');
eq(get('SELECT amount FROM dca_executions WHERE plan_id=?',future.id).amount,null,'Unknown year has no cash debit');
eq(get('SELECT COUNT(*) n FROM transactions').n,beforeUnknown,'No unknown-year transaction');
eq(getPlan(future.id).next_run_at,null,'No guessed next execution');
eq(Boolean(getPlan(future.id).calendarWarning),true,'Unknown-year warning visible');
eq(dcaSummary([getPlan(future.id)]).todayAmount,0,'No guessed unknown-year expected amount');
assert.throws(()=>addTransaction({assetId:fund,type:'BUY',tradeDate:'2027-01-01',quantity:10,price:1}),/日历尚未核验/);checks++;
assert.throws(()=>addTransaction({assetId:fund,type:'BUY',tradeDate:'2027-01-01',settleDate:'2027-02-30',quantity:10,price:1}),/确认日期/);checks++;
assert.throws(()=>addTransaction({assetId:fund,type:'BUY',tradeDate:'2027-01-01',settleDate:'2026-12-31',quantity:10,price:1}),/不能早于/);checks++;
clock='2026-10-01T16:30:00Z';
const us=asset('US_STOCK','AAPL');
const usPlan=createPlan({assetId:us,name:'US exchange calendar',amount:100,frequency:'DAILY',startDate:'2026-10-01'});
run("INSERT INTO quotes_cache(market,symbol,name,price,prev_close,currency,quote_time,updated_at,is_stale,is_estimate) VALUES ('US_STOCK','AAPL','AAPL',10,9,'USD','2026-10-01T16:30:00Z',?,0,0)",new Date().toISOString());
eq(executeOccurrence(get('SELECT * FROM dca_plans WHERE id=?',usPlan.id),'2026-10-01').status,'SUCCESS','US trades during CN holiday using NY quote date, not Beijing Oct2');
eq(get('SELECT trade_date FROM transactions WHERE dca_plan_id=?',usPlan.id).trade_date,'2026-10-01','US transaction uses exchange date');
eq(executeOccurrence(get('SELECT * FROM dca_plans WHERE id=?',usPlan.id),'2026-12-25',{price:10}).status,'SKIPPED','US holiday not mainland weekday');
const hk=asset('HK_STOCK','00700');
const hkPlan=createPlan({assetId:hk,name:'HK no phantom cash',amount:100,frequency:'DAILY',startDate:'2026-10-02'});
clock='2026-10-02T02:00:00Z';
eq(executeOccurrence(get('SELECT * FROM dca_plans WHERE id=?',hkPlan.id),'2026-10-02').status,'PENDING','Missing direct-stock quote does not invent deducted fund money');
eq(get('SELECT amount FROM dca_executions WHERE plan_id=?',hkPlan.id).amount,null,'Missing stock quote no cash counted');
eq(planSettleDateFix([{id:999,market:'CN_FUND',source:'IMPORT',name:'Explicit import',trade_date:'2026-09-24',settle_date:'2026-09-25'}]).length,0,'Explicit imported dates never rewritten by coincidence');
eq(planSettleDateFix([{id:999,market:'US_STOCK',source:'DCA',name:'Stock',trade_date:'2026-09-24',settle_date:'2026-09-25'}]).length,0,'Stock settlement not fund share-confirmation migration');
eq(planSettleDateFix([{id:999,market:'CN_FUND',source:'DCA',name:'Unknown year',trade_date:'2027-01-01',settle_date:'2027-01-04'}]).length,0,'Unknown calendars cannot rewrite real transactions');
const linkedBefore=get('SELECT COUNT(*) n FROM transactions').n;
executeOccurrence(get('SELECT * FROM dca_plans WHERE id=?',linked.id),'2026-10-01',{price:1,priceDate:'2026-10-08'});
eq(get('SELECT COUNT(*) n FROM transactions').n,linkedBefore,'Retry of linked nonterminal period cannot double-book');
console.log(`Holiday DCA: ${checks} checks passed; holidays, foreign markets, unknown coverage, confirmations and idempotency.`);

clock='2026-11-26T07:00:00Z';
const {fundOrderSchedule}=await import('../src/fund-order-auto.js');
for(const symbol of ['000043','017641','021000','000834','019736','016452','018043','040046','270042']){
  const fundId=asset('CN_FUND',symbol);
  const plan=createPlan({assetId:fundId,name:symbol,amount:50,frequency:'DAILY',startDate:'2026-11-26',mode:'AUTO_RECORD'});
  const raw=get('SELECT * FROM dca_plans WHERE id=?',plan.id);
  const instrument=get('SELECT * FROM assets WHERE id=?',fundId);
  assert.match(getPlan(plan.id).calendarWarning,/公告暂停定投/);
  assert.equal(previewBackfill(raw).pending,0);
  const suspension=executeOccurrence(raw,'2026-11-26');
  assert.match(suspension.message,/公告暂停定投/);
  assert.equal(suspension.status,'SKIPPED');
  assert.throws(()=>fundOrderSchedule({application_date:'2026-11-26',application_time:'14:00'},instrument),/公告暂停申购/);
  assert.equal(fundOrderSchedule({application_date:'2026-11-27',application_time:'14:00'},instrument).tradeDate,'2026-11-27');
  assert.equal(get('SELECT COUNT(*) n FROM wallet_movements WHERE note LIKE ?', '%'+symbol+'%').n,0);
  assert.equal(get('SELECT COUNT(*) n FROM transactions WHERE asset_id=?',fundId).n,0);
}
