// ============================================================
//  成本核算内核 · 移动加权平均成本法
//
//  规则（与 UI 帮助文案保持一致）：
//    买入  quantity += q;  cost += actualDebit (includes the purchase fee)
//    卖出  realized += q * (p - avgCost) - fee
//          cost -= q * avgCost        ← 均价保持不变
//          quantity -= q
//    分红  realized += amount
//    费用  计入持仓成本（无持仓时计入已实现）
//    avgCost = cost / quantity
// ============================================================

import { all, get, run, tx, getSettings } from './db.js';
import {debitInvestment} from './investment-funding.js';
import {removeMovement} from './wallet-finance.js';
import { getQuotesMap, getFxTable, convert, rateOf } from './quotes.js';
import { marketMeta, currencyFor, marketRank, assetRules, priceStateOf } from './markets.js';
import { resolveCategory, categoryMeta } from './categories.js';
import { num, round, nowIso, toBeijingDateStr, quoteBeijingDate, toDateStr, addBusinessDays, daysBetween, isValidDateStr } from './util.js';

const EPS = 1e-9;

/** 基准货币：按需求固定为人民币，所有仓位一律折算 CNY */
export const BASE_CURRENCY = 'CNY';

export const TX_TYPES = {
  BUY: '加仓（买入）',
  SELL: '减仓（卖出）',
  DIVIDEND: '分红',
  FEE: '费用',
  ADJUST: '持仓校正',
};

/** 非现金流水：不产生当日盈亏，只修正账面持仓 */
export const ADJUST_TYPES = ['ADJUST'];

export const TX_SOURCES = ['MANUAL', 'DCA', 'IMPORT', 'CORRECT'];

// 按实际到账顺序核算，避免尚未确认的申购影响此前卖出的移动均价。
function effectiveOrder(a, b) {
  const date = t => t.type === 'BUY' ? (t.settle_date || t.trade_date) : t.trade_date;
  return String(date(a)).localeCompare(String(date(b)))
    || String(a.trade_date).localeCompare(String(b.trade_date)) || num(a.id) - num(b.id);
}

/** A future transaction is not a present balance; BUY additionally waits for settlement. */
export function settledTransactions(rows, today = toBeijingDateStr()) {
  return rows.filter(t => t.trade_date <= today
    && (t.type !== 'BUY' || !t.settle_date || t.settle_date <= today)).sort(effectiveOrder);
}

// ------------------------------------------------------------
//  单标的流水重放
// ------------------------------------------------------------
export function buyCashAmount(trade) {
  const amount=num(trade.amount);
  return amount>0 ? amount : num(trade.quantity)*num(trade.price)+num(trade.fee);
}

export function replayTransactions(rows) {
  let quantity = 0;
  let cost = 0;
  let referenceCost = 0;
  let realized = 0;
  let grossBuy = 0;
  let grossSell = 0;
  let dividend = 0;
  let fees = 0;
  let cashOut = 0;
  let cashIn = 0;
  let buyCount = 0;
  let sellCount = 0;
  const diagnostics = [];

  for (const t of rows) {
    const q = num(t.quantity);
    const p = num(t.price);
    const fee = num(t.fee);
    const amount = num(t.amount);

    switch (t.type) {
      case 'BUY': {
        const spend = buyCashAmount(t);
        quantity += q;
        cost += spend;
        referenceCost += q * p;
        grossBuy += spend - fee;
        fees += fee;
        cashOut += spend;
        buyCount += 1;
        break;
      }
      case 'SELL': {
        if (q > quantity + EPS) diagnostics.push({
          code: 'SELL_EXCEEDS_AVAILABLE', transactionId: t.id ?? null,
          tradeDate: t.trade_date || null, requestedQuantity: q,
          availableQuantity: round(quantity, 10), excessQuantity: round(q - quantity, 10),
        });
        const sellQty = Math.min(q, quantity);
        if (sellQty <= EPS) break;
        const avgCost = quantity > EPS ? cost / quantity : 0;
        const proceeds = sellQty * p - fee;
        realized += sellQty * (p - avgCost) - fee;
        cost -= sellQty * avgCost;
        referenceCost *= (quantity-sellQty)/quantity;
        quantity -= sellQty;
        grossSell += sellQty * p;
        fees += fee;
        cashIn += proceeds;
        sellCount += 1;
        if (quantity < EPS) { quantity = 0; cost = 0; referenceCost = 0; }
        break;
      }
      case 'DIVIDEND': {
        const inc = amount || q * p;
        realized += inc;
        dividend += inc;
        cashIn += inc;
        break;
      }
      case 'FEE': {
        const f = amount || fee;
        if (quantity > EPS) cost += f;
        else realized -= f;
        fees += f;
        cashOut += f;
        break;
      }
      case 'ADJUST': {
        // 持仓校正：把账面直接设成「券商里的实际值」。
        //   quantity = 校正后的实际份额
        //   amount   = 校正后的实际总投入本金
        //
        // 差额**不碰已实现盈亏**（否则历史误记会被当成盈亏，数字全脏），
        // 而是按本金增减计入净投入 —— 这样「持仓成本 ↔ 净投入」两个口径始终自洽，
        // 净投入收益率也不会因为一次校正而失真。
        // 累计买入 grossBuy 保持只统计真实买入，不因校正而虚增。
        const targetQty = q > EPS ? q : 0;
        const targetCost = amount > EPS ? amount : 0;
        const delta = targetCost - cost;
        if (delta > 0) cashOut += delta;
        else if (delta < 0) cashIn += -delta;
        quantity = targetQty;
        cost = targetCost;
        referenceCost = targetCost;
        if (quantity < EPS) { quantity = 0; cost = 0; }
        break;
      }
      default:
        break;
    }
    if (cost < EPS && quantity < EPS) cost = 0;
  }

  const avgCost = quantity > EPS ? cost / quantity : 0;
  const netInvested = cashOut - cashIn;

  return {
    quantity: round(quantity, 10),
    cost: round(cost, 6),
    avgCost: round(avgCost, 10),
    referencePrice: quantity>EPS ? round(referenceCost/quantity,10) : 0,
    realized: round(realized, 6),
    grossBuy: round(grossBuy, 4),
    grossSell: round(grossSell, 4),
    dividend: round(dividend, 4),
    fees: round(fees, 4),
    netInvested: round(netInvested, 4),
    buyCount,
    sellCount,
    txCount: rows.length,
    diagnostics,
  };
}

// ------------------------------------------------------------
//  全量持仓
// ------------------------------------------------------------
function splitTx(txList) {
  const map = new Map();
  for (const t of txList) {
    if (!map.has(t.asset_id)) map.set(t.asset_id, []);
    map.get(t.asset_id).push({
      ...t,
      quantity: num(t.quantity),
      price: num(t.price),
      fee: num(t.fee),
      amount: num(t.amount),
    });
  }
  return map;
}

/**
 * 在途（待确认）份额。
 *
 * 只统计买入侧：场外基金申购当天钱已扣、份额要 T+1（QDII T+2）才到账，
 * 这段时间里这笔钱是「在途申购」。卖出相反——提交赎回即冻结份额，
 * 所以不纳入在途，直接在当前持仓里扣掉。
 *
 * @param {Array} rows 已规范化的流水（同一标的，按日期升序）
 * @param {string} today YYYY-MM-DD
 */
export function pendingInfo(rows, today = toBeijingDateStr()) {
  let qty = 0;
  let amount = 0;
  let fee = 0;
  let settleDate = null;
  let count = 0;
  const items = [];
  for (const t of rows) {
    if (t.type !== 'BUY') continue;
    if (t.trade_date > today) continue;
    const sd = t.settle_date || t.trade_date;
    if (!sd || sd <= today) continue;   // 已确认（历史流水 settle_date == trade_date）
    const amt = buyCashAmount(t) - num(t.fee);
    const charge = num(t.fee);
    qty += num(t.quantity);
    amount += amt;
    fee += charge;
    items.push({ amount: amt, fee: charge, settleDate: sd });
    count += 1;
    if (!settleDate || sd > settleDate) settleDate = sd;
  }
  // items 保留逐笔金额：折算成基准币时要「每笔先舍到分、再累加」，
  // 与待确认清单（pendingDetails）完全一致，否则两处会差 1 分钱
  return { qty: round(qty, 10), amount: round(amount, 4), fee: round(fee, 4), settleDate, count, items };
}

