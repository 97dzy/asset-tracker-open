// Fresh synthetic database; no scheduler, broker orders, cloud writes or real notifications.
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
process.env.TRACKER_DB=join(mkdtempSync(join(tmpdir(),'assistant-api-')),'test.db');
process.env.HOST='127.0.0.1';
const {run,all,setSettings,db}=await import('../src/db.js');
const {createPlan,getPlan,amountForDate,listPlans}=await import('../src/dca.js');
const {toBeijingDateStr}=await import('../src/util.js');
const {planFingerprint,quotaProposal}=await import('../public/assistant-parser.js');
const {server}=await import('../server.js');
const {setPassword}=await import('../src/auth.js');
// server.js logs uncaught errors; assertions must still produce a failing exit code.
process.on('uncaughtException',()=>{process.exitCode=1;});
const today=toBeijingDateStr(),now=new Date().toISOString();
setSettings({auth_enabled:'0',dca_auto_execute:'0'});
const rows={
  '990001':{BUY:true,SGZT:'单日累计购买上限2元',SHORTNAME:'虚构天弘纳斯达克100'},
  '990002':{BUY:false,SGZT:'暂停申购',SHORTNAME:'虚构广发纳斯达克100'},
  '990003':{BUY:true,SGZT:'单日累计购买上限1000元',SHORTNAME:'虚构南方纳斯达克100'},
  '990004':{SGZT:'',SHORTNAME:'虚构缺失状态纳斯达克100'},
};
for(const [i,code] of Object.keys(rows).entries())run('INSERT INTO assets (id,market,symbol,name,currency,category,created_at) VALUES (?,\'CN_FUND\',?,?,\'CNY\',\'NASDAQ100\',?)',i+1,code,rows[code].SHORTNAME,now);
const plans=Object.keys(rows).map((code,i)=>createPlan({assetId:i+1,name:rows[code].SHORTNAME+'定投',amount:100,frequency:'DAILY',startDate:'2026-09-01'}));
run("INSERT INTO transactions (asset_id,type,trade_date,settle_date,quantity,price,amount,source,created_at) VALUES (1,'BUY','2026-09-21','2026-09-23',100,1,100,'MANUAL',?)",now);
const history=JSON.stringify(all('SELECT * FROM transactions'));
const nativeFetch=globalThis.fetch;let upstreamCalls=0;
globalThis.fetch=async(url,opts)=>{
  const u=new URL(url);
  if(u.hostname==='127.0.0.1')return nativeFetch(url,opts);
  assert.equal(u.hostname,'fundmobapi.eastmoney.com','Unexpected outbound request blocked');
  upstreamCalls++;return new Response(JSON.stringify({Datas:rows[u.searchParams.get('FCODE')]}));
};
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base=`http://127.0.0.1:${server.address().port}`;
let checks=0;
const eq=(a,b,label)=>{assert.deepEqual(a,b,label);checks++;};
async function hit(path,body){const r=await fetch(base+path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});return {status:r.status,data:await r.json()};}
const command=(id,extra={})=>({planId:id,kind:'plan_amount',amount:3,effectiveFrom:today,expected:planFingerprint(getPlan(id)),...extra});
try{
  const beforeRead=JSON.stringify(all('SELECT * FROM dca_plans'));
  const single=await hit('/api/assistant/quotas?planId='+plans[0].id);
  eq(single.status,200,'Selected-plan quota query available');
  eq(single.data.planId,plans[0].id,'Response identifies selected plan');
  eq(single.data.rows.map(r=>r.code),['990001'],'Only selected fund queried');
  eq(upstreamCalls,1,'No unrelated fund requests');
  eq(JSON.stringify(all('SELECT * FROM dca_plans')),beforeRead,'Query does not mutate plans');
  eq((await hit('/api/assistant/quotas?planId=99999')).status,400,'Missing plan does not fall back to all funds');
  eq((await hit('/api/assistant/quotas?planId=')).status,400,'Empty selected plan rejected');
  const quotas=await hit('/api/assistant/quotas');
  eq(quotas.status,200,'Quota endpoint available');
  eq(quotas.data.rows.find(q=>q.code==='990004').stale,true,'Missing BUY is unknown, never zero');
  eq(quotas.data.rows.find(q=>q.code==='990004').value,null,'Missing source never invents quota');
  const proposals=quotaProposal(listPlans(),quotas.data.rows,today);
  eq(proposals.actions.map(a=>[a.planId,a.kind,a.amount]),[[plans[0].id,'plan_amount',2],[plans[1].id,'plan_pause',undefined]],'Decrease keeps plan running, only zero pauses');
  const applied=await hit('/api/assistant/plan-actions',{actions:proposals.actions});
  eq(applied.status,200,'Confirmed quota batch applied');
  eq(applied.data.applied,2,'Two actions, one atomic batch');
  eq(getPlan(plans[0].id).status,'ACTIVE','Positive two yuan cap never pauses');
  eq(amountForDate(plans[0].id,proposals.actions[0].effectiveFrom),2,'New date gets lowered amount');
  eq(amountForDate(plans[0].id,'2026-09-21'),100,'Historical amount unchanged');
  eq(getPlan(plans[1].id).status,'PAUSED','Zero quota paused');
  eq(getPlan(plans[2].id).amount,100,'Increased quota does not enlarge plan');
  eq(JSON.stringify(all('SELECT * FROM transactions')),history,'Historical transactions byte-for-byte unchanged');
  const stale=await hit('/api/assistant/plan-actions',{actions:proposals.actions});
  eq(stale.status,400,'Repeated / changed-plan batch rejected');
  const oldFingerprint=planFingerprint(getPlan(plans[2].id));
  const atomic=await hit('/api/assistant/plan-actions',{actions:[command(plans[2].id),command(plans[3].id,{expected:'changed-on-another-device'})]});
  eq(atomic.status,400,'Conflict on any plan rejects batch');
  eq(planFingerprint(getPlan(plans[2].id)),oldFingerprint,'No partial update before failed validation');
  eq((await hit('/api/assistant/plan-actions',{actions:[command(plans[2].id,{effectiveFrom:'2026-09-30'})]})).status,400,'Retroactive changes blocked');
  eq((await hit('/api/assistant/plan-actions',{actions:[command(plans[2].id,{effectiveFrom:'2026-02-30'})]})).status,400,'Nonexistent dates blocked');
  eq((await hit('/api/assistant/plan-actions',{actions:[command(plans[2].id,{amount:0})]})).status,400,'Zero amount must be an explicit pause');
  eq((await hit('/api/assistant/plan-actions',{actions:[command(plans[2].id),command(plans[2].id)]})).status,400,'Duplicate operations blocked');
  eq((await hit('/api/assistant/plan-actions',{actions:[command(plans[2].id,{kind:'delete'})]})).status,400,'Unknown operations blocked');
  eq((await hit('/api/assistant/plan-actions',{actions:[command(plans[2].id,{kind:'plan_pause',effectiveFrom:'2099-01-01'})]})).status,400,'Future state reservations blocked');
  const pause=command(plans[2].id,{kind:'plan_pause'});
  eq((await hit('/api/assistant/plan-actions',{actions:[pause]})).status,200,'Manual pause works');
  const resume=command(plans[2].id,{kind:'plan_resume'});
  eq((await hit('/api/assistant/plan-actions',{actions:[resume]})).status,200,'Manual resume works');
  eq(JSON.stringify(all('SELECT * FROM transactions')),history,'Resume never catches up / creates trades');
  const q=quotas.data.rows.find(q=>q.code==='990003');
  eq((await hit('/api/assistant/plan-actions',{actions:[command(plans[2].id,{quotaCode:q.code,quotaFetchedAt:q.fetchedAt,amount:1000})]})).status,400,'Client cannot forge increased quota proposal');
  await hit('/api/assistant/quotas');eq(upstreamCalls,5,'Successful sources cached; failed source retried');
  setPassword('Synthetic-Assistant-Test-Only-2026');
  eq((await hit('/api/assistant/quotas')).status,401,'Quota endpoint requires login');
  eq((await hit('/api/assistant/plan-actions',{actions:[command(plans[2].id)]})).status,401,'Mutation endpoint requires login');
  console.log(`Assistant API: ${checks} checks passed; synthetic data only`);
}finally{globalThis.fetch=nativeFetch;await new Promise(resolve=>server.close(resolve));db.close();}
