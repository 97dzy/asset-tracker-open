import {all,get,run} from './db.js';
import {computeOverview,computePositions} from './accounting.js';
import {awaitingNavPeriods,forecastDcaOutflows} from './dca.js';
import {addAwaitingAssets} from './investment-overview.js';
import {investmentRate} from './investment-funding.js';
import {accountSnapshot,anchoredMonth,benefitAccount,BENEFIT_TYPES} from './wallet-finance.js';
import {addDays,round,toBeijingDateStr,nowIso} from './util.js';

export function cashForecast(today=toBeijingDateStr()) {
  const end=addDays(today,29),accounts=accountSnapshot();
  const outflows=[],{items,warnings}=forecastDcaOutflows(today,end);
  const add=(type,row)=>outflows.push({type,...row});
  const rates=new Map();
  for(const item of items){
    if(!rates.has(item.currency))rates.set(item.currency,investmentRate(item.currency));
    const rate=rates.get(item.currency);
    add('定投',{...item,nativeAmount:item.amount,amount:rate?round(item.amount*rate,2):null,estimated:item.currency!=='CNY'});
  }
  const lastHuabei=get("SELECT account_id FROM wallet_movements WHERE reference_type='huabei_repayment' ORDER BY movement_date DESC,id DESC LIMIT 1");
  for(const bill of accounts.huabei.bills){
    if(bill.dueDate>end)continue;
    add('花呗',{date:bill.dueDate,name:bill.month+' 花呗账单',amount:bill.outstanding,accountId:lastHuabei?.account_id??null,inferred:!!lastHuabei,overdue:bill.dueDate<today});
  }
  const subscriptions=all(`SELECT s.*,(SELECT NULLIF(m.account_id,'huabei')
    FROM wallet_purchase_links l JOIN wallet_entries e ON e.id=l.entry_id
    LEFT JOIN wallet_movements m ON m.reference_type='entry' AND m.reference_id=CAST(e.id AS TEXT)
    WHERE l.subscription_id=s.id
    ORDER BY e.entry_date DESC,e.id DESC LIMIT 1) AS previous_account
    FROM subscriptions s WHERE s.active=1 AND s.cycle IN ('monthly','yearly') AND s.due<=?`,end);
  for(const s of subscriptions){
    let date=s.due;
    const step=s.cycle==='yearly'?12:1;
    if(date<today&&s.auto){
      const span=(Number(today.slice(0,4))-Number(date.slice(0,4)))*12+Number(today.slice(5,7))-Number(date.slice(5,7));
      date=anchoredMonth(date,Math.floor(span/step)*step,s.anchor);
      if(date<today)date=anchoredMonth(date,step,s.anchor);
    }
    if(date<today)continue;
    while(date<=end){
      add('订阅',{date,name:s.name,amount:s.price_cents/100,accountId:s.previous_account??null,inferred:!!s.previous_account,optional:!s.auto});
      if(!s.auto)break;
      date=anchoredMonth(date,step,s.anchor);
    }
  }
  const benefits=all("SELECT * FROM wallet_benefit_plans WHERE status='ACTIVE' AND mode='ACCOUNT' AND next_due<=?",end);
  for(const b of benefits){
    let date=b.next_due;
    while(date<=end){
      add('缴费',{date,name:b.name,accountId:b.account_id,amount:b.employee_cents/100,overdue:date<today});
      if(date<today){warnings.push(b.name+' · 存在未处理缴费，仅显示最早一期');break;}
      date=anchoredMonth(date,b.frequency==='YEARLY'?12:1,b.anchor_day);
    }
  }
  outflows.sort((a,b)=>a.date.localeCompare(b.date)||a.name.localeCompare(b.name,'zh-CN'));
  const accountsById=new Map(accounts.list.filter(a=>a.initialized&&!a.credit).map(a=>[a.id,{id:a.id,name:a.name,balance:a.balance,projected:a.balance,total:0}]));
  let totalCents=0,unassignedCents=0;
  for(const item of outflows){
    const account=accountsById.get(item.accountId);
    item.accountName=account?.name||null;
    if(item.optional||item.amount===null)continue;
    const cents=Math.round(item.amount*100);
    totalCents+=cents;
    if(account){
      account.total=round(account.total+item.amount,2);
      account.projected=round(account.balance-account.total,2);
      if(account.projected<0&&!account.shortfallDate)account.shortfallDate=item.date;
    }else unassignedCents+=cents;
  }
  return {today,end,accounts:[...accountsById.values()].filter(a=>a.total>0),outflows,warnings,total:totalCents/100,unassigned:unassignedCents/100};
}

