import {dailyDcaOutflows} from './wallet-investment-summary.js';
import {refreshLinkedPurchase} from './wallet-purchase-links.js';
import {insertWalletEntry} from './wallet-entry-insert.js';
import {walletCategoryCatalog} from './wallet-category-store.js';
// ============================================================
//  我的钱包 · 记账与债务
//  与投资账本完全隔离：钱包的钱不进 assets/transactions，
//  收益核算、XIRR、复盘都读不到这里的任何一行。
//  金额恒为正数，方向由 kind / direction 决定。
//  校验在写入侧做全：分类白名单、金额上限、真实存在的日期。
// ============================================================

import { all, get, run, tx } from './db.js';
import { round, nowIso, toBeijingDateStr } from './util.js';
import {walletMutation,assertAccountChoice,accountBalance,cents,postMovement,removeMovement,entryAccount,financeSnapshot,createInstallments,installmentsFor,recordPaymentExtras,removeDebtFinance,requireAccount,assertEntryRemovable,assertHuabeiExpenseChange} from './wallet-finance.js';

// Groups and stable leaf keys are shared by validation, statistics and the UI.
import {WALLET_CATEGORY_GROUPS,WALLET_EXPENSE_CATEGORIES,WALLET_INCOME_CATEGORIES,walletCategoryGroup} from './wallet-categories.js';
export {WALLET_EXPENSE_CATEGORIES,WALLET_INCOME_CATEGORIES};
const CATEGORY_LABELS = new Map([
  ...WALLET_EXPENSE_CATEGORIES.map(([k, l]) => ['EXPENSE:' + k, l]),
  ...WALLET_INCOME_CATEGORIES.map(([k, l]) => ['INCOME:' + k, l]),
]);
export function walletCategoryLabel(kind, key) {
  return CATEGORY_LABELS.get(kind + ':' + key) || get('SELECT label FROM wallet_custom_categories WHERE kind=? AND key=?',kind,key)?.label || key;
}
function isValidKind(kind) { return kind === 'EXPENSE' || kind === 'INCOME'; }
function isValidCategory(kind, category) {
  const keys = kind === 'EXPENSE' ? WALLET_EXPENSE_CATEGORIES : WALLET_INCOME_CATEGORIES;
  return keys.some(([k]) => k === category)||!!get('SELECT key FROM wallet_custom_categories WHERE kind=? AND key=?',kind,category);
}

/** YYYY-MM-DD 且真实存在的日期（拒绝 2026-02-30 这类格式对日期错的输入） */
function isValidWalletDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return false;
  const parsed = new Date(String(s) + 'T00:00:00Z');
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === s;
}

const AMOUNT_LIMIT = 1e8;
function validAmount(v) {
  if(!['number','string'].includes(typeof v))return null;
  const n = round(Number(v),2);
  return Number.isFinite(n) && n > 0 && n < AMOUNT_LIMIT ? n : null;
}
function validNote(v) {
  const s = String(v ?? '').trim();
  return s ? s.slice(0, 200) : '';
}


function defaultCanteenAccount() {
 return get("SELECT id FROM wallet_accounts WHERE id='canteen' AND initialized_at IS NOT NULL")?.id || 'pending';
}