/**
 * 全站在途申购明细（逐笔）。
 *
 * 「钱已经扣了、份额还没确认」的这段时间，资产既不在现金里、也没进持仓市值，
 * 最容易变成账本上的黑洞。这个接口把每一笔摊开：
 * 哪天买的、哪天确认、还剩几天、多少钱、多少份额、现在浮盈多少。
 */
export function pendingDetails() {
  const today = toBeijingDateStr();
  const now = new Date();
  const base = getSettings().base_currency || BASE_CURRENCY;
  const fx = getFxTable();
  const quotes = getQuotesMap();

  const rows = all(`
    SELECT t.id, t.asset_id, t.trade_date, t.settle_date, t.quantity, t.price, t.fee, t.amount,
           t.note, t.source, t.dca_plan_id,
           a.market, a.symbol, a.name AS asset_name, a.currency,
           a.settle_days, a.price_mode,
           p.name AS plan_name
      FROM transactions t
      JOIN assets a ON a.id = t.asset_id
      LEFT JOIN dca_plans p ON p.id = t.dca_plan_id
     WHERE t.type = 'BUY'
       AND t.trade_date <= ?
       AND t.settle_date IS NOT NULL AND t.settle_date > ?
     ORDER BY t.settle_date ASC, t.trade_date ASC, t.id ASC
  `, today, today);

  const items = rows.map((r) => {
    const meta = marketMeta(r.market);
    // 注意要补上 name —— assetRules 靠名称关键词判定 QDII（T+2）
    const rules = assetRules({ ...r, name: r.asset_name });
    const q = quotes.get(`${r.market}:${r.symbol}`) || null;
    const state = priceStateOf({
      market: r.market, priceMode: rules.priceMode,
      isEstimate: q?.isEstimate, quoteDate: q?.quoteTime, now,
    });
    const cur = r.currency || currencyFor(r.market);
    const invested = buyCashAmount(r);
    const netSubscription = invested - num(r.fee);
    const markPrice = q && q.price > 0 ? num(q.price) : num(r.price);
    const marked = num(r.quantity) * markPrice;

    return {
      id: r.id,
      assetId: r.asset_id,
      market: r.market,
      marketLabel: meta?.label ?? r.market,
      marketShort: meta?.short ?? r.market,
      symbol: r.symbol,
      name: q?.name || r.asset_name,
      currency: cur,

      tradeDate: r.trade_date,
      settleDate: r.settle_date,
      daysLeft: daysBetween(today, r.settle_date),

      quantity: num(r.quantity),
      price: num(r.price),
      fee: num(r.fee),
      amount: round(netSubscription, 4),
      amountBase: round(convert(netSubscription, cur, base, fx), 2),
      grossAmount: round(invested, 4),
      grossAmountBase: round(convert(invested, cur, base, fx), 2),
      feeBase: round(convert(num(r.fee), cur, base, fx), 2),
      currentPrice: q?.price ?? null,
      currentValueBase: round(convert(marked, cur, base, fx), 2),
      floatingPnlBase: round(convert(marked - invested, cur, base, fx), 2),
      floatingPct: invested > EPS ? round(((marked - invested) / invested) * 100, 2) : 0,
      isEstimate: q?.isEstimate || false,

      source: r.source,
      planId: r.dca_plan_id,
      planName: r.plan_name || null,
      note: r.note || '',

      settleText: rules.settleText,
      priceModeText: rules.priceModeText,
      priceState: state.key,
      priceStateText: state.label,
      priceStateTip: state.tip,
      isQdii: rules.isQdii,
    };
  });

  // 按确认日分组：一眼看出「明天到账多少、后天到账多少」
  const groups = [];
  for (const it of items) {
    let g = groups.find((x) => x.date === it.settleDate);
    if (!g) {
      g = { date: it.settleDate, daysLeft: it.daysLeft, count: 0, amountBase: 0, items: [] };
      groups.push(g);
    }
    g.count += 1;
    g.amountBase = round(g.amountBase + it.amountBase, 2);
    g.items.push(it);
  }

  const sum = (fn) => round(items.reduce((a, i) => a + num(fn(i)), 0), 2);

  return {
    base,
    date: today,
    items,
    groups,
    count: items.length,
    totalAmountBase: sum((i) => i.amountBase),
    totalValueBase: sum((i) => i.currentValueBase),
    totalPnlBase: sum((i) => i.floatingPnlBase),
    nearestSettleDate: items[0]?.settleDate ?? null,
    updatedAt: nowIso(),
  };
}

/**
 * 计算全部持仓（含实时价、盈亏、多币种折算）
 */
