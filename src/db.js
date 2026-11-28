// ============================================================
//  数据层（本地 SQLite）
//    · 用 node:sqlite 连接、建表、语句缓存、事务 helper
//      （需 --experimental-sqlite）
//  对上层统一暴露 all/get/run/value/tx 等同步接口。
// ============================================================

import { fixAutoSettleDates } from './settle-fix.js';
import {COLUMN_MIGRATIONS} from './db-migrations.js';
import {reconcileFundCashAmounts} from './fund-cash-reconcile.js';

// ------------------------------------------------------------
//  设置（migrate 依赖，须先于迁移逻辑定义）
// ------------------------------------------------------------
const DEFAULT_SETTINGS = {
  base_currency: 'CNY',
  dca_auto_execute: '1',
  quote_refresh_ms: '30000',
  demo_data: '0',
  // 登录保护：默认关闭，在「设置 → 安全」里设置密码后自动开启
  auth_enabled: '0',
  // 定投默认申购费率（%，0.15 表示 0.15%）。计划没单独设费率时用它，外扣法。
  dca_default_fee_rate: '0',
};

export let ROOT = null;
export let DATA_DIR = null;
export let DB_FILE = null;

let localExistsSync = null;
let dbLocal = null;
let allImpl = null;
let getImpl = null;
let runImpl = null;
let valueImpl = null;
let txImpl = null;

const cloudAdapter = globalThis.__ASSET_TRACKER_DB_ADAPTER__ || null;

