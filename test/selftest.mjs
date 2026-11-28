// ============================================================
//  核算内核 & 定投引擎 自测
//  用法： node --experimental-sqlite --no-warnings test/selftest.mjs
// ============================================================

import { rmSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TMP_DB = join(tmpdir(), `tracker-selftest-${Date.now()}.db`);
process.env.TRACKER_DB = TMP_DB;
// 固定工作日；休市场景由独立 holiday-dca 测试显式推进时钟。
const NativeDate = Date;
globalThis.Date = class extends NativeDate {
  constructor(...args) { super(...(args.length ? args : ['2026-09-29T06:00:00Z'])); }
  static now() { return new NativeDate('2026-09-29T06:00:00Z').getTime(); }
};

const { run, all, get, tx, setSetting, getSettings } = await import('../src/db.js');
const { replayTransactions, addTransaction, currentQuantity, computePositions, computeOverview, computeToday, portfolioCurve } = await import('../src/accounting.js');
const { nextOccurrence, createPlan, pausePlan, resumePlan, executeOccurrence, runDuePlans, dcaStats, amountForDate, currentAmount, addAmountChange, listAmountChanges, deleteAmountChange, occurrencesBetween, occurrencesUpTo, dcaSummary, previewBackfill, awaitingNavPeriods, dueOccurrences, splitFee, resolveFeeRate } = await import('../src/dca.js');
const { importPositions, importDca, parseCsv, exportBackup, restoreBackup, positionTemplate, positionsCsv } = await import('../src/transfer.js');
const { CATEGORIES, categoryMeta, inferCategory, resolveCategory, isCategoryKey } = await import('../src/categories.js');
const { priceStateOf, PRICE_STATES, cnExchange } = await import('../src/markets.js');
const { rateOf } = await import('../src/quotes.js');
const { toDateStr, round, toBeijingDateStr, addBusinessDays, isTradingDay, quoteBeijingDate, normalizeTencentTime } = await import('../src/util.js');
const { planSettleDateFix } = await import('../src/settle-fix.js');

/** 断言布尔条件（eq 只能比相等） */
function truthy(name, cond, detail = '') {
  if (cond) ok(name); else bad(name, detail || '条件为假');
}

let pass = 0;
let fail = 0;
const failures = [];

function ok(name) { pass += 1; console.log(`  \u2713 ${name}`); }
function bad(name, detail) { fail += 1; failures.push(`${name} — ${detail}`); console.log(`  \u2717 ${name}  ${detail}`); }

function eq(name, actual, expected, tol = 1e-6) {
  if (typeof expected === 'number' && typeof actual === 'number') {
    if (Math.abs(actual - expected) <= tol) ok(name);
    else bad(name, `期望 ${expected}，实际 ${actual}`);
  } else if (actual === expected) ok(name);
  else bad(name, `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
}

function throws(name, fn, match) {
  try { fn(); bad(name, '预期抛错但没有'); }
  catch (e) {
    if (!match || e.message.includes(match)) ok(name);
    else bad(name, `错误信息不含 "${match}"：${e.message}`);
  }
}

function section(t) { console.log(`\n${t}`); }

function reset() {
  tx(() => {
    for (const t of ['dca_amount_changes', 'dca_executions', 'dca_plans', 'transactions', 'assets', 'quotes_cache', 'price_history']) {
      run(`DELETE FROM ${t}`);
    }
  });
}

function newAsset(market, symbol, name = 'T') {
  const info = run(
    'INSERT INTO assets (market, symbol, name, currency, created_at) VALUES (?,?,?,?,?)',
    market, symbol, name, market === 'US_STOCK' || market === 'CRYPTO' ? 'USD' : 'CNY', new Date().toISOString(),
  );
  return Number(info.lastInsertRowid);
}

// ============================================================
section('1 · 加权平均成本法（对拍 PLAN.md 手算表）');
{
  reset();
  const id = newAsset('CN_STOCK', '600519', '贵州茅台');

  addTransaction({ assetId: id, type: 'BUY', tradeDate: '2026-01-01', quantity: 100, price: 10, fee: 0 });
  let s = replayTransactions(all('SELECT * FROM transactions WHERE asset_id = ? ORDER BY trade_date, id', id));
  eq('第 1 笔买入：持仓数量', s.quantity, 100);
  eq('第 1 笔买入：总成本', s.cost, 1000);
  eq('第 1 笔买入：均价', s.avgCost, 10);
  eq('第 1 笔买入：已实现盈亏', s.realized, 0);

  addTransaction({ assetId: id, type: 'BUY', tradeDate: '2026-01-02', quantity: 100, price: 12, fee: 0 });
  s = replayTransactions(all('SELECT * FROM transactions WHERE asset_id = ? ORDER BY trade_date, id', id));
  eq('第 2 笔加仓：持仓数量', s.quantity, 200);
  eq('第 2 笔加仓：总成本', s.cost, 2200);
  eq('第 2 笔加仓：均价', s.avgCost, 11);

  addTransaction({ assetId: id, type: 'SELL', tradeDate: '2026-01-03', quantity: 100, price: 15, fee: 0 });
  s = replayTransactions(all('SELECT * FROM transactions WHERE asset_id = ? ORDER BY trade_date, id', id));
  eq('第 3 笔减仓：持仓数量', s.quantity, 100);
  eq('第 3 笔减仓：总成本', s.cost, 1100);
  eq('第 3 笔减仓：均价保持不变', s.avgCost, 11);
  eq('第 3 笔减仓：已实现盈亏', s.realized, 400);
  eq('第 3 笔减仓：累计净投入 = 2200 - 1500', s.netInvested, 700);
}

// ============================================================
section('2 · 手续费计入成本与已实现盈亏');
{
  reset();
  const id = newAsset('CN_STOCK', '000001', '平安银行');
  addTransaction({ assetId: id, type: 'BUY', tradeDate: '2026-01-01', quantity: 100, price: 10, fee: 5 });
  let s = replayTransactions(all('SELECT * FROM transactions WHERE asset_id = ?', id));
  eq('买入含手续费：总成本 1000 + 5', s.cost, 1005);
  eq('买入含手续费：均价 10.05', s.avgCost, 10.05);

  addTransaction({ assetId: id, type: 'SELL', tradeDate: '2026-01-05', quantity: 50, price: 12, fee: 3 });
  s = replayTransactions(all('SELECT * FROM transactions WHERE asset_id = ? ORDER BY trade_date, id', id));
  eq('卖出含手续费：数量', s.quantity, 50);
  eq('卖出含手续费：成本 1005 - 502.5', s.cost, 502.5);
  eq('卖出含手续费：均价不变', s.avgCost, 10.05);
  eq('卖出含手续费：已实现 50×(12-10.05)-3', s.realized, 94.5);
}

// ============================================================
section('3 · 清仓后持仓归零、已实现盈亏锁定');
{
  reset();
  const id = newAsset('US_STOCK', 'AAPL', '苹果');
  addTransaction({ assetId: id, type: 'BUY', tradeDate: '2026-01-01', quantity: 100, price: 10, fee: 0 });
  addTransaction({ assetId: id, type: 'SELL', tradeDate: '2026-02-01', quantity: 100, price: 11, fee: 0 });
  const s = replayTransactions(all('SELECT * FROM transactions WHERE asset_id = ? ORDER BY trade_date, id', id));
  eq('清仓：数量归零', s.quantity, 0);
  eq('清仓：成本归零', s.cost, 0);
  eq('清仓：均价归零', s.avgCost, 0);
  eq('清仓：已实现盈亏 100', s.realized, 100);
  eq('清仓：累计净投入 1000 - 1100 = -100', s.netInvested, -100);
}

// ============================================================
section('4 · 分红计入已实现盈亏且不改变持仓');
{
  reset();
  const id = newAsset('CN_FUND', '161725', '白酒指数');
  addTransaction({ assetId: id, type: 'BUY', tradeDate: '2026-01-01', quantity: 1000, price: 1, fee: 0 });
  addTransaction({ assetId: id, type: 'DIVIDEND', tradeDate: '2026-03-01', amount: 88, note: '现金分红' });
  const s = replayTransactions(all('SELECT * FROM transactions WHERE asset_id = ? ORDER BY trade_date, id', id));
  eq('分红：数量不变', s.quantity, 1000);
  eq('分红：成本不变', s.cost, 1000);
  eq('分红：已实现盈亏 88', s.realized, 88);
  eq('分红：累计净投入 1000 - 88', s.netInvested, 912);
}

// ============================================================
section('5 · 边界与校验');
{
  reset();
  const id = newAsset('CN_STOCK', '600000', '浦发银行');
  addTransaction({ assetId: id, type: 'BUY', tradeDate: '2026-01-01', quantity: 100, price: 10, fee: 0 });
  throws('卖出超过持仓应报错', () => {
    addTransaction({ assetId: id, type: 'SELL', tradeDate: '2026-01-02', quantity: 200, price: 10 });
  }, '超过当前持仓');
  throws('数量为 0 应报错', () => {
    addTransaction({ assetId: id, type: 'BUY', tradeDate: '2026-01-02', quantity: 0, price: 10 });
  }, '必须大于 0');
  throws('非法日期应报错', () => {
    addTransaction({ assetId: id, type: 'BUY', tradeDate: '2026/01/02', quantity: 1, price: 10 });
  }, 'YYYY-MM-DD');
}

// ============================================================
section('6 · 多币种折算与组合总览');
{
  reset();
  run('DELETE FROM fx_rates');
  run("INSERT INTO fx_rates (base, quote, rate, updated_at) VALUES ('USD','CNY',7,?)", new Date().toISOString());
  run("INSERT INTO fx_rates (base, quote, rate, updated_at) VALUES ('USD','HKD',7.8,?)", new Date().toISOString());

  const cnyId = newAsset('CN_STOCK', '600519', '茅台');
  addTransaction({ assetId: cnyId, type: 'BUY', tradeDate: '2026-01-01', quantity: 100, price: 10, fee: 0 });
  const usdId = newAsset('US_STOCK', 'AAPL', '苹果');
  addTransaction({ assetId: usdId, type: 'BUY', tradeDate: '2026-01-01', quantity: 10, price: 100, fee: 0 });

  run(`INSERT INTO quotes_cache (market,symbol,name,price,prev_close,change_amt,change_pct,currency,updated_at,is_stale,is_estimate)
       VALUES ('CN_STOCK','600519','茅台',12,10,2,20,'CNY',?,0,0)`, new Date().toISOString());
  run(`INSERT INTO quotes_cache (market,symbol,name,price,prev_close,change_amt,change_pct,currency,updated_at,is_stale,is_estimate)
       VALUES ('US_STOCK','AAPL','苹果',110,100,10,10,'USD',?,0,0)`, new Date().toISOString());

  const ov = computeOverview();
  eq('总市值 = 100×12 + 10×110×7 = 1200 + 7700', ov.totalValue, 8900, 0.01);
  eq('总成本 = 1000 + 1000×7 = 8000', ov.totalCost, 8000, 0.01);
  eq('未实现盈亏 = 200 + 700', ov.totalUnrealized, 900, 0.01);
  eq('今日盈亏 = 100×2 + 10×10×7 = 200 + 700', ov.todayPnl, 900, 0.01);
  eq('基准货币', ov.base, 'CNY');
}

// ============================================================
section('6b · 假期口径：报价停在往日的，不计入「今日」');
{
  reset();
  const fundId = newAsset('CN_FUND', '008749', '某只场外基金');
  addTransaction({ assetId: fundId, type: 'BUY', tradeDate: '2026-01-01', quantity: 100, price: 1, fee: 0 });
  // 最新净值停在上一交易日：那条涨跌属于那一天，不是今天
  run(`INSERT INTO quotes_cache (market,symbol,name,price,prev_close,change_amt,change_pct,currency,quote_time,updated_at,is_stale,is_estimate)
       VALUES ('CN_FUND','008749','某只场外基金',1.1,1.0,0.1,10,'CNY','2026-01-05',?,0,0)`, new Date().toISOString());

  const ov1 = computeOverview();
  eq('报价停在往日 —— 市值照算', ov1.totalValue, 110, 0.01);
  eq('报价停在往日 —— 不计入今日盈亏', ov1.todayPnl, 0, 0.01);
  eq('未计入的部分单独给出', ov1.stalePnl, 10, 0.01);
  eq('并说明有几个标的未更新', ov1.staleCount, 1);
  eq('以及它们停在哪天', ov1.staleAsOf, '2026-01-05');
  eq('口径标记为 partial', ov1.todayScope, 'partial');

  // 净值日期就是今天 → 正常计入今日
  run("UPDATE quotes_cache SET quote_time = ? WHERE symbol = '008749'", toBeijingDateStr());
  const ov2 = computeOverview();
  eq('净值日期是今天则正常计入', ov2.todayPnl, 10, 0.01);
  eq('并且不再标未更新', ov2.staleCount, 0);
}

// ============================================================
section('6c · 确认日必须跳过法定休市日');
{
  // 中秋 9/25–9/27 休市，9/28（周一）才开市
  eq('周四申购 T+1 → 跳过中秋顺延到周一', addBusinessDays('2026-09-24', 1), '2026-09-28');
  eq('周三申购 T+2 → 也落到周一', addBusinessDays('2026-09-23', 2), '2026-09-28');
  eq('国庆前申购 T+1 → 跳过整段假期', addBusinessDays('2026-09-30', 1), '2026-10-08');
  eq('劳动节前申购 T+1 → 顺延到节后', addBusinessDays('2026-04-30', 1), '2026-05-06');
  eq('春节前申购 T+1 → 顺延到节后', addBusinessDays('2026-02-13', 1), '2026-02-24');
  eq('普通交易日照旧', addBusinessDays('2026-09-22', 2), '2026-09-24');
  eq('9月25日 不是交易日', isTradingDay('2026-09-25'), false);
  eq('9月28日 是交易日', isTradingDay('2026-09-28'), true);

  // 修正历史数据：只改「系统自动算的」（＝旧口径的结果），已正确 / 手填的都不碰
  const fixRows = [
    { id: 1, trade_date: '2026-09-24', settle_date: '2026-09-25', source: 'DCA', market: 'CN_FUND', name: '某只场外基金', settle_days: null, price_mode: null },
    { id: 2, trade_date: '2026-09-24', settle_date: '2026-09-28', source: 'DCA', market: 'CN_FUND', name: '某只场外基金', settle_days: null, price_mode: null },
    { id: 3, trade_date: '2026-09-24', settle_date: '2026-09-30', source: 'DCA', market: 'CN_FUND', name: '某只场外基金', settle_days: null, price_mode: null },
  ];
  const fixes = planSettleDateFix(fixRows);
  eq('只挑出「旧算法写下的」那一条', fixes.length, 1);
  eq('修正对象是它', fixes[0].id, 1);
  eq('修正后的确认日', fixes[0].to, '2026-09-28');
  eq('本来就正确的行不动', fixes.some((f) => f.id === 2), false);
  eq('手填的确认日不动', fixes.some((f) => f.id === 3), false);
}



// ============================================================
section('7 · 定投周期计算');
{
  const monthly = { frequency: 'MONTHLY', day_of_month: 31, weekday: null, start_date: '2026-01-01', end_date: null };
  eq('每月31日 → 1月31日', nextOccurrence(monthly, '2026-01-01'), '2026-01-31');
  eq('每月31日 → 2月自动取28日', nextOccurrence(monthly, '2026-02-01'), '2026-02-28');
  eq('每月31日 → 3月31日', nextOccurrence(monthly, '2026-03-01'), '2026-03-31');

  const weekly = { frequency: 'WEEKLY', weekday: 1, day_of_month: null, start_date: '2026-01-01', end_date: null };
  eq('每周一（当天就是周一）', nextOccurrence(weekly, '2026-09-21'), '2026-09-21');
  eq('每周一（周二起算 → 下周一）', nextOccurrence(weekly, '2026-09-22'), '2026-09-28');

  const daily = { frequency: 'DAILY', weekday: null, day_of_month: null, start_date: '2026-01-01', end_date: null };
  eq('每日 → 当天', nextOccurrence(daily, '2026-09-21'), '2026-09-21');

  const bounded = { frequency: 'DAILY', weekday: null, day_of_month: null, start_date: '2026-01-01', end_date: '2026-01-05' };
  eq('超出结束日期返回 null', nextOccurrence(bounded, '2026-02-01'), null);
}

// ============================================================
section('8 · 定投自动记账 / 当日净值 / 暂停恢复');
{
  reset();
  const id = newAsset('CN_FUND', '161725', '白酒指数');
  // 行情带净值日期：最新已公布净值是 2026-09-18，今天的还没出
  run(`INSERT INTO quotes_cache (market,symbol,name,price,prev_close,change_amt,change_pct,currency,quote_time,updated_at,is_stale,is_estimate)
       VALUES ('CN_FUND','161725','白酒指数',0.5,0.49,0.01,2.04,'CNY','2026-09-18',?,0,0)`, new Date().toISOString());

  const TODAY = toDateStr();
  const plan = createPlan({ assetId: id, amount: 1000, frequency: 'DAILY', startDate: TODAY, mode: 'AUTO_RECORD' });
  eq('计划下次执行时间不早于今天', plan.next_run_at >= TODAY, true);

  const p = get('SELECT * FROM dca_plans WHERE id = ?', plan.id);
  // 历史期次按「当日净值」记账 —— 回补缺期就是这么调的
  const r1 = executeOccurrence(p, '2026-01-05', {
    price: 0.5, priceDate: '2026-01-05', priceSource: '测试净值',
  });
  eq('到期自动记账：状态', r1.status, 'SUCCESS');
  eq('自动记账数量 = 1000 / 0.5', r1.message.includes('2000'), true);

  const txCount = Number(get('SELECT COUNT(*) AS n FROM transactions WHERE dca_plan_id = ?', plan.id).n);
  eq('生成 1 笔定投流水', txCount, 1);

  const stats = dcaStats(plan.id);
  eq('定投累计投入', stats.invested, 1000);
  eq('定投累计份额', stats.shares, 2000);
  eq('定投均价', stats.avgPrice, 0.5);
  eq('定投市值 2000×0.5', stats.marketValue, 1000);

  const again = get('SELECT * FROM dca_plans WHERE id = ?', plan.id);
  const r2 = executeOccurrence(again, '2026-01-05');
  eq('同一期不重复执行', r2.message, '该期已执行，跳过');
  eq('流水仍为 1 笔', Number(get('SELECT COUNT(*) AS n FROM transactions WHERE dca_plan_id = ?', plan.id).n), 1);

  // ★ 当日净值未出：只能挂「待确定」。
  //   行情里最新净值是 9/18，绝不能拿它去顶今天的账 —— 那正是「假确认」的来源。
  const r3 = executeOccurrence(again, TODAY);
  eq('当期净值未出 → 待确定', r3.status, 'AWAITING_NAV');
  const awaitRow = get(
    'SELECT status, amount, price, transaction_id FROM dca_executions WHERE plan_id = ? AND planned_date = ?',
    plan.id, TODAY,
  );
  eq('待确定记下已扣金额', awaitRow.amount, 1000);
  eq('待确定没有成交价', awaitRow.price, null);
  eq('待确定不生成流水', Number(get('SELECT COUNT(*) AS n FROM transactions WHERE dca_plan_id = ?', plan.id).n), 1);
  eq('待确定不计入已执行期数', Number(get('SELECT executed_count FROM dca_plans WHERE id = ?', plan.id).executed_count), 1);
  eq('待确定会出现在待确定清单里', awaitingNavPeriods().length, 1);

  // 净值公布后（把行情日期挪到当天）应当自动补上份额
  run("UPDATE quotes_cache SET quote_time = ? WHERE symbol = '161725'", TODAY);
  const r4 = executeOccurrence(again, TODAY);
  eq('净值公布后自动补账', r4.status, 'SUCCESS');
  eq('补账后流水 = 2 笔', Number(get('SELECT COUNT(*) AS n FROM transactions WHERE dca_plan_id = ?', plan.id).n), 2);
  eq('补账后待确定清单清空', awaitingNavPeriods().length, 0);

  pausePlan(plan.id);
  eq('暂停后状态', get('SELECT status FROM dca_plans WHERE id = ?', plan.id).status, 'PAUSED');
  eq('暂停会记下暂停生效日', get('SELECT paused_at FROM dca_plans WHERE id = ?', plan.id).paused_at, TODAY);

  // 把暂停生效日往前挪，模拟「停投几天后才恢复」
  run("UPDATE dca_plans SET paused_at = '2026-09-16' WHERE id = ?", plan.id);
  const resumed = resumePlan(plan.id);
  eq('恢复后状态', get('SELECT status FROM dca_plans WHERE id = ?', plan.id).status, 'ACTIVE');
  eq('恢复时统计到跳过期数', resumed.missedOnResume >= 1, true);
  eq('暂停窗口落成已跳过', Number(get(
    "SELECT COUNT(*) AS n FROM dca_executions WHERE plan_id = ? AND status = 'SKIPPED'", plan.id,
  ).n) >= 1, true);
  eq('恢复后清空暂停生效日', get('SELECT paused_at FROM dca_plans WHERE id = ?', plan.id).paused_at, null);
  eq('恢复后下次执行时间不早于今天', get('SELECT next_run_at FROM dca_plans WHERE id = ?', plan.id).next_run_at >= TODAY, true);

  const due = await runDuePlans(new Date());
  eq('调度器能跑通且不抛错', Array.isArray(due), true);
}

// ============================================================
section('9 · CSV 解析与导入（含 dryRun 校验）');
{
  reset();
  const rows = parseCsv('a,b\n"带,逗号",2\n');
  eq('CSV 引号内逗号处理', rows[1][0], '带,逗号');

  const csv = positionTemplate();
  const preview = importPositions(csv, { dryRun: true, mode: 'merge' });
  eq('模板可解析行数', preview.total, 5);
  eq('模板无校验错误', preview.invalid, 0);
  eq('dryRun 不写库', Number(get('SELECT COUNT(*) AS n FROM assets').n), 0);
  eq('识别出 5 个新标的', preview.newAssets, 5);

  const applied = importPositions(csv, { dryRun: false, mode: 'merge' });
  eq('实际导入创建标的数', Number(get('SELECT COUNT(*) AS n FROM assets').n), 5);
  eq('实际导入流水数', Number(get('SELECT COUNT(*) AS n FROM transactions').n), 5);
  eq('返回非 dryRun', applied.dryRun, false);

  const pos = computePositions().positions.find((p) => p.symbol === 'BTC');
  eq('BTC 持仓数量', pos.quantity, 0.15);
  eq('BTC 均价', pos.avgCost, 80452);

  const badCsv = 'market,symbol,quantity,avgCost\nCN_STOCK,600519,-5,10\nCN_STOCK,600519,100,abc\n';
  const badPreview = importPositions(badCsv, { dryRun: true });
  eq('负数量被拦下', badPreview.invalid >= 1, true);

  const dcaCsv = 'market,symbol,amount,frequency,weekday,dayOfMonth,startDate,mode\nCN_FUND,161725,1000,每月,,15,2026-10-15,自动记账\n';
  const dcaPreview = importDca(dcaCsv, { dryRun: true });
  eq('定投 CSV 解析成功', dcaPreview.valid, 1);
  eq('中文周期识别为 MONTHLY', dcaPreview.items[0].frequency, 'MONTHLY');
  eq('中文模式识别为 AUTO_RECORD', dcaPreview.items[0].mode, 'AUTO_RECORD');
}

// ============================================================
section('10 · 备份与恢复');
{
  const backup = exportBackup();
  eq('备份格式标识', backup.format, 'asset-tracker-backup');
  const assetCount = Number(get('SELECT COUNT(*) AS n FROM assets').n);
  eq('备份含资产表', backup.tables.assets.length, assetCount);

  const snapshot = JSON.stringify(backup);
  reset();
  eq('清空后资产为 0', Number(get('SELECT COUNT(*) AS n FROM assets').n), 0);

  restoreBackup(JSON.parse(snapshot));
  eq('恢复后资产数一致', Number(get('SELECT COUNT(*) AS n FROM assets').n), assetCount);
}

// ============================================================
section('11 · 资产类别推断与取价状态');

{
  // ---- 类别推断：名称关键词优先，其次按市场兜底 ----
  eq('纳斯达克 QDII → 纳斯达克100',
    inferCategory({ market: 'CN_FUND', symbol: '016452', name: '南方纳斯达克100指数发起(QDII)A' }), 'NASDAQ100');
  eq('ETF 联接（含「科技」）→ 科技',
    inferCategory({ market: 'CN_FUND', symbol: '008749', name: '富国中证科技50策略ETF联接A' }), 'TECH');
  eq('红利低波动 ETF 联接 → 红利低波',
    inferCategory({ market: 'CN_FUND', symbol: '020602', name: '易方达中证红利低波动ETF联接发起式A' }), 'DIVIDEND');
  eq('标普500 → 标普500',
    inferCategory({ market: 'CN_FUND', symbol: '161125', name: '易方达标普500指数(QDII)' }), 'SP500');
  eq('纯债基金 → 债券货币',
    inferCategory({ market: 'CN_FUND', symbol: '000001', name: '华夏纯债债券A' }), 'BOND');
  eq('白酒主题 → 消费',
    inferCategory({ market: 'CN_FUND', symbol: '161725', name: '招商中证白酒指数A' }), 'CONSUMER');
  eq('BTC 按币种单独成类',
    inferCategory({ market: 'CRYPTO', symbol: 'BTC', name: '比特币' }), 'BTC');
  eq('ETH 按币种单独成类',
    inferCategory({ market: 'CRYPTO', symbol: 'ETH', name: '以太坊' }), 'ETH');
  eq('A 股个股回落到宽基',
    inferCategory({ market: 'CN_STOCK', symbol: '600519', name: '贵州茅台' }), 'CN_BROAD');
  eq('港股回落到港股',
    inferCategory({ market: 'HK_STOCK', symbol: '00700', name: '腾讯控股' }), 'HK');

  eq('手动指定类别优先于名称推断',
    resolveCategory({ market: 'CN_FUND', symbol: '008749', name: '富国中证科技50策略ETF联接A', category: 'DIVIDEND' }), 'DIVIDEND');
  eq('非法手动类别自动回落到推断值',
    resolveCategory({ market: 'CN_FUND', symbol: '008749', name: '富国中证科技50策略ETF联接A', category: 'NOT_EXIST' }), 'TECH');

  truthy('类别字典完整且每类都有色值',
    CATEGORIES.length >= 10 && CATEGORIES.every((c) => c.key && c.label && /^#[0-9a-f]{6}$/i.test(c.color)),
    `len=${CATEGORIES.length}`);
  truthy('类别 key 唯一', new Set(CATEGORIES.map((c) => c.key)).size === CATEGORIES.length);
  eq('未知类别取回落到「其他」', categoryMeta('NOPE').key, 'OTHER');
  truthy('isCategoryKey 只认字典内的 key', isCategoryKey('TECH') && !isCategoryKey('TECHNO'));

  // ---- 取价状态：由「报价实况」推导，不再是一个写死的静态标签 ----
  const FUND = { market: 'CN_FUND', priceMode: 'INTRADAY' };
  const TODAY = toDateStr();

  eq('场外基金·今日官方净值已出 → 净值已出',
    priceStateOf({ ...FUND, isEstimate: false, quoteDate: TODAY }).key, 'SETTLED');
  eq('场外基金·还在用盘中估值 → 盘中估值',
    priceStateOf({ ...FUND, isEstimate: true, quoteDate: TODAY }).key, 'ESTIMATE');
  eq('场外基金·净值停在往日 → 收盘价固定（不再误标盘中穿透）',
    priceStateOf({ ...FUND, isEstimate: false, quoteDate: '2026-01-05' }).key, 'FIXED');
  eq('QDII 白天取隔夜净值 → 收盘价固定',
    priceStateOf({ market: 'CN_FUND', priceMode: 'CLOSE_FIXED', isEstimate: false, quoteDate: '2026-09-18' }).key, 'FIXED');
  eq('QDII 当天净值真出来了则以实况为准 → 净值已出',
    priceStateOf({ market: 'CN_FUND', priceMode: 'CLOSE_FIXED', isEstimate: false, quoteDate: TODAY }).key, 'SETTLED');
  eq('QDII 官方净值未出、按基准指数估算 → 估算净值',
    priceStateOf({ market: 'CN_FUND', priceMode: 'CLOSE_FIXED', isEstimate: true, quoteDate: '2026-09-21' }).key, 'QDII_ESTIMATE');
  eq('加密货币 → 实时',
    priceStateOf({ market: 'CRYPTO', priceMode: 'LIVE' }).key, 'LIVE');
  // 7×24 品种的报价带日期后要能识别「这口价不是此刻的」。
  // 典型场景：本地服务关了一夜，第二天开机页面还挂着昨天的 BTC 价却写着「实时」。
  eq('加密货币·报价就是今天 → 实时',
    priceStateOf({ market: 'CRYPTO', priceMode: 'LIVE', quoteDate: `${TODAY}T00:35:00.000Z`, now: new Date(`${TODAY}T08:40:00`) }).key, 'LIVE');
  eq('加密货币·报价停在昨天 → 报价中断（不再谎称实时）',
    priceStateOf({ market: 'CRYPTO', priceMode: 'LIVE', quoteDate: '2026-09-22T15:23:28.402Z', now: new Date('2026-09-23T08:40:00') }).key, 'LIVE_STALE');
  eq('加密货币·报价中断的文案',
    priceStateOf({ market: 'CRYPTO', priceMode: 'LIVE', quoteDate: '2026-09-22T15:23:28.402Z', now: new Date('2026-09-23T08:40:00') }).label, '报价中断');
  eq('份额已确认时标签是「净值已出」而不是「盘中穿透」',
    priceStateOf({ ...FUND, isEstimate: false, quoteDate: TODAY }).label, '净值已出');
  truthy('七种取价状态都带中文文案与配色类',
    Object.values(PRICE_STATES).length === 7
    && Object.values(PRICE_STATES).every((s) => s.key && s.label && s.cls && s.tip),
    `${Object.keys(PRICE_STATES).join('/')}`);

  // ----------------------------------------------------------
  //  加密行情多源兜底
  //
  //  币安屏蔽了 Cloudflare 的出口 IP（实测 403 / 451），云端 Worker 是唯一
  //  在刷行情的地方 —— 只有币安一家就等于云端永远刷不到 BTC/ETH。
  //  这条用例锁死「币安挂了要能自动落到下一个源」。
  // ----------------------------------------------------------
  const { fetchCrypto } = await import('../src/quotes.js');
  const realFetch = globalThis.fetch;
  const okxBtc = {
    code: '0',
    data: [{ instId: 'BTC-USDT', last: '86530.2', open24h: '87000', sodUtc8:'85920.6', high24h: '87000', low24h: '85000', ts: String(Date.now()) }],
  };
  const stub = (blocked) => {
    globalThis.fetch = async (url) => {
      const u = String(url);
      for (const b of blocked) {
        if (u.includes(b)) return { ok: false, status: 403, arrayBuffer: async () => new TextEncoder().encode('').buffer };
      }
      if (u.includes('okx')) return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(okxBtc)).buffer };
      return { ok: false, status: 403, arrayBuffer: async () => new TextEncoder().encode('').buffer };
    };
  };
  const BTC_ASSET = [{ market: 'CRYPTO', symbol: 'BTC', name: '比特币' }];

  stub(['binance']);
  const viaOkx = await fetchCrypto(BTC_ASSET);
  const okxQuote = viaOkx.get('CRYPTO:BTC') || [...viaOkx.values()][0];
  eq('币安被墙时自动落到 OKX 取价', okxQuote && okxQuote.source, 'okx');
  eq('OKX 的 last 字段就是现价', Number(okxQuote && okxQuote.price), 86530.2);
  truthy('OKX 按北京时间零点计算，不用方向相反的24h基准', Number(okxQuote.changePct) > 0, `changePct=${okxQuote.changePct}`);
  eq('OKX 的零点基准正确', okxQuote.prevClose, 85920.6);

  stub(['binance', 'okx', 'kraken', 'coinbase']);
  let allFailed = false;
  try { await fetchCrypto(BTC_ASSET); } catch { allFailed = true; }
  truthy('所有源都挂掉时才报错（让上层打旧标记并退避重试）', allFailed);
  globalThis.fetch = realFetch;
}

// ============================================================
section('12 · 持仓校正（ADJUST）—— 把账面拉回券商实际值');
{
  reset();
  const id = newAsset('CN_FUND', '008749', '测试基金');

  addTransaction({ assetId: id, type: 'BUY', tradeDate: '2026-01-10', quantity: 100, price: 1.5, fee: 0 });
  let p = computePositions().positions.find((x) => x.assetId === id);
  eq('校正前持仓 100 份', p.quantity, 100);
  eq('校正前成本 150', p.cost, 150);
  eq('校正前均价 1.5', p.avgCost, 1.5);

  // 券商里实际是 120 份、实际投入 180
  addTransaction({ assetId: id, type: 'ADJUST', tradeDate: '2026-02-01', quantity: 120, amount: 180 });
  p = computePositions().positions.find((x) => x.assetId === id);
  eq('校正后份额对齐实际值', p.quantity, 120);
  eq('校正后成本对齐实际值', p.cost, 180);
  eq('校正后均价由份额与成本反推', p.avgCost, 1.5);
  eq('校正差额计入净投入，保持「成本 ↔ 净投入」自洽', p.netInvested, 180);
  eq('校正本身不产生已实现盈亏（历史误记不该算成赚了）', p.realized, 0);
  eq('累计买入只统计真实买入，不因校正虚增', p.grossBuy, 150);

  addTransaction({ assetId: id, type: 'ADJUST', tradeDate: '2026-03-01', quantity: 80, amount: 120 });
  p = computePositions().positions.find((x) => x.assetId === id);
  eq('向下校正后份额', p.quantity, 80);
  eq('向下校正后成本', p.cost, 120);
  eq('向下校正时净投入同步回落', p.netInvested, 120);

  addTransaction({ assetId: id, type: 'ADJUST', tradeDate: '2026-04-01', quantity: 0, amount: 0 });
  p = computePositions().positions.find((x) => x.assetId === id);
  eq('校正为 0 即清仓', p.quantity, 0);
  eq('清仓后成本归零', p.cost, 0);
  truthy('清仓后不再计入持仓', p.hasPosition === false);

  const adj = addTransaction({ assetId: id, type: 'ADJUST', tradeDate: '2026-05-06', quantity: 10, amount: 20 });
  eq('校正是账面动作，即时生效不走 T+N', adj.settleDate, '2026-05-06');
  eq('校正均价 = 成本 ÷ 份额', adj.price, 2);

  throws('校正份额不能为负', () => addTransaction({ assetId: id, type: 'ADJUST', tradeDate: '2026-06-01', quantity: -1, amount: 0 }), '不能为负');
  throws('有份额就必须给成本', () => addTransaction({ assetId: id, type: 'ADJUST', tradeDate: '2026-06-01', quantity: 10, amount: 0 }), '成本');
  throws('份额为 0 时成本也应为 0', () => addTransaction({ assetId: id, type: 'ADJUST', tradeDate: '2026-06-01', quantity: 0, amount: 5 }), '成本');
  throws('校正不收手续费', () => addTransaction({ assetId: id, type: 'ADJUST', tradeDate: '2026-06-01', quantity: 10, amount: 20, fee: 1 }), '手续费');
}

// ============================================================
section('13 · 定投金额变更（定投期内调整每期金额）');
{
  reset();
  const id = newAsset('CN_FUND', '161725', '白酒指数');
  const planId = createPlan({
    assetId: id, name: '白酒月定投', amount: 1000,
    frequency: 'MONTHLY', dayOfMonth: 15, startDate: '2026-01-15', mode: 'REMIND',
  }).id;

  eq('未变更时按月金额', amountForDate(planId, '2026-03-15'), 1000);
  eq('起始日之前也回落到初始金额', amountForDate(planId, '2025-12-01'), 1000);

  addAmountChange(planId, { effectiveFrom: '2026-07-01', amount: 1500, note: '涨工资' });
  eq('变更生效日之前仍按旧金额', amountForDate(planId, '2026-06-15'), 1000);
  eq('生效日当天即按新金额', amountForDate(planId, '2026-07-01'), 1500);
  eq('生效日之后按新金额', amountForDate(planId, '2026-09-15'), 1500);

  addAmountChange(planId, { effectiveFrom: '2026-09-01', amount: 2000 });
  eq('多次变更各取最近一次生效', amountForDate(planId, '2026-09-15'), 2000);
  eq('中间段取中间那次', amountForDate(planId, '2026-08-15'), 1500);
  eq('变更记录按生效日升序', listAmountChanges(planId).map((c) => c.amount).join(','), '1500,2000');
  eq('今天这一期该投 2000', currentAmount(planId), 2000);

  // 同一天再改 = 覆盖，不产生重复记录
  addAmountChange(planId, { effectiveFrom: '2026-09-01', amount: 2100 });
  eq('同一生效日重复设置是覆盖而非新增', listAmountChanges(planId).length, 2);
  eq('覆盖后的金额生效', amountForDate(planId, '2026-09-15'), 2100);

  const chg = listAmountChanges(planId).find((c) => c.effective_from === '2026-09-01');
  deleteAmountChange(planId, chg.id);
  eq('删除一条变更后回落', amountForDate(planId, '2026-09-15'), 1500);

  // 生效日不晚于起始日 = 在改初始金额，直接写回计划、不留变更记录
  addAmountChange(planId, { effectiveFrom: '2026-01-15', amount: 900 });
  eq('生效日=起始日时改写初始金额', Number(get('SELECT amount FROM dca_plans WHERE id = ?', planId).amount), 900);
  eq('且不产生变更记录', listAmountChanges(planId).length, 1);
  eq('起始日当期的金额随之变化', amountForDate(planId, '2026-03-15'), 900);

  throws('金额必须大于 0', () => addAmountChange(planId, { effectiveFrom: '2026-10-01', amount: 0 }), '大于 0');
  throws('生效日格式必须正确', () => addAmountChange(planId, { effectiveFrom: '2026/10/01', amount: 100 }), 'YYYY-MM-DD');
}

// ============================================================
section('14 · 记账按「该期生效金额」计算 + 投额窗口统计');
{
  reset();
  const id = newAsset('CN_FUND', '000001', '债券基金');
  const plan = createPlan({
    assetId: id, name: '月投', amount: 500,
    frequency: 'MONTHLY', dayOfMonth: 10, startDate: '2026-01-10', mode: 'AUTO_RECORD',
  });
  const raw = () => get('SELECT * FROM dca_plans WHERE id = ?', plan.id);

  addAmountChange(plan.id, { effectiveFrom: '2026-06-01', amount: 800 });

  const a = executeOccurrence(raw(), '2026-03-10', { price: 2, priceSource: '测试价' });
  const b = executeOccurrence(raw(), '2026-07-10', { price: 2, priceSource: '测试价' });
  eq('3 月这期按旧金额 500 成交', a.amount, 500);
  eq('3 月这期份额 = 500 ÷ 2', a.quantity, 250);
  eq('7 月这期按新金额 800 成交', b.amount, 800);
  eq('7 月这期份额 = 800 ÷ 2', b.quantity, 400);
  truthy('两期都真的落成了流水', a.transactionId > 0 && b.transactionId > 0);
  eq('流水里的成交价就是当期用的价',
    Number(get('SELECT price FROM transactions WHERE id = ?', a.transactionId).price), 2);

  // 回补预览：各期金额不同时不能「期数 × 金额」
  const pv = previewBackfill(raw(), { upTo: '2026-09-30' });
  truthy('预览识别出各期金额不同', pv.amountVaries === true, JSON.stringify(pv.amountRange));
  eq('预览总额 = 逐期金额之和',
    pv.totalAmount, round(pv.items.reduce((s, it) => s + it.amount, 0), 2));
  // 1/10~9/10 共 9 期；其中 3 月、7 月已记账被排除 → 待补 7 期
  // 1、2、4、5 月各 500，6、8、9 月各 800（6 月起已改金额）
  eq('待补期数 = 未执行的 7 期', pv.pending, 7);
  eq('预览总额 = 4×500 + 3×800', pv.totalAmount, 4 * 500 + 3 * 800);

  // REMIND 模式下只挂待办，但金额同样按当期生效金额
  reset();
  const id2 = newAsset('CN_FUND', '161725', '白酒');
  const remind = createPlan({
    assetId: id2, name: '提醒式', amount: 300,
    frequency: 'MONTHLY', dayOfMonth: 20, startDate: '2026-01-20', mode: 'REMIND',
  });
  addAmountChange(remind.id, { effectiveFrom: '2026-05-01', amount: 600 });
  executeOccurrence(get('SELECT * FROM dca_plans WHERE id = ?', remind.id), '2026-08-20', { price: 1.5, priceSource: '测试价' });
  const ex = get('SELECT * FROM dca_executions WHERE plan_id = ? AND planned_date = ?', remind.id, '2026-08-20');
  eq('待确认的期次也按当期生效金额', Number(ex.amount), 600);
  eq('待确认期次金额 ÷ 价格 = 份额', Number(ex.quantity), 400);
}

// ============================================================
section('15 · 定投投额窗口统计（今日 / 本月 / 本自然年）');
{
  reset();
  const id = newAsset('CN_FUND', '000001', '债券基金');
  const p = createPlan({
    assetId: id, name: '月投', amount: 100,
    frequency: 'MONTHLY', dayOfMonth: 15, startDate: '2026-01-15',
  });
  const raw = get('SELECT * FROM dca_plans WHERE id = ?', p.id);

  eq('1 月窗口内到期 1 期', occurrencesBetween(raw, '2026-01-01', '2026-01-31').length, 1);
  eq('1~3 月共 3 期', occurrencesBetween(raw, '2026-01-01', '2026-03-31').length, 3);
  eq('起始日之前的窗口为空', occurrencesBetween(raw, '2025-01-01', '2025-12-31').length, 0);
  eq('窗口两端会被裁剪到计划范围内',
    occurrencesBetween(raw, '2026-01-14', '2026-01-16').join(','), '2026-01-15');
  eq('整年 1~12 月共 12 期', occurrencesBetween(raw, '2026-01-01', '2026-12-31').length, 12);

  const sum = dcaSummary();
  truthy('汇总带今日 / 本月 / 本年投额字段',
    Number.isFinite(sum.todayAmount) && Number.isFinite(sum.monthAmount) && Number.isFinite(sum.yearAmount),
    JSON.stringify({ t: sum.todayAmount, m: sum.monthAmount, y: sum.yearAmount }));
  eq('本年应投 = 12 期 × 100', sum.yearAmount, 1200);
  eq('本年应投期数 = 12', sum.yearCount, 12);
  eq('本年标签就是当前自然年', sum.yearLabel, toDateStr().slice(0, 4));
  eq('本月标签是 YYYY-MM', sum.monthLabel, toDateStr().slice(0, 7));
  eq('本月应投 = 1 期 × 100', sum.monthAmount, 100);

  // 改过金额后，年度总额必须逐期重算而不是「期数 × 金额」
  addAmountChange(p.id, { effectiveFrom: '2026-07-01', amount: 300 });
  const sum2 = dcaSummary();
  eq('年内改过金额后按逐期累加（1~6 月 100 + 7~12 月 300）', sum2.yearAmount, 6 * 100 + 6 * 300);

  // 计划带结束日期时，年度统计不能越过结束日
  const p2 = createPlan({
    assetId: id, name: '短期', amount: 50, frequency: 'MONTHLY', dayOfMonth: 5,
    startDate: '2026-01-05', endDate: '2026-03-05',
  });
  eq('带结束日期的计划按实际期数统计',
    occurrencesBetween(get('SELECT * FROM dca_plans WHERE id = ?', p2.id), '2026-01-01', '2026-12-31').length, 3);

  // 暂停的计划今天不会扣款 —— 不该被算进「今日 / 本月 / 今年应投」
  const activeSum = dcaSummary();
  eq('汇总标注投额口径只含进行中的计划', activeSum.amountScope, 'ACTIVE');
  eq('投额覆盖的计划数 = 进行中计划数', activeSum.amountScopePlans, activeSum.active);
  eq('暂停前：本年应投 = 改档后的 12 期 + 短期的 3 期',
    activeSum.yearAmount, 6 * 100 + 6 * 300 + 3 * 50);
  eq('暂停前：本年应投期数 = 12 + 3', activeSum.yearCount, 15);

  pausePlan(p.id);
  const pausedSum = dcaSummary();
  eq('暂停后：参与投额统计的计划数减 1',
    pausedSum.amountScopePlans, activeSum.amountScopePlans - 1);
  eq('暂停的计划不计入本年应投', pausedSum.yearAmount, 3 * 50);
  eq('暂停的计划不计入本年应投期数', pausedSum.yearCount, activeSum.yearCount - 12);
  // 另一个计划 3 月就结束了，本月原本只有被暂停那个计划的 1 期（按改档后的 300 算）
  eq('暂停后本月应投相应减少', pausedSum.monthAmount, activeSum.monthAmount - currentAmount(p.id));
  eq('暂停后本月应投期数相应减少', pausedSum.monthCount, activeSum.monthCount - 1);
}

// ============================================================
section('16 · 漏期自动追平（next_run 被推到未来也不再漏期）');
{
  reset();
  const id = newAsset('CN_STOCK', '600519', '贵州茅台');
  // 历史价只到 9/18，9/21 当天还没数据
  run(`INSERT INTO price_history (market,symbol,date,price) VALUES
      ('CN_STOCK','600519','2026-09-16',1680),
      ('CN_STOCK','600519','2026-09-17',1690),
      ('CN_STOCK','600519','2026-09-18',1700)`);
  run(`INSERT INTO quotes_cache (market,symbol,name,price,prev_close,change_amt,change_pct,currency,quote_time,updated_at,is_stale,is_estimate)
       VALUES ('CN_STOCK','600519','贵州茅台',1700,1690,10,0.59,'CNY','2026-09-18',?,0,0)`, new Date().toISOString());

  const plan = createPlan({ assetId: id, amount: 170000, frequency: 'DAILY', startDate: '2026-09-17', mode: 'AUTO_RECORD' });
  // 模拟导入：9/17 已经记过，却把 next_run 直接推到 9/22
  run(`INSERT INTO dca_executions (plan_id, planned_date, status, message)
       VALUES (?, '2026-09-17', 'SUCCESS', '导入')`, plan.id);
  run("UPDATE dca_plans SET next_run_at = '2026-09-22' WHERE id = ?", plan.id);

  const raw = get('SELECT * FROM dca_plans WHERE id = ?', plan.id);
  eq('每日定投跳过周末：周五之后是周一', nextOccurrence(raw, '2026-09-19'), '2026-09-21');
  eq('漏期集合 = 9/18 与 9/21', dueOccurrences(raw, '2026-09-21').join(','), '2026-09-18,2026-09-21');

  const results = await runDuePlans(new Date('2026-09-21T12:00:00'));
  const byDate = Object.fromEntries(results.map((r) => [r.date, r.status]));
  eq('9/18 按当日价自动补账', byDate['2026-09-18'], 'SUCCESS');
  eq('股票9/21当日无价 → 待处理，不伪造已扣款', byDate['2026-09-21'], 'PENDING');
  eq('补上了 1 笔流水', Number(get('SELECT COUNT(*) AS n FROM transactions WHERE dca_plan_id = ?', plan.id).n), 1);
  eq('未取得股票成交价不计入待确认资产', awaitingNavPeriods().length, 0);
  eq('缺少股票价格的执行记录不计扣款额',get("SELECT amount FROM dca_executions WHERE plan_id=? AND planned_date='2026-09-21'",plan.id).amount,null);
  eq('next_run 被对齐到未来', get('SELECT next_run_at FROM dca_plans WHERE id = ?', plan.id).next_run_at > '2026-09-21', true);
  eq('待确定期次不计入已执行期数', Number(get('SELECT executed_count FROM dca_plans WHERE id = ?', plan.id).executed_count), 1);
}

// ============================================================
section('17 · 暂停计划的「停投前」缺口也会补上');
{
  reset();
  const id = newAsset('CN_STOCK', '000001', '平安银行');
  run(`INSERT INTO price_history (market,symbol,date,price) VALUES
      ('CN_STOCK','000001','2026-09-17',11.0),
      ('CN_STOCK','000001','2026-09-18',11.2)`);
  // 每期 1150 元 ≈ 9/18 收盘价 11.2 的 1 手（100 股）
  const plan = createPlan({ assetId: id, amount: 1150, frequency: 'DAILY', startDate: '2026-09-17', mode: 'AUTO_RECORD' });
  run(`INSERT INTO dca_executions (plan_id, planned_date, status, message)
       VALUES (?, '2026-09-17', 'SUCCESS', '导入')`, plan.id);
  // 9/21 才停投 —— 但 9/18 那期该扣的还没扣
  run("UPDATE dca_plans SET status='PAUSED', paused_at='2026-09-21' WHERE id = ?", plan.id);

  await runDuePlans(new Date('2026-09-21T12:00:00'));
  eq('暂停计划补上 9/18 一期', Number(get(
    "SELECT COUNT(*) AS n FROM transactions WHERE dca_plan_id = ? AND trade_date = '2026-09-18'", plan.id,
  ).n), 1);
  eq('暂停生效日当天不补（9/21 无执行记录）', Number(get(
    "SELECT COUNT(*) AS n FROM dca_executions WHERE plan_id = ? AND planned_date = '2026-09-21'", plan.id,
  ).n), 0);
}

// ============================================================
section('18 · 执行记录与流水必须一一对应（SUCCESS 必有流水）');
{
  // 回归背景：从外部账本导入时，源侧「已执行」但没有成交明细的期次
  // （典型：美国劳动节等休市日，源账本把当期算作已执行，实际没扣款）
  // 曾被记成 SUCCESS，导致「已入账 N 期」比真实流水多 —— 正是「假确认」。
  // 这里钉死不变量：SUCCESS 的记录一定挂着流水。
  reset();
  const id = newAsset('CN_FUND', '016452', '测试纳斯达克100QDII');
  run(`INSERT INTO price_history (market,symbol,date,price) VALUES
      ('CN_FUND','016452','2026-09-15',2.2900),
      ('CN_FUND','016452','2026-09-16',2.2936),
      ('CN_FUND','016452','2026-09-17',2.2914),
      ('CN_FUND','016452','2026-09-18',2.2838)`);
  const plan = createPlan({ assetId: id, amount: 10, frequency: 'DAILY', startDate: '2026-09-15', mode: 'AUTO_RECORD' });
  await runDuePlans(new Date('2026-09-18T12:00:00'));

  eq('没有「SUCCESS 但无流水」的执行记录', all(
    `SELECT id FROM dca_executions
      WHERE plan_id = ? AND status='SUCCESS' AND (transaction_id IS NULL OR transaction_id = 0)`, plan.id,
  ).length, 0);
  const cSucc = Number(get("SELECT COUNT(*) n FROM dca_executions WHERE plan_id = ? AND status='SUCCESS'", plan.id).n);
  const cTx = Number(get('SELECT COUNT(*) n FROM transactions WHERE dca_plan_id = ?', plan.id).n);
  eq('SUCCESS 期数 == 该计划流水笔数', cSucc, cTx);
  truthy('四个交易日都记了账', cSucc === 4, `实际 ${cSucc}`);

  // 周六(9/19)、周日(9/20) 不是交易日，DAILY 计划不该产生执行记录
  eq('周六不产生执行记录', Number(get(
    "SELECT COUNT(*) n FROM dca_executions WHERE plan_id = ? AND planned_date = '2026-09-19'", plan.id,
  ).n), 0);
  eq('周日不产生执行记录', Number(get(
    "SELECT COUNT(*) n FROM dca_executions WHERE plan_id = ? AND planned_date = '2026-09-20'", plan.id,
  ).n), 0);
}

// ============================================================
section('19 · 手续费外扣法 + 卖出幽灵持仓 + 汇率兜底');
{
  // ---- 19.1 外扣法拆分 ----
  // 投 1000、费率 0.15% → 净额 1000/1.0015 = 998.5022…，手续费 1.4978
  const s1 = splitFee(1000, 0.15);
  eq('外扣法净额 1000/1.0015', s1.net, 1000 / 1.0015, 1e-3);
  eq('外扣法手续费 = 1000 - 净额', s1.fee, 1000 - 1000 / 1.0015, 1e-3);
  eq('费率 0 时手续费为 0', splitFee(1000, 0).fee, 0);
  eq('金额 0 时不产生手续费', splitFee(0, 0.15).fee, 0);

  // ---- 19.2 费率继承：计划没设 → 回落到全局默认 ----
  reset();
  run("INSERT OR REPLACE INTO settings (key, value) VALUES ('dca_default_fee_rate', '0.12')");
  const fid = newAsset('CN_FUND', '016452', '测试QDII');
  run(`INSERT INTO price_history (market,symbol,date,price) VALUES ('CN_FUND','016452','2026-09-15',2.0)`);
  const p19 = createPlan({ assetId: fid, amount: 100, frequency: 'DAILY', startDate: '2026-09-15' });
  eq('计划未设费率时继承全局 0.12%', resolveFeeRate(p19), 0.12);
  const p19b = createPlan({ assetId: fid, amount: 100, frequency: 'DAILY', startDate: '2026-09-16', feeRate: 0.5 });
  eq('计划显式设费率 0.5% 生效', resolveFeeRate(p19b), 0.5);

  // ---- 19.3 定投落账时手续费进流水，且成本自洽 ----
  await runDuePlans(new Date('2026-09-15T12:00:00'));
  const ex19 = get("SELECT * FROM dca_executions WHERE plan_id = ? AND planned_date = '2026-09-15'", p19.id);
  truthy('9/15 期已记账', ex19 && ex19.status === 'SUCCESS', ex19 && `状态 ${ex19.status}`);
  truthy('执行记录带了手续费', ex19 && ex19.fee > 0, ex19 && `fee=${ex19.fee}`);
  const tx19 = get('SELECT * FROM transactions WHERE dca_plan_id = ?', p19.id);
  eq('流水手续费 = 执行手续费', Number(tx19.fee), Number(ex19.fee), 1e-6);
  // 份额按净额买：quantity × 净值 + 手续费 ≈ 本期扣款额（成本自洽，与具体成交价无关）
  const qty19 = Number(tx19.quantity);
  const price19 = Number(tx19.price);
  const gross19 = Number(ex19.amount);
  eq('份额×净值+手续费 == 扣款额（成本自洽）', qty19 * price19 + Number(tx19.fee), gross19, 5e-2);
  // 手续费本身 = 扣款额 − 扣款额/(1+费率)
  eq('手续费 = 100 − 100/1.0012', Number(tx19.fee), 100 - 100 / 1.0012, 1e-3);

  // ---- 19.4 卖出幽灵持仓：当天买入未确认，不能卖出 ----
  reset();
  const sid = newAsset('CN_FUND', '000834', '测试QDII2');
  const todayStr = toDateStr();
  // 定投自动记账才是「钱扣了、份额还没到」：用它建一笔未确认买入
  addTransaction({ assetId: sid, type: 'BUY', tradeDate: todayStr, quantity: 100, price: 1.0, fee: 0, source: 'DCA' });
  // 当天卖出 100：买入份额未确认到账，应被拦截
  throws('未确认的买入不能当天卖出（幽灵持仓修复）', () => {
    addTransaction({ assetId: sid, type: 'SELL', tradeDate: todayStr, quantity: 100, price: 1.0, fee: 0 });
  }, '超过当前持仓');

  // 界面「加仓」不显式带 source（落为 MANUAL）—— 场外基金同样要等 T+1 才到账，
  // 否则刚买完就显示已到账，和支付宝 / 券商里的「待确认」对不上（v1.7.20 统一口径）
  const mid = newAsset('CN_FUND', '000835', '测试手动加仓场外');
  const mbuy = addTransaction({ assetId: mid, type: 'BUY', tradeDate: todayStr, quantity: 10, price: 1.0, fee: 0 });
  eq('场外基金手动加仓走 T+1：settle==次一交易日', mbuy.settleDate, addBusinessDays(todayStr, 1));
  eq('不传 source 的加仓来源落为 MANUAL', get('SELECT source FROM transactions WHERE id = ?', mbuy.id).source, 'MANUAL');

  // 场内与加密货币：份额即时到账（T+N 只是交收），不能跟着挂「在途」
  const stk = newAsset('CN_STOCK', '600036', '测试场内即时');
  eq('A 股手动加仓仍即时确认',
    addTransaction({ assetId: stk, type: 'BUY', tradeDate: todayStr, quantity: 100, price: 10, fee: 0 }).settleDate, todayStr);
  const cry = newAsset('CRYPTO', 'SOL', '测试币即时');
  eq('加密货币手动加仓仍即时确认',
    addTransaction({ assetId: cry, type: 'BUY', tradeDate: todayStr, quantity: 1, price: 100, fee: 0 }).settleDate, todayStr);

  // ---- 19.5 汇率兜底：USD→CNY 应是 ~7.1，不是 1 ----
  eq('兜底 USD→CNY 为 7.1', rateOf('USD', 'CNY', {}), 7.1, 1e-6);
  eq('兜底 CNY→USD 为 1/7.1', rateOf('CNY', 'USD', {}), 1 / 7.1, 1e-6);
  eq('兜底 HKD→CNY 为 0.91', rateOf('HKD', 'CNY', {}), 0.91, 1e-6);
  eq('兜底 USD→HKD = 7.1/0.91', rateOf('USD', 'HKD', {}), 7.1 / 0.91, 1e-6);

  // ---- 19.6 休市日的遗留期次必须被清掉 ----
  // 旧版本没有休市日历，DAILY 计划在法定休市日也生成了期次；升级后这些日期不再是候选，
  // 期次永远得不到处理 → 永久挂在「待确认」里（云端实测多出 ¥30，和支付宝对不上）。
  reset();
  const pz = newAsset('CN_FUND', '000836', '测试休市期次');
  const pzPlan = createPlan({ assetId: pz, amount: 10, frequency: 'DAILY', startDate: '2026-09-28', mode: 'AUTO_RECORD' });
  run(
    'INSERT INTO dca_executions (plan_id, planned_date, executed_at, amount, status, message) VALUES (?,?,?,?,?,?)',
    pzPlan.id, '2026-09-25', new Date().toISOString(), 10, 'AWAITING_NAV', '旧版本误生成',
  );
  eq('构造：9/25（中秋休市）的遗留期次处于待确认',
    get("SELECT status FROM dca_executions WHERE plan_id = ? AND planned_date = '2026-09-25'", pzPlan.id).status, 'AWAITING_NAV');
  await runDuePlans(new Date());
  const cleaned = get("SELECT status, message FROM dca_executions WHERE plan_id = ? AND planned_date = '2026-09-25'", pzPlan.id);
  eq('休市日的遗留期次被自动作废', cleaned.status, 'SKIPPED');
  eq('并写明作废原因', cleaned.message, '2026-09-25 是休市日，本期作废');
}

// ============================================================
section('20 · 腾讯行情时间格式归一（v1.7.22：A股/港股今日收益恒为 0 的根因）');
{
  // 实测三种市场的 f[30] 格式各不相同：A股紧凑 / 港股斜杠 / 美股横杠。
  // quoteBeijingDate 过去只认横杠格式，A股与港股的报价日期永远匹配不上「今天」。
  eq('A股紧凑 14 位 → 日期', quoteBeijingDate('20260929093353'), '2026-09-29');
  eq('港股斜杠格式 → 日期', quoteBeijingDate('2026/09/29 09:33:52'), '2026-09-29');
  eq('美股横杠格式 → 日期', quoteBeijingDate('2026-09-28 16:00:01'), '2026-09-28');
  eq('带 Z 的 UTC 串按北京时间折算', quoteBeijingDate('2026-09-28T18:30:00Z'), '2026-09-29');
  eq('场外基金净值日期原样通过', quoteBeijingDate('2026-09-28'), '2026-09-28');
  eq('归一化：A股紧凑 → 完整时间戳', normalizeTencentTime('20260929093353'), '2026-09-29 09:33:53');
  eq('归一化：港股斜杠 → 完整时间戳', normalizeTencentTime('2026/9/29 9:33:52'), '2026-09-29 09:33:52');
  eq('美股夏令时16点收盘转为北京次日4点', quoteBeijingDate(normalizeTencentTime('2026-09-29 16:00:00','US_STOCK')), '2026-09-30');
  eq('美股夏令时转换UTC', normalizeTencentTime('2026-09-29 16:00:00','US_STOCK'), '2026-09-29T20:00:00.000Z');
  eq('美股冬令时转换UTC', normalizeTencentTime('2026-12-29 16:00:00','US_STOCK'), '2026-12-29T21:00:00.000Z');

  // 端到端：A股持仓 + 紧凑格式的今日报价 → 今日盈亏必须能算出来
  reset();
  const cn = newAsset('CN_STOCK', '600001', '测试A股');
  addTransaction({ assetId: cn, type: 'BUY', tradeDate: '2026-09-28', quantity: 100, price: 10, fee: 0 });
  run(
    `INSERT INTO quotes_cache (market, symbol, name, price, prev_close, currency, quote_time, is_estimate, is_stale, source, updated_at)
     VALUES ('CN_STOCK','600001','测试A股',10.5,10.0,'CNY',?,0,0,'tencent',?)`,
    toBeijingDateStr().replaceAll('-', '') + '093353', new Date().toISOString(),
  );
  const pos = computePositions().positions.find((p) => p.assetId === cn);
  eq('紧凑格式报价被识别为「今天的报价」', pos.isTodayQuote, true);
  eq('A股持仓计入今日盈亏', pos.dayChangeBase, 50);

  // 北交所 92 号段：必须先于「9 开头 = 沪市 B 股」判定
  eq('920xxx 归北交所', cnExchange('920001'), 'bj');
  eq('900xxx 仍归沪市 B 股', cnExchange('900001'), 'sh');

  // 陈旧估值不再标「盘中估值」：估值日期不是今天 → 落到收盘价固定
  const staleEst = priceStateOf({
    market: 'CN_FUND', priceMode: 'INTRADAY', isEstimate: 1,
    quoteDate: '2026-09-25 14:00:00', now: new Date('2026-09-29T06:00:00Z'),
  });
  eq('几天前的旧估值标「收盘价固定」', staleEst.key, PRICE_STATES.FIXED.key);
  const freshEst = priceStateOf({
    market: 'CN_FUND', priceMode: 'INTRADAY', isEstimate: 1,
    quoteDate: '2026-09-29 14:00:00', now: new Date('2026-09-29T06:00:00Z'),
  });
  eq('今天的估值仍标「盘中估值」', freshEst.key, PRICE_STATES.ESTIMATE.key);
}

// ============================================================
section('21 · 时间线按生效日重放（v1.7.22：T+N 确认日落后于其后的卖出 → 曲线假亏损）');
{
  reset();
  const id = newAsset('CN_FUND', '000002', '测试时间线');
  // 审计发现的经典乱序场景：已确认 200 份，9/21 再申购 100 份（T+1 → 9/22 确认），
  // 9/21 当天卖出 50 份老份额 —— BUY 的生效日(9/22)落在 SELL 的生效日(9/21)之后。
  addTransaction({ assetId: id, type: 'BUY', tradeDate: '2026-09-18', quantity: 200, price: 1.0, fee: 0 });  // 9/21 确认
  addTransaction({ assetId: id, type: 'BUY', tradeDate: '2026-09-21', quantity: 100, price: 1.1, fee: 0 });  // 9/22 确认
  addTransaction({ assetId: id, type: 'SELL', tradeDate: '2026-09-21', quantity: 50, price: 1.2, fee: 0 });  // 当天生效
  run(`INSERT INTO price_history (market,symbol,date,price) VALUES
      ('CN_FUND','000002','2026-09-18',1.00),
      ('CN_FUND','000002','2026-09-21',1.10),
      ('CN_FUND','000002','2026-09-22',1.20),
      ('CN_FUND','000002','2026-09-23',1.30)`);
  const curve = portfolioCurve(0);
  const pts = Object.fromEntries(curve.points.map((p) => [p.date, p]));
  // 旧实现按 trade_date 重放后快照乱序，二分查找在这些日期会查到错误份额（甚至 0）
  eq('9/21 市值 = 已确认 200 − 卖出 50 = 150 份 × 1.10', pts['2026-09-21'].value, 165);
  eq('9/22 市值 = 150 + 新确认 100 = 250 份 × 1.20', pts['2026-09-22'].value, 300);
  eq('9/23 市值 = 250 份 × 1.30', pts['2026-09-23'].value, 325);
  const position = computePositions().positions.find(p => p.assetId === id);
  eq('确认后持仓数量按生效顺序 = 250', position.quantity, 250);
  eq('后确认的申购不改变此前卖出的成本 = 260', position.cost, 260);
  eq('此前卖出实现收益 = 50 × (1.2 − 1) = 10', position.realized, 10);
  const available = currentQuantity(id);
  eq('卖出校验的可用持仓成本同口径', available.cost, 260);
  eq('卖出校验的已实现收益同口径', available.realized, 10);
}

// ============================================================
section('22 · 周/月投落在非交易日顺延成交（v1.7.22：此前被跳过或拿前一日价）');
{
  reset();
  const id = newAsset('CN_FUND', '000003', '测试顺延');
  // 2026-09-26 是中秋假期里的周六 —— 月投 26 日的期次应顺延到 9/28（周一）成交
  const p = createPlan({
    assetId: id, name: '月投26日', amount: 1000,
    frequency: 'MONTHLY', dayOfMonth: 26, startDate: '2026-08-26', mode: 'AUTO_RECORD',
  });
  eq('构造：9/26 是非交易日（周六+中秋假期）', isTradingDay('2026-09-26'), false);

  const resolve = (date) => (date === '2026-09-28'
    ? { price: 1.5, priceDate: '2026-09-28', source: '官方净值', exact: true }
    : null);
  resolve.has = () => false;
  resolve.hasAround = () => true;
  resolve.dates = ['2026-09-28'];
  resolve.latest = '2026-09-28';

  const r = executeOccurrence(get('SELECT * FROM dca_plans WHERE id = ?', p.id), '2026-09-26', {
    manual: true, resolve, allowApprox: false,
  });
  eq('顺延期次正常成交', r.status, 'SUCCESS');
  const txRow = get("SELECT trade_date, note FROM transactions WHERE dca_plan_id = ? AND type='BUY'", p.id);
  eq('流水按顺延后的成交日记账', txRow.trade_date, '2026-09-28');
  truthy('备注写明顺延', txRow.note.includes('顺延'), txRow.note);
  truthy('按成交日净值定价', r.price === 1.5, `price=${r.price}`);

  // 顺延期次不允许「就近」拿前一交易日的净值顶账
  const resolveNoExact = (date) => (date >= '2026-09-18'
    ? { price: 1.4, priceDate: '2026-09-18', source: '官方净值', exact: date === '2026-09-18' }
    : null);
  resolveNoExact.has = () => false;
  resolveNoExact.hasAround = () => true;
  resolveNoExact.dates = ['2026-09-18'];
  resolveNoExact.latest = '2026-09-18';
  const p2 = createPlan({
    assetId: id, name: '月投20日', amount: 500,
    frequency: 'MONTHLY', dayOfMonth: 26, startDate: '2026-08-26', mode: 'AUTO_RECORD',
  });
  const r2 = executeOccurrence(get('SELECT * FROM dca_plans WHERE id = ?', p2.id), '2026-09-26', {
    manual: true, resolve: resolveNoExact, allowApprox: true,
  });
  eq('成交日净值没出时不拿前一日价顶账', r2.status, 'AWAITING_NAV');

  // DAILY 期次在交易日的缺价不再被误判成「非交易日」直接作废（v1.7.22）
  const p3 = createPlan({
    assetId: id, name: '日投', amount: 10,
    frequency: 'DAILY', startDate: '2026-09-20', mode: 'AUTO_RECORD',
  });
  const r3 = executeOccurrence(get('SELECT * FROM dca_plans WHERE id = ?', p3.id), '2026-09-21', {
    manual: true, resolve: resolveNoExact, allowApprox: false,
  });
  eq('交易日的缺价挂「待确认」而不是跳过', r3.status, 'AWAITING_NAV');
}

// ============================================================
section('23 · 排期窗口保留最近 N 期（v1.7.22：跑过 2.4 年的 DAILY 计划不再静默停摆）');
{
  reset();
  const id = newAsset('CN_STOCK', '600100', '老计划');
  const p = createPlan({
    assetId: id, name: '从2020年起', amount: 100,
    frequency: 'DAILY', startDate: '2020-01-02', mode: 'AUTO_RECORD',
  });
  const raw = get('SELECT * FROM dca_plans WHERE id = ?', p.id);
  const occ = occurrencesUpTo(raw, '2026-09-29');
  eq('仍限制最多 600 期', occ.length, 600);
  eq('最近一期就是今天（不再从 2020 年开始截断）', occ[occ.length - 1], '2026-09-29');
  truthy('窗口覆盖近期期次', occ[0] > '2024-01-01', `first=${occ[0]}`);
  truthy('近期期次进入调度待办', dueOccurrences(raw).includes('2026-09-29'));
}

// ============================================================
section('24 · 备份恢复列名白名单 + replace 清理执行记录 + CSV 公式注入防护（v1.7.22）');
{
  reset();
  const id = newAsset('CN_STOCK', '600200', '安全测试');
  addTransaction({ assetId: id, type: 'BUY', tradeDate: '2026-09-01', quantity: 100, price: 10, fee: 1 });

  // 1) 备份里混入恶意列名 → 列名过滤后正常恢复，不注入、不报错
  const backup = exportBackup();
  const evilCol = "a) VALUES (1); DROP TABLE assets--";
  backup.tables.assets.forEach((r) => { r[evilCol] = 'x'; });
  const restored = restoreBackup(backup);
  eq('带恶意列名的备份仍可恢复', restored.restored.assets, 1);
  eq('恢复后数据完整', get('SELECT COUNT(*) AS n FROM assets').n, 1);
  eq('恢复后流水完整', get('SELECT COUNT(*) AS n FROM transactions').n, 1);

  // 2) replace 模式导入时，关联的定投执行记录被解绑而不是悬挂
  const p = createPlan({
    assetId: id, name: '替换测试', amount: 100,
    frequency: 'DAILY', startDate: '2026-09-02', mode: 'AUTO_RECORD',
  });
  run(
    `INSERT INTO dca_executions (plan_id, planned_date, executed_at, amount, status, transaction_id, message)
     VALUES (?,?,?,?,?,?,?)`,
    p.id, '2026-09-02', new Date().toISOString(), 100, 'SUCCESS',
    get("SELECT id FROM transactions WHERE asset_id = ? AND type='BUY'", id).id, '旧记录',
  );
  importPositions('market,symbol,name,quantity,avgCost,fee,tradeDate\nCN_STOCK,600200,安全测试,200,11,0,2026-09-15', { dryRun: false, mode: 'replace' });
  const exec = get('SELECT status, transaction_id FROM dca_executions WHERE plan_id = ?', p.id);
  eq('replace 后执行记录被置为已跳过', exec.status, 'SKIPPED');
  eq('replace 后执行记录不再悬挂流水引用', exec.transaction_id, null);
  eq('replace 后流水按导入数据重建', get('SELECT COUNT(*) AS n FROM transactions WHERE asset_id = ?', id).n, 1);

  // 3) 导出 CSV 对公式开头的名称加前导单引号
  reset();
  newAsset('CN_STOCK', '600300', "=HYPERLINK(\"https://evil.example\")");
  const csv = positionsCsv();
  truthy('公式开头的名称被中和', csv.includes("'=HYPERLINK"), csv.split('\n')[1]);
}

// ============================================================
section('25 · 通知中心（Telegram 配置归一 / 掩码 / 分发 / 定时守卫 · v1.8.3）');
{
  const {
    normalizeConfig, maskConfig, targetsFor, saveNotifyConfig, getNotifyConfig,
    formatTelegram, digestDue, notify, setTransportsForTests, notifyDcaRun, telegramChatIds,
    channelReady,
  } = await import('../src/notify.js');

  // 归一化：空配置回到默认值
  const def = normalizeConfig({});
  eq('默认配置覆盖全部14个类型', Object.keys(def.types).length, 14);
  truthy('额度策略变化提醒默认开启', def.types.quota_strategy.enabled);
  eq('默认 Telegram 未启用', def.channels.telegram.enabled, false);
  truthy('已删除第三号 QQ 通知渠道', !('qq' in def.channels));
  truthy('类型中不再配置第三号 QQ 通道', !('qq' in def.types.dca_result.channels));
  truthy('默认配置已移除微信渠道', !('wechat' in def.channels));
  eq('默认每日汇总关闭', def.types.daily_digest.enabled, false);
  eq('默认定投结果开启', def.types.dca_result.enabled, true);
  eq('默认持仓 5% 异动开启', def.types.position_move.thresholdPct, 5);
  eq('额度日报默认 08:00 开启', `${def.types.nasdaq_quota.enabled}:${def.types.nasdaq_quota.time}`, 'true:08:00');

  // 非法值清洗
  const cleaned = normalizeConfig({
    types: {
      daily_digest: { enabled: true, time: '9:5' },
      quote_error: { quietMinutes: 99999 },
      position_move: { thresholdPct: 0.1 },
      unknown_type: { enabled: true },
    },
  });
  eq('时间 9:5 归一为 09:05', cleaned.types.daily_digest.time, '09:05');
  eq('静默分钟夹到上限 1440', cleaned.types.quote_error.quietMinutes, 1440);
  eq('涨跌阈值夹到下限 0.5%', cleaned.types.position_move.thresholdPct, 0.5);
  truthy('未知类型被丢弃', !('unknown_type' in cleaned.types));

  // 旧版本残留的微信密钥首次读取即从 settings 中物理清除
  setSetting('notify_config', JSON.stringify({
    channels: { wechat: { enabled: true, appSecret: 'must-be-removed' } },
    types: { dca_result: { enabled: true, channels: { telegram: true, wechat: true } } },
  }));
  const migrated = getNotifyConfig();
  truthy('旧微信渠道读取后被丢弃', !('wechat' in migrated.channels));
  const storedAfterMigration = get('SELECT value FROM settings WHERE key = ?', 'notify_config')?.value || '';
  truthy('旧微信凭据已从数据库删除', !storedAfterMigration.includes('must-be-removed') && !storedAfterMigration.includes('wechat'));

  // 保存 + 密钥掩码
  saveNotifyConfig({ channels: { telegram: { enabled: true, botToken: '123456:ABCDEF', chatId: '424242' } } });
  const saved = getNotifyConfig();
  eq('Bot Token 已入库', saved.channels.telegram.botToken, '123456:ABCDEF');
  const masked = maskConfig(saved);
  eq('掩码只留尾 4 位', masked.channels.telegram.botToken, '••••CDEF');
  eq('掩码附带「已设置」标记', masked.channels.telegram.botTokenSet, true);
  eq('非密钥字段不掩码', masked.channels.telegram.chatId, '424242');

  // 渠道分发：类型总开关 + 渠道勾选 + 配置齐备性
  eq('配置齐备时目标只有 telegram', targetsFor(getNotifyConfig(), 'dca_result').join(','), 'telegram');
  saveNotifyConfig({ types: { dca_result: { enabled: false } } });
  eq('类型关闭后没有目标渠道', targetsFor(getNotifyConfig(), 'dca_result').length, 0);
  saveNotifyConfig({ types: { dca_result: { enabled: true, channels: { telegram: true } } } });
  eq('重新启用后恢复 Telegram 目标', targetsFor(getNotifyConfig(), 'dca_result').length, 1);

  // 注入 transport：真实分发 + 失败记录 + 日志落库
  const sent = [];
  setTransportsForTests({
    telegram: async (ch, title, lines) => { sent.push({ channel: 'telegram', title, lines }); },
  });
  const res = await notify('dca_result', { title: '定投「测试」执行 1 期成功', lines: ['2026-09-29 ✅ 已记账 10 份 @ 1.5'] });
  eq('telegram 发送成功', res.sent.includes('telegram'), true);
  eq('只写一条 Telegram 发送日志', get('SELECT COUNT(*) AS n FROM notify_log WHERE type = ?', 'dca_result').n, 1);
  saveNotifyConfig({ types: { settle_done: { enabled: false } } });
  eq('类型关闭时 notify 直接跳过', (await notify('settle_done', { title: 'x' })).skipped, true);

  // Retired QQ settings cannot be restored through old backups or config patches.
  saveNotifyConfig({channels:{qq:{enabled:true,accessToken:'must-not-return',groupId:'123456789'}}});
  truthy('旧 QQ 配置提交不会恢复已删除渠道', !('qq' in getNotifyConfig().channels));
  setSetting('notify_config',JSON.stringify({
    channels:{telegram:{enabled:true,botToken:'123456:ABCDEF',chatId:'424242'},qq:{enabled:true,accessToken:'must-remove-qq'}},
    types:{dca_result:{enabled:true,channels:{telegram:true,qq:true}}},
  }));
  run("INSERT INTO notify_log (created_at,type,channel,ok,detail,title) VALUES (?,?,?,?,?,?)",'2026-10-06T00:00:00Z','test','qq',1,'retired','retired');
  const retired=getNotifyConfig();
  truthy('旧 QQ 凭据从数据库物理删除', !get('SELECT value FROM settings WHERE key = ?', 'notify_config').value.includes('must-remove-qq'));
  truthy('其他通知密钥保持不变', retired.channels.telegram.botToken==='123456:ABCDEF');
  eq('已删除第三号 QQ 通知日志',get("SELECT COUNT(*) AS n FROM notify_log WHERE channel = 'qq'").n,0);

  // 格式化：Telegram HTML 转义
  truthy('Telegram 文本做 HTML 转义', formatTelegram('<b>A&B</b>', []).includes('&lt;b&gt;A&amp;B&lt;/b&gt;'));

  // Bot Token 在 URL 路径中必须保留冒号；编码成 %3A 会让 Telegram 识别失败
  const realFetch = globalThis.fetch;
  let telegramUrl = '';
  globalThis.fetch = async (url) => {
    telegramUrl = String(url);
    return new Response(JSON.stringify({ ok: true, result: [{ message: { chat: { id: 424242, first_name: '测试' } } }] }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    const chats = await telegramChatIds('123456:ABC_DEF-test');
    eq('Telegram Chat ID 可以解析', chats[0].id, '424242');
    truthy('Telegram Token 路径保留冒号', telegramUrl.includes('/bot123456:ABC_DEF-test/getUpdates'));
    truthy('Telegram Token 路径不再错误编码冒号', !telegramUrl.includes('%3A'));
  } finally {
    globalThis.fetch = realFetch;
  }

  // onlyFailures 门控：全成功不发摘要，失败才发
  saveNotifyConfig({ types: { dca_result: { onlyFailures: true } } });
  const before = sent.length;
  await notifyDcaRun([{ planId: 1, planName: '计划P', date: '2026-09-29', status: 'SUCCESS', quantity: 10, price: 1.5 }]);
  eq('onlyFailures 时全成功不推送', sent.length, before);
  await notifyDcaRun([{ planId: 1, planName: '计划P', date: '2026-09-29', status: 'FAILED', message: '不足以买入 1 手' }]);
  eq('有失败时照常推送', sent.length > before, true);
  const beforeSettlement = sent.length;
  await notifyDcaRun([{planId:1,planName:'未到确认日',date:'2026-09-29',status:'SUCCESS'}],
    [{planName:'未到确认日',date:'2026-09-29',quantity:10,price:1,settleDate:'2026-10-08',isConfirmed:false}]);
  eq('净值确定但未到确认日不发到账通知',sent.length,beforeSettlement);
  saveNotifyConfig({types:{settle_done:{enabled:true}}});
  const settleAsset=newAsset('CN_FUND','990777','确认通知测试');
  const settleTx=addTransaction({assetId:settleAsset,type:'BUY',tradeDate:'2026-09-29',settleDate:'2026-10-08',quantity:10,price:1});
  const beforeQueued=sent.length;
  await notifyDcaRun([],[{planName:'跨假期确认',date:'2026-09-29',transactionId:settleTx.id}]);
  eq('确认日未到仅保存提醒不推送',sent.length,beforeQueued);
  truthy('未来确认提醒持久保存',JSON.parse(getSettings().notify_settle_pending || '{}')[settleTx.id]);
  run("UPDATE transactions SET settle_date='2026-09-29' WHERE id=?",settleTx.id);
  await notifyDcaRun([]);
  eq('确认日期到达即使没有新定投也发送到账提醒',sent.length,beforeQueued+1);
  await notifyDcaRun([]);
  eq('重复扫描不重复发送到账提醒',sent.length,beforeQueued+1);

  // PENDING 有专属通知，不重复出现在结果摘要里
  const beforeDeferred = sent.length;
  await notifyDcaRun([{planId:2,planName:'休市期次',date:'2026-10-01',status:'DEFERRED',message:'顺延至2026-10-08'}]);
  eq('休市顺延不发送已执行或待确认通知',sent.length,beforeDeferred);
  const before2 = sent.length;
  await notifyDcaRun([{ planId: 2, planName: '计划Q', date: '2026-09-29', status: 'PENDING', message: '等待你确认后记账' }]);
  truthy('提醒确认有专属推送', sent.slice(before2).some((x) => x.title.includes('待确认')));

  // 每日汇总的时间守卫（纯函数）
  eq('未到推送时间不发', digestDue('19:59', '20:30', '', '2026-09-29'), false);
  eq('今天已发过不发', digestDue('20:31', '20:30', '2026-09-29', '2026-09-29'), false);
  eq('错过时点（昨天发的）会补发', digestDue('08:00', '20:30', '2026-09-28', '2026-09-29'), false);
  eq('到点且今天没发 → 发', digestDue('20:31', '20:30', '2026-09-28', '2026-09-29'), true);

  // 测试后清理：恢复默认 transport 之外的状态（测试库即抛，不影响其他段）
  setSetting('notify_config', '');
  setSetting('notify_digest_last', '');
}

// ============================================================
section('当日减仓、清仓、分红和手续费收益核对');
{
  reset();
  const day = toBeijingDateStr(), a = newAsset('CN_STOCK', '600002', '当日收益测试');
  addTransaction({assetId:a,type:'BUY',tradeDate:'2026-09-01',quantity:100,price:10});
  run(`INSERT INTO quotes_cache (market,symbol,name,price,prev_close,currency,quote_time,is_estimate,is_stale,source,updated_at) VALUES ('CN_STOCK','600002','测试',14,10,'CNY',?,0,0,'test',?)`, day, new Date().toISOString());
  addTransaction({assetId:a,type:'BUY',tradeDate:day,quantity:20,price:12});
  addTransaction({assetId:a,type:'SELL',tradeDate:day,quantity:20,price:13});
  eq('当日加仓后卖出：收益不重复按剩余份额计算', computeOverview().todayPnl, 420);
  eq('首页与今日明细百分比一致', computeOverview().todayPnlPct, computeToday().pct);
  addTransaction({assetId:a,type:'SELL',tradeDate:day,quantity:100,price:14,fee:5});
  eq('全部清仓仍计入今日已获收益和卖出手续费', computeOverview().todayPnl, 415);
  eq('全部清仓仍显示在今日收益明细', computeToday().items.length, 1);
  eq('全部清仓仍有合理的今日收益率', computeOverview().todayPnlPct, computeToday().pct);
  addTransaction({assetId:a,type:'DIVIDEND',tradeDate:day,amount:10});
  addTransaction({assetId:a,type:'FEE',tradeDate:day,amount:2});
  eq('当日分红与独立费用计入', computeOverview().todayPnl, 423);
  reset();
  const b = newAsset('CN_STOCK','600003','即时成交');
  addTransaction({assetId:b,type:'BUY',tradeDate:day,quantity:10,price:12});
  run('UPDATE transactions SET settle_date=NULL WHERE asset_id=?', b);
  run(`INSERT INTO quotes_cache (market,symbol,name,price,prev_close,currency,quote_time,is_estimate,is_stale,source,updated_at) VALUES ('CN_STOCK','600003','测试',14,10,'CNY',?,0,0,'test',?)`, day, new Date().toISOString());
  eq('无确认日期的即时买入仍按成交成本计收益', computeOverview().todayPnl, 20);
  const c = newAsset('CN_STOCK','600004','零收益清仓');
  addTransaction({assetId:c,type:'BUY',tradeDate:'2026-09-01',quantity:10,price:10});
  addTransaction({assetId:c,type:'SELL',tradeDate:day,quantity:10,price:10});
  run(`INSERT INTO quotes_cache (market,symbol,name,price,prev_close,currency,quote_time,is_estimate,is_stale,source,updated_at) VALUES ('CN_STOCK','600004','测试',10,10,'CNY',?,0,0,'test',?)`, day, new Date().toISOString());
  eq('零收益清仓资金仍计入组合当日收益率分母', computeOverview().todayPnlPct, 9.09);
  eq('零收益清仓交易仍显示在收益明细', computeToday().items.length, 2);
}
console.log(`\n${'─'.repeat(52)}`);
console.log(`  通过 ${pass} 项，失败 ${fail} 项`);
if (fail) {
  console.log('\n  失败明细：');
  for (const f of failures) console.log(`   · ${f}`);
}
console.log(`${'─'.repeat(52)}\n`);

try { rmSync(TMP_DB, { force: true }); rmSync(`${TMP_DB}-wal`, { force: true }); rmSync(`${TMP_DB}-shm`, { force: true }); } catch { /* ignore */ }
process.exit(fail ? 1 : 0);