export function computePositions() {
  const settings = getSettings();
  const base = settings.base_currency || BASE_CURRENCY;
  const assets = all('SELECT * FROM assets ORDER BY id');
  const txList = all('SELECT * FROM transactions ORDER BY asset_id, trade_date, id');
  const grouped = splitTx(txList);
  const fundOrders = all("SELECT * FROM manual_fund_orders WHERE status='DEDUCTED'");
  const quotes = getQuotesMap();
  const fx = getFxTable();
  const today = toBeijingDateStr();
  const now = new Date();

  const positions = [];

  for (const asset of assets) {
    const rows = grouped.get(asset.id) || [];
    // 份额要等确认日才真正到账：未确认的买入**不计入持仓**，
    // 而是单列到「在途申购」。否则今天刚申购的场外基金当天就会虚增市值。
    // （卖出相反——提交赎回即冻结份额，所以照常扣减。）
    const settled = settledTransactions(rows, today);
    const s = replayTransactions(settled);
    const quote = quotes.get(`${asset.market}:${asset.symbol}`) || null;
    const rules = assetRules(asset);
    const pending = pendingInfo(rows, today);
    // Amount-only subscriptions have no invented NAV or shares. Unknown fees stay
    // visible in the application list but cannot produce a trustworthy net value.
    const manualOrders = fundOrders.filter(o => o.asset_id === asset.id);
    const valuedOrders = manualOrders.filter(o => o.fee != null);
    const manualGross = manualOrders.reduce((sum,o) => sum + o.gross_amount, 0);
    const pendingGross = pending.items.reduce((sum,o)=>sum+o.amount+o.fee,0);
    const manualNet = valuedOrders.reduce((sum,o) => sum + o.gross_amount - o.fee, 0);
    for (const order of valuedOrders) {
      const amount = order.gross_amount - order.fee;
      pending.amount += amount; pending.fee += order.fee;
      pending.items.push({amount,fee:order.fee,settleDate:null});
    }
    pending.count += manualOrders.length;
    // 类别（配置结构用）+ 取价状态（此刻这条报价的真实情况）
    const category = resolveCategory(asset);
    const catMeta = categoryMeta(category);
    const state = priceStateOf({
      market: asset.market, priceMode: rules.priceMode,
      isEstimate: quote?.isEstimate, quoteDate: quote?.quoteTime, now,
    });
    // 这条报价「属于哪一天」—— 决定它能不能算进「今天」。
    // dayChange 是「这条报价相对它上一交易日的变动」，是**那个交易日**的涨跌，不是「今天」的涨跌。
    // 假期 / 休市 / 净值未出时最新报价还停在上一交易日，它天天不变；再当成「今日」就会把
    // 同一天的涨跌幅连着展示好几天（A 股中秋休市 3 天 → 首页连着 3 天显示「今日 -2.00%」）。
    // 报价没有日期（老数据 / 测试数据）时不作判断，按老口径当今天处理。
    const quoteDate = quoteBeijingDate(quote?.quoteTime);
    const isTodayQuote = !quoteDate || quoteDate === today;

    const hasQuote = !!quote && quote.price > 0;    const price = hasQuote ? quote.price : s.referencePrice;
    const prevClose = hasQuote ? (quote.prevClose > 0 ? quote.prevClose : quote.price) : s.avgCost;

    const marketValue = s.quantity * price;
    const unrealized = s.quantity > EPS ? s.quantity * (price - s.avgCost) : 0;
    // 当日买入、当日已确认的份额（场内品种 / 加密货币即时到账）：涨跌基准用**买入成本**
    //（含手续费），不是昨收。那部分市值是今天付钱买出来的，若按「现价 − 昨收」算，
    // 买入价与昨收之间的差额会被当成今日盈亏 —— 收益日历对同一天的口径是
    // Δ(市值−净投入)，基准就是买入成本，两处必须一致。T+1 基金不受影响：
    // 份额今天才确认，它的 prevClose 恰好就是申购日净值（买入基准），天然正确。
    let boughtTodayQty = 0;
    let boughtTodayCost = 0;
    let soldTodayQty = 0, soldTodayProceeds = 0, dividendToday = 0, feesToday = 0;
    for (const t of rows) {
      if (t.trade_date === today) {
        if (t.type === 'SELL') { soldTodayQty += num(t.quantity); soldTodayProceeds += num(t.quantity) * num(t.price) - num(t.fee); }
        if (t.type === 'DIVIDEND') dividendToday += num(t.amount) || num(t.quantity) * num(t.price);
        if (t.type === 'FEE') feesToday += num(t.amount) || num(t.fee);
      }
      if (t.type !== 'BUY' || t.trade_date !== today) continue;
      if (t.settle_date && t.settle_date > today) continue;
      boughtTodayQty += num(t.quantity);
      boughtTodayCost += buyCashAmount(t);
    }
    // Include the return earned by shares sold today, not only remaining shares.
    // This also cancels the full buy adjustment when a same-day buy is sold again.
    const dayChange = hasQuote
      ? s.quantity * (price - prevClose) + boughtTodayQty * prevClose - boughtTodayCost
        + soldTodayProceeds - soldTodayQty * prevClose + dividendToday - feesToday
      : 0;

    const cur = asset.currency || currencyFor(asset.market);
    const toBase = (v) => round(convert(v, cur, base, fx), 4);

    const costBase = toBase(s.cost);
    const mvBase = toBase(marketValue);
    const unrealizedBase = toBase(unrealized);
    const realizedBase = toBase(s.realized);
    const dayChangeBase = toBase(dayChange);
    const netInvestedBase = toBase(s.netInvested + pendingGross + manualGross);
    const totalPnlBase = unrealizedBase + realizedBase;

    const meta = marketMeta(asset.market);

    positions.push({
      assetId: asset.id,
      market: asset.market,
      marketLabel: meta?.label ?? asset.market,
      marketShort: meta?.short ?? asset.market,
      symbol: asset.symbol,
      name: quote?.name || asset.name,
      currency: cur,
      note: asset.note || '',

      // ---- 资产类别（配置结构，圆盘按这个分） ----
      category,
      categoryLabel: catMeta.label,
      categoryShort: catMeta.short,
      categoryColor: catMeta.color,

      // ---- 结算与取价规则 ----
      priceMode: rules.priceMode,
      priceModeText: rules.priceModeText,
      priceModeTip: rules.priceModeTip,
      // ---- 取价状态（此刻这条报价的真实情况，会随行情源变化） ----
      priceState: state.key,
      priceStateText: state.label,
      priceStateCls: state.cls,
      priceStateTip: state.tip,
      settleDays: rules.settleDays,
      settleText: rules.settleText,
      settleManual: rules.isManual,
      venue: rules.venue,
      isQdii: rules.isQdii,
      dayLabel: rules.priceMode === 'CLOSE_FIXED' || !isTodayQuote ? '最近交易日' : '今日',

      // ---- 在途申购（已扣款、份额未确认） ----
      pendingQty: pending.qty,
      pendingAmount: pending.amount,
      pendingFee: pending.fee,
      pendingFeeBase: round(pending.items.reduce((a, x) => a + round(toBase(x.fee), 2), 0), 2),
      // 在途金额按「每笔先折算并四舍五入到分、再累加」，与「待确认清单」（pendingDetails）
      // 完全一致 —— 否则两处四舍五入顺序不同，hero 和待确认页会差 1 分钱
      pendingAmountBase: round(pending.items.reduce((a, x) => a + round(toBase(x.amount), 2), 0), 2),
      pendingSettleDate: pending.settleDate,
      pendingCount: pending.count,
      isPending: pending.count > 0,
      manualOrderCount: manualOrders.length,
      unknownFeeOrderCount: manualOrders.length - valuedOrders.length,

      quantity: s.quantity,
      avgCost: s.avgCost,
      cost: s.cost,
      costBase,

      price: hasQuote ? price : null,
      priceForValuation: price,
      prevClose,
      changePct: hasQuote ? quote.changePct : 0,
      changeAmt: hasQuote ? quote.changeAmt : 0,
      quoteTime: quote?.quoteTime || '',
      isEstimate: quote?.isEstimate || false,
      isStale: quote?.isStale || false,
      priceMissing: !hasQuote,
      priceSource: quote?.source || '',

      marketValue,
      marketValueBase: mvBase,
      unrealized,
      unrealizedBase,
      unrealizedPct: s.cost > EPS ? (unrealized / s.cost) * 100 : 0,
      realized: s.realized,
      realizedBase,
      dayChange,
      dayChangeBase,
      dayCapitalBase: toBase(Math.max(0, marketValue - dayChange + soldTodayProceeds + dividendToday - feesToday)),
      dayChangePct: mvBase - dayChangeBase > EPS ? (dayChangeBase / (mvBase - dayChangeBase)) * 100 : 0,
      // 今日贡献：只留「报价日期就是今天」的；其余的属于上一交易日，不进今日盈亏
      todayChangeBase: isTodayQuote ? dayChangeBase : 0,
      isTodayQuote,
      hasTodayActivity: boughtTodayQty > 0 || soldTodayQty > 0 || dividendToday !== 0 || feesToday !== 0,
      quoteDate,
      totalPnlBase,
      totalPnlPct: netInvestedBase > EPS ? (totalPnlBase / netInvestedBase) * 100 : 0,

      netInvested: s.netInvested + pendingGross + manualGross,
      netInvestedBase,
      grossBuy: s.grossBuy + manualNet,
      dividend: s.dividend,
      fees: s.fees,
      txCount: rows.length,
      settledCount: settled.length,
      accountingDiagnostics: s.diagnostics,
      buyCount: s.buyCount,
      sellCount: s.sellCount,
      hasPosition: s.quantity > EPS,
      isClosed: s.quantity <= EPS && settled.length > 0,
    });
  }

  positions.sort((a, b) => {
    const r = marketRank(a.market) - marketRank(b.market);
    if (r !== 0) return r;
    return b.marketValueBase - a.marketValueBase;
  });

  return { positions, base, fx };
}

