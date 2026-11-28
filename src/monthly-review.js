// Read-only monthly attribution. Reuses the ledger's weighted-cost replay;
// contributions are cash movements, never profits. No historical FX invented.
import { all, get } from './db.js';
import { buyCashAmount, replayTransactions } from './accounting.js';
import { getFxTable, rateOf } from './quotes.js';
import { effectiveTradeDate, resolveFeeRate, splitFee } from './dca.js';
import { toBeijingDateStr, quoteBeijingDate, addDays, round, num } from './util.js';

export function reviewMonth(value = toBeijingDateStr().slice(0, 7)) {
  const month = String(value);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month < '1900-01' || month > toBeijingDateStr().slice(0, 7)) {
    throw new Error('月份不合法，不能选择未来月份');
  }
  const start = `${month}-01`;
  const [year, m] = month.split('-').map(Number);
  const end = `${month}-${String(new Date(Date.UTC(year, m, 0)).getUTCDate()).padStart(2, '0')}`;
  return { month, start, end, cutoff: end < toBeijingDateStr() ? end : toBeijingDateStr(), previous: addDays(start, -1) };
}

const effective = t => t.type === 'BUY' ? (t.settle_date || t.trade_date) : t.trade_date;
const order = (a, b) => effective(a).localeCompare(effective(b)) || a.trade_date.localeCompare(b.trade_date) || a.id - b.id;
const feeOf = t => t.type === 'FEE' ? num(t.amount) || num(t.fee) : ['BUY','SELL'].includes(t.type) ? num(t.fee) : 0;

function boundary(asset, rows, date) {
  const settled = rows.filter(t => effective(t) <= date).sort(order);
  const state = replayTransactions(settled);
  const pendingFee = rows.filter(t => t.type === 'BUY' && t.trade_date <= date && effective(t) > date).reduce((s, t) => s + num(t.fee), 0);
  let price = null;
  if (state.quantity > 1e-10) {
    const history = get('SELECT date,price,is_estimate FROM price_history WHERE market=? AND symbol=? AND date<=? AND price>0 ORDER BY date DESC LIMIT 1', asset.market, asset.symbol, date);
    const cached = get('SELECT price,quote_time,is_estimate FROM quotes_cache WHERE market=? AND symbol=? AND price>0', asset.market, asset.symbol);
    const cachedDate = cached && quoteBeijingDate(cached.quote_time);
    // A present-day quote must NEVER fill a historical month boundary.
    price = cachedDate && cachedDate <= date && (!history || cachedDate > history.date)
      ? { date: cachedDate, price: cached.price, is_estimate: cached.is_estimate }
      : history;
  }
  return {
    quantity: state.quantity, date: price?.date || null, estimate: !!price?.is_estimate,
    missing: state.quantity > 1e-10 && !price,
    pnl: state.quantity > 1e-10 && !price ? null : state.realized + (state.quantity > 1e-10 ? state.quantity * price.price - state.cost : 0) - pendingFee,
  };
}