function prepareWalletEntry({kind,category,amount,date,note,accountId}={}){
 if(!isValidKind(kind))throw Error('记账类型只能是 EXPENSE（支出）或 INCOME（收入）');if(!isValidCategory(kind,String(category||'')))throw Error('分类不在白名单内');
 const amt=validAmount(amount);if(amt==null)throw Error('金额必须大于 0 且小于 1 亿');if(!isValidWalletDate(date))throw Error('日期必须是真实存在的日期');if(date>toBeijingDateStr())throw Error('不能记未来的账');
 if(accountId==='huabei'&&kind!=='EXPENSE')throw Error('花呗只用于支出，请到资金账户登记还款');
 const fallback=kind==='EXPENSE'&&category==='canteen' ? defaultCanteenAccount() : null;
 return {kind,category,amount:amt,date,note:validNote(note),accountId:accountId||fallback};
}
export function addWalletEntry(body={}){const spec=prepareWalletEntry(body);return walletMutation('entry.add',body.requestId,spec,()=>insertWalletEntry(spec));}
export function deleteWalletEntryInTransaction(id){const exists=get('SELECT id FROM wallet_entries WHERE id=?',Number(id));if(!exists)throw Error('记账条目不存在，可能已被删除');assertEntryRemovable(Number(id));removeMovement('entry',id);run('DELETE FROM wallet_entries WHERE id=?',Number(id));return {deleted:Number(id)};}
export function deleteWalletEntry(id){return tx(()=>deleteWalletEntryInTransaction(id));}
export function addWalletDebt(body={}){
 const {name,direction,principal,rate,startDate,dueDate,note,accountId,requestId}=body;
 const cleanName=String(name||'').trim().slice(0,40);if(!cleanName)throw Error('债务名 / 对方不能为空');
 if(!['OWED','LENT'].includes(direction))throw Error('债务方向只能是 OWED 或 LENT');
 const amt=validAmount(principal);if(amt==null)throw Error('本金必须大于 0 且小于 1 亿');
 const r=Number(rate??0);if(!Number.isFinite(r)||r<0||r>100)throw Error('年利率需在 0 ~ 100 之间');
 if(!isValidWalletDate(startDate))throw Error('起始日期必须是真实存在的日期');if(startDate>toBeijingDateStr())throw Error('起始日期不能在未来');
 if(dueDate&&!isValidWalletDate(dueDate))throw Error('到期日期格式应为 YYYY-MM-DD');if(dueDate&&dueDate<startDate)throw Error('到期日期不能早于起始日期');
 const cleanNote=validNote(note);
 return walletMutation('debt.add',requestId,{name:cleanName,direction,principal:amt,rate:r,startDate,dueDate:dueDate||null,note:cleanNote,accountId:accountId||null,installments:body.installments||1,firstDueDate:body.firstDueDate||null,installmentFee:body.installmentFee||0},()=>{
  assertAccountChoice(accountId);
  const info=run('INSERT INTO wallet_debts(name,direction,principal,rate,paid,start_date,due_date,note,status,created_at) VALUES(?,?,?,?,0,?,?,?,?,?)',cleanName,direction,amt,r,startDate,dueDate||null,cleanNote,'OPEN',nowIso()),id=Number(info.lastInsertRowid);
  createInstallments(id,amt,startDate,body);
  if(accountId&&accountId!=='unlinked')postMovement(accountId,(direction==='OWED'?1:-1)*cents(amt),startDate,'loan_funding',id,cleanName+'本金');
  return {id,name:cleanName,direction,principal:amt,rate:r,paid:0};
 });
}
export function repayWalletDebt(id,body={}){
 const {amount,date,note}=body;
 return walletMutation('debt.repay:'+id,body.requestId,{amount,date,note:note||'',accountId:body.accountId||null,fee:body.fee||0},()=>{
  assertAccountChoice(body.accountId);
  const debt=get('SELECT * FROM wallet_debts WHERE id=?',Number(id));if(!debt)throw Error('债务不存在，可能已被删除');if(debt.status==='SETTLED')throw Error('这笔债务已结清');
  const remaining=round(debt.principal-debt.paid,2),amt=validAmount(amount);if(amt==null)throw Error('还款金额必须大于 0 且小于 1 亿');if(amt>remaining+1e-9)throw Error('还款金额超出剩余待还 '+remaining);
  if(!isValidWalletDate(date))throw Error('还款日期必须是真实存在的日期');if(date>toBeijingDateStr())throw Error('还款日期不能在未来');if(date<debt.start_date)throw Error('还款日期早于债务起始日期');
  const info=run('INSERT INTO wallet_debt_payments(debt_id,amount,pay_date,note,created_at) VALUES(?,?,?,?,?)',debt.id,amt,date,validNote(note),nowIso()),paymentId=Number(info.lastInsertRowid);
  recordPaymentExtras(debt,paymentId,amt,date,body);
  const paid=round(debt.paid+amt,2),settled=paid>=debt.principal-1e-9;run('UPDATE wallet_debts SET paid=?,status=? WHERE id=?',paid,settled?'SETTLED':'OPEN',debt.id);
  return {id:debt.id,paymentId,paid,remaining:round(debt.principal-paid,2),settled};
 });
}
export function deleteWalletDebt(id){return tx(()=>{const exists=get('SELECT id FROM wallet_debts WHERE id=?',Number(id));if(!exists)throw Error('债务不存在，可能已被删除');removeDebtFinance(Number(id));run('DELETE FROM wallet_debts WHERE id=?',Number(id));return {deleted:Number(id)};});}
export function undoWalletPayment(id){return tx(()=>{const p=get('SELECT * FROM wallet_debt_payments WHERE id=?',Number(id));if(!p)throw Error('还款记录不存在');const extra=get('SELECT * FROM wallet_payment_extras WHERE payment_id=?',Number(id));removeMovement('loan_payment',id);if(extra?.fee_entry_id){removeMovement('entry',extra.fee_entry_id);run('DELETE FROM wallet_entries WHERE id=?',extra.fee_entry_id);}run('DELETE FROM wallet_debt_payments WHERE id=?',Number(id));const paid=Number(get('SELECT COALESCE(SUM(amount),0) AS amount FROM wallet_debt_payments WHERE debt_id=?',p.debt_id).amount);run("UPDATE wallet_debts SET paid=?,status=CASE WHEN ?>=principal THEN 'SETTLED' ELSE 'OPEN' END WHERE id=?",paid,paid,p.debt_id);return {id:Number(id)};});}

