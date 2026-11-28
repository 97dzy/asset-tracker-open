// ============================================================
//  定投引擎
//    · 周期计算（日 / 周 / 月）
//    · 暂停 / 恢复状态机（恢复时顺延并统计跳过期数）
//    · 到期自动记账（生成一笔 BUY 流水，source=DCA）
//    · 执行历史、失败重试与宽限期
// ============================================================

import { all, get, run, tx, getSettings } from './db.js';
import { getQuote, getFxTable, convert, fetchFundHistory } from './quotes.js';
import { addTransaction, buyCashAmount, computeOverview } from './accounting.js';
import {requireAccount} from './wallet-finance.js';
import {attachInvestmentMovement,debitInvestment,investmentMovement} from './investment-funding.js';
import { num, round, nowIso, toBeijingDateStr, toDateStr, addDays, addBusinessDays, elapsedTradingDays, parseDate, daysBetween, isWeekend, isTradingDay, isValidDateStr, quoteBeijingDate } from './util.js';
import { lotStep, currencyFor, assetRules } from './markets.js';
import { notifyDcaRun } from './notify.js';
import { calendarStatus, exchangeDate } from './trading-calendar.js';
import { fundDcaSuspension } from './fund-holiday-notices.js';

/** 定投失败后允许补做的宽限天数 */
const GRACE_DAYS = 5;
/** Long missing-NAV review threshold in verified trading days; never cancels awaiting cash. */
const AWAIT_NAV_MAX_DAYS = 45;

export const FREQUENCIES = { DAILY: '每日', WEEKLY: '每周', MONTHLY: '每月' };

/** 执行状态：待确认 = 钱已扣、当日净值（份额）还没出，等净值公布后自动补 */
export const EXEC_STATUS = {
  SUCCESS: '已记账',
  AWAITING_NAV: '待确认',
  PENDING: '待处理',
  DEFERRED: '休市顺延',
  SKIPPED: '已跳过',
  FAILED: '失败',
};
/** 已落到终态、不再重试的状态 */
const TERMINAL_STATUS = "('SUCCESS','SKIPPED')";

/** 日期键：把 '2026-09-21 15:00' / ISO 串统一成 'YYYY-MM-DD' */
function dateKey(v) {
  const s = String(v ?? '');
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1] : null;
}

/**
 * 期次的「实际成交日」。
 *
 * DAILY 的期次本身就是交易日（matchesDate 已经过滤）；周投 / 月投的期次允许落在
 * 周末或法定休市日 —— 这时候按行业惯例**顺延到下一个交易日成交**（扣款、取价、
 * 计算确认日都以顺延后的日期为准），而不是跳过这期、更不能拿前一交易日的净值顶账。
 * planned_date 保持原排期日不动，它是「这期该投的日子」的账面锚点。
 */
const planMarkets = new WeakMap();
function planMarket(plan) {
  const id = Number(plan.asset_id ?? plan.assetId);
  if (!planMarkets.has(plan)) planMarkets.set(plan,plan.asset?.market || plan.market || (Number.isFinite(id) ? get('SELECT market FROM assets WHERE id = ?',id)?.market : undefined));
  return planMarkets.get(plan);
}

function planTradingDay(plan, date) {
  return isTradingDay(date, planMarket(plan) || 'CN_FUND');
}

export function effectiveTradeDate(plan, plannedDate) {
  if (planMarket(plan) === 'CRYPTO') return plannedDate;
  if (plan.frequency === 'DAILY' || planTradingDay(plan, plannedDate)) return plannedDate;
  return addBusinessDays(plannedDate, 1, planMarket(plan) || 'CN_FUND');
}

function waitingTiming(plan, asset, plannedDate, today) {
  const effective=effectiveTradeDate(plan,plannedDate),market=asset.market;
  try {
    const expected=addBusinessDays(effective,assetRules(asset).settleDays,market,{requireKnown:true});
    return {effectiveDate:effective,expectedSettleDate:expected,waitingTradingDays:elapsedTradingDays(effective,today,market),
      overdueDays:elapsedTradingDays(expected,today,market),calendarWarning:null};
  } catch(error) {
    return {effectiveDate:effective,expectedSettleDate:null,waitingTradingDays:null,overdueDays:0,calendarWarning:String(error.message)};
  }
}

// A real trade wins. Otherwise retain an existing cash-awaiting period first,
// then a prepared reminder. Never let two mutually pending rows cancel each other.
function overlapOwner(plan, plannedDate, effective) {
  const linked=get(`SELECT e.planned_date FROM dca_executions e JOIN transactions t ON t.id=e.transaction_id
    WHERE e.plan_id=? AND t.type='BUY' AND t.trade_date=? ORDER BY e.planned_date,e.id LIMIT 1`,plan.id,effective);
  if(linked)return linked.planned_date;
  const candidates=all("SELECT id,planned_date,status FROM dca_executions WHERE plan_id=? AND transaction_id IS NULL AND status IN ('AWAITING_NAV','PENDING')",plan.id)
    .filter(row=>effectiveTradeDate(plan,row.planned_date)===effective);
  if(!candidates.some(row=>row.planned_date===plannedDate))candidates.push({planned_date:plannedDate,status:'NEW',id:Number.MAX_SAFE_INTEGER});
  const priority={AWAITING_NAV:0,PENDING:1,NEW:2};
  candidates.sort((a,b)=>priority[a.status]-priority[b.status]||a.planned_date.localeCompare(b.planned_date)||a.id-b.id);
  return candidates[0].planned_date;
}
function skipOverlap(plan, date, effective) {
  const message=`休市顺延期与正常期重合于 ${effective}，保留已处理的同日一期，不重复记账`;
  const row=get('SELECT id FROM dca_executions WHERE plan_id=? AND planned_date=?',plan.id,date);
  if(row)run("UPDATE dca_executions SET status='SKIPPED',message=? WHERE id=? AND transaction_id IS NULL",message,row.id);
  else upsertExecution(plan.id,date,{status:'SKIPPED',message});
  return {ok:true,status:'SKIPPED',message};
}

// Forecasts outside verified coverage are never permission to withdraw or book money.
function calendarIssue(plan, date) {
  const market = planMarket(plan) || 'CN_FUND';
  if (!calendarStatus(date,market).known) return `${date.slice(0,4)} 年交易日历待核验，未自动记账`;
  const effective = effectiveTradeDate(plan,date);
  if (!calendarStatus(effective,market).known) return `${effective.slice(0,4)} 年交易日历待核验，未自动记账`;
  if (market === 'CN_FUND') {
    const asset = plan.asset || get('SELECT * FROM assets WHERE id=?',plan.asset_id ?? plan.assetId);
    const suspension=fundDcaSuspension(asset,effective);
    if (suspension&&!suspension.confirmed) return `${effective} 境外休市且基金安排待核验；未自动记账`;
    if (suspension) return `${effective} 基金公告暂停定投，请核对平台执行情况；未自动记账`;
    try { addBusinessDays(effective,assetRules(asset || {market}).settleDays,market,{requireKnown:true}); }
    catch (e) { return `${e.message}；未自动记账`; }
  }
  return null;
}
const WEEKDAY_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

