// Read-only transaction preview. Accounting remains owned by replayTransactions.
import {investmentDebit} from './investment-funding.js';
import { all, get } from './db.js';
import { replayTransactions, TX_SOURCES, assertTransactionAvailability } from './accounting.js';
import { assetRules, currencyFor } from './markets.js';
import { num, round, toBeijingDateStr, quoteBeijingDate, isValidDateStr, addBusinessDays, daysBetween } from './util.js';
import {calendarStatus} from './trading-calendar.js';

const state = rows => {
  const { quantity, cost, avgCost } = replayTransactions(rows);
  return { quantity, cost, avgCost };
};
const effectiveDate = row => row.type === 'BUY' ? (row.settle_date || row.trade_date) : row.trade_date;
const order = (a, b) => effectiveDate(a).localeCompare(effectiveDate(b))
  || a.trade_date.localeCompare(b.trade_date) || num(a.id) - num(b.id);
// Exactly the settled-share filter used by computePositions/currentQuantity.
const settledAt = (rows, date) => rows.filter(t => t.type !== 'BUY' || !t.settle_date || t.settle_date <= date).sort(order);
function numeric(input, key) {
  const value = input[key];
  if (value == null || value === '') return 0;
  if (!Number.isFinite(Number(value))) throw new Error(`${key} 必须是有限数字`);
  return Number(value);
}
// Non-secret optimistic concurrency token; no Node dependency in the cloud worker.
function fingerprintOf(value) {
  const text = JSON.stringify(value);
  let a = 2166136261, b = 5381;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 16777619);
    b = Math.imul(b, 33) ^ text.charCodeAt(i);
  }
  return `${(a >>> 0).toString(16)}-${(b >>> 0).toString(16)}-${text.length}`;
}

