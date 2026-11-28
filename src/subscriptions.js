import {all,get,run} from './db.js';
import {cents,validWalletDay,walletMutation,anchoredMonth} from './wallet-finance.js';
import {toBeijingDateStr} from './util.js';
import {insertWalletEntry} from './wallet-entry-insert.js';

export function subscriptions() {
  return all(`SELECT s.id,s.name,s.price_cents/100.0 AS price,s.cycle,s.due,s.anchor,s.auto,s.lead,s.active,s.note,
      p.entry_date AS lastPaidDate,p.amount AS lastPaidAmount
    FROM subscriptions s
    LEFT JOIN wallet_entries p ON p.id=(
      SELECT e.id FROM wallet_purchase_links l JOIN wallet_entries e ON e.id=l.entry_id
      WHERE l.subscription_id=s.id ORDER BY e.entry_date DESC,e.id DESC LIMIT 1
    )
    ORDER BY s.active DESC,(s.cycle='unknown') DESC,s.due,s.id`);
}

export function saveSubscription(body, id = null) {
  return walletMutation('subscription:'+id,body.requestId,body,()=>{
    const old=id===null?null:subscriptions().find(row=>row.id===id);
    if(id!==null&&!old)throw Error('订阅已删除');
    const input={...old,...body};
    const name=String(input.name||'').trim().slice(0,80);
    if(!name)throw Error('请输入服务名称');
    const due=validWalletDay(input.due,{future:true});
    const price=cents(input.price,{zero:true}), lead=Number(input.lead??3);
    if(!Number.isInteger(lead)||lead<0||lead>30)throw Error('提前提醒天数应为 0–30 天');
    if(!['monthly','yearly','once'].includes(input.cycle))throw Error('请选择续费周期');
    const anchor=input.due===old?.due?old.anchor:Number(due.slice(-2));
    const params=[name,price,input.cycle,due,anchor,input.auto&&input.cycle!=='once'?1:0,lead,input.active===false||input.active===0?0:1,String(input.note||'').trim().slice(0,300)];
    if(old){
      run('UPDATE subscriptions SET name=?,price_cents=?,cycle=?,due=?,anchor=?,auto=?,lead=?,active=?,note=? WHERE id=?',...params,id);
      return {id};
    }
    if(get('SELECT COUNT(*) AS n FROM subscriptions').n>=200)throw Error('最多登记 200 项订阅');
    const subscriptionId=Number(run('INSERT INTO subscriptions(name,price_cents,cycle,due,anchor,auto,lead,active,note) VALUES(?,?,?,?,?,?,?,?,?)',...params).lastInsertRowid);
    if(!price||body.recordPayment===false)return {id:subscriptionId};
    const payment=insertWalletEntry({
      kind:'EXPENSE',
      category:'subscriptions',
      amount:price/100,
      date:validWalletDay(body.paidDate || toBeijingDateStr()),
      accountId:body.accountId || 'pending',
      note:name,
    },subscriptionId);
    return {id:subscriptionId,walletEntryId:payment.id,accountPending:payment.accountPending};
  });
}

export function renewSubscription(id, body) {
  return walletMutation('subscription.renew:'+id,body.requestId,{due:body.due},()=>{
    const row=subscriptions().find(item=>item.id===id);
    if(!row||row.cycle==='once'||!row.active)throw Error('此订阅无法续期');
    if(row.due!==body.due)throw Error('续费日期已变化，请刷新核对');
    const due=anchoredMonth(row.due,row.cycle==='yearly'?12:1,row.anchor);
    run('UPDATE subscriptions SET due=? WHERE id=?',due,id);
    return {id,due};
  });
}

export function deleteSubscription(id) {
  run('DELETE FROM subscriptions WHERE id=?',id);
  return {id};
}

export function dueSubscriptionReminders(today=toBeijingDateStr()) {
  return subscriptions().filter(row=>{
    const days=Math.round((Date.parse(row.due)-Date.parse(today))/86400000);
    return row.active&&days>=0&&days<=row.lead&&!get('SELECT 1 FROM subscription_reminders WHERE subscription_id=? AND due=?',row.id,row.due);
  });
}

export function advanceAutomaticSubscriptions(today=toBeijingDateStr()) {
  const due=all("SELECT id,due,cycle,anchor FROM subscriptions WHERE active=1 AND auto=1 AND due<?",today);
  for(const row of due){
    const step=row.cycle==='yearly'?12:1;
    const monthIndex=d=>Number(d.slice(0,4))*12+Number(d.slice(5,7));
    const elapsed=Math.floor((monthIndex(today)-monthIndex(row.due))/step)*step;
    let next=anchoredMonth(row.due,elapsed,row.anchor);
    if(next<today)next=anchoredMonth(next,step,row.anchor);
    run('UPDATE subscriptions SET due=? WHERE id=? AND due=?',next,row.id,row.due);
  }
}

export function markSubscriptionReminders(rows) {
  for(const row of rows)run('INSERT OR IGNORE INTO subscription_reminders(subscription_id,due) SELECT id,due FROM subscriptions WHERE id=? AND due=?',row.id,row.due);
}