// ---- 汇总 ----
function currentMonth() {
  return toBeijingDateStr().slice(0, 7);
}

function validMonth(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month || '')) || Number(String(month).slice(0,4))<1970) return currentMonth();
  return String(month);
}
function monthBounds(month) {
  const [year,mon]=month.split('-').map(Number);
  return [month+'-01',month+'-'+new Date(Date.UTC(year,mon,0)).getUTCDate()];
}

/** 钱包月度快照：当月收支 + 分类分布 + 流水 + 债务全景 */
export function walletExpenseDetails(period='month',offset=0){
 if(!['today','month','year'].includes(period))throw Error('支出范围不正确');const today=toBeijingDateStr(),from=period==='today'?today:period==='month'?today.slice(0,7)+'-01':today.slice(0,4)+'-01-01',start=Math.max(0,Math.min(1000000,Math.floor(Number(offset)||0))),limit=20;
 const totals=get("SELECT COUNT(*) AS count,COALESCE(SUM(amount),0) AS total FROM wallet_entries WHERE kind='EXPENSE' AND entry_date>=? AND entry_date<=?",from,today);
 const actualOffset=Math.min(start,Math.max(0,Math.floor((Number(totals.count)-1)/limit)*limit));
 const entries=all("SELECT e.id,e.kind,e.category,e.amount,e.entry_date AS date,e.note,e.account_pending AS accountPending,m.account_id AS accountId FROM wallet_entries e LEFT JOIN wallet_movements m ON m.reference_type='entry' AND m.reference_id=CAST(e.id AS TEXT) WHERE e.kind='EXPENSE' AND e.entry_date>=? AND e.entry_date<=? ORDER BY e.entry_date DESC,e.id DESC LIMIT ? OFFSET ?",from,today,limit,actualOffset);
 const investmentTotal=period==='today' ? dailyDcaOutflows(today,today).get(today)||0 : 0;
 return {period,from,to:today,total:round(totals.total+investmentTotal,2),...(investmentTotal?{investmentTotal}:{}),count:Number(totals.count),offset:actualOffset,limit,entries};
}