// ------------------------------------------------------------
//  组合总览
// ------------------------------------------------------------
export function computeOverview(positionData = null) {
  const { positions, base } = positionData || computePositions();
  const held = positions.filter((p) => p.hasPosition);
  const withTx = positions.filter((p) => p.txCount > 0 || p.manualOrderCount > 0);

  const totalValue = round(held.reduce((a, p) => a + p.marketValueBase, 0), 2);
  const totalCost = round(held.reduce((a, p) => a + p.costBase, 0), 2);
  const totalUnrealized = round(held.reduce((a, p) => a + p.unrealizedBase, 0), 2);
  // 待确认本金仍是资产；已扣手续费是损失。确认后由成交成本承接，不再重复扣费。
  const pendingFees = round(positions.reduce((a, p) => a + num(p.pendingFeeBase), 0), 2);
  const totalRealized = round(withTx.reduce((a, p) => a + p.realizedBase, 0) - pendingFees, 2);
  // 今日盈亏只算「报价日期是今天」的持仓：假期 / 休市 / 净值未出时，基金的最新报价
  // 还停在上一交易日，那条涨跌属于那一天，天天算进「今日」就是同一个数字反复计入。
  const heldToday = positions.filter((p) => p.isTodayQuote && (p.hasPosition || p.hasTodayActivity));
  const heldStale = held.filter((p) => !p.isTodayQuote);
  const todayPnl = round(heldToday.reduce((a, p) => a + p.dayChangeBase, 0), 2);
  // 未计入今日的那部分（属于上一交易日）单独给出来，前端如实标注，而不是悄悄丢掉
  const stalePnl = round(heldStale.reduce((a, p) => a + p.dayChangeBase, 0), 2);
  const staleCount = heldStale.length;
  const staleAsOf = heldStale.map((p) => p.quoteDate).filter(Boolean).sort().pop() || '';
  // 累计投入：买入支出 − 卖出收入 − 分红（含手续费，该多少就是多少）。
  // 和持仓投入的区别：做过减仓后两者会分离，前者反映总投入规模，后者反映当前仓位成本底。
  const netInvested = round(withTx.reduce((a, p) => a + p.netInvestedBase, 0), 2);
  const grossBuy = round(withTx.reduce((a, p) => a + convert(p.grossBuy, p.currency, base), 0), 2);
  const fees = round(withTx.reduce((a, p) => a + convert(p.fees, p.currency, base), 0) + pendingFees, 2);
  const dividend = round(withTx.reduce((a, p) => a + convert(p.dividend, p.currency, base), 0), 2);

  const totalPnl = round(totalUnrealized + totalRealized, 2);

  // 在途申购（已扣款、份额未确认）——不计入持仓市值，但要让人看得见
  const pendingValue = round(positions.reduce((a, p) => a + p.pendingAmountBase, 0), 2);
  const pendingCount = positions.filter((p) => p.isPending).length;

  // 总资产 = 持仓市值 + 在途申购。钱都已经出去了，只是份额还没到账，
  // 所以「总资产」必须把在途算进来，否则刚买入那几天账会凭空缩水。
  const netWorth = round(totalValue + pendingValue, 2);

  // ---- 类别分布：圆盘按「买的是什么」分，不是按「在哪儿买」----
  const byCatMap = new Map();
  for (const p of held) {
    const cur = byCatMap.get(p.category) || {
      key: p.category,
      label: p.categoryLabel,
      short: p.categoryShort,
      color: p.categoryColor,
      value: 0, cost: 0, pnl: 0, count: 0,
      markets: new Set(), names: [],
    };
    cur.value += p.marketValueBase;
    cur.cost += p.costBase;
    cur.pnl += p.unrealizedBase;
    cur.count += 1;
    cur.markets.add(p.marketLabel);
    cur.names.push(p.name);
    byCatMap.set(p.category, cur);
  }
  const allocation = [...byCatMap.values()]
    .map((c) => ({
      key: c.key,
      label: c.label,
      short: c.short,
      color: c.color,
      value: round(c.value, 2),
      cost: round(c.cost, 2),
      pnl: round(c.pnl, 2),
      count: c.count,
      markets: [...c.markets],
      names: c.names,
      pct: totalValue > EPS ? round((c.value / totalValue) * 100, 2) : 0,
    }))
    .sort((a, b) => b.value - a.value);

  // 市场维度分布（保留，供按市场查看/导出时使用）
  const byMarketMap = new Map();
  for (const p of held) {
    const cur = byMarketMap.get(p.market)
      || { market: p.market, label: p.marketLabel, value: 0, cost: 0, pnl: 0, count: 0 };
    cur.value += p.marketValueBase;
    cur.cost += p.costBase;
    cur.pnl += p.unrealizedBase;
    cur.count += 1;
    byMarketMap.set(p.market, cur);
  }
  const byMarket = [...byMarketMap.values()]
    .map((m) => ({
      ...m,
      value: round(m.value, 2),
      cost: round(m.cost, 2),
      pnl: round(m.pnl, 2),
      pct: totalValue > EPS ? round((m.value / totalValue) * 100, 2) : 0,
    }))
    .sort((a, b) => b.value - a.value);

  // 卖出所得也属于当日起始资金，清仓不能把收益率分母一起清零。
  const todayCapital = held.reduce((sum, p) =>
    sum + (p.isTodayQuote ? p.dayCapitalBase : p.marketValueBase), 0)
    + heldToday.filter(p => !p.hasPosition).reduce((sum, p) => sum + p.dayCapitalBase, 0);

  return {
    base,
    totalValue,
    netWorth,
    totalCost,
    totalUnrealized,
    totalUnrealizedPct: totalCost > EPS ? round((totalUnrealized / totalCost) * 100, 2) : 0,
    totalRealized,
    totalPnl,
    totalPnlPct: netInvested > EPS ? round((totalPnl / netInvested) * 100, 2) : 0,
    todayPnl,
    todayPnlPct: todayCapital > EPS ? round(todayPnl / todayCapital * 100, 2) : 0,
    todayLabel: '今日',
    // 今日口径的补充说明：哪些标的没赶上今天的报价、停在哪天、少算了多少钱
    stalePnl,
    staleCount,
    staleAsOf,
    todayScope: staleCount ? 'partial' : 'all',
    netInvested,
    grossBuy,
    fees,
    dividend,
    positionCount: held.length,
    assetCount: positions.length,
    pendingValue,
    pendingFees,
    pendingCount,
    pendingPeriodCount:positions.reduce((n,p)=>n+num(p.pendingCount),0),
    allocation,
    categoryCount: allocation.length,
    byMarket,
    updatedAt: nowIso(),
  };
}

