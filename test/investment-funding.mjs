import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const dir=mkdtempSync(join(tmpdir(),'investment-funding-'));
process.env.TRACKER_DB=join(dir,'test.db');
const NativeDate=Date, fixtureNow=NativeDate.parse('2026-11-19T13:00:00Z');
globalThis.Date=class extends NativeDate {
  constructor(...args) { super(...(args.length?args:[fixtureNow])); }
  static now() { return fixtureNow; }
};
const {get,run}=await import('../src/db.js');
const {toBeijingDateStr}=await import('../src/util.js');
const {nextOpenDate}=await import('../src/trading-calendar.js');
const {accountBalance,setAccountBalance}=await import('../src/wallet-finance.js');
const {addTransaction,deleteTransaction}=await import('../src/accounting.js');
const {previewTransaction}=await import('../src/transaction-preview.js');
const {createFundOrder,markFundOrderDeducted,confirmFundOrder,cancelFundOrder}=await import('../src/fund-orders.js');
const {createPlan,executeOccurrence,updatePlan,confirmPending}=await import('../src/dca.js');
const today=toBeijingDateStr(), at=new Date().toISOString();
const before=new Date(Date.parse(today)-86400000).toISOString().slice(0,10);
const add=(market,symbol,currency)=>Number(run('INSERT INTO assets(market,symbol,name,currency,created_at) VALUES(?,?,?,?,?)',market,symbol,symbol,currency,at).lastInsertRowid);
const stock=add('CN_STOCK','600001','CNY'), crypto=add('CRYPTO','BTC','USD'), fund=add('CN_FUND','123456','CNY');
const balance=()=>accountBalance('alipay');
try {
  setAccountBalance('alipay',{balance:1000,date:before});
  const buy={assetId:stock,type:'BUY',quantity:100,price:2,fee:3,tradeDate:today,walletAccountId:'alipay'};
  assert.equal(previewTransaction(buy).walletDebit.amount,203);
  const trade=addTransaction(buy);
  assert.equal(balance(),79700);
  assert.throws(()=>addTransaction({...buy,price:100}),/余额不足/);
  assert.equal(get('SELECT count(*) AS n FROM transactions').n,1);
  deleteTransaction(trade.id);
  assert.equal(balance(),100000);

  assert.throws(()=>addTransaction({...buy,assetId:crypto,quantity:1,price:10}),/汇率/);
  run("INSERT OR REPLACE INTO fx_rates(base,quote,rate,updated_at) VALUES('USD','CNY',7,?)",at);
  const cryptoTrade=addTransaction({...buy,assetId:crypto,quantity:1,price:10,fee:0});
  assert.equal(balance(),93000);
  deleteTransaction(cryptoTrade.id);

  const make=extra=>createFundOrder({assetId:fund,walletAccountId:'alipay',grossAmount:100,fee:0,applicationDate:today,applicationTime:'10:15',...extra});
  const application=make({requestId:'order-app-1'});
  assert.equal(balance(),100000);
  markFundOrderDeducted(application);
  markFundOrderDeducted(application);
  assert.equal(balance(),90000);
  const confirmed=await confirmFundOrder(application,{quantity:50,price:2,tradeDate:today,settleDate:today});
  assert.equal(balance(),90000);
  deleteTransaction(confirmed.id);
  assert.equal(balance(),100000);
  const refund=make({requestId:'order-app-2',deducted:true});
  assert.equal(make({requestId:'order-app-2',deducted:true}),refund);
  assert.throws(()=>cancelFundOrder(refund),/退款/);
  cancelFundOrder(refund,{refundConfirmed:true});
  assert.equal(balance(),100000);

  const plan = createPlan({assetId:crypto,amount:20,frequency:'DAILY',startDate:before,walletAccountId:'alipay'});
  const raw=id=>get('SELECT * FROM dca_plans WHERE id=?',id);
  const execute=(id,day,extra={})=>executeOccurrence(raw(id),day,{manual:true,now:new Date(day+'T11:00:00Z'),price:2,priceSource:'fixture',priceDate:day,...extra});
  assert.equal(execute(plan.id,before).status,'SUCCESS');
  assert.equal(balance(),100000,'Historical periods are not retroactively deducted');
  assert.equal(execute(plan.id,today).status,'SUCCESS');
  assert.equal(execute(plan.id,today).status,'SUCCESS');
  assert.equal(balance(),86000,'Successful period debits exactly once in CNY');

  const due=nextOpenDate(today,'CN_FUND');
  const navPlan=createPlan({assetId:fund,amount:100,frequency:'DAILY',startDate:due,walletAccountId:'alipay'});
  assert.equal(execute(navPlan.id,due,{price:null}).status,'AWAITING_NAV');
  assert.equal(execute(navPlan.id,due,{price:null}).status,'AWAITING_NAV');
  assert.equal(balance(),76000,'Pending NAV debits once');
  updatePlan(navPlan.id,{walletAccountId:null});
  assert.equal(execute(navPlan.id,due).status,'SUCCESS');
  assert.equal(balance(),76000,'NAV confirmation retains the original debit even after unlinking');

  const remind=createPlan({assetId:crypto,amount:10,frequency:'DAILY',startDate:today,mode:'REMIND',walletAccountId:'alipay'});
  assert.equal(execute(remind.id,today,{manual:false}).status,'PENDING');
  assert.equal(balance(),76000);
  const waiting=get('SELECT id FROM dca_executions WHERE plan_id=?',remind.id);
  confirmPending(waiting.id);
  assert.equal(balance(),69000);
  assert.throws(()=>confirmPending(waiting.id),/已有交易/);
  assert.equal(get('SELECT count(*) AS n FROM wallet_entries').n,0,'Investments are separate from ordinary expenses');
  const {exportBackup,restoreBackup}=await import('../src/transfer.js');
  const backup=exportBackup();
  assert.equal(backup.tables.dca_plans.find(x=>x.id===plan.id).wallet_account_id,'alipay');
  assert(backup.tables.wallet_movements.some(x=>x.reference_type==='investment'));
  restoreBackup(backup);
  assert.equal(balance(),69000,'Restoring a full backup keeps the cash deductions');
  assert.equal(raw(plan.id).wallet_account_id,'alipay');

  const {addWalletEntry,walletDayDetails,walletSnapshot,deleteWalletEntry}=await import('../src/wallet.js');
  const {payHuabeiBill,accountSnapshot,huabeiBills}=await import('../src/wallet-finance.js');
  setAccountBalance('canteen',{date:before,balance:100});
  const meal=addWalletEntry({kind:'EXPENSE',category:'canteen',amount:20,date:today});
  assert.equal(meal.accountId,'canteen');
  assert.equal(accountBalance('canteen'),8000);
  const charge=addWalletEntry({kind:'EXPENSE',category:'canteen',amount:45,date:today,accountId:'huabei'});
  assert.equal(accountBalance('canteen'),8000,'Explicit account overrides canteen default');
  assert.deepEqual(huabeiBills(),[{month:'2026-11',outstanding:45,dueDate:'2026-12-08'}]);
  const cash=accountSnapshot().total;
  const repay={month:'2026-11',accountId:'alipay',amount:30,date:today,requestId:'huabei-test-0001'};
  payHuabeiBill(repay);
  payHuabeiBill(repay);
  assert.equal(accountSnapshot().total,cash-30);
  assert.equal(huabeiBills()[0].outstanding,15);
  assert.throws(()=>deleteWalletEntry(charge.id),/已有还款/);
  assert.throws(()=>payHuabeiBill({...repay,amount:16,requestId:'huabei-test-0002'}),/超过/);
  assert.equal(walletSnapshot(today.slice(0,7)).summary.expense,65,'Repayment does not duplicate spending');

  const defaultPlan=createPlan({assetId:fund,amount:30,frequency:'DAILY',startDate:today});
  assert.equal(defaultPlan.walletAccountName,'支付宝');
  const alipayBefore=balance();
  assert.equal(execute(defaultPlan.id,today,{price:null}).status,'AWAITING_NAV');
  assert.equal(balance(),alipayBefore-3000);
  const period=walletDayDetails(today);
  assert.equal(period.investmentTotal,340,'All confirmed DCA and funded pending NAV combined');
  assert.equal(period.total,405);
  assert.equal(execute(defaultPlan.id,today).status,'SUCCESS');
  assert.equal(walletDayDetails(today).investmentTotal,340,'Confirmation does not double-count the same debit');
  const chart=walletSnapshot(today.slice(0,7));
  assert.equal(chart.daily.find(d=>d.date===today).expense,405);
  assert.equal(chart.currentTotals.todayExpense,405);
  const optOut=createPlan({assetId:fund,amount:10,frequency:'DAILY',startDate:today,walletAccountId:null});
  assert.equal(execute(optOut.id,today).status,'SUCCESS');
  assert.equal(balance(),alipayBefore-3000,'Explicit opt-out disables default debit');
  const legacy=createPlan({assetId:fund,amount:25,frequency:'DAILY',startDate:today,walletAccountId:null});
  assert.equal(execute(legacy.id,today,{price:null}).status,'AWAITING_NAV');
  assert.equal(walletDayDetails(today).investmentTotal,375,'Legacy paid NAV is visible without a wallet debit');
  assert.equal(balance(),alipayBefore-3000,'Showing legacy NAV must not debit the wallet');
  const exactFund=add('CN_FUND','123457','CNY');
  const exactPlan=createPlan({assetId:exactFund,amount:50,feeRate:.15,frequency:'DAILY',startDate:today,walletAccountId:null});
  const {computePositions,portfolioCurve,pendingDetails}=await import('../src/accounting.js');
  const {dcaStats}=await import('../src/dca.js');
  const beforeCash=balance(), beforeSpend=walletDayDetails(today).investmentTotal;
  const result=execute(exactPlan.id,today,{price:2.2});
  assert.equal(result.invested,50,'Rounded fund shares do not lower the recorded debit');
  const order=get('SELECT * FROM transactions WHERE id=?',result.transactionId);
  assert(Math.round((order.quantity*order.price+order.fee)*100)/100<50,'Reproduces a rounded cash mismatch');
  assert.equal(dcaStats(exactPlan.id).invested,50);
  assert.equal(walletDayDetails(today).investmentTotal-beforeSpend,50);
  assert.equal(balance(),beforeCash,'Reporting and explicit opt-out do not post cash movements');
  const pending=pendingDetails().items.find(x=>x.id===order.id);
  if(pending){
    assert.equal(pending.grossAmountBase,50);
    assert(pending.amountBase<50 && pending.feeBase>0);
  }
  // Normalize a v1.8.97 backup based on the original execution, not its rounded shares.
  run('UPDATE transactions SET amount=? WHERE id=?',49.98,order.id);
  const older=exportBackup();
  restoreBackup(older);
  assert.equal(get('SELECT amount FROM transactions WHERE id=?',order.id).amount,50);
  assert.equal(walletDayDetails(today).investmentTotal-beforeSpend,50);
  assert.equal(balance(),beforeCash);
  assert.equal(dcaStats(exactPlan.id).invested,50);
  const {monthlyReview}=await import('../src/monthly-review.js');
  assert.equal(monthlyReview(today.slice(0,7)).items.find(x=>x.assetId===exactFund).buy,50);
  const pos=computePositions().positions.find(x=>x.assetId===exactFund);
  assert.equal(pos.netInvestedBase,50,'Cash is included before and after confirmation');
  assert(portfolioCurve(0).trades.some(x=>x.symbol==='123457'&&x.amount===50));
  const funded=get('SELECT transaction_id FROM dca_executions WHERE plan_id=? AND planned_date=?',defaultPlan.id,today).transaction_id;
  const debitBefore=balance(), spendBefore=walletDayDetails(today).investmentTotal;
  deleteTransaction(funded);
  assert.equal(balance(),debitBefore+3000);
  assert.equal(walletDayDetails(today).investmentTotal,spendBefore-30);
  assert.equal(get('SELECT status FROM dca_executions WHERE plan_id=? AND planned_date=?',defaultPlan.id,today).status,'SKIPPED');
  console.log('Investment funding passed: exact gross, net valuation, NAV, migration, rollback and no double debit.');
} finally {
  globalThis.Date=NativeDate;
  try { rmSync(dir,{recursive:true,force:true}); } catch {}
}