export function monthlyReview(value) {
  const period = reviewMonth(value);
  const txs = all('SELECT * FROM transactions WHERE trade_date<=? ORDER BY trade_date,id', period.cutoff);
  const awaiting = all(`SELECT e.*,p.asset_id,p.frequency,p.fee_rate,a.market FROM dca_executions e
    JOIN dca_plans p ON p.id=e.plan_id JOIN assets a ON a.id=p.asset_id
    WHERE e.status='AWAITING_NAV' AND NOT EXISTS(SELECT 1 FROM transactions t WHERE t.id=e.transaction_id)`)
    .map(e => ({...e,date:effectiveTradeDate(e,e.planned_date),fee:e.fee==null?splitFee(num(e.amount),resolveFeeRate(e)).fee:num(e.fee),feeEstimated:e.fee==null}));
  awaiting.push(...all("SELECT asset_id,application_date AS date,gross_amount AS amount,fee FROM manual_fund_orders WHERE status='DEDUCTED'").map(o=>({...o,source:'MANUAL',fee:num(o.fee),feeEstimated:o.fee==null})));
  const grouped = new Map();
  for (const t of txs) { if (!grouped.has(t.asset_id)) grouped.set(t.asset_id, []); grouped.get(t.asset_id).push(t); }
  const fx = getFxTable();
  const items = [];
  for (const asset of all('SELECT * FROM assets ORDER BY id')) {
    const rows = grouped.get(asset.id) || [];
    const navRows = awaiting.filter(e => e.asset_id === asset.id && e.date <= period.cutoff);
    if (!rows.length && !navRows.length) continue;
    const before = boundary(asset, rows, period.previous), after = boundary(asset, rows, period.cutoff);
    if (before.pnl !== null) before.pnl -= navRows.filter(e=>e.date<=period.previous).reduce((s,e)=>s+e.fee,0);
    if (after.pnl !== null) after.pnl -= navRows.reduce((s,e)=>s+e.fee,0);
    const monthRows = rows.filter(t => t.trade_date >= period.start);
    const monthNav = navRows.filter(e=>e.date>=period.start);
    if (!monthRows.length && !monthNav.length && !before.quantity && !after.quantity && before.pnl === after.pnl) continue;
    const rate = rateOf(asset.currency, 'CNY', fx);
    const convert = v => round(v * rate, 2);
    const corrections = monthRows.filter(t => t.type === 'ADJUST').length;
    const reasons = [];
    if (before.missing) reasons.push('缺少月初持仓的历史价格');
    if (after.missing) reasons.push('缺少期末持仓的历史价格');
    if (corrections) reasons.push('本月存在持仓校正，无法把校正差额当成投资收益');
    const pnl = reasons.length ? null : convert(after.pnl - before.pnl);
    items.push({
      assetId: asset.id, name: asset.name, symbol: asset.symbol, market: asset.market, currency: asset.currency,
      pnl, startQuoteDate: before.date, endQuoteDate: after.date, estimate: before.estimate || after.estimate,
      reasons, corrections, transactions: monthRows.length,
      buy: convert(monthRows.filter(t => t.type === 'BUY').reduce((s,t) => s + buyCashAmount(t), 0) + monthNav.reduce((s,e)=>s+num(e.amount),0)),
      sell: convert(monthRows.filter(t => t.type === 'SELL').reduce((s,t) => s + num(t.quantity) * num(t.price) - num(t.fee), 0)),
      dividend: convert(monthRows.filter(t => t.type === 'DIVIDEND').reduce((s,t) => s + (num(t.amount) || num(t.quantity) * num(t.price)), 0)),
      fees: convert(monthRows.reduce((s,t) => s + feeOf(t), 0) + monthNav.reduce((s,e)=>s+e.fee,0)),
      awaitingCount: monthNav.length, awaitingAmount: convert(monthNav.reduce((s,e)=>s+num(e.amount),0)), feesEstimated: monthNav.some(e=>e.feeEstimated),
      standaloneFees: convert(monthRows.filter(t => t.type === 'FEE').reduce((s,t) => s + feeOf(t), 0)),
      dcaAmount: convert(monthRows.filter(t => t.type === 'BUY' && t.source === 'DCA').reduce((s,t) => s + buyCashAmount(t), 0)),
      dcaCount: monthRows.filter(t => t.type === 'BUY' && t.source === 'DCA').length,
    });
  }
  items.sort((a,b) => (a.pnl === null) - (b.pnl === null) || Math.abs(b.pnl || 0) - Math.abs(a.pnl || 0));
  const sum = key => round(items.reduce((s,t) => s + (t[key] || 0), 0), 2);
  const missing = items.filter(t => t.pnl === null).length;
  const firstDate = [get('SELECT MIN(trade_date) AS date FROM transactions')?.date,...awaiting.map(e=>e.date)].filter(d=>d && d<=toBeijingDateStr()).sort()[0];
  return {
    ...period, base: 'CNY', range: { min: (firstDate || period.start).slice(0,7), max: toBeijingDateStr().slice(0,7) },
    partialMonth: period.end > period.cutoff, items,
    summary: { pnl: missing || !items.length ? null : sum('pnl'), knownPnl: items.some(t=>t.pnl!==null) ? sum('pnl') : null,
      missing, estimated: items.filter(t=>t.estimate).length, buy: sum('buy'), sell: sum('sell'), dividend: sum('dividend'), fees: sum('fees'),
      dcaAmount: sum('dcaAmount'), dcaCount: sum('dcaCount'), transactions: sum('transactions'),
      awaitingCount: sum('awaitingCount'), awaitingAmount: sum('awaitingAmount'), feesEstimated: items.some(i=>i.feesEstimated),
      netCash: round(sum('buy') - sum('sell') - sum('dividend') + sum('standaloneFees'),2) },
    methodology: '月度盈亏 = 期末累计盈亏 − 月初累计盈亏；沿用持仓加权成本核算，已包含手续费和分红。买入扣款、卖出到账单列，不作为收益；在途申购手续费在扣款日计入亏损，确认日不重复扣除。外币按当前账本汇率折算，不含历史汇率波动归因。价格沿用边界日可用的最后报价，净值滞后和估值会明确标记。',
  };
}