// ------------------------------------------------------------
//  今日收益（实时）
//
//  三类资产的「今日」含义不同，这里按取价模式分别对待：
//    LIVE / INTRADAY  → 现价相对昨收的变化，盘中持续跳动
//    CLOSE_FIXED      → 最近一次收盘净值相对上一交易日的变化，
//                       白天不跳（QDII 要等海外收盘、美股是隔夜价）
// ------------------------------------------------------------
export function computeToday(positionData = null) {
  const { positions, base } = positionData || computePositions();
  const held = positions.filter((p) => p.hasPosition || (p.isTodayQuote && p.hasTodayActivity));

  const items = held
    .map((p) => ({
      assetId: p.assetId,
      market: p.market,
      marketLabel: p.marketLabel,
      marketShort: p.marketShort,
      symbol: p.symbol,
      name: p.name,
      currency: p.currency,
      category: p.category,
      categoryLabel: p.categoryLabel,
      categoryColor: p.categoryColor,
      priceMode: p.priceMode,
      priceModeText: p.priceModeText,
      priceState: p.priceState,
      priceStateText: p.priceStateText,
      priceStateTip: p.priceStateTip,
      priceStateCls: p.priceStateCls,
      settleDays: p.settleDays,
      settleText: p.settleText,
      // 份额状态：和「取价状态」分开说，免得把「净值已出」和「份额已确认」混为一谈
      shareText: p.settleDays > 0 ? (p.isPending ? '有份额待确认' : '份额已确认') : '',
      sharePending: p.isPending,
      pendingCount: p.pendingCount,
      dayLabel: p.dayLabel,
      price: p.price,
      prevClose: p.prevClose,
      changePct: p.changePct,
      quantity: p.quantity,
      costBase: p.costBase,
      dayChange: p.dayChange,
      dayChangeBase: p.dayChangeBase,
      dayCapitalBase: p.dayCapitalBase,
      // 这条涨跌属不属于「今天」（报价日期是不是今天），前端据此如实标注
      isTodayQuote: p.isTodayQuote,
      quoteDate: p.quoteDate,
      marketValueBase: p.marketValueBase,
      quoteTime: p.quoteTime,
      isEstimate: p.isEstimate,
      isStale: p.isStale,
      priceMissing: p.priceMissing,
    }))
    .sort((a, b) => Math.abs(b.dayChangeBase) - Math.abs(a.dayChangeBase));

  // 合计只算今天有报价的；未更新的那部分单独给（staleTotal），前端如实标注，不混进「今日」
  const todayItems = items.filter((i) => i.isTodayQuote);
  const staleItems = items.filter((i) => !i.isTodayQuote);
  const total = round(todayItems.reduce((a, i) => a + i.dayChangeBase, 0), 2);
  const staleTotal = round(staleItems.reduce((a, i) => a + i.dayChangeBase, 0), 2);
  const staleCount = staleItems.length;
  const staleAsOf = staleItems.map((i) => i.quoteDate).filter(Boolean).sort().pop() || '';
  // 分母与首页「今日盈亏」完全同口径：全部持仓的现价市值 − 今日涨跌。
  // 未更新的标的对「今日」贡献为 0，它们的「昨收市值」就是现价市值本身；
  // 若把它们的涨跌（相对它们自己上一交易日）也从分母里减掉，分母会随 stalePnl 漂移，
  // 两处百分比就会一个 0.24% 一个 0.46% —— stale 常态非零（QDII / 美股白天停在昨日）。
  const prevValue = round(items.reduce(
    (a, i) => a + (i.isTodayQuote ? i.dayCapitalBase : i.marketValueBase),
    0,
  ), 2);
  const totalValue = round(items.reduce((a, i) => a + i.marketValueBase, 0), 2);

  // 按市场归类，方便一眼看出「今天到底是哪块在动」
  // 同一市场里的取价状态可能不一样（公募基金既有「净值已出」也有「收盘价固定」），
  // 所以每个分组带一个 states 明细，前端逐个贴标签，而不是糊一个静态模式上去。
  const map = new Map();
  for (const it of items) {
    const g = map.get(it.market) || {
      market: it.market,
      label: it.marketLabel,
      short: it.marketShort,
      dayLabel: it.dayLabel,
      value: 0,
      dayChangeBase: 0,
      dayChangeToday: 0,
      staleChange: 0,
      staleCount: 0,
      count: 0,
      states: new Map(),
    };
    g.value += it.marketValueBase;
    g.dayChangeBase += it.dayChangeBase;
    // 组内也分「今天的」和「未更新的」，前端在同一个 chip 里说清楚
    if (it.isTodayQuote) g.dayChangeToday += it.dayChangeBase;
    else { g.staleChange += it.dayChangeBase; g.staleCount += 1; }
    g.count += 1;
    const st = g.states.get(it.priceState) || {
      key: it.priceState,
      label: it.priceStateText,
      tip: it.priceStateTip,
      cls: it.priceStateCls,
      value: 0,
      dayChangeBase: 0,
      count: 0,
    };
    st.value += it.marketValueBase;
    st.dayChangeBase += it.dayChangeBase;
    st.count += 1;
    g.states.set(it.priceState, st);
    map.set(it.market, g);
  }
  const byMarket = [...map.values()]
    .map((g) => {
      const states = [...g.states.values()]
        .map((s) => ({
          key: s.key, label: s.label, tip: s.tip, cls: s.cls, count: s.count,
          value: round(s.value, 2),
          dayChangeBase: round(s.dayChangeBase, 2),
        }))
        .sort((a, b) => b.value - a.value);
      const dominant = states[0] || {};
      return {
        market: g.market,
        label: g.label,
        short: g.short,
        dayLabel: g.dayLabel,
        value: round(g.value, 2),
        dayChangeBase: round(g.dayChangeBase, 2),
        dayChangeToday: round(g.dayChangeToday, 2),
        staleChange: round(g.staleChange, 2),
        staleCount: g.staleCount,
        count: g.count,
        states,
        // 兼容单标签展示：取市值最大的那个状态
        priceState: dominant.key || '',
        priceStateText: dominant.label || '',
        priceStateTip: dominant.tip || '',
        pct: prevValue > EPS ? round((g.dayChangeBase / prevValue) * 100, 2) : 0,
      };
    })
    .sort((a, b) => Math.abs(b.dayChangeBase) - Math.abs(a.dayChangeBase));

  // 在途申购：钱出去了、份额还没到账。
  // 注意来源是 positions 而不是 held —— 刚申购的标的一股都还没确认，
  // 它根本不在「持仓」里，但必须出现在这里。
  const pending = positions
    .filter((p) => p.isPending)
    .map((p) => ({
      assetId: p.assetId,
      market: p.market,
      symbol: p.symbol,
      name: p.name,
      quantity: p.pendingQty,
      amountBase: p.pendingAmountBase,
      settleDate: p.pendingSettleDate,
      settleText: p.settleText,
      currency: p.currency,
    }));

  return {
    base,
    date: toBeijingDateStr(),
    total,
    staleTotal,
    staleCount,
    staleAsOf,
    totalValue,
    prevValue,
    pct: prevValue > EPS ? round((total / prevValue) * 100, 2) : 0,
    items,
    byMarket,
    pending,
    pendingTotal: round(pending.reduce((a, p) => a + p.amountBase, 0), 2),
    updatedAt: nowIso(),
  };
}

// ------------------------------------------------------------
//  交易录入
// ------------------------------------------------------------
export function currentQuantity(assetId) {
  // 卖出只能卖「已确认到账」的份额：未确认的买入不计入可卖数量，
  // 否则当天买当天卖会通过校验、却在已确认口径下产生负持仓（幽灵持仓）。
  const today = toBeijingDateStr();
  const rows = all('SELECT * FROM transactions WHERE asset_id = ? ORDER BY trade_date, id', assetId);
  return replayTransactions(settledTransactions(rows, today));
}

/** Reject new chronological shortfalls without rewriting damaged legacy records. */
export function assertTransactionAvailability(rows, candidate, today = toBeijingDateStr()) {
  if (!['SELL', 'ADJUST'].includes(candidate.type)) return;
  const id = rows.reduce((max, row) => Math.max(max, num(row.id)), 0) + 1;
  const baseline = new Map(replayTransactions(settledTransactions(rows, today)).diagnostics
    .map(item => [item.transactionId, item.excessQuantity]));
  const next = replayTransactions(settledTransactions([...rows, {...candidate, id}], today));
  const issue = next.diagnostics.find(item => item.excessQuantity > (baseline.get(item.transactionId) || 0) + 1e-6);
  if (!issue) return;
  if (issue.transactionId === id) throw new Error(`卖出数量 ${candidate.quantity} 超过当前持仓 ${issue.availableQuantity}（按 ${candidate.trade_date} 当日已确认份额核对）`);
  throw new Error(`这笔交易会导致 ${issue.tradeDate} 的卖出数量 ${issue.requestedQuantity} 超过当日持仓 ${issue.availableQuantity}，请先核对后续流水`);
}

export function addTransaction(input, { fundGrossAmount } = {}) {
  const accountId = input.walletAccountId;
  if (!accountId || accountId==='unlinked') return insertTransaction(input,fundGrossAmount);
  if (String(input.type).toUpperCase() !== 'BUY') throw Error('仅买入可关联扣款账户');
  return tx(() => {
    const trade=insertTransaction(input,fundGrossAmount);
    const debit=debitInvestment(accountId,trade.amount,trade.asset.currency,trade.tradeDate,'investment',trade.id,
      (trade.asset.name+' · '+(input.source==='DCA'?'定投':'买入')));
    return {...trade,walletDebit:debit};
  });
}

