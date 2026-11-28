// Entirely isolated ledger, frozen time and blocked upstream. Never sends notifications.
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
process.env.TRACKER_DB=join(mkdtempSync(join(tmpdir(),'holiday-state-')),'isolated.db');
const NativeDate=Date;let clock='2026-10-01T06:00:00Z';
globalThis.Date=class extends NativeDate{constructor(...a){super(...(a.length?a:[clock]));}static now(){return new NativeDate(clock).getTime();}};
globalThis.fetch=async()=>{throw new Error('Network blocked');};
const {run,get,all,db}=await import('../src/db.js');
const {createPlan,pausePlan,executeOccurrence,runDuePlans,confirmPending,pruneNonTradingExecutions,awaitingNavPeriods}=await import('../src/dca.js');
const {elapsedTradingDays}=await import('../src/util.js');
let checks=0;const eq=(a,b)=>{assert.deepEqual(JSON.parse(JSON.stringify(a)),b);checks++;};
function fixture(extra={}){
  const symbol='999'+String(checks).padStart(3,'0'),market=extra.market||'CN_FUND';
  const id=Number(run('INSERT INTO assets(market,symbol,name,currency,created_at) VALUES (?,?,?,?,?)',market,symbol,extra.name||'隔离基金','CNY',new Date().toISOString()).lastInsertRowid);
  const plan=createPlan({assetId:id,amount:100,frequency:'WEEKLY',weekday:4,startDate:'2026-10-01',...extra});
  return {id,plan,raw:()=>get('SELECT * FROM dca_plans WHERE id=?',plan.id)};
}
function clear(){for(const table of ['dca_executions','transactions','dca_amount_changes','dca_plans','assets','quotes_cache','price_history'])run('DELETE FROM '+table);}
try{
  eq(elapsedTradingDays('2026-09-30','2026-10-08','CN_FUND'),1);
  // Seed both old phantom awaiting rows, preserving originals for audit.
  clock='2026-10-08T06:00:00Z';let f=fixture();
  for(const d of ['2026-10-01','2026-10-08'])run("INSERT INTO dca_executions(plan_id,planned_date,status,amount,fee) VALUES (?,?,'AWAITING_NAV',100,.12)",f.plan.id,d);
  eq(pruneNonTradingExecutions(),1);eq(pruneNonTradingExecutions(),0);
  eq(all('SELECT planned_date,status,amount,fee FROM dca_executions ORDER BY planned_date'),[
    {planned_date:'2026-10-01',status:'AWAITING_NAV',amount:100,fee:.12},{planned_date:'2026-10-08',status:'SKIPPED',amount:100,fee:.12}]);
  eq(awaitingNavPeriods().length,1);eq(awaitingNavPeriods()[0].amountBase,99.88);
  eq(awaitingNavPeriods()[0].overdueDays,0);eq(awaitingNavPeriods()[0].date,'2026-10-08');
  executeOccurrence(f.raw(),'2026-10-01',{price:1,priceDate:'2026-10-08'});
  eq(all('SELECT * FROM transactions').length,1);eq(get('SELECT trade_date FROM transactions').trade_date,'2026-10-08');
  eq(get('SELECT fee FROM transactions').fee,.12);eq(pruneNonTradingExecutions(),0);
  eq(executeOccurrence(f.raw(),'2026-10-01',{price:1,priceDate:'2026-10-08'}).message,'该期已执行，跳过');
  eq(all('SELECT * FROM transactions').length,1);
  // Preserve genuine transactions; never delete two real linked buys automatically.
  clear();f=fixture();
  for(const d of ['2026-10-01','2026-10-08']){
    const t=Number(run("INSERT INTO transactions(asset_id,type,trade_date,settle_date,quantity,price,amount,fee,source,created_at) VALUES (?,'BUY','2026-10-08','2026-10-09',100,1,100,0,'DCA',?)",f.id,new Date().toISOString()).lastInsertRowid);
    run("INSERT INTO dca_executions(plan_id,planned_date,status,transaction_id) VALUES (?,?,'SUCCESS',?)",f.plan.id,d,t);
  }
  eq(pruneNonTradingExecutions(),0);eq(all('SELECT * FROM transactions').length,2);
  run("UPDATE dca_executions SET status='PENDING' WHERE planned_date='2026-10-01'");
  assert.throws(()=>confirmPending(get("SELECT id FROM dca_executions WHERE planned_date='2026-10-01'").id),/已有交易关联/);checks++;
  eq(all('SELECT * FROM transactions').length,2);
  // Old pending reminders cannot double-book via the manual confirmation endpoint.
  clear();f=fixture();
  for(const d of ['2026-10-01','2026-10-08'])run("INSERT INTO dca_executions(plan_id,planned_date,status,amount,price,quantity,fee) VALUES (?,?,'PENDING',100,1,100,0)",f.plan.id,d);
  const pending=all('SELECT id FROM dca_executions ORDER BY planned_date');
  eq(confirmPending(pending[1].id).status,'SKIPPED');eq(all('SELECT * FROM transactions').length,0);
  eq(confirmPending(pending[0].id).ok,true);eq(all('SELECT * FROM transactions').length,1);
  // Cancel future, unpaid deferrals when paused before the effective trading date.
  clear();clock='2026-10-01T06:00:00Z';f=fixture();eq(executeOccurrence(f.raw(),'2026-10-01').status,'DEFERRED');
  clock='2026-10-02T06:00:00Z';pausePlan(f.plan.id);
  clock='2026-10-08T06:00:00Z';await runDuePlans();
  eq(get('SELECT status FROM dca_executions').status,'SKIPPED');eq(all('SELECT * FROM transactions').length,0);
  // Already awaiting cash must settle even if a plan was paused subsequently.
  clear();clock='2026-10-08T06:00:00Z';f=fixture({startDate:'2026-10-08'});
  eq(executeOccurrence(f.raw(),'2026-10-08').status,'AWAITING_NAV');pausePlan(f.plan.id);
  eq(executeOccurrence(f.raw(),'2026-10-08',{price:1,priceDate:'2026-10-08'}).status,'SUCCESS');
  eq(all('SELECT * FROM transactions').length,1);
  // Ended plans also retain already awaiting periods until their NAV arrives.
  clear();clock='2026-10-08T06:00:00Z';f=fixture({startDate:'2026-10-08',endDate:'2026-10-08'});
  eq(executeOccurrence(f.raw(),'2026-10-08').status,'AWAITING_NAV');
  await runDuePlans();
  run('INSERT INTO price_history(market,symbol,date,price) SELECT market,symbol,?,1 FROM assets WHERE id=?','2026-10-08',f.id);
  clock='2026-10-09T06:00:00Z';await runDuePlans();
  eq(get('SELECT status FROM dca_executions').status,'SUCCESS');eq(all('SELECT * FROM transactions').length,1);
  // Soft stale-NAV alert never makes cash disappear after a timeout.
  clear();clock='2026-10-08T06:00:00Z';f=fixture({frequency:'DAILY',startDate:'2026-05-06'});
  run("INSERT INTO dca_executions(plan_id,planned_date,status,amount,fee) VALUES (?,'2026-05-06','AWAITING_NAV',100,0)",f.plan.id);
  eq(executeOccurrence(f.raw(),'2026-05-06',{allowApprox:false}).status,'AWAITING_NAV');
  eq(awaitingNavPeriods()[0].amountBase,100);
  // Offshore stock end/pause dates follow its exchange, not Beijing's midnight.
  clear();clock='2026-10-08T16:30:00Z';f=fixture({market:'US_STOCK',frequency:'DAILY',startDate:'2026-10-08',endDate:'2026-10-08'});
  run('INSERT INTO price_history(market,symbol,date,price) SELECT market,symbol,?,1 FROM assets WHERE id=?','2026-10-08',f.id);
  const usResult=await runDuePlans();eq(usResult.some(row=>row.status==='ENDED'),false);eq(get('SELECT trade_date FROM transactions').trade_date,'2026-10-08');
  f=fixture({market:'US_STOCK',frequency:'DAILY',startDate:'2026-10-08'});
  pausePlan(f.plan.id);eq(f.raw().paused_at,'2026-10-08');
  // Cross-year unknown calendar cannot create shares or phantom awaiting funds.
  clear();clock='2026-12-31T06:00:00Z';f=fixture({name:'隔离QDII纳斯达克',frequency:'DAILY',startDate:'2026-12-31'});
  eq(executeOccurrence(f.raw(),'2026-12-31',{price:1}).status,'DEFERRED');eq(awaitingNavPeriods().length,0);
  eq(all('SELECT * FROM transactions').length,0);
  run("UPDATE dca_executions SET status='AWAITING_NAV',amount=100,fee=.12 WHERE plan_id=?",f.plan.id);
  eq(executeOccurrence(f.raw(),'2026-12-31',{price:1}).status,'AWAITING_NAV');
  eq(awaitingNavPeriods().length,1);eq(awaitingNavPeriods()[0].amountBase,99.88);
  eq(awaitingNavPeriods()[0].expectedSettleDate,null);eq(Boolean(awaitingNavPeriods()[0].calendarWarning),true);
  eq(get('SELECT fee FROM dca_executions').fee,.12);eq(all('SELECT * FROM transactions').length,0);
  console.log(`Holiday pending state: ${checks} assertions passed; no production data or real notifications.`);
}finally{db.close();globalThis.Date=NativeDate;}
