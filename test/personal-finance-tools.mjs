import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const NativeDate=Date;
let clock=NativeDate.parse('2026-11-28T15:12:00Z');
globalThis.Date=class extends NativeDate{
  constructor(...args){super(...(args.length?args:[clock]));}
  static now(){return clock;}
};
process.env.TRACKER_DB=join(mkdtempSync(join(tmpdir(),'personal-finance-tools-')),'test.db');
const {run,get}=await import('../src/db.js');
const {addWalletEntry,addWalletDebt}=await import('../src/wallet.js');
const {setAccountBalance,accountBalance,setBenefitBalance}=await import('../src/wallet-finance.js');
const {previewWalletStatement,commitWalletStatement}=await import('../src/wallet-statement.js');
const {currentPersonalAssets,recordPersonalSnapshot,personalAssetHistory,cashForecast}=await import('../src/personal-finance.js');
const {returnExplanation}=await import('../src/return-explanation.js');
const {computeOverview,computeToday,portfolioCurve,addTransaction}=await import('../src/accounting.js');
const {createPlan,addAmountChange,pausePlan,forecastDcaOutflows}=await import('../src/dca.js');
const {saveSubscription}=await import('../src/subscriptions.js');
const {exportBackup,restoreBackup}=await import('../src/transfer.js');

setAccountBalance('alipay',{balance:1500,date:'2026-11-25'});
const pending=addWalletEntry({kind:'EXPENSE',category:'car_fuel',amount:330,note:'汽车加油',date:'2026-11-27',accountId:'pending'});
const generic='日期,方向,金额,摘要,流水号';
const data={accountId:'alipay',statementBalance:1170,csv:[
  '支付宝交易流水明细','交易时间,收/支,金额(元),商品说明,交易状态,交易订单号',
  '2026-11-27 10:20:00,支出,330,测试加油,交易成功,FUEL-TEST'
].join('\n')};
const preview=previewWalletStatement(data);
assert.equal(preview.rows[0].matches[0].id,pending.id);
assert.equal(preview.difference,-330);
const matching={...data,actions:[{line:3,action:'match',type:'entry',id:pending.id}]};
const result=commitWalletStatement(matching);
assert.equal(result.difference,0);
assert.equal(result.matched,1);
assert.equal(accountBalance('alipay'),117000);
assert.equal(get('SELECT COUNT(*) AS n FROM wallet_entries').n,1);
assert.equal(commitWalletStatement(matching).already,1);
assert.equal(accountBalance('alipay'),117000);
const batch={accountId:'alipay',csv:[generic,'2026-11-27,支出,28,测试餐饮,E2','2026-11-27,支出,9000,余额不足测试,E3'].join('\n'),
  actions:[{line:2,action:'create',category:'lunch'},{line:3,action:'create',category:'other'}]};
assert.throws(()=>commitWalletStatement(batch),/余额不足/);
assert.equal(get('SELECT COUNT(*) AS n FROM wallet_statement_links').n,1);
assert.equal(get('SELECT COUNT(*) AS n FROM wallet_entries').n,1);
const old={accountId:'alipay',csv:[generic,'2026-11-24,支出,12,历史测例,H1'].join('\n'),actions:[{line:2,action:'create',category:'lunch',included:true}]};
assert.equal(previewWalletStatement(old).rows[0].requiresIncluded,true);
commitWalletStatement(old);
assert.equal(accountBalance('alipay'),117000,'Historical balance-included items must not debit cash');
const multi={accountId:'alipay',csv:'交易时间,收/支,金额,支付方式,交易单号\n2026-11-27,支出,1,甲,C1\n2026-11-27,支出,1,乙,C2'};
assert.equal(previewWalletStatement(multi).methodRequired,true);
assert.equal(previewWalletStatement({...multi,method:'甲'}).rows.length,1);
assert.throws(()=>commitWalletStatement({...multi,actions:[{line:2,action:'create'}]}),/支付方式/);
const transfer={accountId:'alipay',csv:'交易时间,收/支,金额,商品,交易类型\n2026-11-27,支出,33,转至银行卡,转账'};
assert.equal(previewWalletStatement(transfer).rows[0].canCreate,false);

