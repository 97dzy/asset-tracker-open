// Automatic ledger calculation from an exact official NAV, not a broker receipt.
import {all,get,run,tx} from './db.js';
import {addDays,addBusinessDays,nowIso,round,toBeijingDateStr,quoteBeijingDate} from './util.js';
import {calendarStatus,nextOpenDate} from './trading-calendar.js';
import {fundDcaSuspension} from './fund-holiday-notices.js';
import {assetRules,qdiiBenchmark} from './markets.js';
import {fetchFundHistory,upsertPricePoint} from './quotes.js';
import {confirmFundOrder} from './fund-orders.js';

export function fundOrderSchedule(order,asset) {
  const start=order.application_time>='15:00'?addDays(order.application_date,1):order.application_date;
  const tradeDate=nextOpenDate(start,'CN_FUND');
  if(!tradeDate)throw Error('交易日历尚未核验，暂不自动核算');
  if(fundDcaSuspension(asset,tradeDate))throw Error('基金公告暂停申购，请核对平台实际交易日，暂不自动入仓');
  // A foreign holiday can suspend subscriptions rather than merely delay NAV.
  // Without the platform receipt, never invent the next eligible overseas date.
  if(qdiiBenchmark(asset.name)) {
    const foreign=calendarStatus(tradeDate,'US_STOCK');
    if(!foreign.known||!foreign.open)throw Error('预计净值日遇海外休市或日历待核验，请核对平台实际交易日，暂不自动入仓');
  }
  const settleDate=addBusinessDays(tradeDate,assetRules(asset).settleDays,'CN_FUND',{requireKnown:true});
  return {tradeDate,settleDate};
}
function officialNav(asset,date) {
  const point=get("SELECT price FROM price_history WHERE market='CN_FUND' AND symbol=? AND date=? AND is_estimate=0 AND price>0",asset.symbol,date);
  if(point)return Number(point.price);
  const quote=get("SELECT price,quote_time,is_estimate FROM quotes_cache WHERE market='CN_FUND' AND symbol=?",asset.symbol);
  return quote&&!quote.is_estimate&&quote.price>0&&quoteBeijingDate(quote.quote_time)===date?Number(quote.price):null;
}
export function describeFundOrder(order,assetInput=null) {
  const asset=assetInput||get('SELECT * FROM assets WHERE id=?',order.asset_id);
  const enabled=order.auto_confirm!==0;
  if(order.status==='CONFIRMED')return {enabled,state:'CONFIRMED',message:'已入仓，请在交易流水查看；自动核算记录不等于平台回执'};
  if(order.status==='CANCELLED')return {enabled,state:'CANCELLED',message:'已撤销，不再自动核算'};
  if(!enabled)return {enabled,state:'MANUAL',message:'已关闭自动核算，等待手动录入确认结果'};
  if(order.status!=='DEDUCTED')return {enabled,state:'WAIT_DEBIT',message:'尚未扣款，暂不自动计算份额或入仓'};
  if(order.fee==null)return {enabled,state:'WAIT_FEE',message:'手续费未知；补一次实际费用或费率后即可自动跟进'};
  try {
    if(!asset||asset.market!=='CN_FUND')throw Error('仅支持场外基金自动核算');
    const timing=fundOrderSchedule(order,asset),today=toBeijingDateStr();
    if(timing.tradeDate>today)return {enabled,...timing,state:'WAIT_TRADE',message:`15:00截止及休市顺延后，等待 ${timing.tradeDate} 官方净值`};
    const nav=officialNav(asset,timing.tradeDate);
    if(!(nav>0))return {enabled,...timing,state:'WAIT_NAV',message:`等待 ${timing.tradeDate} 官方净值，公布后自动计算份额，不使用旧净值或估值`};
    const quantity=round((order.gross_amount-order.fee)/nav,2);
    if(!(quantity>0))throw Error('净申购额不足0.01份，请核对平台实际份额');
    if(timing.settleDate>today)return {enabled,...timing,nav,quantity,state:'WAIT_SETTLEMENT',message:`官方净值 ${nav}，测算 ${quantity} 份，预计 ${timing.settleDate} 入仓`};
    return {enabled,...timing,nav,quantity,state:'READY',message:'官方净值已公布，正在按确认规则自动核算入仓'};
  }catch(error){return {enabled,state:'REVIEW',message:error.message};}
}
const attempts=new Map();
let pending=null;
export async function processFundOrders({fetchMissing=true}={}) {
  if(pending)return pending;
  pending=(async()=>{
    const orders=all("SELECT * FROM manual_fund_orders WHERE status='DEDUCTED' AND auto_confirm=1 ORDER BY application_date,id");
    const results=[];let fetchCount=0;
    for(const original of orders) {
      const asset=get('SELECT * FROM assets WHERE id=?',original.asset_id);
      let info=describeFundOrder(original,asset);
      if(fetchMissing&&info.state==='WAIT_NAV'&&fetchCount<5&&Date.now()-(attempts.get(asset.symbol)||0)>300000) {
        attempts.set(asset.symbol,Date.now());fetchCount++;
        try {
          const rows=await fetchFundHistory(asset.symbol,120);
          tx(()=>{for(const row of rows)if(row.date===info.tradeDate&&Number.isFinite(row.price)&&row.price>0)upsertPricePoint('CN_FUND',asset.symbol,row.date,row.price);});
        }catch{/* Missing official NAV is a retryable wait, never a substitute quote. */}
      }
      const order=get('SELECT * FROM manual_fund_orders WHERE id=?',original.id);
      if(!order)continue;
      info=describeFundOrder(order);
      if(info.state==='READY') {
        try {
          const transaction=await confirmFundOrder(order.id,{quantity:info.quantity,price:info.nav,fee:order.fee,tradeDate:info.tradeDate,settleDate:info.settleDate,automatic:true,expectedUpdatedAt:order.updated_at});
          results.push({id:order.id,state:'CONFIRMED',transactionId:transaction.id});continue;
        }catch(error){info={state:'REVIEW',message:error.message};}
      }
      if(order.status==='DEDUCTED'&&order.auto_message!==info.message)run("UPDATE manual_fund_orders SET auto_message=? WHERE id=? AND status='DEDUCTED'",info.message,order.id);
      results.push({id:order.id,...info});
    }
    return results;
  })().finally(()=>{pending=null;});
  return pending;
}