if (cloudAdapter) {
  ROOT = '/cloud';
  DATA_DIR = '/cloud/data';
  DB_FILE = '/cloud/data/tracker.db';
  localExistsSync = () => false;
  allImpl = cloudAdapter.all;
  getImpl = cloudAdapter.get;
  runImpl = cloudAdapter.run;
  valueImpl = cloudAdapter.value;
  txImpl = cloudAdapter.tx;
} else {
  const { DatabaseSync } = await import('node:sqlite');
  const fsMod = await import('node:fs');
  const { mkdirSync, readFileSync } = fsMod;
  localExistsSync = fsMod.existsSync;
  const { dirname, join, resolve } = await import('node:path');
  const { fileURLToPath } = await import('node:url');

  const __dirname = dirname(fileURLToPath(import.meta.url));
  ROOT = join(__dirname, '..');
  DATA_DIR = join(ROOT, 'data');
  // 允许用环境变量指定数据库文件（自测时用临时库，避免污染真实数据）
  DB_FILE = process.env.TRACKER_DB
    ? resolve(process.env.TRACKER_DB)
    : join(DATA_DIR, 'tracker.db');

  mkdirSync(dirname(DB_FILE), { recursive: true });

  dbLocal = new DatabaseSync(DB_FILE);

  dbLocal.exec('PRAGMA journal_mode = WAL;');
  dbLocal.exec('PRAGMA foreign_keys = ON;');
  dbLocal.exec('PRAGMA busy_timeout = 5000;');

  const SCHEMA_VERSION = '6';

  /**
   * 老库补列。schema.sql 里的 CREATE TABLE IF NOT EXISTS 不会给已存在的表加列，
   * 所以结构性新增字段必须显式 ALTER 一次。表还不存在时直接跳过（交给 schema.sql 建全）。
   */
  function ensureColumn(table, column, ddl) {
    const cols = dbLocal.prepare(`PRAGMA table_info(${table})`).all();
    if (!cols.length) return false;                          // 表还不存在
    if (cols.some((c) => c.name === column)) return false;   // 已有该列
    dbLocal.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    return true;
  }

  function migrate() {
    // 1) 先补列，否则后面的 CREATE INDEX idx_tx_settle 会因为缺列而失败
    for (const [table, column, ddl] of COLUMN_MIGRATIONS) {
      try { ensureColumn(table, column, ddl); } catch { /* 表不存在，忽略 */ }
    }

    // 2) 建表 / 建索引
    const schema = readFileSync(join(__dirname, 'schema.sql'), 'utf8');
    dbLocal.exec(schema);
    tx(() => reconcileFundCashAmounts({get,run}));

    // 3) 历史流水视为「已完成确认」——它们的份额早就到账了，不该被 T+N 卡住
    dbLocal.exec('UPDATE transactions SET settle_date = trade_date WHERE settle_date IS NULL');

    // 3b) 修正「确认日只跳周末」时期算错的历史确认日：
    //     假期前后的申购曾被提前确认（9/24 申购被算成 9/25 确认，而 9/25 是中秋休市）。
    //     只改系统自动写下的那些 —— 判据是「库里的值 == 旧算法结果」。
    try {
      const fixed = fixAutoSettleDates({ all, run });
      if (fixed.length) {
        console.log(`[migrate] 修正 ${fixed.length} 笔假期确认日：${fixed.map((f) => `#${f.id} ${f.from}→${f.to}`).join('，')}`);
      }
    } catch { /* 表还没建全时忽略 */ }

    // 4) 计价货币固定为人民币（需求约束，不是默认值）
    dbLocal.exec("UPDATE settings SET value = 'CNY' WHERE key = 'base_currency'");

    const row = get('SELECT value FROM meta WHERE key = ?', 'schema_version');
    if (!row) {
      run('INSERT INTO meta (key, value) VALUES (?, ?)', 'schema_version', SCHEMA_VERSION);
    } else if (row.value !== SCHEMA_VERSION) {
      run('UPDATE meta SET value = ? WHERE key = ?', SCHEMA_VERSION, 'schema_version');
    }
    ensureDefaultSettings();
  }

  // ------------------------------------------------------------
  //  语句缓存
  // ------------------------------------------------------------
  const stmtCache = new Map();

  function stmt(sql) {
    let s = stmtCache.get(sql);
    if (!s) {
      s = dbLocal.prepare(sql);
      stmtCache.set(sql, s);
    }
    return s;
  }

  allImpl = (sql, ...params) => stmt(sql).all(...params);
  getImpl = (sql, ...params) => stmt(sql).get(...params) ?? null;
  runImpl = (sql, ...params) => stmt(sql).run(...params);
  valueImpl = (sql, ...params) => {
    const row = get(sql, ...params);
    if (!row) return null;
    return Object.values(row)[0] ?? null;
  };
  let transactionDepth = 0;
  let transactionSequence = 0;
  txImpl = (fn) => {
    const nested = transactionDepth > 0;
    const savepoint = 'tracker_tx_' + (++transactionSequence);
    dbLocal.exec(nested ? `SAVEPOINT ${savepoint}` : 'BEGIN');
    transactionDepth++;
    try {
      const result = fn();
      if (result && typeof result.then === 'function') throw new Error('数据库事务必须同步完成');
      dbLocal.exec(nested ? `RELEASE ${savepoint}` : 'COMMIT');
      return result;
    } catch (e) {
      try {
        if (nested) dbLocal.exec(`ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
        else dbLocal.exec('ROLLBACK');
      } catch { /* preserve original error */ }
      throw e;
    } finally {
      transactionDepth--;
    }
  };

  migrate();
}

// ------------------------------------------------------------
//  统一接口
// ------------------------------------------------------------

/** 查询多行 */
export function all(sql, ...params) {
  return allImpl(sql, ...params);
}

/** 查询单行 */
export function get(sql, ...params) {
  return getImpl(sql, ...params);
}

/** 执行写入，返回 { changes, lastInsertRowid } */
export function run(sql, ...params) {
  return runImpl(sql, ...params);
}

/** 取单值 */
export function value(sql, ...params) {
  return valueImpl(sql, ...params);
}

/** 事务包装 */
export function tx(fn) {
  return txImpl(fn);
}

// ------------------------------------------------------------
//  设置读写（引擎无关，走统一接口）
// ------------------------------------------------------------

function ensureDefaultSettings() {
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    const exists = get('SELECT 1 AS x FROM settings WHERE key = ?', k);
    if (!exists) run('INSERT INTO settings (key, value) VALUES (?, ?)', k, v);
  }
}

export function getSettings() {
  const rows = all('SELECT key, value FROM settings');
  const out = { ...DEFAULT_SETTINGS };
  for (const r of rows) out[r.key] = r.value;
  return out;
}

export function setSetting(key, value) {
  run(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key,
    String(value),
  );
}

export function setSettings(obj) {
  tx(() => {
    for (const [k, v] of Object.entries(obj || {})) setSetting(k, v);
  });
}

export function existsSync(p) {
  return localExistsSync ? localExistsSync(p) : false;
}

export { dbLocal as db };