const date='2026-11-28',created=new Date().toISOString();
const asset=Number(run("INSERT INTO assets(market,symbol,name,currency,created_at) VALUES('CRYPTO','TESTCOIN','模拟资产','CNY',?)",created).lastInsertRowid);
run("INSERT INTO price_history(market,symbol,date,price) VALUES('CRYPTO','TESTCOIN',?,100)",date);
run("INSERT INTO quotes_cache(market,symbol,price,prev_close,quote_time,updated_at,source) VALUES('CRYPTO','TESTCOIN',100,100,?,?,'TEST')",created,created);
const before=currentPersonalAssets().value;
addTransaction({assetId:asset,type:'BUY',quantity:1,price:100,fee:0,tradeDate:date,walletAccountId:'alipay'});
assert.equal(currentPersonalAssets().value,before,'Cash-funded investment must not inflate net worth');
assert.equal(currentPersonalAssets().investment,100);
assert.equal(currentPersonalAssets().unlinkedBuys,0);
setBenefitBalance('medical',{balance:44,date,expectedBalance:0});
addWalletDebt({name:'应还账款',direction:'OWED',principal:12,startDate:date,accountId:'unlinked'});
assert.equal(currentPersonalAssets().value,before+44-12);
assert.equal(returnExplanation('today').amount,computeToday().total);
assert.equal(returnExplanation('total').amount,computeOverview().totalPnl);
const point=portfolioCurve(1,{includeTrades:false}).points[0];
assert.equal(returnExplanation('trend',date).amount,point.value-point.cost);
assert.equal(returnExplanation('trend',date).sources[0].quoteDate,date);
assert.throws(()=>returnExplanation('trend','2020-09-06'),/没有走势记录/);

const plan=createPlan({assetId:asset,name:'未来定投',amount:10,frequency:'DAILY',startDate:'2026-11-29',walletAccountId:'alipay'});
addAmountChange(plan.id,{effectiveFrom:'2026-12-01',amount:20});
run("INSERT INTO dca_executions(plan_id,planned_date,status,amount) VALUES(?,?,'AWAITING_NAV',10)",plan.id,'2026-11-30');
const paused=createPlan({assetId:asset,name:'暂停计划',amount:900,frequency:'DAILY',startDate:'2026-11-29',walletAccountId:'alipay'});
pausePlan(paused.id);
saveSubscription({name:'测试订阅',price:80,cycle:'monthly',due:'2026-12-03',auto:true,recordPayment:false});
addWalletEntry({kind:'EXPENSE',category:'other',amount:20,date,accountId:'huabei'});
const forecast=cashForecast(date);
assert.equal(forecast.end,'2026-12-27');
assert.equal(forecast.outflows.find(x=>x.date==='2026-11-29').amount,10);
assert.equal(forecast.outflows.find(x=>x.date==='2026-12-01').amount,20);
assert(!forecast.outflows.some(x=>x.date==='2026-11-30'||x.name==='暂停计划'));
assert(forecast.outflows.some(x=>x.type==='花呗'&&x.date==='2026-12-08'&&x.amount===20));
assert.equal(forecast.unassigned,100);
const us=Number(run("INSERT INTO assets(market,symbol,name,currency,created_at) VALUES('US_STOCK','HOLIDAYTEST','假期验证','USD',?)",created).lastInsertRowid);
createPlan({assetId:us,name:'休市验证计划',amount:10,frequency:'DAILY',startDate:'2026-11-25'});
const usDates=forecastDcaOutflows('2026-11-25','2026-11-30').items.filter(row=>row.name==='休市验证计划').map(row=>row.date);
assert.deepEqual(usDates,['2026-11-25','2026-11-27','2026-11-30']);
recordPersonalSnapshot();
recordPersonalSnapshot();
assert.equal(get('SELECT COUNT(*) AS n FROM personal_finance_snapshots').n,1);
clock+=86400000;
assert.equal(personalAssetHistory(30).history.length,2);
const backup=exportBackup();restoreBackup(backup);
assert.equal(get('SELECT COUNT(*) AS n FROM wallet_statement_links').n,2);
assert.equal(personalAssetHistory(30).history.length,2);
console.log('Finance tools: CSV filtering, atomic match and replay, individual returns, dated outflows and net-worth snapshots passed');
