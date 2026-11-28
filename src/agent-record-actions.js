import {createHash} from 'node:crypto';
import {all,get} from './db.js';
import {walletEntryDetails,walletEntryDraft,updateWalletEntryInTransaction,deleteWalletEntryInTransaction} from './wallet.js';
import {transactionEditDraft,applyTransactionEdit} from './transaction-edits.js';
import {updatePlan,deletePlan} from './dca.js';
import {updateFundOrderInTransaction,cancelFundOrderInTransaction} from './fund-orders.js';
import {isValidDateStr,toBeijingDateStr,round} from './util.js';
export const RECORD_ACTIONS=new Set(['wallet_update','wallet_delete','trade_update','trade_delete','plan_update','plan_delete','fund_order_update','fund_order_cancel']);
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const idOf=id=>{if(!Number.isSafeInteger(id)||id<=0)throw Error('请查询后提供真实的正整数记录编号');return id;};
const need=(table,id)=>{const row=get('SELECT * FROM '+table+' WHERE id=?',idOf(id));if(!row)throw Error('记录不存在，可能已被删除');return row;};
const object=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
export function agentRecord(entity,id){idOf(id);if(entity==='wallet')return walletEntryDetails(id).entry;const tables={transaction:'transactions',plan:'dca_plans',fund_order:'manual_fund_orders'};if(!Object.hasOwn(tables,entity))throw Error('记录类型不支持');return need(tables[entity],id);}
export function recordActionAlias(name,args){const map={wallet:'wallet',transaction:'trade',plan:'plan',fund_order:'fund_order'},base=Object.hasOwn(map,args.entity)?map[args.entity]:null;if(!base)throw Error('请选择wallet、transaction、plan或fund_order');return {action:base+'_'+(name==='ledger_update'?'update':base==='fund_order'?'cancel':'delete'),data:{id:args.id,...(name==='ledger_update'?{changes:args.changes}:{}),...(args.refundConfirmed!==undefined?{refundConfirmed:args.refundConfirmed}:{})}};}
function rawFingerprint(action,id){
 if(action.startsWith('wallet_'))return [walletEntryDetails(id)];
 if(action.startsWith('trade_')){const r=need('transactions',id);return [r,need('assets',r.asset_id),all('SELECT * FROM transactions WHERE asset_id=? ORDER BY id',r.asset_id),all('SELECT * FROM manual_fund_orders WHERE transaction_id=?',id),all('SELECT * FROM dca_executions WHERE transaction_id=?',id)];}
 if(action.startsWith('plan_'))return [need('dca_plans',id),all('SELECT * FROM dca_amount_changes WHERE plan_id=? ORDER BY id',id),all('SELECT * FROM dca_executions WHERE plan_id=? ORDER BY id',id)];
 return need('manual_fund_orders',id);
}
export function prepareRecordAction(action,data){
 if(!RECORD_ACTIONS.has(action)||!object(data))throw Error('不支持此修改或删除操作');const id=idOf(data.id),updating=action.endsWith('_update');
 const keys=updating?['id','changes']:action==='fund_order_cancel'?['id','refundConfirmed']:['id'];if(Object.keys(data).some(k=>!keys.includes(k)))throw Error('操作包含不支持的字段');
 const c=data.changes;if(updating&&(!object(c)||!Object.keys(c).length))throw Error('请填写要修改的字段');let before,after=null,effects=[];
 if(action.startsWith('wallet_')){const p=walletEntryDraft(id,c||{},{deleting:!updating});before=p.before;after=p.after;effects=p.financialImpact;}
 else if(action.startsWith('trade_')){const p=transactionEditDraft(id,c||{},!updating);before={...p.before,assetName:p.asset.name,symbol:p.asset.symbol,currency:p.asset.currency};after=p.after;effects=[{notice:'只修正账本，不在交易平台撤单或退钱；重新核对后续持仓与收益'}];}
 else if(action.startsWith('plan_')){before=need('dca_plans',id);const executions=all('SELECT id,status,transaction_id FROM dca_executions WHERE plan_id=?',id);effects=[{executionRecordsRemoved:updating?0:executions.length,amountChangeRecordsRemoved:updating?0:get('SELECT COUNT(*) AS n FROM dca_amount_changes WHERE plan_id=?',id).n,retainedTransactions:get('SELECT COUNT(*) AS n FROM transactions WHERE dca_plan_id=?',id).n,pendingExecutions:executions.filter(x=>!x.transaction_id&&['PENDING','AWAITING_NAV','DEFERRED'].includes(x.status)).length,notice:updating?'历史成交保留；周期调整会重新安排未成交期次':'删除计划及排期记录；历史交易和持仓保留，不撤销真实平台定投'}];
 if(updating){const allowed=['name','mode','feeRate','frequency','weekday','dayOfMonth','endDate'];if(Object.keys(c).some(k=>!allowed.includes(k)))throw Error('此操作可修改名称、模式、费率和排期；金额请用plan_amount指定生效日，历史起始日不直接改写');
 if(c.name!==undefined&&(typeof c.name!=='string'||!c.name.trim()||c.name.length>80))throw Error('计划名称需为1至80字');if(c.mode!==undefined&&!['REMIND','AUTO_RECORD'].includes(c.mode))throw Error('计划模式不正确');if(c.feeRate!==undefined&&c.feeRate!==null&&(typeof c.feeRate!=='number'||!Number.isFinite(c.feeRate)||c.feeRate<0||c.feeRate>10))throw Error('费率需为0至10之间的数字');
 after={...before};const names={name:'name',mode:'mode',feeRate:'fee_rate',frequency:'frequency',weekday:'weekday',dayOfMonth:'day_of_month',endDate:'end_date'};for(const [k,v] of Object.entries(c))after[names[k]]=k==='endDate'&&v===''?null:v;
 if(!['DAILY','WEEKLY','MONTHLY'].includes(after.frequency))throw Error('周期不正确');if(after.frequency==='WEEKLY'&&(!Number.isInteger(after.weekday)||after.weekday<0||after.weekday>6))throw Error('周投需提供0至6的星期');if(after.frequency==='MONTHLY'&&(!Number.isInteger(after.day_of_month)||after.day_of_month<1||after.day_of_month>31))throw Error('月投需提供1至31的日期');if(after.end_date&&(!isValidDateStr(after.end_date)||after.end_date<before.start_date))throw Error('结束日期不正确或早于起始日');
 if(after.frequency==='DAILY'){after.weekday=null;after.day_of_month=null;}else if(after.frequency==='WEEKLY')after.day_of_month=null;else after.weekday=null;
 }}else{before=need('manual_fund_orders',id);if(!['APPLIED','DEDUCTED'].includes(before.status))throw Error('只支持修改或撤销未确认申购；已确认记录需从原业务处理');
 if(action==='fund_order_cancel'){if(data.refundConfirmed!==undefined&&typeof data.refundConfirmed!=='boolean')throw Error('请明确是否已退款');if(before.status==='DEDUCTED'&&data.refundConfirmed!==true)throw Error('这笔申购已扣款，必须确认实际退款后才能撤销');after={...before,status:'CANCELLED'};effects=[{notice:'只标记撤销，不执行真实退款；不会新增成交份额'}];}
 else{if(Object.keys(c).some(k=>!['fee','feeRate','autoConfirm'].includes(k)))throw Error('申购仅支持修改手续费、费率与自动核算设置');if(c.fee!==undefined&&c.fee!==null&&(typeof c.fee!=='number'||!Number.isFinite(c.fee)||c.fee<0||c.fee>=before.gross_amount))throw Error('手续费需非负且小于申购金额');if(c.feeRate!==undefined&&c.feeRate!==null&&(typeof c.feeRate!=='number'||!Number.isFinite(c.feeRate)||c.feeRate<0||c.feeRate>10))throw Error('费率需为0至10之间的数字');if(c.autoConfirm!==undefined&&typeof c.autoConfirm!=='boolean')throw Error('自动确认需为true或false');after={...before,fee:c.fee!==undefined?c.fee:c.feeRate!=null?round(before.gross_amount-before.gross_amount/(1+c.feeRate/100),2):before.fee,fee_rate:c.fee!==undefined?null:c.feeRate??before.fee_rate,auto_confirm:c.autoConfirm===undefined?before.auto_confirm:c.autoConfirm?1:0};}}
 return {before,after,effects,expected:hash([rawFingerprint(action,id),effects])};
}
// Caller owns a single transaction including the saved MCP result.
export function applyRecordAction(action,data){const id=data.id,c=data.changes;
 if(action==='wallet_update')return updateWalletEntryInTransaction(id,c);
 if(action==='wallet_delete')return deleteWalletEntryInTransaction(id);
 if(action==='trade_update'||action==='trade_delete')return applyTransactionEdit(id,c||{},action==='trade_delete');
 if(action==='plan_update'){const p=need('dca_plans',id);return updatePlan(id,{...c,...(c.endDate!==undefined?{startDate:p.start_date}:{})});}
 if(action==='plan_delete'){deletePlan(id);return {id,deleted:true,historicalTransactionsRetained:true};}
 if(action==='fund_order_update')return updateFundOrderInTransaction(id,c);
 if(action==='fund_order_cancel')return cancelFundOrderInTransaction(id,{refundConfirmed:data.refundConfirmed===true});
 throw Error('操作不支持');
}
