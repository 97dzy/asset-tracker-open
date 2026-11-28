// Isolated synthetic ledger and injected transport; never reads a seed or real DB.
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
process.env.TRACKER_DB = join(mkdtempSync(join(tmpdir(),'audit5-data-')), 'test.db');
globalThis.fetch = async () => { throw Error('External transport prohibited'); };
const {run,get,all,setSetting,getSettings} = await import('../src/db.js');
const {importPositions,exportBackup,restoreBackup} = await import('../src/transfer.js');
const {createPlan,executeOccurrence,runDuePlans,clearPriceMapCache} = await import('../src/dca.js');
const {handleApi} = await import('../src/api.js');
const {addTransaction} = await import('../src/accounting.js');
const csv = 'market,symbol,name,quantity,avgCost,tradeDate\nCRYPTO,BTC,Synthetic,1,10,2026-01-01\nCRYPTO,BTC,Synthetic,1,10,2026-01-01';
const options = {dryRun:false,idempotencyKey:'batch_1'};
assert.equal(importPositions(csv, options).transactions,2);
assert.equal(all('SELECT * FROM transactions').length,2,'Identical real rows survive');
assert.equal(importPositions(csv, options).replayed,true);
assert.equal(all('SELECT * FROM transactions').length,2,'Exact retry is a no-op');
assert.throws(()=>importPositions(csv+'\nCRYPTO,BTC,Synthetic,1,20,2026-01-01',options),/不同导入内容/);
importPositions(csv,{...options,idempotencyKey:'batch_2'});
assert.equal(all('SELECT * FROM transactions').length,4,'Another explicit batch is a new purchase');
importPositions(csv,{dryRun:false});
assert.equal(all('SELECT * FROM transactions').length,6,'Legacy additions remain additive');
run("CREATE TRIGGER audit5_fail_tx BEFORE INSERT ON transactions BEGIN SELECT RAISE(ABORT,'synthetic failure'); END");
assert.throws(()=>importPositions(csv,{...options,idempotencyKey:'rollback'}),/synthetic failure/);
assert.equal(get("SELECT * FROM meta WHERE key='position_import:rollback'"),null);
assert.equal(all('SELECT * FROM transactions').length,6);
run('DROP TRIGGER audit5_fail_tx');
assert.equal(importPositions(csv,{...options,idempotencyKey:'rollback'}).transactions,2);
assert.equal(importPositions(csv.replaceAll('2026-01-01','2999-01-01'),{dryRun:true}).invalid,2);
const backup=exportBackup();
restoreBackup(backup);
assert.equal(all("SELECT * FROM meta WHERE key GLOB 'position_import:*'").length,0,'Restore invalidates receipts from the replaced ledger');

const btc=get("SELECT * FROM assets WHERE symbol='BTC'");
assert.throws(()=>addTransaction({assetId:btc.id,type:'BUY',quantity:1,price:10,tradeDate:'2999-01-01'}),/未来成交日期/);
for (const method of ['GET','POST','HEAD','OPTIONS','']) {
  await assert.rejects(()=>handleApi({method:'POST'},{},new URL(`http://synthetic/api/health?_method=${method}`)),/仅支持/);
}
await assert.rejects(()=>handleApi({method:'POST',headers:{'content-type':'application/json'},webRequest:new Request('http://synthetic/api/assets/999999',{method:'POST',body:'{}'})},
  {},new URL('http://synthetic/api/assets/999999?_method=DELETE')),error=>error.status===404,
  'Supported POST DELETE override dispatches to the resource handler');
const plan=createPlan({assetId:btc.id,name:'Synthetic',amount:100,frequency:'DAILY',startDate:'2026-10-30'});
const snapshot=get('SELECT * FROM dca_plans WHERE id=?',plan.id);
run("UPDATE dca_plans SET status='PAUSED',paused_at='2026-10-30' WHERE id=?",plan.id);
assert.equal(executeOccurrence(snapshot,'2026-10-30',{price:10,now:new Date('2026-10-30T12:00:00Z')}).status,'DEFERRED');
assert.equal(all('SELECT * FROM dca_executions').length,0,'Stale snapshot cannot create any execution');
run('DELETE FROM dca_plans WHERE id=?',plan.id);
assert.equal(executeOccurrence(snapshot,'2026-10-30',{price:10}).status,'DEFERRED');

// Exercise the actual await boundary: edit while official price history loads.
const fund=Number(run("INSERT INTO assets(market,symbol,name,currency,created_at) VALUES('CN_FUND','000001','Synthetic fund','CNY',?)",new Date().toISOString()).lastInsertRowid);
const fundPlan=createPlan({assetId:fund,name:'Await race',amount:100,frequency:'DAILY',startDate:'2026-10-30'});
let priceFetches=0;
globalThis.fetch=async()=>{
  priceFetches++;
  run("UPDATE dca_plans SET status='PAUSED',paused_at='2026-10-30',next_run_at=NULL WHERE id=?",fundPlan.id);
  return new Response('var Data_netWorthTrend = [{"x":1793289600000,"y":1}];');
};
clearPriceMapCache();
await runDuePlans(new Date('2026-10-30T12:00:00Z'));
assert.ok(priceFetches>0);
assert.equal(all('SELECT * FROM dca_executions WHERE plan_id=?',fundPlan.id).length,0);
assert.equal(all('SELECT * FROM transactions WHERE asset_id=?',fund).length,0);
assert.equal(get('SELECT * FROM dca_plans WHERE id=?',fundPlan.id).status,'PAUSED');

async function clear(body={}) {
  let output;
  const req={method:'POST',headers:{'content-type':'application/json'},webRequest:new Request('http://synthetic/api/demo/clear',{method:'POST',body:JSON.stringify(body)})};
  const res={writeHead(){},end(text){output=JSON.parse(text);}};
  await handleApi(req,res,new URL('http://synthetic/api/demo/clear'));
  return output;
}
await assert.rejects(()=>clear({confirm:'CLEAR_ALL_DATA'}),/不是示例模式/);
setSetting('demo_data','1');
await assert.rejects(()=>clear(),/明确确认/);
assert.ok(all('SELECT * FROM assets').length);
run("INSERT INTO dca_amount_changes(plan_id,effective_from,amount,created_at) VALUES(?,?,?,?)",fundPlan.id,'2026-10-30',100,new Date().toISOString());
run("INSERT INTO manual_fund_orders(asset_id,application_date,application_time,gross_amount,status,created_at,updated_at) VALUES(?,?,?,?,'DEDUCTED',?,?)",fund,'2026-10-30','10:00',100,new Date().toISOString(),new Date().toISOString());
run("CREATE TRIGGER audit5_fail_clear BEFORE DELETE ON assets BEGIN SELECT RAISE(ABORT,'synthetic clear failure'); END");
await assert.rejects(()=>clear({confirm:'CLEAR_ALL_DATA'}),/synthetic clear failure/);
assert.equal(all('SELECT * FROM manual_fund_orders').length,1,'Delete failure rolls back dependents');
assert.equal(getSettings().demo_data,'1');
run('DROP TRIGGER audit5_fail_clear');
assert.equal((await clear({confirm:'CLEAR_ALL_DATA'})).cleared,true);
for(const table of ['manual_fund_orders','dca_amount_changes','dca_executions','dca_plans','transactions','assets']) assert.equal(all(`SELECT * FROM ${table}`).length,0,table);
assert.equal(getSettings().demo_data,'0');
assert.equal(all("SELECT * FROM meta WHERE key GLOB 'position_import:*'").length,0);
console.log('audit5 data: explicit replay, rollback, future import, await pause/delete and guarded complete clear passed');
