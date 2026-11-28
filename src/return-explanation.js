import {computeOverview,computePositions,computeToday,portfolioCurve} from './accounting.js';
import {awaitingNavPeriods} from './dca.js';
import {addAwaitingAssets} from './investment-overview.js';
import {round,toBeijingDateStr} from './util.js';

export function returnExplanation(metric,date) {
  if(metric==='trend'){
    const {points,base}=portfolioCurve(1,{includeTrades:false,explainDate:date||''});
    const record=points[0];
    if(!record)return {metric,empty:true};
    return {metric,base,asOf:record.date,amount:record.value===null?null:round(record.value-record.cost,2),
      marketValue:record.value,invested:record.cost,missingSymbols:record.missingSymbols||[],sources:record.sources};
  }
  if(metric!=='today'&&metric!=='total')throw Error('收益类型不正确');
  const positions=computePositions();
  const sources=positions.positions.map(p=>({
    id:p.assetId,name:p.name,symbol:p.symbol,market:p.market,currency:p.currency,
    price:p.price,quoteDate:p.quoteDate||null,source:p.priceSource||null,
    status:p.priceStateText,stale:p.isStale,estimated:p.isEstimate,missing:p.priceMissing,
    contributedToday:p.isTodayQuote,hasPosition:p.hasPosition,
    today:p.todayChangeBase,unrealized:p.unrealizedBase,realized:p.realizedBase,amount:p.totalPnlBase,
  }));
  if(metric==='today'){
    const total=computeToday(positions),ids=new Set(total.items.map(item=>item.assetId));
    return {metric,asOf:total.date,amount:total.total,pct:total.pct,base:total.base,denominator:total.prevValue,
      staleCount:total.staleCount,sources:sources.filter(row=>ids.has(row.id)).sort((a,b)=>Math.abs(b.today)-Math.abs(a.today))};
  }
  const awaiting=awaitingNavPeriods(),total=addAwaitingAssets(computeOverview(positions),awaiting);
  const active=new Set(positions.positions.filter(p=>p.hasPosition||p.netInvestedBase||p.realizedBase||p.totalPnlBase||p.isPending||p.manualOrderCount).map(p=>p.assetId));
  return {metric,asOf:toBeijingDateStr(),amount:total.totalPnl,pct:total.totalPnlPct,base:total.base,
    realized:total.totalRealized,unrealized:total.totalUnrealized,invested:total.netInvested,
    fees:total.fees,dividends:total.dividend,awaitingFees:total.awaitingFees,unconfirmedFees:total.unconfirmedFees,
    sources:sources.filter(row=>active.has(row.id)).sort((a,b)=>Math.abs(b.amount)-Math.abs(a.amount))};
}
