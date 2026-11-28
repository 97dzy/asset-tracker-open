// Revisions preserve the transaction ID and reject new chronological oversells.
import {all,get,run} from './db.js';
import {replayTransactions} from './accounting.js';
import {isValidDateStr,toBeijingDateStr,round} from './util.js';
function requireEditable(id){const row=get('SELECT * FROM transactions WHERE id=?',Number(id));if(!row)throw Error('交易记录不存在');if(row.source==='DCA'||row.dca_plan_id||get('SELECT id FROM dca_executions WHERE transaction_id=?',row.id)||get('SELECT id FROM manual_fund_orders WHERE transaction_id=?',row.id))throw Error('此流水关联定投或金额申购，请从原业务记录处理，不能直接改写来源流水');if(!['BUY','SELL','DIVIDEND','FEE'].includes(row.type))throw Error('持仓校正请在网页处理，MCP不直接修改校正流水');return row;}
const ordered=rows=>[...rows].sort((a,b)=>(a.type==='BUY'?(a.settle_date||a.trade_date):a.trade_date).localeCompare(b.type==='BUY'?(b.settle_date||b.trade_date):b.trade_date)||a.trade_date.localeCompare(b.trade_date)||a.id-b.id);
export function transactionEditDraft(id,changes={},deleting=false){
 const before=requireEditable(id),asset=get('SELECT * FROM assets WHERE id=?',before.asset_id),rows=all('SELECT * FROM transactions WHERE asset_id=? ORDER BY id',before.asset_id);let after=null;
 if(!deleting){const keys=['tradeDate','settleDate','note',...(['BUY','SELL'].includes(before.type)?['quantity','price','fee']:['amount'])];if(Object.keys(changes).some(k=>!keys.includes(k)))throw Error('不支持修改此交易字段；标的、方向和来源不能直接改变');
 after={...before,trade_date:changes.tradeDate??before.trade_date,settle_date:changes.settleDate??before.settle_date,note:changes.note===undefined?before.note:String(changes.note).trim().slice(0,200)};
 if(!isValidDateStr(after.trade_date)||after.trade_date>toBeijingDateStr())throw Error('请填写真实、非未来的成交日期');
 for(const key of ['quantity','price','fee','amount'])if(changes[key]!==undefined){if(typeof changes[key]!=='number'||!Number.isFinite(changes[key]))throw Error('数量、成交价和金额需为有限数字');after[key]=changes[key];}
 if(['BUY','SELL'].includes(before.type)){if(after.quantity<=0||after.price<=0||after.fee<0)throw Error('数量和成交价必须大于0，手续费不能为负');if(['quantity','price','fee'].some(k=>changes[k]!==undefined))after.amount=round(after.quantity*after.price+(before.type==='BUY'?after.fee:-after.fee),6);if(!Number.isFinite(after.amount))throw Error('成交金额不正确');}
 else if(after.amount<=0)throw Error('分红或费用金额必须大于0');
 if(before.type==='BUY'&&asset.market==='CN_FUND'&&changes.tradeDate!==undefined&&changes.tradeDate!==before.trade_date&&changes.settleDate===undefined)throw Error('修改基金买入日期时，请同时填写真实确认日期');
 if(before.type==='BUY'&&asset.market!=='CN_FUND'){if(changes.settleDate!==undefined&&changes.settleDate!==after.trade_date)throw Error('场内及加密货币买入按成交日确认');after.settle_date=after.trade_date;}
 if(after.settle_date&&(!isValidDateStr(after.settle_date)||before.type==='BUY'&&after.settle_date<after.trade_date))throw Error('确认日期不正确，不能早于买入日期');
 }
 if(after&&(after.amount!==before.amount||after.trade_date!==before.trade_date)&&get("SELECT 1 AS x FROM wallet_movements WHERE reference_type='investment' AND reference_id=?",String(id)))throw Error('已关联资金账户的买入不能直接改金额或日期，请核对后撤销原交易并重新登记');
 const baseline=new Map(replayTransactions(ordered(rows)).diagnostics.map(x=>[x.transactionId,x.excessQuantity])),next=rows.filter(x=>x.id!==before.id);if(after)next.push(after);
 const issue=replayTransactions(ordered(next)).diagnostics.find(x=>x.excessQuantity>(baseline.get(x.transactionId)||0)+1e-6);if(issue)throw Error('修改或删除后会导致'+issue.tradeDate+'的卖出超出已确认持仓，请先核对后续流水');
 return {before,after,asset:{id:asset.id,name:asset.name,symbol:asset.symbol,market:asset.market,currency:asset.currency},rows};
}
export function applyTransactionEdit(id,changes,deleting=false){const p=transactionEditDraft(id,changes,deleting);if(deleting)run('DELETE FROM transactions WHERE id=?',Number(id));else{const a=p.after;run('UPDATE transactions SET trade_date=?,settle_date=?,quantity=?,price=?,fee=?,amount=?,note=? WHERE id=?',a.trade_date,a.settle_date,a.quantity,a.price,a.fee,a.amount,a.note,Number(id));}return {id:Number(id),deleted:deleting,transaction:p.after};}
