// ============================================================
//  导入 / 导出
//    · CSV 模板生成与下载
//    · 导入校验 + dryRun 预览
//    · JSON 全量备份与恢复
// ============================================================

import {reconcileFundCashAmounts} from './fund-cash-reconcile.js';
import { all, get, run, tx } from './db.js';
import { normalizeSymbol, guessMarket, MARKETS, looksLikeFund, PRICE_MODES } from './markets.js';
import { isCategoryKey } from './categories.js';
import { num, round, nowIso, toBeijingDateStr, toDateStr, isValidDateStr } from './util.js';
import { nextOccurrence } from './dca.js';
import { computePositions } from './accounting.js';
import {portableSettings} from './transfer-policy.js';

// ------------------------------------------------------------
//  CSV 基础
// ------------------------------------------------------------
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const src = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1; } else { inQuotes = false; }
      } else field += c;
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field); field = '';
    } else if (c === '\n') {
      row.push(field); field = '';
      if (row.some((v) => String(v).trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((v) => String(v).trim() !== '')) rows.push(row);
  return rows;
}

function csvEscape(v) {
  const s = v === null || v === undefined ? '' : String(v);
  // 公式注入防护：Excel / WPS 会把以 = + - @ 开头（含前导空白 / 制表符）的单元格当公式执行。
  // 资产名称是用户可控输入，导出前统一加前导单引号中和掉。
  const safe = /^\s*[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(headers, rows) {
  const lines = [headers.join(',')];
  for (const r of rows) lines.push(headers.map((h) => csvEscape(r[h])).join(','));
  return `\uFEFF${lines.join('\n')}\n`; // 带 BOM，Excel 打开不乱码
}

/** 把 CSV 转成对象数组（首行当表头，兼容中英文列名） */
function rowsToObjects(rows) {
  if (!rows.length) return [];
  const header = rows[0].map((h) => String(h).trim());
  const alias = {
    market: ['market', '市场', '类型', '类别'],
    symbol: ['symbol', 'code', '代码', '标的代码'],
    name: ['name', '名称', '标的名称'],
    quantity: ['quantity', 'qty', '数量', '持仓数量', '份额'],
    avgCost: ['avgcost', 'avg_cost', 'cost', '成本价', '平均成本', '持仓成本', '买入价'],
    fee: ['fee', '手续费', '费用'],
    tradeDate: ['tradedate', 'trade_date', 'date', '日期', '建仓日期', '交易日期'],
    note: ['note', '备注'],
    amount: ['amount', '金额', '每期金额', '定投金额'],
    frequency: ['frequency', '周期', '频率'],
    weekday: ['weekday', '星期', '周几'],
    dayOfMonth: ['dayofmonth', 'day_of_month', '每月日期', '定投日'],
    startDate: ['startdate', 'start_date', '开始日期', '定投开始日'],
    endDate: ['enddate', 'end_date', '结束日期'],
    status: ['status', '状态'],
    mode: ['mode', '模式', '执行方式'],
    currency: ['currency', '币种'],
  };
  const keyOf = {};
  for (const [std, names] of Object.entries(alias)) {
    const idx = header.findIndex((h) => names.includes(h.toLowerCase()) || names.includes(h));
    if (idx >= 0) keyOf[std] = idx;
  }
  return rows.slice(1).map((r) => {
    const o = {};
    for (const [std, idx] of Object.entries(keyOf)) o[std] = (r[idx] ?? '').trim();
    return o;
  });
}

// ------------------------------------------------------------
//  模板
// ------------------------------------------------------------
export const POSITION_HEADERS = ['market', 'symbol', 'name', 'quantity', 'avgCost', 'fee', 'tradeDate', 'note'];
export const DCA_HEADERS = ['market', 'symbol', 'name', 'amount', 'frequency', 'weekday', 'dayOfMonth', 'startDate', 'endDate', 'mode'];

export function positionTemplate() {
  return toCsv(POSITION_HEADERS, [
    { market: 'CN_STOCK', symbol: '600519', name: '贵州茅台', quantity: '100', avgCost: '1250.50', fee: '5', tradeDate: '2026-01-10', note: '初始建仓' },
    { market: 'CN_FUND', symbol: '161725', name: '招商中证白酒指数A', quantity: '3000', avgCost: '0.5283', fee: '0', tradeDate: '2026-02-15', note: '定投累计' },
    { market: 'HK_STOCK', symbol: '00700', name: '腾讯控股', quantity: '200', avgCost: '419.00', fee: '15', tradeDate: '2026-03-05', note: '' },
    { market: 'US_STOCK', symbol: 'AAPL', name: '苹果', quantity: '30', avgCost: '337.00', fee: '1', tradeDate: '2026-04-02', note: '' },
    { market: 'CRYPTO', symbol: 'BTC', name: 'Bitcoin', quantity: '0.15', avgCost: '80452', fee: '0', tradeDate: '2026-05-20', note: '' },
  ]);
}

export function dcaTemplate() {
  return toCsv(DCA_HEADERS, [
    { market: 'CN_FUND', symbol: '161725', name: '招商中证白酒指数A', amount: '1000', frequency: 'MONTHLY', weekday: '', dayOfMonth: '15', startDate: '2026-10-15', endDate: '', mode: 'AUTO_RECORD' },
    { market: 'US_STOCK', symbol: 'AAPL', name: '苹果', amount: '500', frequency: 'WEEKLY', weekday: '3', dayOfMonth: '', startDate: '2026-10-01', endDate: '', mode: 'AUTO_RECORD' },
    { market: 'CRYPTO', symbol: 'BTC', name: 'Bitcoin', amount: '200', frequency: 'DAILY', weekday: '', dayOfMonth: '', startDate: '2026-10-01', endDate: '2027-10-01', mode: 'AUTO_RECORD' },
  ]);
}

// ------------------------------------------------------------
//  资产查找 / 创建
// ------------------------------------------------------------
export function findOrCreateAsset(spec, { create = true } = {}) {
  let market = String(spec.market || '').trim().toUpperCase();
  let symbol = String(spec.symbol || '').trim();
  if (!market || !MARKETS[market]) {
    market = guessMarket(symbol) || '';
    if (market === 'CN_STOCK' && looksLikeFund(symbol)) market = 'CN_FUND';
  }
  if (!market || !MARKETS[market]) throw new Error(`无法识别标的 "${spec.symbol}" 的市场，请显式指定 market`);

  symbol = normalizeSymbol(market, symbol);
  if (!symbol) throw new Error(`标的代码 "${spec.symbol}" 不合法`);

  let asset = get('SELECT * FROM assets WHERE market = ? AND symbol = ?', market, symbol);
  if (asset) return { asset, created: false };
  if (!create) throw new Error(`标的不存在：${market} ${symbol}`);

  const name = String(spec.name || '').trim() || `${market} ${symbol}`;
  // 币种 / 结算周期 / 取价模式：与 PATCH /api/assets/:id 同一套校验。
  // 未知币种会被汇率兜底成 1:1（估值静默算错），越界的结算日会让确认日飘到天边。
  const KNOWN_CURRENCIES = new Set(['CNY', 'USD', 'HKD']);
  let currency = String(spec.currency || '').trim().toUpperCase() || MARKETS[market].currency;
  if (!KNOWN_CURRENCIES.has(currency)) currency = MARKETS[market].currency;
  let settleDays = spec.settleDays === null || spec.settleDays === undefined || spec.settleDays === ''
    ? null
    : Math.trunc(Number(spec.settleDays));
  if (settleDays !== null && !(Number.isFinite(settleDays) && settleDays >= 0 && settleDays <= 10)) settleDays = null;
  const priceMode = spec.priceMode && PRICE_MODES[String(spec.priceMode)] ? String(spec.priceMode) : null;
  const category = spec.category && isCategoryKey(spec.category) ? String(spec.category) : null;
  const info = run(
    `INSERT INTO assets (market, symbol, name, currency, note, category, settle_days, price_mode, created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    market, symbol, name, currency, spec.note ? String(spec.note) : null,
    category, Number.isFinite(settleDays) ? settleDays : null, priceMode, nowIso(),
  );
  asset = get('SELECT * FROM assets WHERE id = ?', Number(info.lastInsertRowid));
  return { asset, created: true };
}

// ------------------------------------------------------------
//  导入持仓
// ------------------------------------------------------------
/** 严格数字解析：空值返回 null，非数字直接报错（避免 "abc" 被静默当成 0） */
function strictNum(raw, label, { required = false, min = -Infinity } = {}) {
  const s = String(raw ?? '').trim().replace(/[,，¥$]/g, '');
  if (s === '') {
    if (required) throw new Error(`${label}不能为空`);
    return null;
  }
  const n = Number(s);
  if (!Number.isFinite(n)) throw new Error(`${label}「${raw}」不是有效数字`);
  if (n < min) throw new Error(`${label}不能小于 ${min}`);
  return n;
}

/**
 * @param {string} csvText
 * @param {{dryRun?:boolean, mode?:'merge'|'replace', tradeDate?:string, idempotencyKey?:string}} opts
 */
export function importPositions(csvText, opts = {}) {
  const { dryRun = true, mode = 'merge', tradeDate } = opts;
  const key = opts.idempotencyKey;
  if (key != null && (typeof key !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(key))) {
    throw new Error('idempotencyKey 必须为 1–128 位字母、数字、下划线或连字符');
  }
  // Explicit batch identity only: equal rows can be separate genuine purchases.
  const receiptKey = key == null ? null : `position_import:${key}`;
  const fingerprint = JSON.stringify([String(csvText), mode, tradeDate || null]);
  const replay = () => {
    if (!receiptKey) return null;
    const receipt = get('SELECT value FROM meta WHERE key=?', receiptKey);
    if (!receipt) return null;
    const stored = JSON.parse(receipt.value);
    if (stored.fingerprint !== fingerprint) throw new Error('该 idempotencyKey 已用于不同导入内容，请为新批次使用新标识');
    return {...stored.summary, transactions:0, newAssets:0, replayed:true, dryRun};
  };
  const prior = replay();
  if (prior) return prior;
  const objects = rowsToObjects(parseCsv(csvText));
  if (!objects.length) throw new Error('CSV 中没有可解析的数据行');

  const items = [];
  const errors = [];

  objects.forEach((o, i) => {
    const lineNo = i + 2;
    try {
      const quantity = strictNum(o.quantity, '数量', { required: true, min: 0 });
      const avgCost = strictNum(o.avgCost, '成本价', { required: true, min: 0 });
      const fee = strictNum(o.fee, '手续费', { min: 0 }) ?? 0;
      if (!(quantity > 0)) throw new Error('数量必须大于 0');

      let market = String(o.market || '').trim().toUpperCase();
      let symbol = String(o.symbol || '').trim();
      if (market && !MARKETS[market]) throw new Error(`未知市场：${market}`);
      if (!market) {
        market = guessMarket(symbol) || '';
        if (market === 'CN_STOCK' && looksLikeFund(symbol)) market = 'CN_FUND';
      }
      if (!market) throw new Error(`无法推断 "${symbol}" 的市场，请填写 market 列`);
      symbol = normalizeSymbol(market, symbol);
      if (!symbol) throw new Error('标的代码不合法');

      const td = String(o.tradeDate || tradeDate || toBeijingDateStr()).trim();
      if (!isValidDateStr(td)) throw new Error(`日期 "${o.tradeDate}" 格式应为 YYYY-MM-DD`);
      if (td > toBeijingDateStr()) throw new Error('持仓导入不能使用未来成交日期');

      const existing = get('SELECT * FROM assets WHERE market = ? AND symbol = ?', market, symbol);
      const existingTx = existing ? num(get('SELECT COUNT(*) AS n FROM transactions WHERE asset_id = ?', existing.id)?.n) : 0;

      items.push({
        lineNo,
        market,
        symbol,
        name: String(o.name || '').trim() || existing?.name || `${market} ${symbol}`,
        quantity: round(quantity, 10),
        avgCost: round(avgCost, 10),
        fee: round(fee, 4),
        tradeDate: td,
        note: String(o.note || '').trim(),
        action: existing ? 'add-transaction' : 'create-asset',
        assetId: existing?.id ?? null,
        existingTx,
        replacesExisting: mode === 'replace' && existingTx > 0,
      });
    } catch (e) {
      errors.push({ lineNo, message: e.message });
    }
  });

  const summary = {
    total: objects.length,
    valid: items.length,
    invalid: errors.length,
    newAssets: items.filter((i) => i.action === 'create-asset').length,
    transactions: items.length,
    mode,
    dryRun,
    errors,
    items,
    warnings: [],
  };

  if (mode === 'merge') {
    const blended = items.filter((i) => i.action === 'add-transaction');
    if (blended.length) {
      summary.warnings.push(
        `有 ${blended.length} 个标的已有历史流水，导入后成本价会按加权平均重新计算（不会覆盖原记录）`,
      );
    }
  }
  if (mode === 'replace') {
    const rep = items.filter((i) => i.replacesExisting);
    if (rep.length) summary.warnings.push(`有 ${rep.length} 个标的的历史流水将被清空后重建`);
  }

  if (dryRun) return summary;

  const result = tx(() => {
    const prior = replay();
    if (prior) return prior;
    // replace 模式下每个标的只清一次：同一标的在 CSV 里出现多行时，
    // 逐行 DELETE 会把前一行刚插入的流水删掉（静默丢数据）。
    const cleared = new Set();
    for (const it of items) {
      let asset = get('SELECT * FROM assets WHERE market = ? AND symbol = ?', it.market, it.symbol);
      if (!asset) {
        const created = findOrCreateAsset({ market: it.market, symbol: it.symbol, name: it.name });
        asset = created.asset;
      }
      if (mode === 'replace' && !cleared.has(asset.id)) {
        // 先解绑关联的定投执行记录 —— dca_executions 没有外键，
        // 直接删流水会留下「状态 SUCCESS 但流水已不存在」的悬挂记录，
        // 定投「已入账 N 期」与真实流水脱节（与 deleteTransaction 同一口径）。
        run(
          `UPDATE dca_executions
              SET transaction_id = NULL, status = 'SKIPPED', message = '关联流水已随导入（替换模式）清空'
            WHERE transaction_id IN (SELECT id FROM transactions WHERE asset_id = ?)`,
          asset.id,
        );
        run('DELETE FROM transactions WHERE asset_id = ?', asset.id);
        cleared.add(asset.id);
      }
      const amount = it.quantity * it.avgCost + it.fee;
      // 导入的是「既成事实的持仓」：份额此刻就在手里，直接按成交日记为已确认。
      // （若照 T+N 顺延，tradeDate 缺省为今天时确认日会落到未来，持仓反而进「在途」看不见。）
      const settleDate = it.tradeDate;
      run(
        `INSERT INTO transactions
           (asset_id, type, trade_date, settle_date, quantity, price, fee, amount, note, source, dca_plan_id, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,'IMPORT',NULL,?)`,
        asset.id, 'BUY', it.tradeDate, settleDate, it.quantity, it.avgCost, it.fee, round(amount, 6),
        it.note || '批量导入', nowIso(),
      );
    }
    if (receiptKey) run('INSERT INTO meta (key,value) VALUES (?,?)', receiptKey,
      JSON.stringify({fingerprint,summary:{...summary,dryRun:false}}));
    return null;
  });

  if (result) return result;
  summary.dryRun = false;
  return summary;
}

// ------------------------------------------------------------
//  导入定投计划
// ------------------------------------------------------------
const FREQ_MAP = {
  每日: 'DAILY', 每天: 'DAILY', 日: 'DAILY', DAILY: 'DAILY', D: 'DAILY',
  每周: 'WEEKLY', 周: 'WEEKLY', WEEKLY: 'WEEKLY', W: 'WEEKLY',
  每月: 'MONTHLY', 月: 'MONTHLY', MONTHLY: 'MONTHLY', M: 'MONTHLY',
};
const WD_MAP = {
  周日: 0, 周天: 0, 星期日: 0, 星期天: 0, 周日0: 0,
  周一: 1, 星期一: 1, 周二: 2, 星期二: 2, 周三: 3, 星期三: 3,
  周四: 4, 星期四: 4, 周五: 5, 星期五: 5, 周六: 6, 星期六: 6,
};
const MODE_MAP = {
  自动: 'AUTO_RECORD', 自动记账: 'AUTO_RECORD', AUTO_RECORD: 'AUTO_RECORD', AUTO: 'AUTO_RECORD',
  提醒: 'REMIND', 提醒确认: 'REMIND', REMIND: 'REMIND', MANUAL: 'REMIND',
};

function parseWeekday(v) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  if (/^[0-6]$/.test(s)) return Number(s);
  if (WD_MAP[s] != null) return WD_MAP[s];
  const m = /(?:周|星期)([一二三四五六日天])/.exec(s);
  if (m) return WD_MAP[`周${m[1]}`] ?? null;
  return null;
}

export function importDca(csvText, opts = {}) {
  const { dryRun = true } = opts;
  const objects = rowsToObjects(parseCsv(csvText));
  if (!objects.length) throw new Error('CSV 中没有可解析的数据行');

  const items = [];
  const errors = [];

  objects.forEach((o, i) => {
    const lineNo = i + 2;
    try {
      const amount = strictNum(o.amount, '每期金额', { required: true, min: 0 });
      if (!(amount > 0)) throw new Error('每期金额必须大于 0');

      let market = String(o.market || '').trim().toUpperCase();
      let symbol = String(o.symbol || '').trim();
      if (!market) {
        market = guessMarket(symbol) || '';
        if (market === 'CN_STOCK' && looksLikeFund(symbol)) market = 'CN_FUND';
      }
      if (!market || !MARKETS[market]) throw new Error(`无法识别 "${symbol}" 的市场`);
      symbol = normalizeSymbol(market, symbol);

      const rawFreq = String(o.frequency || '').trim();
      const frequency = FREQ_MAP[rawFreq.toUpperCase()] || FREQ_MAP[rawFreq];
      if (!frequency) throw new Error(`周期 "${rawFreq}" 无法识别，请填 每日/每周/每月`);

      const weekday = frequency === 'WEEKLY' ? parseWeekday(o.weekday) : null;
      if (frequency === 'WEEKLY' && weekday == null) throw new Error('每周定投必须填写 weekday 列（如 周一 或 1）');

      const startDate = String(o.startDate || toBeijingDateStr()).trim();
      if (!isValidDateStr(startDate)) throw new Error(`开始日期 "${o.startDate}" 格式应为 YYYY-MM-DD`);
      const endDate = String(o.endDate || '').trim();
      if (endDate && !isValidDateStr(endDate)) throw new Error(`结束日期 "${o.endDate}" 格式应为 YYYY-MM-DD`);

      let dayOfMonth = null;
      if (frequency === 'MONTHLY') {
        const d = strictNum(o.dayOfMonth, '每月日期', { min: 1 }) ?? new Date(startDate.replace(/-/g, '/')).getDate();
        if (!(d >= 1 && d <= 31)) throw new Error('每月日期应为 1 到 31');
        dayOfMonth = d;
      }

      const rawStatus = String(o.status || '').trim();
      const status = /暂停|PAUSED/i.test(rawStatus) ? 'PAUSED' : 'ACTIVE';
      const rawMode = String(o.mode || '').trim();
      const mode = MODE_MAP[rawMode.toUpperCase()] || MODE_MAP[rawMode] || 'AUTO_RECORD';

      const asset = get('SELECT * FROM assets WHERE market = ? AND symbol = ?', market, symbol);

      items.push({
        lineNo, market, symbol,
        name: String(o.name || '').trim() || asset?.name || `${market} ${symbol}`,
        amount: round(amount, 4), frequency, weekday, dayOfMonth,
        startDate, endDate: endDate || null, status, mode,
        assetId: asset?.id ?? null,
        createsAsset: !asset,
      });
    } catch (e) {
      errors.push({ lineNo, message: e.message });
    }
  });

  const summary = {
    total: objects.length,
    valid: items.length,
    invalid: errors.length,
    newAssets: items.filter((i) => i.createsAsset).length,
    plans: items.length,
    dryRun,
    errors,
    items,
    warnings: [],
  };
  if (summary.newAssets) summary.warnings.push(`有 ${summary.newAssets} 个标的尚不存在，导入时会自动创建`);

  if (dryRun) return summary;

  tx(() => {
    for (const it of items) {
      let asset = get('SELECT * FROM assets WHERE market = ? AND symbol = ?', it.market, it.symbol);
      if (!asset) asset = findOrCreateAsset({ market: it.market, symbol: it.symbol, name: it.name }).asset;

      const today = toBeijingDateStr();
      const scheduleLike = {
        frequency: it.frequency, weekday: it.weekday, day_of_month: it.dayOfMonth,
        start_date: it.startDate, end_date: it.endDate,
      };
      const from = today > it.startDate ? today : it.startDate;
      const nextRun = it.status === 'ACTIVE' ? nextOccurrence(scheduleLike, from) : null;
      const at = nowIso();

      run(
        `INSERT INTO dca_plans
           (asset_id, name, amount, frequency, weekday, day_of_month, start_date, end_date,
            status, mode, next_run_at, last_run_at, executed_count, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,NULL,0,?,?)`,
        asset.id, it.name, it.amount, it.frequency, it.weekday, it.dayOfMonth,
        it.startDate, it.endDate, it.status, it.mode, nextRun, at, at,
      );
    }
  });

  summary.dryRun = false;
  return summary;
}

// ------------------------------------------------------------
//  导出
// ------------------------------------------------------------
export function positionsCsv() {
  // 用核算内核的口径导出：旧的 `SUM(t.quantity)` 会把 SELL/ADJUST 的正数量一起加上
  // （买 100 卖 40 会导出 140），也不排除未确认的在途买入。
  const { positions } = computePositions();
  const rows = positions
    .map((p) => ({ market: p.market, symbol: p.symbol, name: p.name, quantity: p.quantity }))
    .sort((a, b) => (a.market === b.market
      ? String(a.symbol).localeCompare(String(b.symbol))
      : String(a.market).localeCompare(String(b.market))));
  return toCsv(['market', 'symbol', 'name', 'quantity'], rows);
}

export const BACKUP_TABLES = [
  'assets', 'transactions', 'manual_fund_orders', 'dca_plans', 'dca_amount_changes', 'dca_executions',
  'quotes_cache', 'price_history', 'portfolio_snapshots', 'fx_rates', 'settings', 'meta', 'fund_quota_history', 'notify_log',
];

/** 备份里必须剔除的敏感设置 */
// Keep transport secrets local to each installation, including older imports.

const WALLET_BACKUP_TABLES=['wallet_entries','wallet_debts','wallet_debt_payments'];
const WALLET_FINANCE_TABLES=['wallet_accounts','wallet_movements','wallet_requests','wallet_debt_terms','wallet_installments','wallet_installment_allocations','wallet_payment_extras','wallet_benefit_plans','wallet_benefit_payments'];
export function exportBackup() {
  const data = {};
  for (const t of [...BACKUP_TABLES,...WALLET_BACKUP_TABLES,...WALLET_FINANCE_TABLES,'personal_belongings','subscriptions','subscription_reminders','wallet_purchase_links','wallet_custom_categories','wallet_statement_links','personal_finance_snapshots']) {
    let rows = all(`SELECT * FROM ${t}`);
    // settings 表存着会话签名密钥：备份文件是会离开本机的东西，
    // 让它带着 auth_secret 到处跑等于把「伪造会话」的钥匙一并送出去。
    // 密钥本身就是按需随机生成的，恢复后会重新生成，不影响使用。
    // 口令哈希保留 —— 否则恢复后密码凭空消失，等于悄悄把门打开。
    if (t === 'settings') rows = portableSettings(rows);
    if (t === 'notify_log') rows = rows.filter(row=>row.type!=='life_reminder');
    if (t === 'meta') rows = rows.filter(row => !String(row.key).startsWith('position_import:') && row.key !== 'auth_login_attempts');
    data[t] = rows;
  }
  return {
    format: 'asset-tracker-backup',
    version: 1,
    exportedAt: nowIso(),
    tables: data,
  };
}

export function restoreBackup(payload,{preserveAuth=!!globalThis.__ASSET_TRACKER_DB_ADAPTER__}={}) {
  if (!payload || payload.format !== 'asset-tracker-backup') {
    throw new Error('备份文件格式不正确');
  }
  const tables = payload.tables || {};
  const walletPresent=WALLET_BACKUP_TABLES.some(t=>Object.hasOwn(tables,t));
  if(walletPresent&&!WALLET_BACKUP_TABLES.every(t=>Array.isArray(tables[t])))throw new Error('钱包备份不完整，未修改任何数据');
  const financePresent=WALLET_FINANCE_TABLES.some(t=>Object.hasOwn(tables,t));
  if(financePresent&&(!walletPresent||!WALLET_FINANCE_TABLES.every(t=>Array.isArray(tables[t]))))throw new Error('钱包资金备份不完整，未修改任何数据');
  if(financePresent&&!['alipay','wechat','abc','qhbank'].every(id=>tables.wallet_accounts.some(a=>a.id===id)))throw new Error('资金账户备份缺少必要账户，未修改任何数据');
  if(walletPresent&&!financePresent){
    const active=get('SELECT COUNT(*) AS n FROM wallet_accounts WHERE initialized_at IS NOT NULL').n||WALLET_FINANCE_TABLES.filter(t=>!['wallet_accounts','wallet_requests'].includes(t)).some(t=>get('SELECT COUNT(*) AS n FROM '+t).n);
    if(active)throw new Error('旧备份缺少资金账户、分期和缴费数据，不能覆盖现有钱包，请使用完整备份');
  }
  const customPresent=Object.hasOwn(tables,'wallet_custom_categories');
  if(customPresent&&!Array.isArray(tables.wallet_custom_categories))throw Error('自定义分类备份不完整');
  const availableCustom=new Set((customPresent?tables.wallet_custom_categories:all('SELECT key FROM wallet_custom_categories')).map(x=>x.key));
  if(walletPresent&&tables.wallet_entries.some(x=>String(x.category).startsWith('custom_')&&!availableCustom.has(x.category)))throw Error('备份缺少账单引用的自定义分类');
  const belongingsPresent=Object.hasOwn(tables,'personal_belongings');
  if(belongingsPresent&&!Array.isArray(tables.personal_belongings))throw Error('物品备份格式不正确');
  const subscriptionTables=['subscriptions','subscription_reminders'];
  const subscriptionsPresent=subscriptionTables.some(t=>Object.hasOwn(tables,t));
  if(subscriptionsPresent&&!subscriptionTables.every(t=>Array.isArray(tables[t])))throw Error('订阅备份不完整');
  const linksPresent=Object.hasOwn(tables,'wallet_purchase_links');
  if(linksPresent&&(!Array.isArray(tables.wallet_purchase_links)||(tables.wallet_purchase_links.length>0&&(!walletPresent||!belongingsPresent||!subscriptionsPresent))))throw Error('购买关联备份不完整');
  if(Object.hasOwn(tables,'wallet_statement_links')&&(!financePresent||!Array.isArray(tables.wallet_statement_links)))throw Error('对账关联备份不完整');
  if(Object.hasOwn(tables,'personal_finance_snapshots')&&!Array.isArray(tables.personal_finance_snapshots))throw Error('净资产快照备份不完整');
  const restoreTables=[...BACKUP_TABLES,...(walletPresent?WALLET_BACKUP_TABLES:[]),...(financePresent?WALLET_FINANCE_TABLES:[]),...(belongingsPresent?['personal_belongings']:[]),...(subscriptionsPresent?subscriptionTables:[]),...(linksPresent?['wallet_purchase_links']:[]),...(customPresent?['wallet_custom_categories']:[]),...(walletPresent?['wallet_statement_links']:[]),'personal_finance_snapshots'];
  const stats = {};
  const localAi=all("SELECT key,value FROM settings WHERE (key LIKE 'life_ai_%' OR key LIKE 'ai_%')");
  const localNotify=get("SELECT value FROM settings WHERE key='notify_config'")?.value;
  const localAuth=preserveAuth?all("SELECT key,value FROM settings WHERE key IN ('auth_enabled','auth_password_hash','auth_secret')"):[];
  if(preserveAuth&&(!localAuth.some(r=>r.key==='auth_enabled'&&r.value==='1')||!localAuth.some(r=>r.key==='auth_password_hash'&&r.value)))throw new Error('云端恢复前必须先配置登录保护');
  tx(() => {
    if(walletPresent&&!financePresent)run('DELETE FROM wallet_requests');
    for (const t of [...restoreTables].reverse()) run(`DELETE FROM ${t}`);
    for (const t of restoreTables) {
      let rows = Array.isArray(tables[t]) ? tables[t] : [];
      if(t==='settings')rows=portableSettings(rows);
      if(t==='notify_log')rows=rows.filter(row=>row.type!=='life_reminder');
      // A restored ledger starts a new import retry scope.
      if(t==='meta')rows=rows.filter(row=>!String(row.key).startsWith('position_import:') && row.key !== 'auth_login_attempts');
      if (!rows.length) { stats[t] = 0; continue; }
      // 列名白名单：备份 JSON 是外部输入，把 Object.keys 直接拼进 SQL
      // 等于把一条可构造的语句接进数据库 —— 只认表里真实存在的列，其余丢弃。
      const tableCols = new Set(all(`PRAGMA table_info(${t})`).map((c) => c.name));
      const keys = [];
      for (const row of rows) {
        for (const k of Object.keys(row)) {
          if (tableCols.has(k) && !keys.includes(k)) keys.push(k);
        }
      }
      if (!keys.length) { stats[t] = 0; continue; }
      const sql = `INSERT INTO ${t} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`;
      for (const row of rows) run(sql, ...keys.map((c) => (row[c] === undefined ? null : row[c])));
      stats[t] = rows.length;
    }
    run("INSERT OR IGNORE INTO wallet_accounts(id,name) VALUES ('canteen','餐饮预付卡'),('huabei','支付宝花呗')");
    reconcileFundCashAmounts({get,run},{force:true});
    if(localNotify)run("INSERT OR REPLACE INTO settings(key,value) VALUES('notify_config',?)",localNotify);
    for(const row of localAi)run('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)',row.key,row.value);
    for(const row of localAuth)run('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)',row.key,row.value);
  });
  return { restored: stats };
}
