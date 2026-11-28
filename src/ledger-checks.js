// Read-only budget forecasts and cache diagnostics. No execution, refresh or notification.
import { all, getSettings } from './db.js';
import { computePositions, replayTransactions, settledTransactions } from './accounting.js';
import { occurrencesBetween, effectiveTradeDate, amountForDate } from './dca.js';
import { getFxTable, rateOf } from './quotes.js';
import { calendarStatus, calendarMetadata, exchangeDate, isSessionActive } from './trading-calendar.js';
import { assetRules } from './markets.js';
import { addDays, num, round, toBeijingDateStr, quoteBeijingDate } from './util.js';

function monthWindow(value) {
  const month = String(value);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month < '1900-01') throw new Error('月份格式应为 YYYY-MM');
  const [year, m] = month.split('-').map(Number);
  return { month, start: `${month}-01`, end: `${month}-${String(new Date(Date.UTC(year, m, 0)).getUTCDate()).padStart(2, '0')}` };
}

/** Amounts are in the configured base currency; awaiting amounts already include fees. */
export function dcaBudget(value = toBeijingDateStr().slice(0, 7), options = {}) {
  const now = options.now || new Date(), today = toBeijingDateStr(now);
  const { month, start, end } = monthWindow(value);
  const settings = getSettings(), currency = settings.base_currency || 'CNY', fx = getFxTable();
  const limit = Math.max(0, num(settings.dca_monthly_budget));
  const uncertainty = new Set(), items = [], schedule = [];
  const plans = all('SELECT p.*,a.market,a.symbol,a.currency,a.name AS asset_name FROM dca_plans p JOIN assets a ON a.id=p.asset_id');
  const planMap = new Map(plans.map(p => [p.id, p]));
  const executions = all('SELECT * FROM dca_executions');
  const byPeriod = new Map(executions.map(e => [`${e.plan_id}:${e.planned_date}`, e]));
  const transactions = all("SELECT t.*,a.currency,a.market,a.symbol,a.name AS asset_name FROM transactions t JOIN assets a ON a.id=t.asset_id WHERE t.type='BUY' AND t.source='DCA'");
  const transactionIds = new Set(all('SELECT id FROM transactions').map(t => t.id));
  const toBase = (amount, cur) => {
    if (cur !== currency && !Object.keys(fx).length) uncertainty.add('汇率缓存缺失，外币金额使用备用汇率折算');
    return round(num(amount) * rateOf(cur, currency, fx), 2);
  };
  const inMonth = date => date >= start && date <= end;
  for (const t of transactions.filter(t => inMonth(t.trade_date) && t.trade_date <= today)) {
    // BUY amount is already the cash debit, including the fee.
    const gross = num(t.amount) || num(t.quantity) * num(t.price) + num(t.fee);
    items.push({ kind: 'spent', transactionId: t.id, planId: t.dca_plan_id, name: t.asset_name, symbol: t.symbol,
      date: t.trade_date, grossAmount: round(gross, 6), currency: t.currency,
      amountBase: toBase(gross, t.currency) });
  }
  for (const e of executions) {
    if (e.status !== 'AWAITING_NAV' || (e.transaction_id && transactionIds.has(e.transaction_id))) continue;
    const p = planMap.get(e.plan_id);
    if (!p) continue;
    const date = effectiveTradeDate(p, e.planned_date);
    if (!inMonth(date) || date > today) continue;
    items.push({ kind: 'awaiting', executionId: e.id, planId: p.id, name: p.name || p.asset_name, symbol: p.symbol,
      plannedDate: e.planned_date, date, grossAmount: num(e.amount), currency: p.currency, amountBase: toBase(e.amount, p.currency) });
  }
  for (const p of plans.filter(p => p.status === 'ACTIVE')) {
    if (!calendarStatus(start, p.market).known || !calendarStatus(end, p.market).known) {
      uncertainty.add(`${p.market} ${month.slice(0, 4)} 年交易日历尚未核验，无法完整计算交易日排期`);
    }
    // The preceding month can carry a weekly/monthly occurrence into this month.
    const from = addDays(start, -40);
    const candidates = new Set(occurrencesBetween(p, from, end));
    for (const e of executions.filter(e => e.plan_id === p.id && e.status === 'DEFERRED')) candidates.add(e.planned_date);
    const fulfilledDates = new Set(executions.filter(e => e.plan_id === p.id && (e.status === 'SUCCESS' || e.status === 'AWAITING_NAV' || e.transaction_id))
      .map(e => effectiveTradeDate(p, e.planned_date)));
    for (const plannedDate of [...candidates].sort()) {
      const date = effectiveTradeDate(p, plannedDate), e = byPeriod.get(`${p.id}:${plannedDate}`);
      if (!inMonth(date) || date < today || (p.next_run_at && plannedDate < p.next_run_at && !e)) continue;
      if (e && ['SUCCESS','AWAITING_NAV','SKIPPED'].includes(e.status) || fulfilledDates.has(date)) continue;
      const known = calendarStatus(plannedDate, p.market).known && calendarStatus(date, p.market).known;
      if (!known) uncertainty.add(`${p.market} ${date.slice(0, 4)} 年交易日历尚未核验，排期金额仅供预估`);
      const manual = p.mode === 'REMIND';
      if (manual) uncertainty.add('提醒模式的排期金额需手动确认是否实际投入');
      const amount = amountForDate(p, plannedDate);
      schedule.push({ planId: p.id, name: p.name || p.asset_name, symbol: p.symbol, market: p.market,
        plannedDate, date, grossAmount: amount, currency: p.currency, amountBase: toBase(amount, p.currency),
        manual, mode: p.mode, calendarKnown: known, deferred: date !== plannedDate });
    }
  }
  schedule.sort((a, b) => a.date.localeCompare(b.date) || a.planId - b.planId);
  const sum = rows => round(rows.reduce((s, row) => s + row.amountBase, 0), 2);
  const spent = sum(items.filter(i => i.kind === 'spent')), awaiting = sum(items.filter(i => i.kind === 'awaiting'));
  const remaining = sum(schedule), forecast = round(spent + awaiting + remaining, 2);
  return { month, currency, limit, enabled: limit > 0, spent, awaiting, remaining, forecast,
    excess: limit > 0 ? round(Math.max(0, forecast - limit), 2) : 0, items, schedule, uncertainty: [...uncertainty] };
}