function insertTransaction(input,fundGrossAmount) {
  const type = String(input.type || '').toUpperCase();
  if (!['BUY', 'SELL', 'DIVIDEND', 'FEE', 'ADJUST'].includes(type)) {
    throw new Error(`不支持的交易类型：${input.type}`);
  }

  const market = String(input.market || '');
  const symbol = String(input.symbol || '');
  let asset;
  if (input.assetId) {
    asset = get('SELECT * FROM assets WHERE id = ?', Number(input.assetId));
  } else if (market && symbol) {
    asset = get('SELECT * FROM assets WHERE market = ? AND symbol = ?', market, symbol);
  }
  if (!asset) throw new Error('标的不存在，请先添加资产');

  const quantity = num(input.quantity);
  let price = num(input.price);
  const fee = num(input.fee);
  const tradeDate = String(input.tradeDate || toBeijingDateStr());
  const note = input.note ? String(input.note) : '';

  // 只测格式拦不住 2026-02-30 这种「格式对但日期不存在」的输入 ——
  // 它会一路走到 addBusinessDays，产出一个 NaN-NaN-NaN 的确认日。
  if (!isValidDateStr(tradeDate)) throw new Error('交易日期格式应为 YYYY-MM-DD，且必须是真实存在的日期');
  if (tradeDate > toBeijingDateStr()) throw new Error('不能录入未来成交日期，请在实际成交后记账');

  let amount = 0;

  if (type === 'BUY') {
    if (quantity <= 0) throw new Error('买入数量必须大于 0');
    // 零价买入会把均价摊向 0，之后卖出时虚增已实现盈亏 —— 买入必须有正的价格
    if (price <= 0) throw new Error('买入价格必须大于 0');
    if (fee < 0) throw new Error('手续费不能为负');
    if (fundGrossAmount!==undefined && (asset.market!=='CN_FUND' || !Number.isFinite(fundGrossAmount) || fundGrossAmount<=fee)) {
      throw Error('基金申购总扣款必须大于手续费');
    }
    amount = fundGrossAmount ?? (quantity * price + fee);
  } else if (type === 'SELL') {
    if (quantity <= 0) throw new Error('卖出数量必须大于 0');
    if (price <= 0) throw new Error('卖出价格必须大于 0');
    if (fee < 0) throw new Error('手续费不能为负');
    amount = quantity * price - fee;
  } else if (type === 'DIVIDEND') {
    amount = num(input.amount) || quantity * price;
    if (amount <= 0) throw new Error('分红金额必须大于 0');
  } else if (type === 'FEE') {
    amount = num(input.amount) || fee;
    if (amount <= 0) throw new Error('费用金额必须大于 0');
  } else if (type === 'ADJUST') {
    // 持仓校正：直接指定「实际份额」与「实际总成本」
    if (quantity < 0) throw new Error('校正份额不能为负');
    if (fee !== 0) throw new Error('持仓校正不涉及手续费');
    amount = num(input.amount);
    if (amount < 0) throw new Error('校正成本不能为负');
    if (quantity <= 0 && amount > 0) throw new Error('份额为 0 时应把成本也填成 0');
    if (quantity > 0 && amount <= 0) throw new Error('有持仓就必须填对应的成本（总投入本金）');
    price = quantity > 0 ? amount / quantity : 0;   // 均价由份额与成本反推，仅用于展示
  }

  if (type === 'SELL' || type === 'ADJUST') assertTransactionAvailability(
    all('SELECT * FROM transactions WHERE asset_id = ? ORDER BY trade_date, id', asset.id),
    {type, trade_date:tradeDate, quantity, price, fee, amount},
  );

  const source = TX_SOURCES.includes(String(input.source).toUpperCase())
    ? String(input.source).toUpperCase()
    : 'MANUAL';

  // 份额确认日：
  //   · 持仓校正（ADJUST）—— 账面动作，即时生效、不走 T+N
  //   · 场外基金（CN_FUND，含 QDII）的**买入 —— 不区分 source，一律按市场规则顺延 T+N**：
  //       在支付宝 / 券商里手动买基金，那边同样显示「待确认」；站上若即时确认，
  //       两边金额就对不上（v1.7.20 前手动加仓即时确认，导致待确认比支付宝少一截）。
  //   · 场内品种（A 股 / 港股 / 美股）与加密货币**不在此列**：它们的 T+1 / T+2 是「交收」，
  //       份额当天就到账，若一并挂 T+N，刚买入的持仓会凭空显示成「在途」。
  // 注：IMPORT 类型若在导入模板里明确填了 settle_date，尊重那个值。
  const rules = assetRules(asset);
  const isOffExchangeFund = String(asset.market) === 'CN_FUND';
  const immediateSettle = type === 'ADJUST' || (type === 'BUY' && !isOffExchangeFund);
  if (input.settleDate && !isValidDateStr(String(input.settleDate))) throw new Error('确认日期必须是真实存在的 YYYY-MM-DD 日期');
  if (type === 'BUY' && input.settleDate && String(input.settleDate) < tradeDate) throw new Error('确认日期不能早于买入日期');
  const settleDate = immediateSettle
    ? tradeDate
    : (input.settleDate ? String(input.settleDate) : addBusinessDays(tradeDate, rules.settleDays, asset.market,
      {requireKnown: type === 'BUY' && (source === 'DCA' || tradeDate >= toBeijingDateStr())}));

  const info = run(
    `INSERT INTO transactions
       (asset_id, type, trade_date, settle_date, quantity, price, fee, amount, note, source, dca_plan_id, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    asset.id, type, tradeDate, settleDate, quantity, price, fee, round(amount, 6), note, source,
    input.dcaPlanId != null ? Number(input.dcaPlanId) : null, nowIso(),
  );

  return {
    id: Number(info.lastInsertRowid),
    asset,
    type,
    quantity,
    price,
    fee,
    amount,
    tradeDate,
    settleDate,
    settleDays: rules.settleDays,
    settleText: rules.settleText,
    priceMode: rules.priceMode,
    priceModeText: rules.priceModeText,
    isConfirmed: settleDate <= toBeijingDateStr(),
  };
}

export function deleteTransaction(id) {
  const row = get('SELECT * FROM transactions WHERE id = ?', Number(id));
  if (!row) throw new Error('流水不存在');
  tx(() => {
    if(row.source==='DCA'&&row.type==='BUY')removeMovement('investment',row.id);
    run(
      `UPDATE dca_executions
          SET transaction_id = NULL, status = 'SKIPPED', message = '关联流水已手动删除'
        WHERE transaction_id = ?`,
      Number(id),
    );
    run('DELETE FROM transactions WHERE id = ?', Number(id));
  });
  return true;
}

// ------------------------------------------------------------
//  组合快照（用于总资产曲线）
// ------------------------------------------------------------
export function recordSnapshot() {
  const ov = computeOverview();
  if (ov.totalValue <= 0 && ov.totalCost <= 0) return null;
  run(
    `INSERT INTO portfolio_snapshots (date, total_value, total_cost, unrealized, realized, created_at)
     VALUES (?,?,?,?,?,?)
     ON CONFLICT(date) DO UPDATE SET
       total_value = excluded.total_value, total_cost = excluded.total_cost,
       unrealized = excluded.unrealized, realized = excluded.realized
     WHERE portfolio_snapshots.total_value IS NOT excluded.total_value
        OR portfolio_snapshots.total_cost IS NOT excluded.total_cost
        OR portfolio_snapshots.unrealized IS NOT excluded.unrealized
        OR portfolio_snapshots.realized IS NOT excluded.realized`,
    toBeijingDateStr(), ov.totalValue, ov.totalCost, ov.totalUnrealized, ov.totalRealized, nowIso(),
  );
  return ov;
}

export function snapshotHistory(limit = 180) {
  return all(
    'SELECT date, total_value, total_cost, unrealized, realized FROM portfolio_snapshots ORDER BY date DESC LIMIT ?',
    limit,
  ).reverse();
}

// ------------------------------------------------------------
//  组合市值曲线（首页大 K 线）
//   用「每只标的的历史价格」反推每一天的总市值与累计净投入：
//     市值 = Σ 当日已确认份额 × 当日价格（价格前值填充）
//     净投入 = 累计买入支出 − 卖出收入 − 分红 + 费用
//   买卖点单独返回，供前端在曲线上打点。
// ------------------------------------------------------------
/**
 * 组合「每资产时间线」：价格序列 + 份额时间线 + 净现金流时间线 + 汇率。
 * 首页曲线和收益日历共用这一套口径，避免两边各算各的、结果对不上。
 */
function buildAssetTimelines() {
  const base = BASE_CURRENCY;
  const assets = all('SELECT * FROM assets ORDER BY id');
  const fx = getFxTable();

  // 每资产价格序列（升序）+ 币种
  const priceSeries = new Map();
  const dateSet = new Set();
  for (const a of assets) {
    const rows = all(
      'SELECT date, price, high, low, is_estimate FROM price_history WHERE market = ? AND symbol = ? AND price > 0 ORDER BY date ASC',
      a.market, a.symbol,
    );
    priceSeries.set(a.id, { rows, cur: a.currency || currencyFor(a.market) });
    for (const r of rows) dateSet.add(r.date);
  }

  // 交易按资产分组
  const byAsset = new Map();
  for (const a of assets) byAsset.set(a.id, []);
  const txs = all('SELECT * FROM transactions ORDER BY trade_date ASC, id ASC');
  for (const t of txs) if (byAsset.has(t.asset_id)) byAsset.get(t.asset_id).push(t);

  // 每资产：份额时间线 + 净现金流时间线（买入按确认日生效，卖出按成交日生效）
  // cash 与 replay 的 netInvested 同口径：买入 +、卖出 −、分红 −、费用 +、校正按成本差额 ±
  //
  // 关键：事件必须**按生效日顺序重放**，而不是按 trade_date 顺序算完再排序 ——
  // 条目里的份额/现金是「应用完这笔之后的累计值」，快照本身不可重排。
  // 典型乱序：T+2 基金 9/10 申购（9/12 确认）、9/11 卖出老份额 —— 按 trade_date 走，
  // BUY 的条目日期(9/12)会落在 SELL 的条目日期(9/11)后面；atOrBefore 是二分查找，
  // 前提是升序，乱序会让历史份额突然查成 0，曲线冒出整仓假亏损。
  // 同一生效日多笔时按 trade_date, id 的顺序应用（稳定），「≤ 目标的最后一项」语义不变。
  const shareTimeline = new Map();
  const cashTimeline = new Map();
  for (const a of assets) {
    const events = byAsset.get(a.id)
      .map((t) => ({ t, eff: (t.type === 'BUY') ? (t.settle_date || t.trade_date) : t.trade_date }))
      .sort((x, y) => (x.eff < y.eff ? -1 : x.eff > y.eff ? 1
        : x.t.trade_date < y.t.trade_date ? -1 : x.t.trade_date > y.t.trade_date ? 1
          : num(x.t.id) - num(y.t.id)));
    const sh = []; const cf = [];
    let shares = 0; let cash = 0; let cost = 0;
    for (const { t, eff } of events) {
      const q = num(t.quantity);
      if (t.type === 'BUY') { const debit=buyCashAmount(t); shares += q; cash += debit; cost += debit; }
      else if (t.type === 'SELL') {
        const sellQty = Math.min(q, shares);
        const avg = shares > EPS ? cost / shares : 0;
        shares = Math.max(0, shares - q);
        cash -= num(t.amount);
        cost -= sellQty * avg;
        if (shares < EPS) { shares = 0; cost = 0; }
      }
      else if (t.type === 'DIVIDEND') { cash -= (num(t.amount) || q * num(t.price)); }
      else if (t.type === 'FEE') {
        const fee = num(t.amount) || num(t.fee);
        cash += fee;
        if (shares > EPS) cost += fee;
      }
      else if (t.type === 'ADJUST') {
        // 校正：份额与账面成本直接设成券商实际值，成本差额进净投入（与 replay 同一口径）。
        // 不调 cash 的话，校正日 Δ(市值−净投入) 会把整个份额跳变当成当天盈亏，
        // 收益日历凭空冒出一笔假盈亏；曲线终点的「净投入」也会和总览对不上。
        const targetQty = q > EPS ? q : 0;
        const targetCost = num(t.amount) > EPS ? num(t.amount) : 0;
        const delta = targetCost - cost;
        if (delta > 0) cash += delta; else if (delta < 0) cash -= -delta;
        shares = targetQty;
        cost = targetCost;
        if (shares < EPS) { shares = 0; cost = 0; }
      }
      sh.push({ date: eff, shares });
      cf.push({ date: eff, cash });
    }
    shareTimeline.set(a.id, sh);
    cashTimeline.set(a.id, cf);
  }

  // 每资产「1 单位本币 → 基准币」的汇率，预计算一次
  const rateByAsset = new Map();
  for (const a of assets) {
    rateByAsset.set(a.id, convert(1, a.currency || currencyFor(a.market), base, fx));
  }

  return { base, assets, priceSeries, byAsset, shareTimeline, cashTimeline, rateByAsset, dates: [...dateSet].sort() };
}

/** 升序时间线里找「日期 <= 目标」的最后一项 */
function atOrBefore(arr, date) {
  let lo = 0; let hi = arr.length - 1; let ans = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid].date <= date) { ans = arr[mid]; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

export function portfolioCurve(days = 365, { includeTrades = true, explainDate = null } = {}) {
  const { base, assets, priceSeries, byAsset, shareTimeline, cashTimeline, rateByAsset, dates: allDates } = buildAssetTimelines();

  // Cash-flow dates remain visible even when the first quote has not arrived.
  let dates = [...new Set([...allDates,...[...shareTimeline.values()].flatMap(rows=>rows.map(r=>r.date))])]
    .filter(date=>date<=toBeijingDateStr()).sort();
  const explain=explainDate!==null;
  if(explain){
    const target=explainDate||dates.at(-1);
    if(!target)return {points:[],base};
    if(!dates.includes(target))throw Error('该日没有走势记录，请选择图表上的记录日期');
    dates=[target];
  }
  if (days > 0 && dates.length > days) dates = dates.slice(-days);

  const points = [];
  for (const d of dates) {
    let value = 0; let cost = 0;
    const missingSymbols=[],sources=[];
    for (const a of assets) {
      const { rows } = priceSeries.get(a.id);
      const pr = atOrBefore(rows, d);
      const sh = atOrBefore(shareTimeline.get(a.id), d);
      const cf = atOrBefore(cashTimeline.get(a.id), d);
      const rate = rateByAsset.get(a.id) || 1;
      if (pr && sh && sh.shares > 0) value += sh.shares * pr.price * rate;
      else if(sh?.shares>EPS)missingSymbols.push(a.symbol);
      if (cf) cost += cf.cash * rate;
      if(explain&&(sh?.shares>EPS||Math.abs(cf?.cash||0)>EPS)){
        const quantity=sh?.shares||0;
        sources.push({id:a.id,name:a.name,symbol:a.symbol,market:a.market,currency:priceSeries.get(a.id).cur,
          quantity,price:quantity?pr?.price??null:null,quoteDate:quantity?pr?.date??null:null,estimated:!!quantity&&!!pr?.is_estimate,
          fx:rate,value:quantity&&!pr?null:round(quantity*(pr?.price||0)*rate,2),cost:round((cf?.cash||0)*rate,2)});
      }
    }
    points.push({ date:d,value:missingSymbols.length?null:round(value,2),cost:round(cost,2),...(missingSymbols.length?{missingSymbols,reason:'MISSING_PRICE'}:{}),...(explain?{sources}:{}) });
  }

  if (!includeTrades) return { points, base };
  const trades = [];
  for (const a of assets) {
    const rate = rateByAsset.get(a.id) || 1;
    for (const t of byAsset.get(a.id)) {
      if (t.type !== 'BUY' && t.type !== 'SELL') continue;
      // 买卖点打在「成交日」上 —— 用户关心的是哪天买的/卖的，不是哪天到账
      trades.push({
        date: t.trade_date, type: t.type, symbol: a.symbol, name: a.name,
        amount: round(num(t.amount) * rate, 2),
      });
    }
  }
  trades.sort((x, y) => (x.date < y.date ? -1 : 1));

  return { points, trades, base };
}



// ------------------------------------------------------------
//  收益日历
// ------------------------------------------------------------
/**
 * 每日盈亏日历（按月取）。
 *
 * 口径与首页曲线完全一致：当日盈亏 = 当天「市值 − 累计净投入」减去上一个交易日的同值。
 * 为什么不是「市值的变化」：当天加仓会让市值凭空变大，但那不是赚来的钱。
 * 扣掉净投入之后剩下的差额，才是价格真的动了带来的盈亏。
 *
 * 周末 / 休市没有报价，就不算盈亏（返回 null），日历上显示为「—」而不是 0。
 *
 * @param {{month?:string}} opts month 形如 2026-09，缺省为当前月
 */
export function pnlCalendar(opts = {}) {
  const today = toBeijingDateStr();
  const month = /^\d{4}-\d{2}$/.test(String(opts.month || '')) ? String(opts.month) : today.slice(0, 7);

  const { base, assets, priceSeries, byAsset, shareTimeline, cashTimeline, rateByAsset, dates: recordedPriceDays } = buildAssetTimelines();
  const priceDays=[...new Set([...recordedPriceDays,...[...shareTimeline.values()].flatMap(rows=>rows.map(r=>r.date))])].filter(d=>d<=today).sort();

  // 可翻月范围：从第一笔交易那个月，到今天这个月
  const firstTx = get('SELECT MIN(trade_date) AS d FROM transactions');
  const startMonth = (firstTx?.d || today).slice(0, 7);
  const range = { min: startMonth, max: today.slice(0, 7) };

  const [y, m] = month.split('-').map(Number);
  const lastDay = new Date(y, m, 0).getDate();
  const monthDays = [];
  for (let i = 1; i <= lastDay; i += 1) monthDays.push(`${month}-${String(i).padStart(2, '0')}`);

  const priceSet = new Set(priceDays);
  // 当月「有报价」的日子（周末/休市不在其中）
  const monthPriceDays = monthDays.filter((d) => priceSet.has(d) && d <= today);

  // 上一个有报价的日子（二分：priceDays 已升序）
  const prevPriceDay = (d) => {
    let lo = 0; let hi = priceDays.length - 1; let ans = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (priceDays[mid] < d) { ans = priceDays[mid]; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  };

  /** 某一天的市值 / 累计净投入，以及分资产的明细 */
  const snapAt = (d) => {
    let value = 0; let cost = 0;
    const missingSymbols=[];
    const per = new Map();
    for (const a of assets) {
      const { rows } = priceSeries.get(a.id);
      const pr = atOrBefore(rows, d);
      const sh = atOrBefore(shareTimeline.get(a.id), d);
      const cf = atOrBefore(cashTimeline.get(a.id), d);
      const rate = rateByAsset.get(a.id) || 1;
      const v = (pr && sh && sh.shares > 0) ? sh.shares * pr.price * rate : 0;
      const c = cf ? cf.cash * rate : 0;
      const missing=!!(sh?.shares>EPS&&!pr);
      if(missing)missingSymbols.push(a.symbol);
      value += v; cost += c;
      per.set(a.id, { value:v,cost:c,shares:sh?sh.shares:0,missing });
    }
    return { value,cost,per,missingSymbols };
  };

  // 需要快照的日期：当月每个有报价的日子 + 它前一天（用来算 Δ）
  const need = new Map();
  for (const d of monthPriceDays) {
    need.set(d, true);
    const p = prevPriceDay(d);
    if (p) need.set(p, true);
  }
  const snaps = new Map();
  for (const d of need.keys()) snaps.set(d, snapAt(d));

  // 当日买卖（打在成交日上，和曲线上的买卖点一致）
  const tradesByDate = new Map();
  for (const a of assets) {
    const rate = rateByAsset.get(a.id) || 1;
    for (const t of byAsset.get(a.id)) {
      if (t.type !== 'BUY' && t.type !== 'SELL') continue;
      const list = tradesByDate.get(t.trade_date) || [];
      list.push({
        type: t.type, symbol: a.symbol, name: a.name, market: a.market,
        amount: round(num(t.amount) * rate, 2),
      });
      tradesByDate.set(t.trade_date, list);
    }
  }

  const days = [];
  for (const d of monthDays) {
    if (!priceSet.has(d) || d > today) {
      days.push({ date: d, pnl: null, value: null, cost: null, items: [], trades: tradesByDate.get(d) || [] });
      continue;
    }
    const cur = snaps.get(d);
    const prev = snaps.get(prevPriceDay(d)) || null;
    const incomplete=cur.missingSymbols.length>0,previousIncomplete=!!prev?.missingSymbols.length;
    const cumPnl = incomplete?null:cur.value-cur.cost;
    const basePnl = prev ? (prev.value - prev.cost) : 0;
    const pnl = incomplete||previousIncomplete?null:round(cumPnl-basePnl,2);

    const items = [];
    for (const a of assets) {
      const cv = cur.per.get(a.id);
      const pv = prev ? prev.per.get(a.id) : null;
      const ipnl = cv.missing||pv?.missing?null:round((cv.value-cv.cost)-(pv?(pv.value-pv.cost):0),2);
      // 只列「当天真有盈亏」或「还拿在手里」的标的，空仓的不占位
      if (Math.abs(ipnl) > 0.005 || cv.shares > 0) {
        items.push({
          assetId: a.id, symbol: a.symbol, name: a.name,
          market: a.market, marketShort: marketMeta(a.market)?.short ?? a.market,
          pnl:ipnl,value:cv.missing?null:round(cv.value,2),
        });
      }
    }
    items.sort((x, z) => Math.abs(z.pnl) - Math.abs(x.pnl));

    days.push({
      date: d,
      pnl,
      // 相对前一日**市值**的百分比 —— 与首页今日收益率的口径一致。
      // 原来除以「前一日累计盈亏」，那个数在 0 附近徘徊时，很小的当日盈亏
      // 会算出数万倍的百分比，毫无参考价值。
      pct: pnl!==null&&prev&&prev.value>0.01?round((pnl/prev.value)*100,2):null,
      value: incomplete?null:round(cur.value,2),
      cost: round(cur.cost, 2),
      cumPnl:cumPnl===null?null:round(cumPnl,2),
      ...(incomplete||previousIncomplete?{reason:incomplete?'MISSING_PRICE':'PREVIOUS_PRICE_MISSING',missingSymbols:[...new Set([...cur.missingSymbols,...(prev?.missingSymbols||[])])]}:{}),
      items,
      trades: tradesByDate.get(d) || [],
    });
  }

  // ---- 月度汇总 ----
  const withPnl = days.filter((x) => x.pnl !== null);
  const monthPnl = withPnl.reduce((a, x) => a + x.pnl, 0);
  const win = withPnl.filter((x) => x.pnl > 0.005);
  const lose = withPnl.filter((x) => x.pnl < -0.005);
  let best = null; let worst = null;
  for (const x of withPnl) {
    if (!best || x.pnl > best.pnl) best = x;
    if (!worst || x.pnl < worst.pnl) worst = x;
  }

  return {
    month,
    base,
    range,
    days,
    summary: {
      pnl: round(monthPnl, 2),
      incompleteDays:days.filter(x=>x.reason).length,
      days: withPnl.length,
      winDays: win.length,
      loseDays: lose.length,
      flatDays: withPnl.length - win.length - lose.length,
      bestDay: best ? { date: best.date, pnl: best.pnl } : null,
      worstDay: worst ? { date: worst.date, pnl: worst.pnl } : null,
    },
  };
}

export { rateOf };