// ------------------------------------------------------------
//  周期计算
// ------------------------------------------------------------
function cmpDate(a, b) {
  if (!a) return -1;
  if (!b) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function matchesDate(plan, dateStr) {
  const d = parseDate(dateStr);
  switch (plan.frequency) {
    case 'DAILY':
      // 「每个交易日」——周末与法定休市日都不扣款（与 util.addBusinessDays 同一口径）。
      return planTradingDay(plan, dateStr);
    case 'WEEKLY':
      return d.getDay() === Number(plan.weekday ?? 1);
    case 'MONTHLY': {
      const dom = Number(plan.day_of_month ?? 1);
      const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      return d.getDate() === Math.min(dom, lastDay);
    }
    default:
      return false;
  }
}

/** 从 fromDateStr（含）起，第一个符合计划的日期；超出 end_date 返回 null */
export function nextOccurrence(plan, fromDateStr) {
  let cursor = fromDateStr;
  if (plan.start_date && cmpDate(cursor, plan.start_date) < 0) cursor = plan.start_date;
  for (let i = 0; i < 4000; i += 1) {
    if (matchesDate(plan, cursor)) {
      if (plan.end_date && cmpDate(cursor, plan.end_date) > 0) return null;
      return cursor;
    }
    cursor = addDays(cursor, 1);
  }
  return null;
}

/** 统计 [from, to] 区间内的计划期数（用于暂停补偿统计） */
export function countOccurrences(plan, fromDateStr, toDateStr_) {
  let n = 0;
  let cursor = fromDateStr;
  for (let i = 0; i < 4000 && cmpDate(cursor, toDateStr_) <= 0; i += 1) {
    if (matchesDate(plan, cursor)) n += 1;
    cursor = addDays(cursor, 1);
  }
  return n;
}

export function scheduleText(plan) {
  switch (plan.frequency) {
    case 'DAILY':
      return planMarket(plan) === 'CRYPTO' ? '每日（含周末及节假日）' : '每个交易日';
    case 'WEEKLY':
      return `每${WEEKDAY_CN[Number(plan.weekday ?? 1)]}`;
    case 'MONTHLY':
      return `每月 ${Number(plan.day_of_month ?? 1)} 日`;
    default:
      return '未知周期';
  }
}

/** 按市场规则取整可买入数量 */
function roundQuantity(market, qty) {
  const step = lotStep(market);
  if (step > 0) return Math.floor(qty / step) * step;
  if (market === 'HK_STOCK') return Math.floor(qty);
  if (market === 'CN_FUND') return round(qty, 2);
  return round(qty, 8);
}

// ------------------------------------------------------------
//  手续费 · 外扣法
//
//  场外基金申购费的真实算法是「外扣」，不是「金额 × 费率」：
//      净申购金额 = 申购金额 ÷ (1 + 费率)
//      申购费用   = 申购金额 − 净申购金额
//      申购份额   = 净申购金额 ÷ 当日净值
//
//  例：投 1000 元、费率 0.15% → 净额 998.5022、手续费 1.4978；
//      净值 2.0 时买 499.25 份（四舍五入到 0.01 份）。
//
//  ⚠️ 份额的分子必须是「净额」。若按「金额 ÷ 净值」算份额再另扣手续费，
//     就等于份额买多了、钱却少花了 —— 投入与份额对不上账。
// ------------------------------------------------------------

/** 计划当前生效的申购费率（%）。计划没设就回落到「设置」里的默认费率。 */
export function resolveFeeRate(plan) {
  if (plan) {
    if (plan.fee_rate !== undefined && plan.fee_rate !== null) return num(plan.fee_rate);
    if (plan.feeRate !== undefined && plan.feeRate !== null && plan.feeRate !== '') return num(plan.feeRate);
  }
  return num(getSettings().dca_default_fee_rate);
}

/**
 * 把「本期扣款额」拆成净申购额与手续费。
 * @param {number} gross   本期计划扣款额
 * @param {number} ratePct 申购费率（百分数，0.15 表示 0.15%）
 * @returns {{gross:number, net:number, fee:number, rate:number}}
 */
export function splitFee(gross, ratePct) {
  const g = num(gross);
  const rate = num(ratePct);
  if (!(g > 0)) return { gross: 0, net: 0, fee: 0, rate: 0 };
  if (!(rate > 0)) return { gross: round(g, 6), net: round(g, 6), fee: 0, rate: 0 };
  const net = g / (1 + rate / 100);
  return { gross: round(g, 6), net: round(net, 6), fee: round(g - net, 6), rate };
}

/** 校验费率输入 */
function checkFeeRate(v) {
  const r = num(v);
  if (!Number.isFinite(r) || r < 0 || r >= 100) throw new Error('申购费率应为 0 到 100 之间的百分数（如 0.15）');
  return round(r, 4);
}

// ------------------------------------------------------------
//  计划 CRUD
// ------------------------------------------------------------
export function listPlans() {
  const plans = all('SELECT * FROM dca_plans ORDER BY status ASC, next_run_at ASC, id ASC');
  return plans.map((p) => decoratePlan(p));
}

export function getPlan(id) {
  const p = get('SELECT * FROM dca_plans WHERE id = ?', Number(id));
  return p ? decoratePlan(p) : null;
}

function decoratePlan(p) {
  const asset = get('SELECT * FROM assets WHERE id = ?', p.asset_id);
  const quote = asset ? getQuote(asset.market, asset.symbol) : null;
  const stats = dcaStats(p.id);
  const today = toBeijingDateStr();
  const waiting = all("SELECT planned_date FROM dca_executions WHERE plan_id = ? AND status = 'DEFERRED'", p.id);
  const candidates = (p.status === 'ACTIVE' ? [p.next_run_at, ...waiting.map(r => r.planned_date)] : []).filter(Boolean)
    .map(date => p.frequency === 'DAILY' ? nextOccurrence(p,date) : date).filter(Boolean)
    .map(date => ({planned:date, effective:effectiveTradeDate(p,date)})).sort((a,b)=>cmpDate(a.effective,b.effective) || cmpDate(a.planned,b.planned));
  const next = candidates[0];
  const calendarWarning = next ? calendarIssue(p,next.planned) : null;
  const daysToNext = next ? daysBetween(today, next.effective) : null;
  const rules = asset ? assetRules(asset) : null;
  const defaultAccount = useDefaultFundAccount(p,asset) ? fundDefaultWalletAccount() : null;
  return {
    ...p,
    walletAccountDefault:useDefaultFundAccount(p,asset),
    walletAccountName:p.wallet_account_id ? get('SELECT name FROM wallet_accounts WHERE id=?',p.wallet_account_id)?.name ?? null : defaultAccount?.name ?? null,
    next_run_at: calendarWarning ? null : next?.effective || null,
    calendarWarning,
    next_planned_at: next?.planned || null,
    deferredUntil: next && next.effective !== next.planned ? next.effective : null,
    // baseAmount = 初始金额；amount = 今天这一期的实际金额（可能已被变更记录覆盖）
    baseAmount: num(p.amount),
    amount: currentAmount(p),
    amountChanges: listAmountChanges(p.id),
    // 申购费率：feeRate 是「最终生效值」，feeRateExplicit 标识是否在该计划上单独设过
    feeRate: resolveFeeRate(p),
    feeRateExplicit: p.fee_rate != null,
    statusText: p.status === 'ACTIVE' ? '进行中' : '已暂停',
    scheduleText: scheduleText(p),
    modeText: p.mode === 'AUTO_RECORD' ? '自动记账' : '提醒确认',
    priceMode: rules?.priceMode ?? 'INTRADAY',
    priceModeText: rules?.priceModeText ?? '盘中穿透',
    settleText: rules?.settleText ?? 'T+1 确认',
    settleDays: rules?.settleDays ?? 1,
    asset: asset
      ? {
        id: asset.id, market: asset.market, symbol: asset.symbol, name: asset.name,
        currency: asset.currency, currentPrice: quote?.price ?? null,
        isEstimate: quote?.isEstimate || false, priceMissing: !quote,
      }
      : null,
    nextRunInDays: daysToNext,
    isOverdue: daysToNext != null && daysToNext < 0,
    stats,
  };
}

export function createPlan(input) {
  const assetId = Number(input.assetId);
  const asset = get('SELECT * FROM assets WHERE id = ?', assetId);
  if (!asset) throw new Error('标的不存在');

  const amount = num(input.amount);
  if (amount <= 0) throw new Error('每期金额必须大于 0');

  const frequency = String(input.frequency || 'MONTHLY').toUpperCase();
  if (!FREQUENCIES[frequency]) throw new Error('周期只能是 DAILY / WEEKLY / MONTHLY');

  const startDate = String(input.startDate || toBeijingDateStr());
  if (!isValidDateStr(startDate)) throw new Error('开始日期格式应为 YYYY-MM-DD，且必须是真实存在的日期');

  const endDate = input.endDate ? String(input.endDate) : null;
  if (endDate && !isValidDateStr(endDate)) throw new Error('结束日期格式应为 YYYY-MM-DD，且必须是真实存在的日期');
  if (endDate && cmpDate(endDate, startDate) < 0) throw new Error('结束日期不能早于开始日期');

  // 申购费率：留空 = 继承全局默认，填了就按这个走（0 表示明确免费）
  const feeRate = (input.feeRate === undefined || input.feeRate === null || input.feeRate === '')
    ? null
    : checkFeeRate(input.feeRate);

  const plan = {
    asset_id: assetId,
    frequency,
    weekday: frequency === 'WEEKLY' ? Number(input.weekday ?? 1) : null,
    day_of_month: frequency === 'MONTHLY' ? Number(input.dayOfMonth ?? parseDate(startDate).getDate()) : null,
    start_date: startDate,
    end_date: endDate,
  };
  if (frequency === 'WEEKLY' && !(plan.weekday >= 0 && plan.weekday <= 6)) {
    throw new Error('星期应为 0（周日）到 6（周六）');
  }
  if (frequency === 'MONTHLY' && !(plan.day_of_month >= 1 && plan.day_of_month <= 31)) {
    throw new Error('每月日期应为 1 到 31');
  }

  // 下一期从「计划起始日」算起，而不是从今天算起。
  // 起始日若在过去，backfill 会把中间到期的每一期补进账本，
  // 补完 next_run_at 自然顺延到未来第一期末 —— 顺序是「先补历史，再等未来」。
  const nextRun = nextOccurrence(plan, startDate);

  const walletAccount = input.walletAccountId==='default' ? null : requireAccount(input.walletAccountId);
  const walletSince = input.walletAccountId!==undefined && input.walletAccountId!=='default' ? toBeijingDateStr() : null;
  const at = nowIso();
  const info = run(
    `INSERT INTO dca_plans
       (asset_id, name, amount, fee_rate, frequency, weekday, day_of_month, start_date, end_date,
        status, mode, next_run_at, last_run_at, executed_count, created_at, updated_at, wallet_account_id, wallet_account_since)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NULL,0,?,?,?,?)`,
    assetId,
    input.name ? String(input.name) : `${asset.name} 定投`,
    amount,
    feeRate,
    frequency,
    plan.weekday,
    plan.day_of_month,
    startDate,
    endDate,
    'ACTIVE',
    input.mode === 'REMIND' ? 'REMIND' : 'AUTO_RECORD',
    nextRun,
    at, at, walletAccount?.id??null, walletSince,
  );

  return getPlan(Number(info.lastInsertRowid));
}

export function updatePlan(id, patch) {
  const p = get('SELECT * FROM dca_plans WHERE id = ?', Number(id));
  if (!p) throw new Error('定投计划不存在');

  const next = { ...p };
  if (patch.walletAccountId !== undefined) {
    const usingDefault = patch.walletAccountId==='default';
    const accountId = usingDefault ? null : requireAccount(patch.walletAccountId)?.id ?? null;
    if (accountId !== p.wallet_account_id || usingDefault !== (p.wallet_account_since==null)) {
      next.wallet_account_id = accountId;
      next.wallet_account_since = usingDefault ? null : toBeijingDateStr();
    }
  }
  if (patch.name !== undefined) next.name = String(patch.name);
  if (patch.amount !== undefined) {
    const a = num(patch.amount);
    if (a <= 0) throw new Error('每期金额必须大于 0');
    next.amount = a;
  }
  if (patch.mode !== undefined) next.mode = patch.mode === 'REMIND' ? 'REMIND' : 'AUTO_RECORD';
  if (patch.endDate !== undefined) {
    const ed = patch.endDate ? String(patch.endDate) : null;
    if (ed && !isValidDateStr(ed)) throw new Error('结束日期格式应为 YYYY-MM-DD，且必须是真实存在的日期');
    next.end_date = ed;
  }
  if (patch.feeRate !== undefined) {
    next.fee_rate = (patch.feeRate === null || patch.feeRate === '')
      ? null
      : checkFeeRate(patch.feeRate);
  }

  let reschedule = false;
  if (patch.frequency !== undefined && String(patch.frequency).toUpperCase() !== p.frequency) {
    next.frequency = String(patch.frequency).toUpperCase();
    if (!FREQUENCIES[next.frequency]) throw new Error('周期只能是 DAILY / WEEKLY / MONTHLY');
    reschedule = true;
  }
  // 这三项以前完全不校验，出了三种静默故障：
  //   weekday 传 99 → 计划永远等不到那一期；
  //   dayOfMonth 传 99 → 被静默兜成「每月最后一天」，语义被悄悄改掉；
  //   startDate 传垃圾 → nextOccurrence 从 NaN 起循环，计划永不触发且没有任何提示。
  if (patch.weekday !== undefined && patch.weekday !== null) {
    const wd = Number(patch.weekday);
    if (!(Number.isInteger(wd) && wd >= 0 && wd <= 6)) throw new Error('星期应为 0（周日）到 6（周六）');
    next.weekday = wd;
    reschedule = true;
  }
  if (patch.dayOfMonth !== undefined && patch.dayOfMonth !== null) {
    const dom = Number(patch.dayOfMonth);
    if (!(Number.isInteger(dom) && dom >= 1 && dom <= 31)) throw new Error('每月日期应为 1 到 31');
    next.day_of_month = dom;
    reschedule = true;
  }
  if (patch.startDate !== undefined && patch.startDate !== null) {
    const sd = String(patch.startDate);
    if (!isValidDateStr(sd)) throw new Error('开始日期格式应为 YYYY-MM-DD，且必须是真实存在的日期');
    next.start_date = sd;
    reschedule = true;
  }
  if (next.end_date && next.start_date && cmpDate(next.end_date, next.start_date) < 0) {
    throw new Error('结束日期不能早于开始日期');
  }

  if (next.frequency === 'DAILY') { next.weekday = null; next.day_of_month = null; }
  if (next.frequency === 'WEEKLY') next.day_of_month = null;
  if (next.frequency === 'MONTHLY') next.weekday = null;

  if (reschedule && p.status === 'ACTIVE') {
    const today = toBeijingDateStr();
    next.next_run_at = nextOccurrence(next, cmpDate(today, next.start_date) > 0 ? today : next.start_date);
  }

  next.updated_at = nowIso();
  run(
    `UPDATE dca_plans SET name=?, amount=?, fee_rate=?, frequency=?, weekday=?, day_of_month=?,
        start_date=?, end_date=?, mode=?, next_run_at=?, updated_at=?, wallet_account_id=?, wallet_account_since=? WHERE id=?`,
    next.name, next.amount, next.fee_rate, next.frequency, next.weekday, next.day_of_month,
    next.start_date, next.end_date, next.mode, next.next_run_at, next.updated_at, next.wallet_account_id, next.wallet_account_since, Number(id),
  );
  if (reschedule) pruneOrphanExecutions(next);
  return getPlan(id);
}

/**
 * 改过周期 / 起始日之后，把「不再属于新排期」的非终态期次作废。
 *
 * 不做这一步的话，旧排期上挂着的「待确认」记录会永久悬挂：
 * dueOccurrences 只按**新**排期算漏期，旧日期再也进不了处理队列，
 * 45 天超时和休市日清理都够不到它们 —— 待确认金额从此虚高且永不消失。
 */
function pruneOrphanExecutions(plan) {
  const rows = all(
    "SELECT id, planned_date FROM dca_executions WHERE plan_id = ? AND status IN ('AWAITING_NAV','PENDING','DEFERRED') AND transaction_id IS NULL",
    plan.id,
  );
  let n = 0;
  for (const r of rows) {
    const inSchedule = matchesDate(plan, r.planned_date)
      && (!plan.start_date || cmpDate(r.planned_date, plan.start_date) >= 0)
      && (!plan.end_date || cmpDate(r.planned_date, plan.end_date) <= 0);
    if (!inSchedule) {
      run("UPDATE dca_executions SET status='SKIPPED', message=? WHERE id=?",
        `${r.planned_date} 不在新排期内（改过周期或起始日），本期作废`, r.id);
      n += 1;
    }
  }
  return n;
}

export function pausePlan(id) {
  const p = get('SELECT * FROM dca_plans WHERE id = ?', Number(id));
  if (!p) throw new Error('定投计划不存在');
  if (p.status === 'PAUSED') return getPlan(id);
  // 记下暂停生效日 —— 恢复时靠它把暂停期间的期次标成「已跳过」，
  // 否则「自动追平漏期」会把停投那段时间也补进去。
  run("UPDATE dca_plans SET status='PAUSED', paused_at=?, updated_at=? WHERE id=?",
    exchangeDate(new Date(),planMarket(p)||'CN_FUND'), nowIso(), Number(id));
  return getPlan(id);
}

export function resumePlan(id) {
  const p = get('SELECT * FROM dca_plans WHERE id = ?', Number(id));
  if (!p) throw new Error('定投计划不存在');
  if (p.status === 'ACTIVE') return getPlan(id);

  const today = exchangeDate(new Date(),planMarket(p)||'CN_FUND');

  // 暂停窗口：[暂停生效日, 昨天]（含两端）内的期次一律记为「已跳过」
  const from = p.paused_at || p.next_run_at || p.start_date;
  const to = addDays(today, -1);
  let missed = 0;
  if (from && cmpDate(from, to) <= 0) {
    missed = countOccurrences(p, from, to);
    if (missed > 0) {
      const outOfWindow = p.end_date && cmpDate(today, p.end_date) > 0;
      if (!outOfWindow) {
        tx(() => {
          // 逐期落一条 SKIPPED —— 只写一条「汇总」记录的话，
          // 恢复后 dueOccurrences（排期集合 − 已终态集合）仍会把这些期次当漏期补投，
          // 等于暂停没生效。
          let cursor = from;
          for (let i = 0; i < 20000; i += 1) {
            if (cmpDate(cursor, to) > 0) break;
            if (p.end_date && cmpDate(cursor, p.end_date) > 0) break;   // 暂停窗口跨过结束日，之后本就没有期次
            if (matchesDate(p, cursor)) {
              run(
                `INSERT OR IGNORE INTO dca_executions (plan_id, planned_date, status, message)
                 VALUES (?,?,'SKIPPED','计划处于暂停状态，已跳过')`,
                Number(id), cursor,
              );
            }
            cursor = addDays(cursor, 1);
          }
        });
      }
    }
  }

  const nextRun = nextOccurrence(p, today);
  run(
    "UPDATE dca_plans SET status='ACTIVE', next_run_at=?, paused_at=NULL, updated_at=? WHERE id=?",
    nextRun, nowIso(), Number(id),
  );
  return { ...getPlan(id), missedOnResume: missed };
}

export function deletePlan(id) {
  const p = get('SELECT * FROM dca_plans WHERE id = ?', Number(id));
  if (!p) throw new Error('定投计划不存在');
  run('DELETE FROM dca_plans WHERE id = ?', Number(id));
  return true;
}

// ------------------------------------------------------------
//  金额变更（定投期内调整每期金额）
//
//  定投一投就是几年，中途涨工资 / 降开销都很正常，金额不能只存一个值。
//  模型：dca_plans.amount 是「初始金额」，dca_amount_changes 记「从某日起改为 X」。
//  解析：取 effective_from <= 该期日期 的最后一条；一条都没有才回落到初始金额。
// ------------------------------------------------------------
export function listAmountChanges(planId) {
  return all(
    'SELECT * FROM dca_amount_changes WHERE plan_id = ? ORDER BY effective_from ASC, id ASC',
    Number(planId),
  ).map((r) => ({ ...r, amount: num(r.amount) }));
}

/** 某个计划在指定日期应投的金额（传入对象或 id 均可） */
export function amountForDate(planOrId, dateStr) {
  const plan = (planOrId && typeof planOrId === 'object')
    ? planOrId
    : get('SELECT * FROM dca_plans WHERE id = ?', Number(planOrId));
  if (!plan) return 0;
  const base = num(plan.baseAmount !== undefined ? plan.baseAmount : plan.amount);
  // 还没落库的计划（比如建计划前的预检）没有 id，直接按基础金额算
  if (plan.id == null) return base;
  const row = get(
    `SELECT amount FROM dca_amount_changes
      WHERE plan_id = ? AND effective_from <= ?
      ORDER BY effective_from DESC, id DESC LIMIT 1`,
    plan.id, String(dateStr),
  );
  if (row) return num(row.amount);
  // 装饰过的计划把原始金额放在 baseAmount，未装饰的直接用 amount
  return base;
}

/** 今天这一期该投多少 */
export function currentAmount(planOrId) {
  return amountForDate(planOrId, toBeijingDateStr());
}

export function addAmountChange(planId, input = {}) {
  const plan = get('SELECT * FROM dca_plans WHERE id = ?', Number(planId));
  if (!plan) throw new Error('定投计划不存在');

  const from = String(input.effectiveFrom || toBeijingDateStr());
  if (!isValidDateStr(from)) throw new Error('生效日期格式应为 YYYY-MM-DD，且必须是真实存在的日期');

  const amt = num(input.amount);
  if (amt <= 0) throw new Error('每期金额必须大于 0');

  const at = nowIso();

  // 生效日不晚于计划起始日 → 这就是在改「初始金额」，直接写回计划本身，不留变更记录
  if (cmpDate(from, plan.start_date) <= 0) {
    run('UPDATE dca_plans SET amount = ?, updated_at = ? WHERE id = ?', amt, at, plan.id);
    return { plan: getPlan(plan.id), change: null, appliedToBase: true };
  }

  run(
    `INSERT INTO dca_amount_changes (plan_id, effective_from, amount, note, created_at)
     VALUES (?,?,?,?,?)
     ON CONFLICT(plan_id, effective_from) DO UPDATE SET amount = excluded.amount, note = excluded.note`,
    plan.id, from, amt, input.note ? String(input.note) : null, at,
  );
  run('UPDATE dca_plans SET updated_at = ? WHERE id = ?', at, plan.id);
  return {
    plan: getPlan(plan.id),
    change: get('SELECT * FROM dca_amount_changes WHERE plan_id = ? AND effective_from = ?', plan.id, from),
    appliedToBase: false,
  };
}

export function deleteAmountChange(planId, changeId) {
  const plan = get('SELECT * FROM dca_plans WHERE id = ?', Number(planId));
  if (!plan) throw new Error('定投计划不存在');
  const row = get('SELECT * FROM dca_amount_changes WHERE id = ? AND plan_id = ?', Number(changeId), plan.id);
  if (!row) throw new Error('金额变更记录不存在');
  run('DELETE FROM dca_amount_changes WHERE id = ?', row.id);
  return { deleted: true, plan: getPlan(plan.id) };
}

/**
 * 列出 [from, to] 窗口内到期的期次（自动裁剪到计划自身的起止范围）。
 * 与 occurrencesUpTo 的区别：这个是「取一段」，用于按月 / 按自然年统计。
 */
export function occurrencesBetween(plan, from, to, maxPeriods = 400) {
  const out = [];
  if (!plan.start_date) return out;
  const lo = cmpDate(plan.start_date, from) > 0 ? plan.start_date : from;
  const hi = plan.end_date && cmpDate(plan.end_date, to) < 0 ? plan.end_date : to;
  if (cmpDate(lo, hi) > 0) return out;
  let cursor = lo;
  for (let i = 0; i < 20000 && out.length < maxPeriods; i += 1) {
    if (cmpDate(cursor, hi) > 0) break;
    if (matchesDate(plan, cursor)) out.push(cursor);
    cursor = addDays(cursor, 1);
  }
  return out;
}

/** 某个月的最后一天（YYYY-MM-DD） */
function monthEnd(yearMonth) {
  const d = parseDate(`${yearMonth}-01`);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  return `${yearMonth}-${String(last).padStart(2, '0')}`;
}

// ------------------------------------------------------------
//  执行
// ------------------------------------------------------------
function upsertExecution(planId, plannedDate, data) {
  run(
    `INSERT INTO dca_executions
       (plan_id, planned_date, executed_at, amount, price, quantity, fee, transaction_id, status, message)
     VALUES (?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(plan_id, planned_date) DO UPDATE SET
       executed_at = excluded.executed_at, amount = excluded.amount, price = excluded.price,
       quantity = excluded.quantity, fee = excluded.fee, transaction_id = excluded.transaction_id,
       status = excluded.status, message = excluded.message`,
    planId, plannedDate, data.executedAt ?? nowIso(), data.amount ?? null, data.price ?? null,
    data.quantity ?? null, data.fee ?? null, data.transactionId ?? null, data.status,
    data.message ?? null,
  );
}

function advancePlan(plan, plannedDate) {
  const nextRun = nextOccurrence(plan, addDays(plannedDate, 1));
  const today = toBeijingDateStr();
  const at = nowIso();
  if (!nextRun) {
    run("UPDATE dca_plans SET status='PAUSED', next_run_at=NULL, last_run_at=?, updated_at=? WHERE id=?",
      today, at, plan.id);
    return null;
  }
  run('UPDATE dca_plans SET next_run_at=?, last_run_at=?, updated_at=? WHERE id=?', nextRun, today, at, plan.id);
  return nextRun;
}

/**
 * 执行某个计划在 plannedDate 的一期
 * @returns {{ok:boolean, status:string, message:string}}
 */
export function executeOccurrence(plan, plannedDate, opts = {}) {
  // A period's trade, execution state and schedule pointer are one ledger write.
  // Keep this synchronous: no network request or notification belongs in the tx.
  return tx(() => {
    // Network price lookup may have yielded while this plan was edited/deleted.
    // Runtime pointers/counts change after each period and are not plan edits.
    const fresh = get('SELECT * FROM dca_plans WHERE id = ?', plan.id);
    const fields = ['asset_id', 'name', 'amount', 'fee_rate', 'frequency', 'weekday', 'day_of_month',
      'start_date', 'end_date', 'status', 'paused_at', 'mode', 'created_at', 'wallet_account_id', 'wallet_account_since'];
    if (!fresh || fields.some(key => (fresh[key] ?? null) !== (plan[key] ?? null))) {
      return {ok:false,status:'DEFERRED',message:'计划已变更或删除，本次未记账，请按最新计划重试'};
    }
    return executeOccurrenceAtomic(fresh, plannedDate, opts);
  });
}

function useDefaultFundAccount(plan,asset) {
  return asset?.market==='CN_FUND' && !plan.wallet_account_id && !plan.wallet_account_since;
}

function fundDefaultWalletAccount() {
  return get("SELECT id,name,baseline_date FROM wallet_accounts WHERE id='alipay' AND initialized_at IS NOT NULL");
}

function scheduledWalletAccount(plan, plannedDate, asset, defaultAccount) {
  if (plan.wallet_account_since) return plannedDate>=plan.wallet_account_since ? plan.wallet_account_id : null;
  // Default applies to new periods only. Historical backfills stay off cash.
  if (!useDefaultFundAccount(plan,asset) || plannedDate<'2026-11-19') return null;
  const account=defaultAccount===undefined?fundDefaultWalletAccount():defaultAccount;
  return account && plannedDate>=account.baseline_date ? account.id : null;
}

export function forecastDcaOutflows(from,to) {
  const earliest=addDays(from,-31);
  const executed=all(`SELECT e.plan_id,e.planned_date,e.status,t.trade_date
    FROM dca_executions e LEFT JOIN transactions t ON t.id=e.transaction_id
    WHERE e.planned_date BETWEEN ? AND ? AND (e.status IN ('SUCCESS','SKIPPED','AWAITING_NAV') OR t.id IS NOT NULL)`,earliest,to);
  const byPlan=new Map();
  for(const row of executed){
    if(!byPlan.has(row.plan_id))byPlan.set(row.plan_id,[]);
    byPlan.get(row.plan_id).push(row);
  }
  const items=[],warnings=new Set();
  const plans=all(`SELECT p.*,a.market,a.currency,a.symbol,a.name AS asset_name,a.settle_days,a.price_mode
    FROM dca_plans p JOIN assets a ON a.id=p.asset_id WHERE p.status='ACTIVE' ORDER BY p.id`);
  const defaultAccount=fundDefaultWalletAccount();
  for(const plan of plans){
    plan.asset={id:plan.asset_id,market:plan.market,currency:plan.currency,symbol:plan.symbol,name:plan.asset_name,settle_days:plan.settle_days,price_mode:plan.price_mode};
    const rows=byPlan.get(plan.id)||[];
    const closed=new Set(rows.map(r=>r.planned_date));
    const occupied=new Set(rows.filter(r=>r.status!=='SKIPPED').map(r=>r.trade_date||effectiveTradeDate(plan,r.planned_date)));
    const changes=listAmountChanges(plan.id);
    for(const planned of occurrencesBetween(plan,earliest,to)){
      const date=effectiveTradeDate(plan,planned);
      if(date<from||date>to||plan.end_date&&date>plan.end_date||closed.has(planned)||occupied.has(date))continue;
      const issue=calendarIssue(plan,planned);
      if(issue){warnings.add(plan.name+' · '+issue);continue;}
      occupied.add(date);
      const amount=Number(changes.findLast(c=>c.effective_from<=planned)?.amount??plan.amount);
      if(!(amount>0))continue;
      items.push({date,planned,name:plan.name,amount,currency:plan.currency||'CNY',accountId:scheduledWalletAccount(plan,planned,plan.asset,defaultAccount),mode:plan.mode});
    }
    if(plan.frequency==='DAILY'&&[from,to].some(d=>!calendarStatus(d,plan.market).known))warnings.add(plan.name+' · 部分日期的交易日历待核验');
  }
  return {items,warnings:[...warnings]};
}

function recordAwaitingFund(plan, plannedDate, effDate, asset, existing, detail) {
  upsertExecution(plan.id,plannedDate,{...detail,status:'AWAITING_NAV'});
  const account = scheduledWalletAccount(plan,plannedDate,asset);
  if (!account || existing?.status==='AWAITING_NAV') return;
  const execution = get('SELECT id FROM dca_executions WHERE plan_id=? AND planned_date=?',plan.id,plannedDate);
  if (!investmentMovement('investment_dca',execution.id)) {
    debitInvestment(account,detail.amount,asset.currency,effDate,'investment_dca',execution.id,asset.name+' · 定投待确认');
  }
}

function recordDcaWalletDebit(plan, plannedDate, asset, trade, existing) {
  if (existing && investmentMovement('investment_dca',existing.id)) {
    attachInvestmentMovement('investment_dca',existing.id,trade.id);
    return;
  }
  // An existing unlinked awaiting period predates its cash linkage.
  if (existing?.status==='AWAITING_NAV') return;
  debitInvestment(scheduledWalletAccount(plan,plannedDate,asset),trade.amount,asset.currency,trade.tradeDate,'investment',trade.id,asset.name+' · 定投');
}

function executeOccurrenceAtomic(plan, plannedDate, opts) {
  const {
    manual = false, price: fixedPrice = null, priceSource = '', approx = false,
    priceDate: fixedPriceDate = null, resolve = null, allowApprox = true, now = new Date(),
  } = opts;
  const existing = get(
    'SELECT * FROM dca_executions WHERE plan_id = ? AND planned_date = ?',
    plan.id, plannedDate,
  );
  if (existing && (existing.status === 'SUCCESS' || existing.status === 'SKIPPED')) {
    return {
      ok: true,
      status: existing.status,
      message: existing.status === 'SUCCESS' ? '该期已执行，跳过' : '该期已跳过',
    };
  }
  if (existing?.transaction_id) return {ok:false,status:existing.status,message:'已有交易关联，保留原记录，请核对实际成交后处理'};

  const asset = get('SELECT * FROM assets WHERE id = ?', plan.asset_id);
  if (!asset) {
    upsertExecution(plan.id, plannedDate, { status: 'FAILED', message: '关联标的不存在' });
    advancePlan(plan, plannedDate);
    return { ok: false, status: 'FAILED', message: '关联标的不存在' };
  }

  const today = exchangeDate(now,asset.market);
  const issue = calendarIssue(plan,plannedDate);
  if (issue) {
    if(existing?.status==='AWAITING_NAV'&&!existing.transaction_id) {
      run('UPDATE dca_executions SET message=? WHERE id=?',`${issue}；保留原待确认金额与手续费，不猜确认日期`,existing.id);
      return {ok:false,status:'AWAITING_NAV',message:issue};
    }
    const effective=effectiveTradeDate(plan,plannedDate);
    if(!existing?.transaction_id && effective<=today && fundDcaSuspension(asset,effective)?.confirmed) {
      upsertExecution(plan.id,plannedDate,{status:'SKIPPED',message:issue});
      return {ok:true,status:'SKIPPED',message:issue};
    }
    if (!existing?.transaction_id && (existing?.status !== 'DEFERRED' || existing.message !== issue)) {
      upsertExecution(plan.id,plannedDate,{status:'DEFERRED',message:issue});
    }
    return {ok:false,status:existing?.transaction_id ? existing.status : 'DEFERRED',message:issue};
  }
  // 周投 / 月投落在非交易日 → 顺延到下一交易日成交（价格、流水日期、确认日都按顺延日算）
  const effDate = effectiveTradeDate(plan, plannedDate);
  const deferred = effDate !== plannedDate;
  const stopBeforeTrade=(plan.status==='PAUSED'&&plan.paused_at&&effDate>=plan.paused_at)||(plan.end_date&&effDate>plan.end_date);
  if(stopBeforeTrade && existing?.status!=='AWAITING_NAV') {
    const message='实际执行前计划已暂停或结束，未扣款顺延期已跳过';
    if(existing)run("UPDATE dca_executions SET status='SKIPPED',message=? WHERE id=? AND transaction_id IS NULL",message,existing.id);
    else upsertExecution(plan.id,plannedDate,{status:'SKIPPED',message});
    return {ok:true,status:'SKIPPED',message};
  }
  if (existing?.transaction_id && (effDate > today || !planTradingDay(plan,effDate))) {
    return {ok:false,status:existing.status,message:'已有交易关联，保留原记录，请核对实际成交后处理'};
  }

  // 在真正成交日之前，不得将顺延期次冒充已扣款或计入待确认资产。
  if (plan.frequency === 'DAILY' && !planTradingDay(plan, plannedDate)) {
    const message = `${plannedDate} 是休市日，本期作废`;
    upsertExecution(plan.id, plannedDate, {status:'SKIPPED',message});
    return {ok:true,status:'SKIPPED',message};
  }
  if (effDate > today) {
    const message = deferred ? `${plannedDate} 休市，顺延至 ${effDate} 执行，尚未记账或计入待确认`
      : `${effDate} 尚未到执行日，未记账或计入待确认`;
    if (existing?.status !== 'DEFERRED' || existing.message !== message) {
      upsertExecution(plan.id, plannedDate, {status:'DEFERRED',message});
    }
    return {ok:true,status:'DEFERRED',effectiveDate:effDate,message};
  }
  if(overlapOwner(plan,plannedDate,effDate)!==plannedDate)return skipOverlap(plan,plannedDate,effDate);
  const timing=waitingTiming(plan,asset,plannedDate,today);
  const overdueDays=timing.overdueDays;

  // ---- 取「这一期当天」的价格 ----
  // 关键约束：只有拿到**该期成交日**的价格才算数。
  // 用隔天/隔几天的净值顶账，就会记出「钱还没到账、份额却已确认」的假账 ——
  // 场外基金（尤其 QDII）当日净值要到晚上甚至次日才公布，正是最容易踩的地方。
  //
  // 候选来源三条路，按「是不是当日价」优先，而不是按来源优先级：
  //   ① 显式传入 —— 回补历史期次时由 backfill 给出的当日历史价
  //   ② 历史解析器 —— price_history 快照 + 基金官方历史净值
  //   ③ 实时行情 —— 股票/币是实时价；基金则是「最近一次已公布净值」，带有净值日期
  const asset0 = asset;   // 语义别名
  const cands = [];
  if (num(fixedPrice) > 0) {
    cands.push({
      price: num(fixedPrice),
      // 没给价格日期时：标记为「就近」的一律不认它是当日价，
      // 否则会把某天的净值当成另一天的，正是要避免的那种假账
      date: dateKey(fixedPriceDate) || (approx ? null : effDate),
      source: priceSource || '历史价',
      approx: !!approx,
    });
  }
  if (resolve) {
    const hit = resolve(effDate);
    if (hit && num(hit.price) > 0) {
      cands.push({
        price: num(hit.price), date: dateKey(hit.priceDate), source: hit.source || '历史净值', approx: !hit.exact,
      });
    }
  }
  const quote = getQuote(asset0.market, asset0.symbol);
  // 场外基金的「盘中估值 / QDII 基准估算」不是官方净值，不能用来定份额——
  // 份额必须按官方净值算，拿估值记账会记出「份额和券商对不上」的假账。
  const quoteUsable = quote && num(quote.price) > 0
    && !(asset0.market === 'CN_FUND' && quote.isEstimate);
  if (quoteUsable) {
    const qDate = asset0.market === 'US_STOCK' && /(?:Z|[+-]\d{2}:?\d{2})$/.test(String(quote.quoteTime))
      ? exchangeDate(new Date(quote.quoteTime),'US_STOCK') : quoteBeijingDate(quote.quoteTime);
    // 行情没有带日期时：
    //   · 股票 / 加密货币 —— 行情就是「此刻」的价，视为当日价
    //   · 场外基金 —— 净值天然按日发布，没有日期就无法确认是不是当日的，宁可不认
    const assumeToday = asset0.market !== 'CN_FUND';
    cands.push({
      price: num(quote.price),
      date: qDate || (assumeToday ? effDate : null),
      source: quote.isEstimate ? '盘中估值' : '最新价',
      approx: !qDate && !assumeToday ? true : (qDate ? qDate !== effDate : false),
    });
  }

  const exact = cands.find((c) => c.date === effDate);
  // 「就近价」按日期倒序取最近的一天，只在明确允许时才用。
  // 顺延的期次不允许就近 —— 它的成交日就是顺延后的那天，宁可挂「待确认」等那天的净值。
  const near = deferred ? null : cands
    .filter((c) => c.date && c.date < effDate)
    .sort((a, b) => (a.date < b.date ? 1 : -1))[0] || null;

  let price = 0;
  let srcLabel = '';
  let usedApprox = false;
  if (exact) {
    price = exact.price;
    srcLabel = `${exact.source}当日`;
    usedApprox = false;
  } else if (plannedDate < today && allowApprox && near) {
    // 只有「已经过去的期次」才允许就近取价（回补历史时用），并如实标注
    price = near.price;
    srcLabel = `${near.source}就近(${near.date})`;
    usedApprox = true;
  }

  if (!(price > 0)) {
    const amountDue = existing?.status === 'AWAITING_NAV' ? num(existing.amount) : amountForDate(plan, plannedDate);
    const awaitingFee = existing?.status === 'AWAITING_NAV' && existing.fee != null
      ? num(existing.fee) : splitFee(amountDue, resolveFeeRate(plan)).fee;
    // A reminder is not evidence of a debit. Keep it retryable but outside assets.
    // Existing paid awaiting periods retain their cash even after a mode change.
    if (plan.mode === 'REMIND' && !manual && existing?.status !== 'AWAITING_NAV') {
      const message = `${effDate} 净值尚未公布，等待你确认实际申购；未记账、未计入待确认资金`;
      upsertExecution(plan.id, plannedDate, {status:'PENDING',amount:amountDue,fee:awaitingFee,message});
      return {ok:true,status:'PENDING',message};
    }
    if (asset.market !== 'CN_FUND') {
      const message = `${effDate} 尚未取得当期有效行情，未记账、未计入待确认资产`;
      if (existing?.transaction_id) return {ok:false,status:existing.status,message:'已有交易关联，保留原记录，请核对实际成交后处理'};
      upsertExecution(plan.id,plannedDate,{status:'PENDING',message});
      return {ok:false,status:'PENDING',message};
    }

    // 期次还没过（今天或更晚）→ 当天的净值/行情本来就是还没出，
    // 一律挂「待确定」，等它公布后自动补份额。绝不拿旧价顶账 ——
    // 「钱还没到账、份额却已确认」的假账就是这么来的。
    if (plannedDate >= today) {
      recordAwaitingFund(plan,plannedDate,effDate,asset,existing,{
        amount: amountDue, fee: awaitingFee,
        message: `计划 ${plannedDate}${deferred?` 顺延至申购日 ${effDate}`:''}，净值未出，份额待确认${timing.expectedSettleDate?`；预计确认 ${timing.expectedSettleDate}`:''}`,
      });
        return { ok: true, status: 'AWAITING_NAV', message: '净值未出，份额待确认' };
    }

    // 过去的期次、成交日当天就是没有这个价格，而前后都有净值 → 这个日子不是交易日。
    // 交易日（含顺延后的成交日）缺价一律走「待确认 → 超时失败」，不能拿
    // 「前后有价」推断成非交易日 —— 那会把停牌日 / 快照缺采当成期次作废。
    if (!planTradingDay(plan,effDate) && resolve && resolve.hasAround && resolve.hasAround(effDate)) {
      upsertExecution(plan.id, plannedDate, {
        status: 'SKIPPED', amount: amountDue,
        message: `${effDate} 无净值（非交易日），已跳过`,
      });
      advancePlan(plan, plannedDate);
      return { ok: true, status: 'SKIPPED', message: '该日无净值，已跳过' };
    }

    if (overdueDays > AWAIT_NAV_MAX_DAYS) {
      recordAwaitingFund(plan,plannedDate,effDate,asset,existing,{
        amount: amountDue, fee:awaitingFee,
        message: `超过预计确认日 ${overdueDays} 个交易日仍未取得 ${effDate} 净值，请核对；保留待确认资金，不自动作废`,
      });
      return { ok: false, status: 'AWAITING_NAV', message: '长期未取到净值，保留资金待核对' };
    }

    recordAwaitingFund(plan,plannedDate,effDate,asset,existing,{
      amount: amountDue, fee: awaitingFee,
      message: `计划 ${plannedDate}${deferred?` 顺延至申购日 ${effDate}`:''}，净值未出，份额待确认${timing.expectedSettleDate?`；预计确认 ${timing.expectedSettleDate}`:''}${overdueDays>0?`（超过预计确认 ${overdueDays} 个交易日）`:''}`,
    });
      return { ok: true, status: 'AWAITING_NAV', message: '净值未出，份额待确认' };
  }

  // 金额取「该期生效金额」，而不是计划上的固定值 —— 定投期内调整过金额也能算对
  const amount = existing?.status === 'AWAITING_NAV' ? num(existing.amount) : amountForDate(plan, plannedDate);
  // 手续费按「外扣法」从扣款额里拆出来：份额用**净申购额**买，差额就是手续费。
  // 费率 0 时 net === amount、fee === 0，与老逻辑完全一致。
  const charge = splitFee(amount, resolveFeeRate(plan));
  const fee = existing?.status === 'AWAITING_NAV' && existing.fee != null ? num(existing.fee) : charge.fee;
  const net = round(amount - fee, 6);
  const quantity = roundQuantity(asset.market, net / price);

  if (!(quantity > 0)) {
    const msg = fee > 0
      ? `每期金额 ${amount} 扣手续费 ${fee} 后净申购额 ${net}，不足以买入 1 手（现价 ${price}）`
      : `每期金额 ${amount} 不足以买入 1 手（现价 ${price}）`;
    upsertExecution(plan.id, plannedDate, { status: 'FAILED', price, amount, fee, message: msg });
    advancePlan(plan, plannedDate);
    return { ok: false, status: 'FAILED', message: msg };
  }

  if (plan.mode === 'REMIND' && !manual) {
    upsertExecution(plan.id, plannedDate, {
      price, amount, quantity, fee, status: 'PENDING',
      message: '等待你确认后记账',
    });
    advancePlan(plan, plannedDate);
    return { ok: true, status: 'PENDING', message: '待确认' };
  }

  const res = addTransaction({
    assetId: asset.id,
    type: 'BUY',
    // 顺延的期次按实际成交日记账 —— 确认日（T+N）从成交日起算才不会提前到账
    tradeDate: effDate,
    quantity,
    price,
    fee,
    note: deferred
      ? `${plan.name || '定投'} · ${plannedDate}（顺延至 ${effDate}，${srcLabel}）`
      : `${plan.name || '定投'} · ${plannedDate}（${srcLabel}）`,
    source: 'DCA',
    dcaPlanId: plan.id,
  }, {fundGrossAmount:asset.market==='CN_FUND'?amount:undefined});

  recordDcaWalletDebit(plan,plannedDate,asset,res,existing);
  const invested = res.amount;

  upsertExecution(plan.id, plannedDate, {
    price, amount, quantity, fee, transactionId: res.id, status: 'SUCCESS',
    message: usedApprox
      ? `按 ${srcLabel} 回补记账（该日无净值，已就近取价）`
      : `按 ${srcLabel} 记账`,
  });
  run('UPDATE dca_plans SET executed_count = executed_count + 1, updated_at = ? WHERE id = ?', nowIso(), plan.id);
  advancePlan(plan, plannedDate);

  return {
    ok: true,
    status: 'SUCCESS',
    message: fee > 0
      ? `买入 ${quantity} 份 @ ${price}（扣手续费 ${fee}，${srcLabel}）`
      : `买入 ${quantity} 份 @ ${price}（${srcLabel}）`,
    date: plannedDate,
    price,
    quantity,
    fee,
    invested,
    amount,
    net,
    priceSource: srcLabel,
    historic: usedApprox,
    approx: usedApprox,
    transactionId: res.id,
    settleDate: res.settleDate,
    isConfirmed: res.isConfirmed,
  };
}

// ------------------------------------------------------------
//  历史回补
//
//  这是「全站联动」的发动机：
//    用户新建一个起始日在过去的定投计划（比如「3 月起每月 1000」），
//    这里会把 3 月至今每一期都按「当日成交价」补成一笔真实流水。
//    流水一旦落库，持仓数量 / 成本均价 / 市值 / 今日收益 / 盈亏
//    全部会在下一次计算时自动重算 —— 不需要任何额外的同步逻辑。
// ------------------------------------------------------------

/**
 * 列出计划从起始日到 upTo（含）之间的到期日（最多保留最近 maxPeriods 期）。
 *
 * 为什么保留「最近」而不是「最早」：差额追平靠「排期全集 − 已终态集合」找漏期，
 * 如果从最早的期次开始截断，跑了两年半以上的 DAILY 计划（600 个交易日）
 * 最近的期次会被挤出去 —— 调度器从此算不出漏期，计划静默停摆，界面还一切正常。
 * 保留最近 N 期后，窗口永远覆盖「现在」；更早的期次早已落了终态，不参与差额。
 */
export function occurrencesUpTo(plan, upTo, maxPeriods = 600) {
  const out = [];
  if (!plan.start_date) return out;
  const limit = plan.end_date && cmpDate(plan.end_date, upTo) < 0 ? plan.end_date : upTo;
  let cursor = plan.start_date;
  for (let i = 0; i < 20000; i += 1) {
    if (cmpDate(cursor, limit) > 0) break;
    if (matchesDate(plan, cursor)) {
      out.push(cursor);
      if (out.length > maxPeriods) out.shift();
    }
    cursor = addDays(cursor, 1);
  }
  return out;
}

/**
 * 历史价表缓存。
 * 数据来源：本地 price_history 快照 + 基金官方历史净值（后者更权威，会覆盖前者）。
 * 调度器每 60 秒跑一次，而拉一次基金官方净值要走网络，
 * 所以按「市场:代码」缓存若干分钟 —— 当日净值通常晚上才公布，几分钟的延迟无妨。
 */
const priceMapCache = new Map();
const PRICE_MAP_TTL_MS = 5 * 60 * 1000;

export function clearPriceMapCache() {
  priceMapCache.clear();
}

async function loadPriceMap(asset) {
  const key = `${asset.market}:${asset.symbol}`;
  const cached = priceMapCache.get(key);
  if (cached && Date.now() - cached.at < PRICE_MAP_TTL_MS) return cached;

  const map = new Map();
  // is_estimate = 1 是「官方净值还没出、先用估值/估算顶着」的点，
  // 定投份额必须按官方净值算，这些点一律不认（否则就是用估算定份额的假账）。
  for (const r of all(
    'SELECT date, price FROM price_history WHERE market = ? AND symbol = ? AND IFNULL(is_estimate, 0) = 0 ORDER BY date',
    asset.market, asset.symbol,
  )) {
    if (num(r.price) > 0) map.set(r.date, { price: num(r.price), source: '本地快照' });
  }
  if (asset.market === 'CN_FUND') {
    try {
      // 全量净值一次拉回（最近 1200 个交易日 ≈ 5 年），够覆盖绝大多数定投起点
      for (const h of await fetchFundHistory(asset.symbol, 1200)) {
        if (num(h.price) > 0) map.set(h.date, { price: num(h.price), source: '官方净值' });
      }
    } catch { /* 拉不到就只靠本地快照 */ }
  }
  const entry = { at: Date.now(), map, dates: [...map.keys()].sort() };
  priceMapCache.set(key, entry);
  return entry;
}

/**
 * 构造「按日期取历史价」的解析器。
 * 返回的闭包上还挂了几个判断能力，因为「这天到底有没有自己的净值」
 * 是区分「待确认」和「可以记账」的关键 —— 不能只看有没有拿到数。
 *
 * @returns {Promise<Function & {dates:string[], has:(d:string)=>boolean,
 *   hasAround:(d:string)=>boolean, latest:string|null}>}
 */
async function createPriceResolver(asset) {
  const { map, dates } = await loadPriceMap(asset);

  const resolve = (date) => {
    for (let i = dates.length - 1; i >= 0; i -= 1) {
      if (dates[i] <= date) {
        const v = map.get(dates[i]);
        return { price: v.price, priceDate: dates[i], source: v.source, exact: dates[i] === date };
      }
    }
    return null;
  };
  resolve.dates = dates;
  resolve.has = (d) => map.has(d);
  // 前后都有净值、独独这天没有 → 这天不是交易日
  resolve.hasAround = (d) => {
    let before = false; let after = false;
    for (const x of dates) {
      if (x < d) before = true;
      else if (x > d) { after = true; if (before) return true; }
      if (before && after) return true;
    }
    return false;
  };
  resolve.latest = dates.length ? dates[dates.length - 1] : null;
  return resolve;
}

/**
 * 预览：这个计划从起始日到今天，应该补多少期、共多少钱。
 * 不动数据，用于创建前的确认。
 */
export function previewBackfill(planLike, opts = {}) {
  const { upTo = toBeijingDateStr(), includeToday = true } = opts;
  const plan = planLike.id ? planLike : { ...planLike };
  const ceiling = includeToday ? upTo : addDays(upTo, -1);
  const asset=plan.asset || get('SELECT market,symbol FROM assets WHERE id=?',plan.asset_id ?? plan.assetId ?? -1);
  const dates = occurrencesUpTo(plan, ceiling).filter(date => {
    const effective=effectiveTradeDate(plan,date);
    return effective<=ceiling&&!fundDcaSuspension(asset,effective);
  });
  const done = plan.id
    ? new Set(all(
      'SELECT planned_date FROM dca_executions WHERE plan_id = ? AND status IN (?,?)',
      plan.id, 'SUCCESS', 'SKIPPED',
    ).map((r) => r.planned_date))
    : new Set();
  const todo = dates.filter((d) => !done.has(d) && effectiveTradeDate(plan,d) <= ceiling);
  // 各期金额可能不同（定投期内改过金额），所以逐期累加，不能简单「期数 × 金额」
  const amountOf = (d) => amountForDate(plan, d);
  const totalAmount = round(todo.reduce((a, d) => a + amountOf(d), 0), 2);
  const distinct = [...new Set(todo.map(amountOf))];
  const firstDate = todo[0] ?? dates[dates.length - 1] ?? null;
  const per = firstDate ? amountOf(firstDate) : num(plan.amount);

  return {
    periods: dates.length,
    pending: todo.length,
    skipped: dates.length - todo.length,
    totalAmount,
    amountPerPeriod: per,
    amountVaries: distinct.length > 1,
    amountRange: distinct.length ? [Math.min(...distinct), Math.max(...distinct)] : [per, per],
    from: dates[0] ?? null,
    to: dates[dates.length - 1] ?? null,
    scheduleText: scheduleText(plan),
    dates: todo,
    items: todo.slice(0, 80).map((d) => ({ date: d, amount: amountOf(d) })),
  };
}

/**
 * 回补一个计划的所有到期期次。
 *
 * @param {number|string} planId
 * @param {{upTo?:string, includeToday?:boolean, dryRun?:boolean, maxPeriods?:number, allowApprox?:boolean}} opts
 * @returns {Promise<object>} 汇总：补了几期、总金额、用了几期历史价 / 几期就近价
 */
export async function backfillPlan(planId, opts = {}) {
  const {
    upTo = toBeijingDateStr(), includeToday = true, dryRun = false,
    maxPeriods = 600, allowApprox = true,
  } = opts;

  const raw = get('SELECT * FROM dca_plans WHERE id = ?', Number(planId));
  if (!raw) throw new Error('定投计划不存在');
  const asset = get('SELECT * FROM assets WHERE id = ?', raw.asset_id);
  if (!asset) throw new Error('关联标的不存在');

  const ceiling = includeToday ? upTo : addDays(upTo, -1);
  const preview = previewBackfill(raw, { upTo: ceiling, includeToday });
  const summary = {
    planId: raw.id,
    planName: raw.name,
    assetName: asset.name,
    currency: asset.currency,
    periods: preview.periods,
    pending: preview.pending,
    alreadyDone: preview.skipped,
    totalAmount: preview.totalAmount,
    from: preview.from,
    to: preview.to,
    exactPrice: 0,
    approxPrice: 0,
    failed: 0,
    awaiting: 0,
    awaitingAmount: 0,
    skippedByPrice: 0,
    booked: 0,
    investedAmount: 0,
    shares: 0,
    executed: [],
    dryRun,
  };

  if (dryRun || !preview.pending) return summary;

  const resolve = await createPriceResolver(asset);
  const quote = getQuote(asset.market, asset.symbol);
  // 场外基金的「盘中估值 / QDII 基准估算」不是官方净值，不能拿来定份额（会记出假账）。
  // 这里要和 executeOccurrence 的 quoteUsable 用同一把尺子。
  const quoteUsable = quote && num(quote.price) > 0
    && !(asset.market === 'CN_FUND' && quote.isEstimate);
  const fallback = quoteUsable
    ? {
      price: num(quote.price),
      priceDate: quoteBeijingDate(quote.quoteTime) || null,
      source: '最新价',
      exact: false,
    }
    : null;

  for (const date of preview.dates) {
    // 先问「这一天自己的净值」，没有再退到最近一天（仅回补场景允许）。
    // 周/月投落在非交易日的期次按顺延后的成交日取价 —— 顺延期次不允许就近，
    // executeOccurrence 里会把非成交日的价格忽略掉，宁可挂「待确认」。
    const eff = effectiveTradeDate(raw, date);
    let hit = resolve(eff);
    if (!hit && allowApprox && eff === date) hit = fallback;

    const r = executeOccurrence(raw, date, {
      manual: true,                     // 回补是用户明确要求补录，不再走「提醒确认」分支
      resolve,
      allowApprox,
      price: hit ? hit.price : null,
      priceDate: hit ? hit.priceDate : null,
      priceSource: hit ? hit.source : '',
      approx: hit ? !hit.exact : true,
    });

    if (r.status === 'SUCCESS') {
      if (r.approx) summary.approxPrice += 1; else summary.exactPrice += 1;
      summary.investedAmount = round(summary.investedAmount + num(r.invested), 2);
      summary.shares = round(summary.shares + num(r.quantity), 10);
      summary.executed.push({
        date, price: r.price, quantity: r.quantity, amount: r.invested, source: r.priceSource,
      });
    } else if (r.status === 'AWAITING_NAV') {
      summary.awaiting += 1;
      const ex = get('SELECT amount,fee FROM dca_executions WHERE plan_id=? AND planned_date=?', raw.id, date);
      const gross = ex ? num(ex.amount) : amountForDate(raw, date);
      const fee = ex?.fee != null ? num(ex.fee) : splitFee(gross, resolveFeeRate(raw)).fee;
      summary.awaitingAmount = round(summary.awaitingAmount + Math.max(0, gross - fee), 2);
    } else if (r.status === 'SKIPPED') {
      summary.skippedByPrice += 1;
    } else {
      summary.failed += 1;
    }
  }

  summary.investedAmount = round(summary.investedAmount, 2);
  summary.totalAmount = summary.investedAmount;
  summary.booked = summary.executed.length;

  // 回补结束后把「下一期」指针推到未来，避免调度器又把历史期次跑一遍
  const fresh = get('SELECT * FROM dca_plans WHERE id = ?', raw.id);
  if (fresh?.status === 'ACTIVE') {
    const nextRun = nextOccurrence(fresh, addDays(ceiling, 1));
    if (nextRun) {
      run('UPDATE dca_plans SET next_run_at = ?, updated_at = ? WHERE id = ?', nextRun, nowIso(), raw.id);
    } else {
      run("UPDATE dca_plans SET status = 'PAUSED', next_run_at = NULL, updated_at = ? WHERE id = ?", nowIso(), raw.id);
    }
  }

  return summary;
}

/** 立即执行一次（手动触发） */
export function runPlanNow(id) {
  const plan = get('SELECT * FROM dca_plans WHERE id = ?', Number(id));
  if (!plan) throw new Error('定投计划不存在');
  const today = exchangeDate(new Date(),planMarket(plan) || 'CN_FUND');
  return executeOccurrence(plan, today, { manual: true });
}

/** 确认一期待办（REMIND 模式） */
export function confirmPending(executionId) {
  return tx(() => confirmPendingAtomic(executionId));
}

function confirmPendingAtomic(executionId) {
  const ex = get('SELECT * FROM dca_executions WHERE id = ?', Number(executionId));
  if (!ex) throw new Error('执行记录不存在');
  if(ex.transaction_id)throw new Error('已有交易关联，不能重复确认记账，请核对原交易');
  if (ex.status !== 'PENDING') throw new Error('该记录不是待确认状态');
  const plan = get('SELECT * FROM dca_plans WHERE id = ?', ex.plan_id);
  if (!plan) throw new Error('定投计划不存在');
  const effective = effectiveTradeDate(plan, ex.planned_date);
  const issue = calendarIssue(plan,ex.planned_date);
  if (issue) throw new Error(issue);
  if (!planTradingDay(plan, effective) || effective > exchangeDate(new Date(),planMarket(plan) || 'CN_FUND')) throw new Error(`休市期间不能确认记账，请在 ${effective} 开市后重新处理`);
  const asset = get('SELECT * FROM assets WHERE id = ?', plan.asset_id);
  if((plan.status==='PAUSED'&&plan.paused_at&&effective>=plan.paused_at)||(plan.end_date&&effective>plan.end_date))throw new Error('本期实际执行前计划已暂停或结束，不能新记账');
  if(overlapOwner(plan,ex.planned_date,effective)!==ex.planned_date)return skipOverlap(plan,ex.planned_date,effective);
  const price = num(ex.price);
  const quantity = num(ex.quantity);
  if (!(price > 0) || !(quantity > 0)) throw new Error('缺少价格或数量，无法记账');
  // 手续费在「生成待办」那一步就算好了。老记录没有 fee 列时按当前费率补算一次。
  const fee = ex.fee != null
    ? num(ex.fee)
    : splitFee(amountForDate(plan, ex.planned_date), resolveFeeRate(plan)).fee;
  const res = addTransaction({
    assetId: asset.id,
    type: 'BUY',
    tradeDate: effective,
    quantity,
    price,
    fee,
    note: `${plan.name || '定投'} · ${ex.planned_date}（手动确认）`,
    source: 'DCA',
    dcaPlanId: plan.id,
  }, {fundGrossAmount:asset.market==='CN_FUND'?(num(ex.amount)||undefined):undefined});
  recordDcaWalletDebit(plan,ex.planned_date,asset,res,ex);
  run(
    `UPDATE dca_executions SET status='SUCCESS', transaction_id=?, executed_at=?, message='已手动确认记账'
      WHERE id = ?`,
    res.id, nowIso(), Number(executionId),
  );
  run('UPDATE dca_plans SET executed_count = executed_count + 1, updated_at = ? WHERE id = ?', nowIso(), plan.id);
  return { ok: true, transactionId: res.id };
}

/**
 * 某个计划「应投但还没有结论」的期次。
 *
 * 这是纠掉「漏期」的根本办法：不再依赖 next_run_at 这个单点指针，
 * 而是拿「排期算出来的全部期次」减去「已有终态（已记账 / 已跳过）」。
 * 导入、停机、当日取不到价 …… 不管什么原因漏了，下一轮都会自动补上。
 *
 * FAILED 的期次只在宽限期内（GRACE_DAYS 天）自动重试 —— 比如金额不足一手，
 * 计划没改就永远买不进，每分钟重试一次只会空转、把执行历史刷满重复记录。
 * 超过宽限期后调度器不再碰它，「补录缺期」仍会给机会（那边只认 SUCCESS/SKIPPED 为终态）。
 */
export function dueOccurrences(plan, upTo = toBeijingDateStr()) {
  const dates = occurrencesUpTo(plan, upTo);
  const done = new Set(all(
    `SELECT planned_date FROM dca_executions WHERE plan_id = ? AND status IN ${TERMINAL_STATUS}`,
    plan.id,
  ).map((r) => r.planned_date));
  const staleFailed = new Set(all(
    "SELECT planned_date FROM dca_executions WHERE plan_id = ? AND status = 'FAILED' AND planned_date <= ?",
    plan.id, addDays(upTo, -GRACE_DAYS),
  ).map((r) => r.planned_date));
  return dates.filter((d) => !done.has(d) && !staleFailed.has(d));
}

/**
 * 作废「非交易日」的遗留期次（v1.7.21）。
 *
 * 起因：旧版本没有法定休市日历，DAILY 计划在休市日也生成了期次（状态 AWAITING_NAV）。
 * 升级后 dueOccurrences 只返回 matchesDate 通过的日期，休市日不再是候选，
 * 于是那些期次**永远进不了处理队列** → 永久挂在「待确认」里，金额虚高且永不消失
 * （实测：中秋节 9/25 的两期让云端待确认凭空多出 ¥30，和支付宝对不上）。
 *
 * 只处理 DAILY：WEEKLY / MONTHLY 的期次允许落在非交易日（顺延到下一个交易日成交）。
 */
export function pruneNonTradingExecutions(today = toBeijingDateStr()) {
  let n = 0;
  // 只纠正无真实交易关联的提前待确认，不删除或改写任何已成交流水。
  const deferred = all("SELECT * FROM dca_executions WHERE status IN ('AWAITING_NAV','PENDING','FAILED') AND transaction_id IS NULL");
  for (const row of deferred) {
    const plan = get('SELECT * FROM dca_plans WHERE id = ?', row.plan_id);
    if (!plan || plan.frequency === 'DAILY' || calendarIssue(plan,row.planned_date)) continue;
    const effective = effectiveTradeDate(plan,row.planned_date);
    if (effective > today && effective !== row.planned_date) {
      upsertExecution(plan.id,row.planned_date,{status:'DEFERRED',message:`${row.planned_date} 休市，顺延至 ${effective} 执行，尚未记账或计入待确认`});
      n += 1;
    }
  }
  const rows = all(
    `SELECT e.id, e.planned_date
       FROM dca_executions e
       JOIN dca_plans p ON p.id = e.plan_id
      WHERE e.status IN ('AWAITING_NAV','PENDING','FAILED') AND e.transaction_id IS NULL AND p.frequency = 'DAILY'`,
  );
  for (const r of rows) {
    const plan = get('SELECT * FROM dca_plans WHERE id = (SELECT plan_id FROM dca_executions WHERE id = ?)', r.id);
    if (calendarIssue(plan,r.planned_date) || planTradingDay(plan,r.planned_date)) continue;
    run("UPDATE dca_executions SET status = 'SKIPPED', message = ? WHERE id = ?",
      `${r.planned_date} 是休市日，本期作废`, r.id);
    n += 1;
  }
  // Upgrade existing overlaps without deleting cash/fee audit fields or trades.
  const waiting=all("SELECT * FROM dca_executions WHERE status IN ('AWAITING_NAV','PENDING') AND transaction_id IS NULL ORDER BY planned_date,id");
  for(const row of waiting) {
    const plan=get('SELECT * FROM dca_plans WHERE id=?',row.plan_id);
    if(!plan||plan.frequency==='DAILY'||calendarIssue(plan,row.planned_date))continue;
    const effective=effectiveTradeDate(plan,row.planned_date);
    if(effective<=today&&overlapOwner(plan,row.planned_date,effective)!==row.planned_date){skipOverlap(plan,row.planned_date,effective);n++;}
  }
  return n;
}

/** 把 next_run_at 对齐到「今天之后的下一个期次」——它只用于展示与人工判断 */
function syncNextRun(plan, today) {
  const fresh = get('SELECT * FROM dca_plans WHERE id = ?', plan.id);
  if (!fresh || fresh.status !== 'ACTIVE') return;
  const next = nextOccurrence(fresh, addDays(today, 1));
  if (next) {
    if (next !== fresh.next_run_at) run('UPDATE dca_plans SET next_run_at = ?, updated_at = ? WHERE id = ?',
      next, nowIso(), fresh.id);
  } else {
    run("UPDATE dca_plans SET status = 'PAUSED', next_run_at = NULL, updated_at = ? WHERE id = ?",
      nowIso(), fresh.id);
  }
}

/**
 * 调度器：把所有计划「应投未入账」的期次补齐（自动追平漏期）。
 *
 * 覆盖两类计划：
 *   · 进行中 —— 补到昨天/今天为止，任何原因漏掉的期次都会补上；
 *   · 已暂停但有暂停生效日 —— 只补「暂停生效日之前」还缺的期次
 *     （比如计划 9/21 才停，9/18 那期该扣没扣，就要补）。
 *
 * 异步：需要拉基金官方历史净值才能确定「这一期当天的价格」。
 * 没有待办期次时不会发起任何网络请求。
 */
export async function runDuePlans(now = new Date()) {
  const today = toBeijingDateStr(now);
  // 先作废历史遗留的「非交易日」期次 —— 旧版本没有休市日历，休市日也生成了期次，
  // 升级后它们不再是候选日期，会永远挂着不消失（详见 pruneNonTradingExecutions）
  pruneNonTradingExecutions(today);
  const plans = all(
    `SELECT * FROM dca_plans
      WHERE status = 'ACTIVE' OR (status = 'PAUSED' AND paused_at IS NOT NULL)
         OR EXISTS (SELECT 1 FROM dca_executions e WHERE e.plan_id=dca_plans.id AND e.status='AWAITING_NAV' AND e.transaction_id IS NULL)
      ORDER BY id ASC`,
  );
  const results = [];
  // 「待确认」期次拿到净值落账（AWAITING_NAV → SUCCESS）的事件，通知中心用
  const settleEvents = [];

  for (const plan of plans) {
    let paused = plan.status === 'PAUSED';
    const marketToday = exchangeDate(now,planMarket(plan) || 'CN_FUND');

    if (!paused && plan.end_date && cmpDate(marketToday, plan.end_date) > 0) {
      const stopped=addDays(plan.end_date,1);
      run("UPDATE dca_plans SET status='PAUSED', paused_at=?, next_run_at=NULL, updated_at=? WHERE id=?",
        stopped, nowIso(), plan.id);
      results.push({ planId: plan.id, planName: plan.name, ok: true, status: 'ENDED', message: '已到结束日期，自动暂停' });
      paused=true;plan.status='PAUSED';plan.paused_at=stopped;
    }

    // 暂停的只补到暂停生效日的前一天
    const ceiling = paused && plan.paused_at ? addDays(plan.paused_at, -1) : marketToday;
    const paidWaiting=all("SELECT planned_date FROM dca_executions WHERE plan_id=? AND status='AWAITING_NAV' AND transaction_id IS NULL",plan.id).map(row=>row.planned_date);
    const todo = [...new Set([...(paused&&!plan.paused_at?[]:dueOccurrences(plan, ceiling)),...paidWaiting])].sort();
    if (!todo.length) { if (!paused) syncNextRun(plan, marketToday); continue; }

    const asset = get('SELECT * FROM assets WHERE id = ?', plan.asset_id);
    let resolve = null;
    if (asset) {
      if (todo.some(date => !calendarIssue(plan,date) && effectiveTradeDate(plan,date) <= marketToday)) {
        try { resolve = await createPriceResolver(asset); } catch { resolve = null; }
      }
    }

    for (const date of todo) {
      if (plan.end_date && cmpDate(date, plan.end_date) > 0 && !paidWaiting.includes(date))continue;
      try {
        const before = get('SELECT status FROM dca_executions WHERE plan_id = ? AND planned_date = ?', plan.id, date);
        // allowApprox = false：漏掉的历史期次宁可挂「待确定」，
        // 也不能拿邻近某天的净值顶账 —— 那正是假账的来源
        const r = executeOccurrence(plan, date, { resolve, allowApprox: false, now });
        results.push({ planId: plan.id, planName: plan.name, date, ...r });
        if (r.status === 'SUCCESS' && before && before.status === 'AWAITING_NAV') {
          settleEvents.push({ planName: plan.name, date, transactionId:r.transactionId, settleDate:r.settleDate });
        }
      } catch (e) {
        const awaiting = get("SELECT id FROM dca_executions WHERE plan_id=? AND planned_date=? AND status='AWAITING_NAV'",plan.id,date);
        if (awaiting && investmentMovement('investment_dca',awaiting.id)) run('UPDATE dca_executions SET message=? WHERE id=?',e.message,awaiting.id);
        else upsertExecution(plan.id, date, { status: 'FAILED', message: e.message });
        results.push({ planId: plan.id, planName: plan.name, date, ok: false, status: 'FAILED', message: e.message });
      }
    }
    if (!paused) syncNextRun(plan, marketToday);
  }

  // 通知中心：一轮跑完有事情发生才推送（未启用 / 未配置渠道时内部直接跳过）
  try { await notifyDcaRun(results, settleEvents); } catch { /* 通知失败不影响记账 */ }
  return results;
}

/** 待确认期次：钱已扣、当日净值还没出，等净值公布后自动补份额 */
export function awaitingNavPeriods({withoutWalletDebit=false}={}) {
  const base = getSettings().base_currency || 'CNY';
  const fx = getFxTable();
  return all(
    `SELECT e.id, e.plan_id, e.planned_date, e.amount, e.fee, e.message,
            p.name AS plan_name, p.asset_id, p.fee_rate, p.frequency, a.symbol, a.name AS asset_name, a.currency, a.market,a.settle_days,a.price_mode
       FROM dca_executions e
       JOIN dca_plans p ON p.id = e.plan_id
       LEFT JOIN assets a ON a.id = p.asset_id
      WHERE e.status = 'AWAITING_NAV' AND e.transaction_id IS NULL
      ${withoutWalletDebit?"AND NOT EXISTS (SELECT 1 FROM wallet_movements m WHERE m.reference_type='investment_dca' AND m.reference_id=CAST(e.id AS TEXT))":''}
      ORDER BY e.planned_date ASC, e.id ASC`,
  ).map((r) => {
    const plan={asset_id:r.asset_id,frequency:r.frequency,market:r.market};
    const timing=waitingTiming(plan,{...r,name:r.asset_name},r.planned_date,exchangeDate(new Date(),r.market));
    const currency = r.currency || 'CNY';
    const grossAmount = num(r.amount);
    const fee = r.fee == null ? splitFee(grossAmount, resolveFeeRate(r)).fee : num(r.fee);
    const amount = round(Math.max(0, grossAmount - fee), 6);
    return {
      id: r.id,
      planId: r.plan_id,
      planName: r.plan_name,
      assetId: r.asset_id,
      symbol: r.symbol,
      assetName: r.asset_name,
      currency,
      market: r.market,
      date: timing.effectiveDate,
      plannedDate:r.planned_date,
      ...timing,
      amount,
      amountBase: round(convert(amount, currency, base, fx), 2),
      grossAmount,
      grossAmountBase: round(convert(grossAmount, currency, base, fx), 2),
      fee,
      feeBase: round(convert(fee, currency, base, fx), 2),
      feeEstimated: r.fee == null,
      message:`计划 ${r.planned_date}${timing.effectiveDate!==r.planned_date?` 顺延至申购日 ${timing.effectiveDate}`:''}，等该期正式净值${timing.expectedSettleDate?`；预计确认 ${timing.expectedSettleDate}`:''}${timing.overdueDays>0?`，超过预计确认 ${timing.overdueDays} 个交易日`:''}${timing.calendarWarning?`；${timing.calendarWarning}`:''}`,
    };
  });
}

// ------------------------------------------------------------
//  统计与历史
// ------------------------------------------------------------
export function dcaExecutions(planId, limit = 60) {
  return all(
    `SELECT e.*,t.amount AS actual_debit FROM dca_executions e
     LEFT JOIN transactions t ON t.id=e.transaction_id AND t.type='BUY'
     WHERE e.plan_id = ? ORDER BY e.planned_date DESC LIMIT ?`,
    Number(planId), limit,
  ).map((r) => ({
    ...r,
    amount: num(r.amount),
    actualDebit:r.status==='SUCCESS' && r.actual_debit!=null ? num(r.actual_debit) : r.status==='AWAITING_NAV' ? num(r.amount) : null,
    price: num(r.price),
    quantity: num(r.quantity),
    statusText: EXEC_STATUS[r.status] ?? r.status,
  }));
}

/** 某计划的定投战绩（仅统计由该计划产生的流水），金额折算为人民币 */
export function dcaStats(planId) {
  const rows = all(
    `SELECT quantity, price, amount, fee, trade_date FROM transactions
      WHERE dca_plan_id = ? AND type = 'BUY'`,
    Number(planId),
  );
  const invested = rows.reduce((a, r) => a + buyCashAmount(r), 0);
  const shares = rows.reduce((a, r) => a + num(r.quantity), 0);
  const avgPrice = shares > 0 ? invested / shares : 0;
  // 这个计划一路交了多少手续费（申购费外扣，每期都扣一点，攒起来不是小数）
  const fees = rows.reduce((a, r) => a + num(r.fee), 0);

  const plan = get('SELECT * FROM dca_plans WHERE id = ?', Number(planId));
  const asset = plan ? get('SELECT * FROM assets WHERE id = ?', plan.asset_id) : null;
  const quote = asset ? getQuote(asset.market, asset.symbol) : null;
  const price = quote?.price ?? null;
  const marketValue = price != null ? shares * price : null;
  const profit = marketValue != null ? marketValue - invested : null;

  const cur = asset?.currency || currencyFor(asset?.market || 'CN_STOCK');
  const base = getSettings().base_currency || 'CNY';
  const fx = getFxTable();
  const toBase = (v) => round(convert(v, cur, base, fx), 4);
  const rules = asset ? assetRules(asset) : null;

  const ex = all('SELECT status, COUNT(*) AS n FROM dca_executions WHERE plan_id = ? GROUP BY status', Number(planId));
  const counts = { SUCCESS: 0, AWAITING_NAV: 0, PENDING: 0, DEFERRED: 0, SKIPPED: 0, FAILED: 0 };
  for (const r of ex) counts[r.status] = Number(r.n);

  const lastDate = rows.reduce((a, r) => (r.trade_date > a ? r.trade_date : a), '');

  return {
    periods: rows.length,
    invested: round(invested, 4),
    investedBase: toBase(invested),
    fees: round(fees, 4),
    feesBase: toBase(fees),
    shares: round(shares, 8),
    avgPrice: round(avgPrice, 8),
    price: price != null ? round(price, 8) : null,
    marketValue: marketValue != null ? round(marketValue, 4) : null,
    marketValueBase: marketValue != null ? toBase(marketValue) : null,
    profit: profit != null ? round(profit, 4) : null,
    profitBase: profit != null ? toBase(profit) : null,
    profitPct: invested > 0 && profit != null ? round((profit / invested) * 100, 2) : 0,
    counts,
    currency: cur,
    base,
    lastTradeDate: lastDate || null,
    priceMode: rules?.priceMode ?? 'INTRADAY',
    priceModeText: rules?.priceModeText ?? '盘中穿透',
    settleText: rules?.settleText ?? 'T+1 确认',
    // 今天这一期该投多少（可能已被金额变更记录覆盖）
    currentAmount: plan ? currentAmount(plan) : 0,
    baseAmount: plan ? num(plan.amount) : 0,
    amountChanges: plan ? listAmountChanges(plan.id) : [],
  };
}

/**
 * 定投专区汇总：整个定投板块的投入、市值、盈亏，
 * 以及「定投仓位占全组合的比重」——用来判断定投是不是已经变成主力。
 */
export function dcaSummary(plansInput = null, awaitingInput = null, overviewInput = null) {
  const plans = plansInput || listPlans();
  const base = getSettings().base_currency || 'CNY';
  const active = plans.filter((p) => p.status === 'ACTIVE');

  // ---- 投额统计：今日 / 本月 / 本自然年 ----
  // 口径：Amount = 按计划「应投」，逐期按生效金额累加（期内改过金额也能算对）；
  //       Executed = 该窗口内已成功记账的期数与金额。
  // 只统计「进行中」的计划 —— 暂停的计划不会扣款，算进「应投」会让数字虚高；
  // 暂停期间本来就跳过的期次，也不该出现在「要投多少」里。
  const today = toBeijingDateStr();
  const ym = today.slice(0, 7);
  const yearStart=today.slice(0,4)+'-01-01',yearEnd=today.slice(0,4)+'-12-31';
  const executions=all(
    "SELECT plan_id,planned_date,status,amount,fee FROM dca_executions WHERE planned_date BETWEEN ? AND ? AND status IN ('SUCCESS','AWAITING_NAV')",
    addDays(yearStart,-31),yearEnd,
  );
  const executionPlans=new Map(plans.map(plan=>[plan.id,plan]));
  const amtCache = new Map();
  const amountOf = (plan, date) => {
    let list = amtCache.get(plan.id);
    if (!list) { list = listAmountChanges(plan.id); amtCache.set(plan.id, list); }
    let found = null;
    for (const c of list) { if (c.effective_from <= date) found = c; else break; }
    return found ? num(found.amount) : num(plan.baseAmount !== undefined ? plan.baseAmount : plan.amount);
  };
  const windowStat = (from, to) => {
    let amount = 0;
    let count = 0;
    const planIds = new Set();
    for (const p of active) {
      const dates = occurrencesBetween(p, addDays(from,-31), to)
        .filter(date => { const effective = effectiveTradeDate(p,date); return !calendarIssue(p,date) && effective >= from && effective <= to; });
      if (!dates.length) continue;
      planIds.add(p.id);
      const counted = new Set();
      for (const d of dates) {
        const effective = effectiveTradeDate(p,d);
        if (counted.has(effective)) continue;
        counted.add(effective); count += 1; amount += amountOf(p,d);
      }
    }
    let executed = 0;
    let executedAmount = 0;
    let awaiting = 0;
    let awaitingAmount = 0;
    const earliest=addDays(from,-31);
    for (const r of executions) {
      if(r.planned_date<earliest||r.planned_date>to)continue;
      if(!executionPlans.has(r.plan_id))executionPlans.set(r.plan_id,get('SELECT * FROM dca_plans WHERE id = ?',r.plan_id));
      const plan=executionPlans.get(r.plan_id);
      if (!plan) continue;
      const effective = effectiveTradeDate(plan,r.planned_date);
      if (effective < from || effective > to) continue;
      if (r.status === 'SUCCESS') { executed += 1; executedAmount += num(r.amount); }
      else if (r.status === 'AWAITING_NAV') {
        awaiting += 1;
        const fee = r.fee == null ? splitFee(num(r.amount), resolveFeeRate(plan)).fee : num(r.fee);
        awaitingAmount += Math.max(0, num(r.amount) - fee);
      }
    }
    return {
      from, to,
      amount: round(amount, 2),
      count,
      executed,
      executedAmount: round(executedAmount, 2),
      awaiting,
      awaitingAmount: round(awaitingAmount, 2),
      plans: planIds.size,
    };
  };
  const todayStat = windowStat(today, today);
  const monthStat = windowStat(`${ym}-01`, monthEnd(ym));
  const yearStat = windowStat(yearStart,yearEnd);

  let investedBase = 0;
  let valueBase = 0;
  let profitBase = 0;
  let periods = 0;
  let pendingCount = 0;
  let awaitingCount = 0;
  let awaitingAmount = 0;
  let failedCount = 0;

  for (const p of plans) {
    const st = p.stats || {};
    investedBase += num(st.investedBase);
    valueBase += num(st.marketValueBase);
    profitBase += num(st.profitBase);
    periods += num(st.periods);
    pendingCount += num(st.counts?.PENDING) + num(st.counts?.AWAITING_NAV);
    awaitingCount += num(st.counts?.AWAITING_NAV);
    failedCount += num(st.counts?.FAILED);
  }
  const awaiting = awaitingInput || awaitingNavPeriods();
  awaitingAmount = round(awaiting.reduce((a, r) => a + num(r.amountBase), 0), 2);

  const ov = overviewInput || computeOverview();
  const portfolioValue = num(ov.totalValue);

  return {
    base,
    total: plans.length,
    active: active.length,
    paused: plans.length - active.length,
    periods,
    investedBase: round(investedBase, 2),
    valueBase: round(valueBase, 2),
    profitBase: round(profitBase, 2),
    profitPct: investedBase > 0 ? round((profitBase / investedBase) * 100, 2) : 0,
    portfolioValue,
    portfolioPct: portfolioValue > 0 ? round((valueBase / portfolioValue) * 100, 2) : 0,
    pendingCount,
    awaitingCount,
    awaitingAmount,
    failedCount,
    // 待确定期次明细：钱已扣、当日净值还没出的那几笔
    awaiting,
    // 投额口径（应投）—— 只含进行中的计划
    amountScope: 'ACTIVE',
    amountScopePlans: active.length,
    todayAmount: todayStat.amount,
    todayCount: todayStat.count,
    todayExecuted: todayStat.executed,
    todayAwaiting: todayStat.awaiting,
    todayAwaitingAmount: todayStat.awaitingAmount,
    todayPlans: todayStat.plans,
    monthAmount: monthStat.amount,
    monthCount: monthStat.count,
    monthExecuted: monthStat.executed,
    monthAwaiting: monthStat.awaiting,
    monthAwaitingAmount: monthStat.awaitingAmount,
    monthLabel: ym,
    yearAmount: yearStat.amount,
    yearCount: yearStat.count,
    yearExecuted: yearStat.executed,
    yearAwaiting: yearStat.awaiting,
    yearAwaitingAmount: yearStat.awaitingAmount,
    yearLabel: today.slice(0, 4),
    plans: plans.map((p) => ({
      id: p.id,
      name: p.name,
      status: p.status,
      statusText: p.statusText,
      scheduleText: p.scheduleText,
      modeText: p.modeText,
      amount: p.amount,
      baseAmount: p.baseAmount,
      amountChanges: p.amountChanges,
      nextRunAt: p.next_run_at,
      lastRunAt: p.last_run_at,
      priceMode: p.priceMode,
      priceModeText: p.priceModeText,
      settleText: p.settleText,
      asset: p.asset,
      stats: p.stats,
    })),
    updatedAt: nowIso(),
  };
}