export function walletPendingSummary(){const r=get("SELECT COUNT(*) AS count,COALESCE(SUM(CASE WHEN kind='EXPENSE' THEN amount ELSE 0 END),0) AS expense,COALESCE(SUM(CASE WHEN kind='INCOME' THEN amount ELSE 0 END),0) AS income FROM wallet_entries WHERE account_pending=1");return {count:Number(r.count),expense:round(r.expense,2),income:round(r.income,2)};}
export function walletPendingAccounts(offset=0){const summary=walletPendingSummary(),limit=20,start=Math.max(0,Math.min(1000000,Math.floor(Number(offset)||0))),actual=Math.min(start,Math.max(0,Math.floor((summary.count-1)/limit)*limit));return {...summary,offset:actual,limit,entries:all('SELECT id,kind,category,amount,entry_date AS date,note,account_pending AS accountPending FROM wallet_entries WHERE account_pending=1 ORDER BY entry_date DESC,id DESC LIMIT ? OFFSET ?',limit,actual)};}
export function resolveWalletEntryAccountInTransaction(id,{accountId,mode}){
  if(!['apply','included','unlinked'].includes(mode))throw Error('请选择如何核对账户余额');
  const entry=get('SELECT * FROM wallet_entries WHERE id=?',Number(id));
  if(!entry||!entry.account_pending)throw Error('这笔账单已核对或不存在，请刷新查看');
  if(entryAccount(entry.id))throw Error('这笔账单已有账户变动，请刷新核对');
  if(mode!=='unlinked'){
    if(!accountId||accountId==='pending'||accountId==='unlinked')throw Error('请选择已设置余额的真实账户');
    const date=mode==='included'?toBeijingDateStr():entry.entry_date;
    if(accountId==='huabei'&&(mode==='included'||entry.kind!=='EXPENSE'))throw Error('花呗只能补关联实际消费金额，请选择补记消费');
    if(!requireAccount(accountId,date))throw Error('请选择资金账户');
    postMovement(accountId,mode==='included'?0:(entry.kind==='EXPENSE'?-1:1)*cents(entry.amount),date,'entry',entry.id,
      mode==='included'?'核对账户：金额已计入当前余额，不重复扣增':entry.note||'核对待确定账户');
  }
  run('UPDATE wallet_entries SET account_pending=0 WHERE id=?',entry.id);
  return {id:entry.id,accountId:mode==='unlinked'?null:accountId,accountPending:false,balanceApplied:mode==='apply'};
}
export function resolveWalletEntryAccount(id,body={}){
  const accountId=String(body.accountId||''),mode=String(body.mode||'');
  return walletMutation('entry.account:'+id,body.requestId,{accountId,mode},()=>resolveWalletEntryAccountInTransaction(id,{accountId,mode}));
}

