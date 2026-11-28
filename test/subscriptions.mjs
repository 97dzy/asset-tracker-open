import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

process.env.TRACKER_DB=join(mkdtempSync(join(tmpdir(),'subscriptions-')),'test.db');
const {saveSubscription,subscriptions,renewSubscription,advanceAutomaticSubscriptions,deleteSubscription}=await import('../src/subscriptions.js');
const {saveNotifyConfig,setTransportsForTests,maybeSubscriptionReminder}=await import('../src/notify.js');
const {exportBackup,restoreBackup}=await import('../src/transfer.js');
const {id}=saveSubscription({name:'测试服务',price:39,cycle:'monthly',due:'2028-01-31',lead:3,auto:true});
assert.equal(subscriptions()[0].price,39);
let attempts=0;
saveNotifyConfig({channels:{telegram:{enabled:true,botToken:'12345:testtoken123',chatId:'123'}}});
setTransportsForTests({telegram:async(_channel,title,lines)=>{
  assert.match(title,/订阅/);
  assert.match(lines[0],/2028-01-31.*预计自动扣费.*39/);
  if(++attempts===1)throw Error('网络故障');
}});
const now=new Date('2028-01-28T03:00:00Z');
await maybeSubscriptionReminder(now);
await maybeSubscriptionReminder(now);
await maybeSubscriptionReminder(now);
assert.equal(attempts,2,'失败可重试，成功后本期不再发送');
advanceAutomaticSubscriptions('2028-02-01');
assert.equal(subscriptions()[0].due,'2028-02-29');
advanceAutomaticSubscriptions('2028-03-01');
assert.equal(subscriptions()[0].due,'2028-03-31','保留月底锚点');
assert.throws(()=>renewSubscription(id,{due:'2028-01-31'}),/已变化/);
const backup=exportBackup();
assert.equal(backup.tables.subscription_reminders.length,1);
restoreBackup(backup);
assert.equal(subscriptions()[0].due,'2028-03-31');
console.log('Subscriptions: reminder retries/deduplication, monthly date anchoring, stale confirmation and backup passed');

const {get}=await import('../src/db.js');
const {accountBalance,setAccountBalance}=await import('../src/wallet-finance.js');
const {walletSnapshot}=await import('../src/wallet.js');
const {toBeijingDateStr}=await import('../src/util.js');
const {renderSubscriptions,renderSubscriptionForm}=await import('../public/subscriptions-ui.js');
const today=toBeijingDateStr();
setAccountBalance('alipay',{balance:100,date:today});
const paid={name:'新购买的订阅',price:12.34,cycle:'monthly',due:'2098-01-31',paidDate:today,accountId:'alipay',requestId:'subscription-payment-test'};
const saved=saveSubscription(paid);
assert.deepEqual(saveSubscription(paid),saved);
const expense=get('SELECT kind,amount,entry_date,category,note FROM wallet_entries WHERE id=?',saved.walletEntryId);
assert.deepEqual({...expense},{kind:'EXPENSE',amount:12.34,entry_date:today,category:'subscriptions',note:paid.name});
assert.equal(accountBalance('alipay'),8766);
assert.equal(subscriptions().filter(item=>item.name===paid.name).length,1);
assert.equal(subscriptions().find(item=>item.id===saved.id).lastPaidAmount,12.34);
saveSubscription({price:23},saved.id);
assert.equal(accountBalance('alipay'),8766);
const awaiting=saveSubscription({...paid,accountId:undefined,requestId:'subscription-pending-test'});
assert.equal(awaiting.accountPending,true);
assert.equal(get('SELECT subscription_id FROM wallet_purchase_links WHERE entry_id=?',awaiting.walletEntryId).subscription_id,awaiting.id);
assert.equal(accountBalance('alipay'),8766);
assert.equal(saveSubscription({...paid,recordPayment:false,requestId:'subscription-unpaid-test'}).walletEntryId,undefined);
assert.equal(saveSubscription({...paid,price:0,requestId:'subscription-free-test'}).walletEntryId,undefined);
const before=walletSnapshot().summary.expense;
const planCount=subscriptions().length;
assert.throws(()=>saveSubscription({...paid,price:1000,requestId:'subscription-error-test'}),/不足/);
assert.throws(()=>saveSubscription({...paid,paidDate:'2098-01-01',requestId:'subscription-future-test'}),/未来/);
assert.equal(subscriptions().length,planCount);
assert.equal(walletSnapshot().summary.expense,before);
deleteSubscription(saved.id);
assert.equal(get('SELECT amount FROM wallet_entries WHERE id=?',saved.walletEntryId).amount,12.34);
assert.equal(accountBalance('alipay'),8766);
const display=renderSubscriptions([{id:100,name:'新服务',active:1,price:66,cycle:'monthly',due:'2098-01-31'},{id:101,name:'旧服务',cycle:'unknown'}],'2098-01-28');
assert.match(display,/剩余 3 天/);
assert.match(display,/待设置到期日/);
assert.doesNotMatch(display,/月均订阅费用|预计自动扣费|¥/);
assert.match(renderSubscriptionForm([],null,today,[{id:'alipay',name:'支付宝'}]),/支付宝/);
console.log('Subscription payments: atomic creation, idempotent debit, pending account, unpaid/free opt-out, validation rollback and countdown passed');

const samples=[
 {id:102,name:'本周',active:1,cycle:'monthly',due:'2098-01-31'},
 {id:103,name:'下月',active:1,cycle:'monthly',due:'2098-02-17'},
 {id:104,name:'已经过期',active:1,cycle:'monthly',due:'2098-01-01'},
];
const chart=renderSubscriptions(samples,'2098-01-28','week');
assert.match(chart,/data-range="week" aria-pressed="true"/);
assert.match(chart,/data-range="month" aria-pressed="false" aria-label="8–30 天，1 项订阅"/);
assert.match(chart,/data-subscription-id="102"/);
assert.doesNotMatch(chart,/data-subscription-id="10[34]"/);
assert.doesNotMatch(renderSubscriptions([],'2098-01-28'),/NaN|sub-column/);
