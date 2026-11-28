// Regression for the previously diagnosed holiday overlap; temporary ledger only.
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
process.env.TRACKER_DB=join(mkdtempSync(join(tmpdir(),'diagnose-holiday-pending-')),'isolated.db');
const NativeDate=Date,clock='2026-10-08T06:00:00Z';
globalThis.Date=class extends NativeDate{constructor(...args){super(...(args.length?args:[clock]));}static now(){return new NativeDate(clock).getTime();}};
globalThis.fetch=async()=>{throw new Error('External network disabled');};
const {run,get,all,db}=await import('../src/db.js');
const {createPlan,executeOccurrence,awaitingNavPeriods}=await import('../src/dca.js');
const {addBusinessDays}=await import('../src/util.js');
try{
  const asset=Number(run("INSERT INTO assets(market,symbol,name,currency,created_at) VALUES ('CN_FUND','999900','隔离周四基金','CNY',?)",new Date().toISOString()).lastInsertRowid);
  const plan=createPlan({assetId:asset,amount:100,frequency:'WEEKLY',weekday:4,startDate:'2026-10-01'});
  const raw=get('SELECT * FROM dca_plans WHERE id=?',plan.id);
  const deferred=executeOccurrence(raw,'2026-10-01');
  const normal=executeOccurrence(raw,'2026-10-08');
  const waiting=awaitingNavPeriods();
  assert.equal(deferred.status,'AWAITING_NAV');assert.equal(normal.status,'SKIPPED');
  assert.equal(waiting.length,1);assert.equal(all('SELECT * FROM transactions').length,0);
  assert.equal(addBusinessDays('2026-09-30',2,'CN_FUND'),'2026-10-09');
  assert.equal(waiting[0].date,'2026-10-08');assert.equal(waiting[0].plannedDate,'2026-10-01');assert.equal(waiting[0].overdueDays,0);
  assert.equal(waiting[0].expectedSettleDate,'2026-10-09');
  console.log('Holiday overlap regression passed: one pending period, correct effective/expected dates, no false overdue.');
}finally{db.close();globalThis.Date=NativeDate;}