export function walletCurrentTotals(today=toBeijingDateStr(),investmentTotal){
 const year=today.slice(0,4),month=today.slice(0,7);
 const row=get("SELECT COALESCE(SUM(CASE WHEN entry_date=? THEN amount ELSE 0 END),0) AS today,COALESCE(SUM(CASE WHEN entry_date>=? THEN amount ELSE 0 END),0) AS month,COALESCE(SUM(amount),0) AS year FROM wallet_entries WHERE kind='EXPENSE' AND entry_date>=? AND entry_date<=?",today,month+'-01',year+'-01-01',today);
 const todayDca=investmentTotal ?? (dailyDcaOutflows(today,today).get(today)||0);
 return {today,month,year,todayExpense:round(row.today+todayDca,2),monthExpense:round(row.month,2),yearExpense:round(row.year,2)};
}
export function walletSnapshot(monthInput,options={}) {
  const catalog=walletCategoryCatalog();
  const month=validMonth(monthInput),limit=Math.max(1,Math.min(200,Math.floor(Number(options.limit)||120))),offset=Math.max(0,Math.floor(Number(options.offset)||0));
  const kind=['INCOME','EXPENSE'].includes(options.kind)?options.kind:'';
  const base=monthBounds(month),where='entry_date>=? AND entry_date<=?';
  const sums=all('SELECT kind,SUM(amount) AS total FROM wallet_entries WHERE '+where+' GROUP BY kind',...base);
  const expense=round(sums.find(x=>x.kind==='EXPENSE')?.total||0,2),income=round(sums.find(x=>x.kind==='INCOME')?.total||0,2);
  const categoryRows=all("SELECT category,SUM(amount) AS total FROM wallet_entries WHERE "+where+" AND kind='EXPENSE' GROUP BY category",...base);
  const byCategory=categoryRows.map(c=>({key:c.category,label:catalog.expense.find(x=>x[0]===c.category)?.[1]||c.category,total:round(c.total,2),pct:expense>0?round(c.total/expense*100,1):0})).sort((a,b)=>b.total-a.total);
  const entryWhere=where+(kind?' AND kind=?':''),args=kind?[...base,kind]:base;
  const entryCount=get('SELECT COUNT(*) AS n FROM wallet_entries WHERE '+entryWhere,...args).n;
  const entries=all("SELECT e.id,e.kind,e.category,e.amount,e.entry_date AS date,e.note,e.account_pending AS accountPending,m.account_id AS accountId,l.belonging_id AS belongingId,l.subscription_id AS subscriptionId FROM wallet_entries e LEFT JOIN wallet_purchase_links l ON l.entry_id=e.id LEFT JOIN wallet_movements m ON m.reference_type='entry' AND m.reference_id=CAST(e.id AS TEXT) WHERE "+entryWhere+' ORDER BY e.entry_date DESC,e.id DESC LIMIT ? OFFSET ?',...args,limit,offset);
  const dailyRows=all('SELECT entry_date AS date,kind,SUM(amount) AS total FROM wallet_entries WHERE '+where+' GROUP BY entry_date,kind ORDER BY entry_date',...base),days=new Map();
  for(const r of dailyRows){const d=days.get(r.date)||{date:r.date,expense:0,income:0};d[r.kind==='EXPENSE'?'expense':'income']=round(r.total,2);days.set(r.date,d);}
  const today=toBeijingDateStr();
  const monthDays=month===today.slice(0,7)?Number(today.slice(8)):new Date(Number(month.slice(0,4)),Number(month.slice(5)),0).getDate();
  const dcaByDay=dailyDcaOutflows(...base);
  const daily=Array.from({length:monthDays},(_,i)=>{
    const date=month+'-'+String(i+1).padStart(2,'0'),day=days.get(date)||{date,expense:0,income:0};
    const investment=dcaByDay.get(date)||0;
    return {...day,expense:round(day.expense+investment,2),investment};
  });
  const [year,mon]=month.split('-').map(Number),start=new Date(Date.UTC(year,mon-12,1)).toISOString().slice(0,10),end=new Date(Date.UTC(year,mon,1)).toISOString().slice(0,10);
  const monthlyRows=all('SELECT substr(entry_date,1,7) AS month,kind,SUM(amount) AS total FROM wallet_entries WHERE entry_date>=? AND entry_date<? GROUP BY month,kind',start,end);
  const monthly=Array.from({length:12},(_,i)=>({month:new Date(Date.UTC(year,mon-12+i,1)).toISOString().slice(0,7),expense:0,income:0}));
  for(const row of monthlyRows){const target=monthly.find(x=>x.month===row.month);if(target)target[row.kind==='EXPENSE'?'expense':'income']=round(row.total,2);}
  const grouped=new Map();
  for(const category of byCategory){const group=catalog.groups.expense.find(g=>g.items.some(x=>x[0]===category.key)),key=group?.key||'legacy',label=group?.label||'历史未分类';const row=grouped.get(key)||{key,label,total:0,pct:0};row.total=round(row.total+category.total,2);row.pct=expense>0?round(row.total/expense*100,1):0;grouped.set(key,row);}
  const byGroup=[...grouped.values()].sort((a,b)=>b.total-a.total);
  const debtRows = all('SELECT * FROM wallet_debts ORDER BY status ASC, id DESC');
  const debts = debtRows.map((d) => {
    const remaining = round(Math.max(0, d.principal - d.paid), 2);
    return {
      id: d.id,
      installments:installmentsFor(d.id),
      name: d.name,
      direction: d.direction,
      principal: d.principal,
      rate: d.rate,
      paid: d.paid,
      remaining,
      progress: d.principal > 0 ? round(Math.min(100, d.paid / d.principal * 100), 1) : 0,
      startDate: d.start_date,
      dueDate: d.due_date,
      note: d.note,
      status: d.status,
    };
  });
  const owedRemaining = round(debts.filter((d) => d.direction === 'OWED').reduce((a, d) => a + d.remaining, 0), 2);
  const lentRemaining = round(debts.filter((d) => d.direction === 'LENT').reduce((a, d) => a + d.remaining, 0), 2);
  const payments = all(
    'SELECT p.id, p.debt_id, p.amount, p.pay_date AS date, p.note, d.name, d.direction FROM wallet_debt_payments p JOIN wallet_debts d ON d.id = p.debt_id ORDER BY p.pay_date DESC, p.id DESC LIMIT 10',
  );

  const months=all("SELECT DISTINCT substr(entry_date,1,7) AS m FROM wallet_entries ORDER BY m DESC LIMIT 24").map(r=>r.m);
  if(!months.includes(month))months.unshift(month);
  const currentMonth=month===today.slice(0,7);
  const detailDate=currentMonth?today:daily.filter(r=>r.expense>0).at(-1)?.date||base[0];
  const currentTotals=walletCurrentTotals(today,currentMonth?(dcaByDay.get(today)||0):undefined);
  const dayDetails=month>today.slice(0,7)?null:walletDayDetails(detailDate,0,dcaByDay.get(detailDate)||0);
  return {...financeSnapshot(),pendingAccounts:walletPendingSummary(),currentTotals,month,months,dayDetails,summary:{expense,income,net:round(income-expense,2)},daily,monthly,byCategory,byGroup,entries,entryCount,offset,limit,hasMore:offset+entries.length<entryCount,
    debts:{list:debts,owedRemaining,lentRemaining,payments},categories:catalog};
}
export function walletExport(monthInput){
  const month=validMonth(monthInput);
  return {month,entries:all("SELECT id,kind,category,amount,entry_date AS date,note,account_pending AS accountPending FROM wallet_entries WHERE entry_date>=? AND entry_date<=? ORDER BY entry_date,id",...monthBounds(month)),categories:walletCategoryCatalog()};
}