function previousOpen(date, market, skip = 0) {
  let cursor = date;
  for (let i = 0; i < 370; i++, cursor = addDays(cursor, -1)) {
    const status = calendarStatus(cursor, market);
    if (!status.known) return null;
    if (status.open && skip-- <= 0) return cursor;
  }
  return null;
}

function quoteInstant(value) {
  const raw = String(value || '');
  if (!raw || /^\d{4}-\d{2}-\d{2}$/.test(raw)) return NaN;
  return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(raw) ? raw : `${raw.replace(' ', 'T')}+08:00`);
}

/** Transaction invariants are separate from quote availability and normal market closure. */
export function accountingChecks(options = {}) {
  const now = options.now || new Date(), today = toBeijingDateStr(now);
  const assets = all('SELECT * FROM assets');
  const grouped = new Map();
  for (const row of all('SELECT * FROM transactions ORDER BY trade_date,id')) {
    if (!grouped.has(row.asset_id)) grouped.set(row.asset_id, []);
    grouped.get(row.asset_id).push(row);
  }
  const items = [];
  for (const asset of assets) {
    const state = replayTransactions(settledTransactions(grouped.get(asset.id) || [], today));
    for (const diagnostic of state.diagnostics) items.push({
      ...diagnostic, category: 'accounting', assetId: asset.id, symbol: asset.symbol,
      name: asset.name, market: asset.market, status: 'issue', severity: 'warning',
      statusText: '历史流水卖出超量',
      reason: '该笔卖出超过当时已确认份额，汇总暂按可用份额计算；请核对缺失的买入、成交日期或持仓校正，系统未修改原流水。',
    });
  }
  return { checkedAt: now.toISOString(), status: items.length ? 'attention' : 'ok', issueCount: items.length, items, issues: items };
}