export function currentPersonalAssets(date=toBeijingDateStr()) {
  const positions=computePositions();
  const overview=addAwaitingAssets(computeOverview(positions),awaitingNavPeriods());
  const accounts=accountSnapshot();
  const benefits=Object.keys(BENEFIT_TYPES).map(benefitAccount);
  const debt=all("SELECT direction,SUM(MAX(0,principal-paid)) AS amount FROM wallet_debts WHERE status='OPEN' GROUP BY direction");
  const receivable=debt.find(d=>d.direction==='LENT')?.amount||0;
  const liabilities=round((debt.find(d=>d.direction==='OWED')?.amount||0)+accounts.huabei.outstanding,2);
  const longTerm=round(benefits.filter(b=>b.verified).reduce((sum,b)=>sum+b.balance,0),2);
  const missingQuotes=positions.positions.filter(p=>p.hasPosition&&p.priceMissing).length;
  const unknownFees=positions.positions.reduce((sum,p)=>sum+Number(p.unknownFeeOrderCount||0),0);
  const staleQuotes=positions.positions.filter(p=>p.hasPosition&&p.isStale).length;
  const estimatedQuotes=positions.positions.filter(p=>p.hasPosition&&p.isEstimate).length;
  const unreviewed=get('SELECT COUNT(*) AS n FROM wallet_entries WHERE account_pending=1').n;
  const unlinkedBuys=get(`SELECT COUNT(*) AS n FROM transactions t
    WHERE t.type='BUY' AND t.trade_date>=(SELECT MIN(movement_date) FROM wallet_movements WHERE reference_type='balance')
      AND NOT EXISTS (SELECT 1 FROM wallet_movements m WHERE m.reference_type='investment' AND m.reference_id=CAST(t.id AS TEXT))`).n;
  return {
    date,capturedAt:nowIso(),cash:accounts.total,investment:overview.netWorth,currency:overview.base,
    inTransit:overview.confirmValue,longTerm,receivable:round(receivable,2),liabilities,
    value:round((accounts.total||0)+overview.netWorth+longTerm+receivable-liabilities,2),
    cashAccounts:accounts.list.filter(a=>!a.credit).map(a=>({name:a.name,balance:a.balance,verifiedAt:a.baselineDate})),
    benefitAccounts:benefits,missingQuotes,unknownFees,staleQuotes,estimatedQuotes,unreviewed,unlinkedBuys,
  };
}

export function recordPersonalSnapshot(now=new Date()) {
  const date=toBeijingDateStr(now);
  // Days are captured once in the last hour to keep background writes bounded.
  const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',hourCycle:'h23'}).format(now));
  if(hour!==23||get('SELECT 1 AS found FROM personal_finance_snapshots WHERE date=?',date))return;
  const data=currentPersonalAssets(date);
  run('INSERT OR IGNORE INTO personal_finance_snapshots(date,payload) VALUES(?,?)',date,JSON.stringify(data));
}

export function personalAssetHistory(days=90){
  const current=currentPersonalAssets();
  const limit=[30,90,365,0].includes(Number(days))?Number(days):90;
  const from=limit?addDays(current.date,1-limit):'1970-01-01';
  const history=all('SELECT date,payload FROM personal_finance_snapshots WHERE date>=? AND date<? ORDER BY date',from,current.date)
    .map(r=>{const {value,missingQuotes,unknownFees,staleQuotes,estimatedQuotes}=JSON.parse(r.payload);return {date:r.date,value,missingQuotes,unknownFees,staleQuotes,estimatedQuotes};});
  const {date,value,missingQuotes,unknownFees,staleQuotes,estimatedQuotes,capturedAt}=current;
  history.push({date,value,missingQuotes,unknownFees,staleQuotes,estimatedQuotes,capturedAt});
  return {current,history};
}