// Home brief: monthly aggregates plus three recent entries; never load full debt lists.
export function walletBrief(){
  const today=toBeijingDateStr(),month=today.slice(0,7);
  const rows=all("SELECT entry_date AS date,kind,SUM(amount) AS total FROM wallet_entries WHERE entry_date>=? AND entry_date<=? GROUP BY entry_date,kind ORDER BY entry_date",month+'-01',today);
  const daily=Array.from({length:Number(today.slice(8))},(_,i)=>({date:month+'-'+String(i+1).padStart(2,'0'),expense:0,income:0}));
  for(const r of rows){const target=daily[Number(r.date.slice(8))-1];if(target)target[r.kind==='INCOME'?'income':'expense']=round(r.total,2);}
  const expense=round(daily.reduce((sum,d)=>sum+d.expense,0),2),income=round(daily.reduce((sum,d)=>sum+d.income,0),2);
  const count=Number(get("SELECT COUNT(*) AS n FROM wallet_entries WHERE entry_date>=? AND entry_date<=?",month+'-01',today)?.n||0);
  const categories=all("SELECT category,SUM(amount) AS total FROM wallet_entries WHERE kind='EXPENSE' AND entry_date>=? AND entry_date<=? GROUP BY category ORDER BY total DESC LIMIT 3",month+'-01',today).map(r=>({...r,label:walletCategoryLabel('EXPENSE',r.category)}));
  const recent=all("SELECT id,kind,amount,category,note,entry_date FROM wallet_entries WHERE entry_date>=? AND entry_date<=? ORDER BY entry_date DESC,id DESC LIMIT 3",month+'-01',today).map(r=>({...r,label:walletCategoryLabel(r.kind,r.category)}));
  return {month,daily,summary:{expense,income,net:round(income-expense,2)},details:{count,todayExpense:round((daily.at(-1)?.expense||0)+(dailyDcaOutflows(today,today).get(today)||0),2),categories,recent}};
}

// Bounded day drilldown; principal movements are never wallet expenses.
export function walletDayDetails(date,offset=0,investmentAmount){
 if(!isValidWalletDate(date)||date>toBeijingDateStr())throw Error('请选择有效的历史日期');
 const total=get("SELECT COUNT(*) AS count,COALESCE(SUM(amount),0) AS total FROM wallet_entries WHERE kind='EXPENSE' AND entry_date=?",date),limit=20,start=Math.min(Math.max(0,Math.floor(Number(offset)||0)),Math.max(0,Math.floor((total.count-1)/limit)*limit));
 const entries=all("SELECT e.id,e.kind,e.category,e.amount,e.entry_date AS date,e.note,e.account_pending AS accountPending,m.account_id AS accountId FROM wallet_entries e LEFT JOIN wallet_movements m ON m.reference_type='entry' AND m.reference_id=CAST(e.id AS TEXT) WHERE e.kind='EXPENSE' AND e.entry_date=? ORDER BY e.id DESC LIMIT ? OFFSET ?",date,limit,start);
 const investmentTotal=investmentAmount ?? (dailyDcaOutflows(date,date).get(date)||0);
 return {date,total:round(total.total+investmentTotal,2),investmentTotal,count:Number(total.count),offset:start,limit,entries};
}