/** Issues include missing caches even on holidays; source failures override normal closure. */
export function dataChecks(options = {}) {
  const now = options.now || new Date();
  const { positions } = computePositions();
  const caches = new Map(all('SELECT * FROM quotes_cache').map(q => [`${q.market}:${q.symbol}`, q]));
  const awaitingAssetIds = new Set(all("SELECT DISTINCT p.asset_id FROM dca_executions e JOIN dca_plans p ON p.id=e.plan_id WHERE e.status='AWAITING_NAV' AND e.transaction_id IS NULL").map(r => r.asset_id));
  const assets = all('SELECT * FROM assets');
  const positionMap = new Map(positions.map(p => [p.assetId ?? p.id, p]));
  const items = [];
  for (const asset of assets) {
    const p = positionMap.get(asset.id), pending = num(p?.pendingAmount) > 0 || num(p?.manualOrderCount) > 0 || awaitingAssetIds.has(asset.id), held = !!p?.hasPosition;
    if (!held && !pending) continue;
    const q = caches.get(`${asset.market}:${asset.symbol}`), marketDate = exchangeDate(now, asset.market);
    const closure = calendarStatus(marketDate, asset.market), active = isSessionActive(asset.market, now), rules = assetRules(asset);
    const date = asset.market === 'US_STOCK' && q && Number.isFinite(quoteInstant(q.quote_time))
      ? exchangeDate(new Date(quoteInstant(q.quote_time)), asset.market) : quoteBeijingDate(q?.quote_time);
    let state = 'CURRENT', status = 'ok', reason = '缓存报价可用';
    let expected = previousOpen(marketDate, asset.market);
    if (asset.market === 'CN_FUND') expected = previousOpen(marketDate, asset.market, rules.isQdii ? 2 : closure.open ? 1 : 0);
    if (!active && asset.market !== 'CN_FUND' && asset.market !== 'CRYPTO' && closure.open) {
      const zone = asset.market === 'US_STOCK' ? 'America/New_York' : 'Asia/Shanghai';
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now).map(p => [p.type, p.value]));
      // Before the opening bell, yesterday's completed session is the freshest expected quote.
      if (Number(parts.hour) * 60 + Number(parts.minute) < 570) expected = previousOpen(addDays(marketDate, -1), asset.market);
    }
    const ageMs = now.getTime() - quoteInstant(q?.quote_time);
    if (!q || !(num(q.price) > 0)) { state = 'MISSING'; status = 'issue'; reason = '持仓或待确认资产缺少有效报价'; }
    else if (q.is_stale) { state = 'SOURCE_FAILURE'; status = 'issue'; reason = '行情源回源失败，正在沿用旧报价'; }
    else if (asset.market === 'CRYPTO' && (!Number.isFinite(ageMs) || ageMs > 2 * 3600000)) {
      state = 'STALE'; status = 'issue'; reason = '连续交易品种报价超过两小时未更新或缺少报价时刻';
    } else if (expected && (!date || date < expected) || active && asset.market !== 'CN_FUND' && Number.isFinite(ageMs) && ageMs > 2 * 3600000) {
      state = 'STALE'; status = 'issue'; reason = '报价落后于最近应有的交易日或盘中更新时刻';
    } else if (!closure.known) { state = 'CALENDAR_UNKNOWN'; status = 'warning'; reason = '交易日历尚未核验，无法确认报价新鲜度'; }
    else if (q.is_estimate) { state = 'ESTIMATE'; status = 'info'; reason = '当前为估算值，正式净值尚待公布'; }
    else if (!closure.open || !active && asset.market !== 'CN_FUND' && asset.market !== 'CRYPTO') {
      state = 'MARKET_CLOSED'; status = 'ok'; reason = closure.reason === 'holiday' ? '节假日休市，保留最近交易日报价属正常情况' : '非交易时段，保留最近交易日报价属正常情况';
    } else if (asset.market === 'CN_FUND' && date < marketDate) { state = 'AWAITING_PUBLICATION'; status = 'info'; reason = '当期官方净值尚在正常公布等待期'; }
    items.push({ assetId: asset.id, name: asset.name, symbol: asset.symbol, market: asset.market, held, pending,
      quoteDate: date || null, quoteTime: q?.quote_time || null, source: q?.source || null, updatedAt: q?.updated_at || null,
      priceState: p?.priceState || null, state, status,
      statusText: { CURRENT: '报价正常', MISSING: '报价缺失', SOURCE_FAILURE: '行情源异常', STALE: '报价过旧', CALENDAR_UNKNOWN: '日历待核验', ESTIMATE: '估算值', MARKET_CLOSED: '正常休市', AWAITING_PUBLICATION: '净值待公布' }[state],
      reason, severity: status === 'issue' || status === 'warning' ? 'warning' : 'info', expectedDate: expected,
      ageHours: Number.isFinite(ageMs) ? round(Math.max(0, ageMs) / 3600000, 2) : null });
  }
  const issues = items.filter(i => i.status === 'issue' || i.status === 'warning');
  const year=Number(toBeijingDateStr(now).slice(0,4));
  const calendarWarnings=['CN_FUND','HK_STOCK','US_STOCK'].map(market=>{const c=calendarMetadata(market),last=Math.max(...c.years);return last<year+1?{market,coveredThrough:last,nextYear:year+1,message:`${market==='CN_FUND'?'内地':market==='HK_STOCK'?'港股':'美股'}交易日历仅核验到 ${last} 年，${year+1} 年尚未收录；未知日期不会自动定投，请及时更新。`}:null;}).filter(Boolean);
  return { checkedAt: now.toISOString(), status: issues.length ? 'attention' : 'ok', issueCount: issues.length, items, issues,
    accounting: accountingChecks({ now }), calendarWarnings };
}