/** Preview only: never insert/update rows or fetch quotes. Warnings need explicit confirmation. */
export function previewTransaction(input) {
  const today = toBeijingDateStr();
  const type = String(input.type || '').toUpperCase();
  if (!['BUY', 'SELL', 'DIVIDEND', 'FEE', 'ADJUST'].includes(type)) throw new Error(`不支持的交易类型：${input.type}`);
  const asset = input.assetId
    ? get('SELECT * FROM assets WHERE id = ?', Number(input.assetId))
    : get('SELECT * FROM assets WHERE market = ? AND symbol = ?', String(input.market || ''), String(input.symbol || ''));
  if (!asset) throw new Error('标的不存在，请先添加资产');
  const quantity = numeric(input, 'quantity');
  let price = numeric(input, 'price');
  const fee = numeric(input, 'fee');
  const enteredAmount = numeric(input, 'amount');
  const tradeDate = String(input.tradeDate || today);
  if (!isValidDateStr(tradeDate)) throw new Error('交易日期格式应为 YYYY-MM-DD，且必须是真实存在的日期');
  const rows = all('SELECT * FROM transactions WHERE asset_id = ? ORDER BY trade_date, id', asset.id);
  const before = state(settledAt(rows, today));
  let amount;
  if (type === 'BUY' || type === 'SELL') {
    const label = type === 'BUY' ? '买入' : '卖出';
    if (quantity <= 0) throw new Error(`${label}数量必须大于 0`);
    if (price <= 0) throw new Error(`${label}价格必须大于 0`);
    if (fee < 0) throw new Error('手续费不能为负');
    amount = quantity * price + (type === 'BUY' ? fee : -fee);
  } else if (type === 'DIVIDEND') {
    amount = enteredAmount || quantity * price;
    if (amount <= 0) throw new Error('分红金额必须大于 0');
  } else if (type === 'FEE') {
    amount = enteredAmount || fee;
    if (amount <= 0) throw new Error('费用金额必须大于 0');
  } else {
    amount = enteredAmount;
    if (quantity < 0) throw new Error('校正份额不能为负');
    if (fee !== 0) throw new Error('持仓校正不涉及手续费');
    if (amount < 0) throw new Error('校正成本不能为负');
    if (quantity <= 0 && amount > 0) throw new Error('份额为 0 时应把成本也填成 0');
    if (quantity > 0 && amount <= 0) throw new Error('有持仓就必须填对应的成本（总投入本金）');
    price = quantity > 0 ? amount / quantity : 0;
  }
  if (!Number.isFinite(amount)) throw new Error('交易金额超出可计算范围');
  const source = TX_SOURCES.includes(String(input.source).toUpperCase()) ? String(input.source).toUpperCase() : 'MANUAL';
  const rules = assetRules(asset);
  if (input.settleDate && !isValidDateStr(String(input.settleDate))) throw new Error('确认日期必须是真实存在的 YYYY-MM-DD 日期');
  if (type === 'BUY' && input.settleDate && String(input.settleDate) < tradeDate) throw new Error('确认日期不能早于买入日期');
  const immediate = type === 'ADJUST' || (type === 'BUY' && asset.market !== 'CN_FUND');
  const settleDate = immediate ? tradeDate : (input.settleDate ? String(input.settleDate)
    : addBusinessDays(tradeDate, rules.settleDays, asset.market, { requireKnown: type === 'BUY' && (source === 'DCA' || tradeDate >= today) }));
  const currency = asset.currency || currencyFor(asset.market);
  const candidate = {
    id: rows.reduce((max, r) => Math.max(max, num(r.id)), 0) + 1,
    asset_id: asset.id, type, trade_date: tradeDate, settle_date: settleDate,
    quantity, price, fee, amount: round(amount, 6), source,
  };
  assertTransactionAvailability(rows, candidate, today);
  const after = state(settledAt([...rows, candidate], today));
  const projectedDate = [today, effectiveDate(candidate)].sort().pop();
  const projected = { date: projectedDate, before: state(settledAt(rows, projectedDate)), after: state(settledAt([...rows, candidate], projectedDate)) };
  const warnings = [];
  const warn = (code, message) => warnings.push({ code, message, confirmable: true });
  if(type==='BUY'&&asset.market==='CN_FUND'&&source==='MANUAL') {
    const day=calendarStatus(tradeDate,asset.market);
    if(day.known&&!day.open)warn('NON_TRADING_APPLICATION_DATE',`${tradeDate} 是休市日，请核对这里填的是实际申购日而不是申请提交日；节假日申请不能直接按该日计算确认日期。明确填写的历史日期不会自动改写。`);
  }
  const duplicates = rows.filter(t => t.type === type && t.trade_date === tradeDate
    && num(t.quantity) === quantity && num(t.price) === price && num(t.fee) === fee
    && Math.abs(num(t.amount) - candidate.amount) < 1e-6);
  if (duplicates.length) warn('DUPLICATE', `已有 ${duplicates.length} 笔同标的、同日期、同类型和金额的流水，请确认是否重复录入。`);
  if (input.currency && String(input.currency).toUpperCase() !== currency) warn('CURRENCY', `输入币种 ${input.currency} 与标的记账币种 ${currency} 不一致；保存将按 ${currency} 记账，请核对金额。`);
  const quote = get('SELECT * FROM quotes_cache WHERE market = ? AND symbol = ?', asset.market, asset.symbol);
  const quoteDate = quoteBeijingDate(quote?.quote_time);
  const quoteUsable = quote && num(quote.price) > 0 && !quote.is_stale && !quote.is_estimate
    && quoteDate && Math.abs(daysBetween(quoteDate, tradeDate)) <= 7
    && (!quote.currency || quote.currency === currency);
  if ((type === 'BUY' || type === 'SELL') && quoteUsable) {
    const ratio = price / num(quote.price);
    if (ratio >= 5 || ratio <= 0.2) warn('PRICE', `成交价 ${price} ${currency} 与 ${quoteDate} 参考价 ${quote.price} 相差较大，请核对单价及小数位；历史成交或特殊交易可确认后继续。`);
    const quantityRatio = quantity / num(quote.price);
    if ((ratio >= 5 || ratio <= 0.2) && quantityRatio >= 0.8 && quantityRatio <= 1.2) warn('QUANTITY_PRICE', '数量接近参考单价而成交价偏离较大，请核对是否把数量和单价填反。');
  }
  if (type === 'BUY' || type === 'SELL') {
    const previous = rows.filter(t => t.type === type && num(t.quantity) > 0).slice(-5).map(t => num(t.quantity)).sort((a, b) => a - b);
    const typical = previous[Math.floor(previous.length / 2)];
    if (previous.length >= 2 && quantity >= typical * 10) warn('QUANTITY', `数量 ${quantity} 超过近期同类流水典型数量 ${typical} 的 10 倍，请核对份额及单位。`);
  }
  if (tradeDate > today) warn('FUTURE_DATE', `交易日期 ${tradeDate} 晚于今天 ${today}，请确认；买入份额按确认日计入，其他类型沿用现有账本即时核算口径。`);
  const walletDebit = type==='BUY' && input.walletAccountId ? investmentDebit(input.walletAccountId,amount,currency,tradeDate) : null;
  return {
    walletDebit,
    asset: { id: asset.id, market: asset.market, symbol: asset.symbol, name: asset.name, currency },
    transaction: { type, quantity, price, fee, amount, tradeDate, settleDate, source, currency },
    before, after, projected, isPending: type === 'BUY' && settleDate > today,
    warnings, requiresConfirmation: warnings.length > 0,
    fingerprint: fingerprintOf({ today, asset, rows, candidate, currency: input.currency || '', note: input.note || '', dcaPlanId: input.dcaPlanId ?? null, walletDebit, warnings }),
  };
}