// Edit existing entries without replacing their IDs or losing balance-included offsets.
export function walletEntryDetails(id){const e=get('SELECT * FROM wallet_entries WHERE id=?',Number(id));if(!e)throw Error('账单不存在，可能已删除');const movement=all("SELECT * FROM wallet_movements WHERE reference_type='entry' AND reference_id=?",String(id));if(movement.length>1)throw Error('账单关联多笔资金变动，请先核对账户');return {row:e,movement:movement[0]||null,entry:{id:e.id,kind:e.kind,category:e.category,amount:e.amount,date:e.entry_date,note:e.note||'',accountId:e.account_pending?'pending':movement[0]?.account_id||'unlinked'}};}
export function walletEntryDraft(id,changes={},options={}){
 const old=walletEntryDetails(id);assertEntryRemovable(old.row.id);
 const keys=['kind','category','amount','date','note','accountId'];if(Object.keys(changes).some(k=>!keys.includes(k)))throw Error('账单修改包含不支持的字段');
 const after=options.deleting?null:prepareWalletEntry({...old.entry,...changes}),m=old.movement,impacts=[],signed=e=>(e.kind==='INCOME'?1:-1)*cents(e.amount),oldCash=signed(old.entry),anchor=m?oldCash-m.delta_cents:0;
 const accountOf=e=>e?.accountId&&!['pending','unlinked'].includes(e.accountId)?e.accountId:null,newAccount=accountOf(after);
 if(!options.deleting&&m&&anchor!==0&&newAccount!==m.account_id)throw Error('原账单已包含在账户起始余额中，跨账户调整请先在网页核对余额');
 const nextDelta=after&&newAccount?((m&&newAccount===m.account_id)?m.delta_cents+signed(after)-oldCash:signed(after)):0;
 if(after){assertAccountChoice(after.accountId==='pending'?'unlinked':after.accountId);if(newAccount)requireAccount(newAccount,m&&anchor!==0&&newAccount===m.account_id?m.movement_date:after.date);}
 if(m?.account_id==='huabei')assertHuabeiExpenseChange(m,newAccount==='huabei'?after.date:null,newAccount==='huabei'?nextDelta:0);
 const affected=new Set([m?.account_id,newAccount].filter(Boolean));for(const accountId of affected){const before=accountBalance(accountId),delta=(newAccount===accountId?nextDelta:0)-(m?.account_id===accountId?m.delta_cents:0);if(accountId!=='huabei'&&before+delta<0)throw Error('修改或删除后账户余额不足，请先核对相关收支');impacts.push({accountId,name:get('SELECT name FROM wallet_accounts WHERE id=?',accountId)?.name,before:before/100,after:(before+delta)/100,delta:delta/100});}
 return {before:old.entry,after,financialImpact:impacts,movementDate:after&&m&&anchor!==0&&newAccount===m.account_id?m.movement_date:after?.date,nextDelta,old};
}
export function updateWalletEntryInTransaction(id,changes,options={}){const p=walletEntryDraft(id,changes,options),s=p.after,m=p.old.movement,account=['pending','unlinked',null].includes(s.accountId)?null:s.accountId;
 if(m&&account===m.account_id)run('UPDATE wallet_movements SET delta_cents=?,movement_date=?,note=? WHERE id=?',p.nextDelta,p.movementDate,s.note,m.id);
 else{removeMovement('entry',id);if(account)postMovement(account,p.nextDelta,p.movementDate,'entry',id,s.note);}
 run('UPDATE wallet_entries SET kind=?,category=?,amount=?,entry_date=?,note=?,account_pending=? WHERE id=?',s.kind,s.category,s.amount,s.date,s.note,s.accountId==='pending'?1:0,Number(id));const linkedPurchase=refreshLinkedPurchase(Number(id),p.before,s);return {id:Number(id),...s,financialImpact:p.financialImpact,linkedPurchase};}

export function walletAdditionDraft(body){const spec=prepareWalletEntry(body),account=spec.accountId==='pending'?'unlinked':spec.accountId;assertAccountChoice(account);const a=requireAccount(account,spec.date),financialImpact=[];if(a){const before=accountBalance(a.id),delta=(spec.kind==='INCOME'?1:-1)*cents(spec.amount);if(a.id!=='huabei'&&before+delta<0)throw Error(a.name+'余额不足');financialImpact.push({accountId:a.id,name:a.name,before:before/100,after:(before+delta)/100,delta:delta/100});}return {after:spec,financialImpact};}
