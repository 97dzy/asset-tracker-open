-- ============================================================
--  资产追踪站 · SQLite 表结构
--  设计原则：transactions 是唯一真相源，持仓与盈亏全部由流水推导
-- ============================================================

-- 资产标的
CREATE TABLE IF NOT EXISTS assets (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  market       TEXT    NOT NULL,           -- CN_FUND | CN_STOCK | HK_STOCK | US_STOCK | CRYPTO
  symbol       TEXT    NOT NULL,           -- 归一化代码：600519 / 00700 / AAPL / 161725 / BTC
  name         TEXT    NOT NULL,
  currency     TEXT    NOT NULL,           -- CNY | HKD | USD
  note         TEXT,
  -- 资产类别（纳斯达克100 / 科技 / 红利低波 / BTC / ETH …），NULL = 按名称自动推断
  category     TEXT,
  -- 结算周期与取价模式的手动覆盖（NULL = 按市场规则 + QDII 自动判定）
  settle_days  INTEGER,                    -- 份额确认 T+N（交易日）
  price_mode   TEXT,                       -- LIVE | INTRADAY | CLOSE_FIXED
  created_at   TEXT    NOT NULL,
  UNIQUE (market, symbol)
);

-- 交易流水（唯一真相源）
CREATE TABLE IF NOT EXISTS transactions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id     INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  type         TEXT    NOT NULL,           -- BUY | SELL | DIVIDEND | FEE
  trade_date   TEXT    NOT NULL,           -- YYYY-MM-DD
  settle_date  TEXT,                       -- 份额确认日（交易日顺延 T+N）；NULL 视为与 trade_date 同日的已确认
  quantity     REAL    NOT NULL DEFAULT 0,
  price        REAL    NOT NULL DEFAULT 0,
  fee          REAL    NOT NULL DEFAULT 0,
  amount       REAL    NOT NULL DEFAULT 0, -- 现金流绝对值（由类型决定方向）
  note         TEXT,
  source       TEXT    NOT NULL DEFAULT 'MANUAL',  -- MANUAL | DCA | IMPORT
  dca_plan_id  INTEGER,
  created_at   TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tx_asset ON transactions (asset_id, trade_date, id);
CREATE INDEX IF NOT EXISTS idx_tx_date  ON transactions (trade_date);
CREATE INDEX IF NOT EXISTS idx_tx_settle ON transactions (settle_date);

-- 手动场外基金申购：金额先记账，份额只在拿到平台实际确认数据后入流水。
CREATE TABLE IF NOT EXISTS manual_fund_orders (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id       INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  application_date TEXT NOT NULL,
  application_time TEXT NOT NULL,
  gross_amount   REAL NOT NULL,
  fee            REAL,
  status         TEXT NOT NULL CHECK (status IN ('APPLIED','DEDUCTED','CONFIRMED','CANCELLED')),
  trade_date     TEXT,
  settle_date    TEXT,
  transaction_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
  request_id     TEXT UNIQUE,
  request_payload TEXT,
  auto_confirm   INTEGER NOT NULL DEFAULT 1,
  fee_rate       REAL,
  auto_message   TEXT,
  wallet_account_id TEXT,
  note           TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_manual_fund_orders_asset ON manual_fund_orders(asset_id, application_date, id);

-- 定投计划
CREATE TABLE IF NOT EXISTS dca_plans (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id       INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  name           TEXT,
  amount         REAL    NOT NULL,          -- 每期投入金额（标的币种，扣款额）
  -- 每期申购费率（百分数，如 0.15 表示 0.15%）。NULL = 继承「设置」里的默认费率，0 = 明确免费。
  -- 手续费按「外扣法」算：手续费 = 金额 − 金额/(1+费率)，净申购额 = 金额/(1+费率)。
  -- 这是场外基金申购费的官方算法，比「金额 × 费率」更准。
  fee_rate       REAL,
  wallet_account_id TEXT,
  wallet_account_since TEXT,
  frequency      TEXT    NOT NULL,          -- DAILY | WEEKLY | MONTHLY
  weekday        INTEGER,                   -- WEEKLY: 0=周日 ... 6=周六
  day_of_month   INTEGER,                   -- MONTHLY: 1-31
  start_date     TEXT    NOT NULL,
  end_date       TEXT,
  status         TEXT    NOT NULL DEFAULT 'ACTIVE',       -- ACTIVE | PAUSED
  mode           TEXT    NOT NULL DEFAULT 'AUTO_RECORD',  -- AUTO_RECORD | REMIND
  next_run_at    TEXT,
  last_run_at    TEXT,
  paused_at      TEXT,                                     -- 暂停生效日：拦截「恢复时把暂停期间也补上」
  executed_count INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT    NOT NULL,
  updated_at     TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dca_due ON dca_plans (status, next_run_at);

-- 定投执行记录
CREATE TABLE IF NOT EXISTS dca_executions (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_id        INTEGER NOT NULL REFERENCES dca_plans(id) ON DELETE CASCADE,
  planned_date   TEXT    NOT NULL,
  executed_at    TEXT,
  amount         REAL,
  price          REAL,
  quantity       REAL,
  fee            REAL,                     -- 本期手续费（外扣法拆分结果）
  transaction_id INTEGER,
  status         TEXT    NOT NULL,          -- SUCCESS | PENDING | SKIPPED | FAILED
  message        TEXT,
  UNIQUE (plan_id, planned_date)
);
CREATE INDEX IF NOT EXISTS idx_dcaex_plan ON dca_executions (plan_id, planned_date DESC);

-- 定投金额变更历史
--   定投期内调整每期金额是常态（涨工资了就多投点），所以金额不能只存一个值。
--   解析规则：取 effective_from <= 该期日期 的最后一条；一条都没有就用 dca_plans.amount。
CREATE TABLE IF NOT EXISTS dca_amount_changes (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_id        INTEGER NOT NULL REFERENCES dca_plans(id) ON DELETE CASCADE,
  effective_from TEXT    NOT NULL,          -- 从这一天（含）起，每期金额改为 amount
  amount         REAL    NOT NULL,
  note           TEXT,
  created_at     TEXT    NOT NULL,
  UNIQUE (plan_id, effective_from)
);
CREATE INDEX IF NOT EXISTS idx_dcaamt_plan ON dca_amount_changes (plan_id, effective_from);

-- 行情缓存
CREATE TABLE IF NOT EXISTS quotes_cache (
  market     TEXT NOT NULL,
  symbol     TEXT NOT NULL,
  name       TEXT,
  price      REAL,
  prev_close REAL,
  change_amt REAL,
  change_pct REAL,
  high       REAL,
  low        REAL,
  currency   TEXT,
  quote_time TEXT,
  is_estimate INTEGER NOT NULL DEFAULT 0,   -- 1 = 盘中估值（基金），0 = 实价/官方净值
  is_stale    INTEGER NOT NULL DEFAULT 0,   -- 1 = 本次回源失败，沿用旧值
  source      TEXT,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (market, symbol)
);

-- 历史价格（日线，用于曲线）
CREATE TABLE IF NOT EXISTS price_history (
  market TEXT NOT NULL,
  symbol TEXT NOT NULL,
  date   TEXT NOT NULL,
  price  REAL NOT NULL,        -- 收盘价 / 净值
  open   REAL,                 -- 日 K 线开盘价（股票类才有，基金为 NULL）
  high   REAL,                 -- 最高价
  low    REAL,                 -- 最低价
  volume REAL,                 -- 成交量
  is_estimate INTEGER DEFAULT 0, -- 1 = 这天官方净值还没出、先用估值/估算顶着（定投结算会跳过它）
  PRIMARY KEY (market, symbol, date)
);

-- 组合每日快照（用于总资产曲线）
CREATE TABLE IF NOT EXISTS portfolio_snapshots (
  date        TEXT PRIMARY KEY,
  total_value REAL NOT NULL,
  total_cost  REAL NOT NULL,
  unrealized  REAL NOT NULL,
  realized    REAL NOT NULL,
  created_at  TEXT NOT NULL
);

-- 汇率缓存
CREATE TABLE IF NOT EXISTS fx_rates (
  base       TEXT NOT NULL,
  quote      TEXT NOT NULL,
  rate       REAL NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (base, quote)
);

-- 全局设置
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);

-- 元信息（schema 版本等）
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);

-- ============================================================
--  v1.8.0：通知中心（v1.8.2 起仅保留 Telegram，每类型独立板块）
--  只存「发送日志」；配置本身存 settings.notify_config（JSON）。
-- ============================================================
CREATE TABLE IF NOT EXISTS notify_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  type       TEXT NOT NULL,             -- 通知类型（dca_result / daily_digest / …）
  channel    TEXT NOT NULL,             -- 渠道（当前仅 telegram）
  ok         INTEGER NOT NULL DEFAULT 0,
  detail     TEXT,                      -- 成功/失败详情（错误信息截断到 300 字）
  title      TEXT
);

-- v1.8.2：微信渠道已移除，清除以前留下的微信发送记录。
DELETE FROM notify_log WHERE channel = 'wechat';
-- Retired group channel: remove only its logs on cloud and local startup.
DELETE FROM notify_log WHERE channel = 'qq';

-- v1.8.3：每天 08:00 的纳斯达克 100 基金申购额度快照。
CREATE TABLE IF NOT EXISTS fund_quota_history (
  quota_date      TEXT NOT NULL,
  code            TEXT NOT NULL,
  name            TEXT NOT NULL DEFAULT '',
  limit_label     TEXT NOT NULL,
  limit_value     REAL,
  announced_limit REAL,
  status          TEXT NOT NULL,
  raw_info        TEXT NOT NULL DEFAULT '',
  source          TEXT NOT NULL DEFAULT '',
  fetched_at      TEXT NOT NULL,
  PRIMARY KEY (quota_date, code)
);
CREATE INDEX IF NOT EXISTS idx_fund_quota_date ON fund_quota_history(quota_date DESC);

-- ============================================================
--  v1.7.12：旧版通知功能已整体移除，顺手把遗留的旧表清掉。
--  DROP TABLE IF EXISTS 是幂等的，重复执行无副作用，就留在这儿当清理用。
--  （notify_log 在 1.8.0 以全新结构重新启用，见上方建表语句）
-- ============================================================
DROP TABLE IF EXISTS notify_feed;
DROP TABLE IF EXISTS push_subscriptions;

CREATE INDEX IF NOT EXISTS idx_tx_dca_type ON transactions (dca_plan_id, type, trade_date);
CREATE INDEX IF NOT EXISTS idx_dcaex_date ON dca_executions (planned_date);
CREATE INDEX IF NOT EXISTS idx_dcaex_status_date ON dca_executions (status, planned_date);

-- ============================================================
--  我的钱包 · 记账与债务（v1.9.0）
--  与投资账本完全隔离：钱包的钱不进 assets/transactions，
--  收益核算也不会读到这里的任何一行。
-- ============================================================
CREATE TABLE IF NOT EXISTS wallet_entries (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  kind           TEXT    NOT NULL,           -- EXPENSE 支出 | INCOME 收入
  category       TEXT    NOT NULL,           -- 分类键（见 src/wallet.js 白名单）
  amount         REAL    NOT NULL,           -- 金额，恒为正数，方向由 kind 决定
  entry_date     TEXT    NOT NULL,           -- YYYY-MM-DD
  note           TEXT,
  created_at     TEXT    NOT NULL,
  account_pending INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_wallet_entries_date ON wallet_entries (entry_date);
CREATE INDEX IF NOT EXISTS idx_wallet_entries_pending ON wallet_entries(entry_date,id) WHERE account_pending=1;

CREATE TABLE IF NOT EXISTS wallet_debts (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  name           TEXT    NOT NULL,           -- 债务名 / 对方
  direction      TEXT    NOT NULL,           -- OWED 我欠别人 | LENT 别人欠我
  principal      REAL    NOT NULL,           -- 本金
  rate           REAL    NOT NULL DEFAULT 0, -- 年利率 %（可 0）
  paid           REAL    NOT NULL DEFAULT 0, -- 已还 / 已收
  start_date     TEXT    NOT NULL,
  due_date       TEXT,
  note           TEXT,
  status         TEXT    NOT NULL DEFAULT 'OPEN', -- OPEN | SETTLED
  created_at     TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS wallet_debt_payments (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  debt_id        INTEGER NOT NULL REFERENCES wallet_debts(id) ON DELETE CASCADE,
  amount         REAL    NOT NULL,
  pay_date       TEXT    NOT NULL,
  note           TEXT,
  created_at     TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wallet_debt_payments_debt ON wallet_debt_payments (debt_id, pay_date);

-- Wallet expansion: independent cash movements, installment schedules, benefits.
CREATE TABLE IF NOT EXISTS wallet_accounts (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, initialized_at TEXT, baseline_date TEXT
);
INSERT OR IGNORE INTO wallet_accounts(id,name) VALUES ('alipay','支付宝'),('wechat','微信'),('abc','银行账户 A'),('qhbank','银行账户 B'),('canteen','餐饮预付卡'),('huabei','支付宝花呗');
CREATE TABLE IF NOT EXISTS wallet_movements (
 id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL REFERENCES wallet_accounts(id), delta_cents INTEGER NOT NULL,
 movement_date TEXT NOT NULL, reference_type TEXT NOT NULL, reference_id TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,
 UNIQUE(account_id,reference_type,reference_id)
);
CREATE INDEX IF NOT EXISTS idx_wallet_movements_account ON wallet_movements(account_id,id);
CREATE INDEX IF NOT EXISTS idx_wallet_movements_reference ON wallet_movements(reference_type,reference_id);
CREATE INDEX IF NOT EXISTS idx_wallet_movements_type_day ON wallet_movements(reference_type,movement_date);
CREATE TABLE IF NOT EXISTS personal_finance_snapshots (
 date TEXT PRIMARY KEY, payload TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS wallet_statement_links (
 account_id TEXT NOT NULL REFERENCES wallet_accounts(id), fingerprint TEXT NOT NULL,
 target_kind TEXT NOT NULL, target_id INTEGER NOT NULL, created_at TEXT NOT NULL,
 PRIMARY KEY(account_id,fingerprint), UNIQUE(account_id,target_kind,target_id)
);
-- Keep wallet deductions in step with all transaction deletion paths, including cascades.
CREATE TRIGGER IF NOT EXISTS refund_deleted_investment AFTER DELETE ON transactions
BEGIN
  DELETE FROM wallet_movements WHERE reference_type='investment' AND reference_id=CAST(OLD.id AS TEXT);
END;
CREATE TRIGGER IF NOT EXISTS refund_deleted_application AFTER DELETE ON manual_fund_orders
BEGIN
  DELETE FROM wallet_movements WHERE reference_type='investment_order' AND reference_id=CAST(OLD.id AS TEXT);
END;
CREATE TRIGGER IF NOT EXISTS refund_cancelled_dca_cash AFTER UPDATE OF status ON dca_executions
WHEN NEW.status='SKIPPED' AND OLD.status<>'SKIPPED'
BEGIN
  DELETE FROM wallet_movements WHERE reference_type='investment_dca' AND reference_id=CAST(OLD.id AS TEXT);
END;
CREATE TRIGGER IF NOT EXISTS refund_deleted_dca_cash AFTER DELETE ON dca_executions
BEGIN
  DELETE FROM wallet_movements WHERE reference_type='investment_dca' AND reference_id=CAST(OLD.id AS TEXT);
END;
CREATE TABLE IF NOT EXISTS wallet_requests (
 request_key TEXT PRIMARY KEY, action TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT NOT NULL,created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS wallet_debt_terms (
 debt_id INTEGER PRIMARY KEY REFERENCES wallet_debts(id) ON DELETE CASCADE, installments INTEGER NOT NULL,first_due_date TEXT NOT NULL,fee_cents INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS wallet_installments (
 id INTEGER PRIMARY KEY AUTOINCREMENT,debt_id INTEGER NOT NULL REFERENCES wallet_debts(id) ON DELETE CASCADE,
 period_no INTEGER NOT NULL,due_date TEXT NOT NULL,principal_cents INTEGER NOT NULL,fee_cents INTEGER NOT NULL DEFAULT 0,UNIQUE(debt_id,period_no)
);
CREATE TABLE IF NOT EXISTS wallet_installment_allocations (
 payment_id INTEGER NOT NULL REFERENCES wallet_debt_payments(id) ON DELETE CASCADE,
 installment_id INTEGER NOT NULL REFERENCES wallet_installments(id) ON DELETE CASCADE,principal_cents INTEGER NOT NULL,PRIMARY KEY(payment_id,installment_id)
);
CREATE TABLE IF NOT EXISTS wallet_payment_extras (
 payment_id INTEGER PRIMARY KEY REFERENCES wallet_debt_payments(id) ON DELETE CASCADE,account_id TEXT REFERENCES wallet_accounts(id),fee_cents INTEGER NOT NULL DEFAULT 0,fee_entry_id INTEGER
);
CREATE TABLE IF NOT EXISTS wallet_benefit_plans (
 id INTEGER PRIMARY KEY AUTOINCREMENT,type TEXT NOT NULL,name TEXT NOT NULL,employee_cents INTEGER NOT NULL,employer_cents INTEGER NOT NULL,
 frequency TEXT NOT NULL DEFAULT 'MONTHLY',start_date TEXT NOT NULL,anchor_day INTEGER NOT NULL,next_due TEXT NOT NULL,
 mode TEXT NOT NULL DEFAULT 'PAYROLL',account_id TEXT REFERENCES wallet_accounts(id),status TEXT NOT NULL DEFAULT 'ACTIVE',created_at TEXT NOT NULL,updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wallet_benefit_due ON wallet_benefit_plans(status,next_due);
CREATE TABLE IF NOT EXISTS personal_belongings (
 id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,category TEXT NOT NULL,brand TEXT NOT NULL DEFAULT '',model TEXT NOT NULL DEFAULT '',
 purchase_date TEXT NOT NULL,price_cents INTEGER NOT NULL,resale_cents INTEGER,warranty_until TEXT,status TEXT NOT NULL DEFAULT 'USING',
 image_data TEXT NOT NULL DEFAULT '',details_json TEXT NOT NULL DEFAULT '{}',note TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS subscriptions (
 id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,price_cents INTEGER NOT NULL,cycle TEXT NOT NULL,
 due TEXT NOT NULL,anchor INTEGER NOT NULL,auto INTEGER NOT NULL,lead INTEGER NOT NULL,active INTEGER NOT NULL,note TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS subscription_reminders (
 subscription_id INTEGER REFERENCES subscriptions(id) ON DELETE CASCADE,due TEXT NOT NULL,
 PRIMARY KEY(subscription_id,due)
);
CREATE TABLE IF NOT EXISTS wallet_purchase_links (
 entry_id INTEGER PRIMARY KEY REFERENCES wallet_entries(id) ON DELETE CASCADE,
 belonging_id INTEGER REFERENCES personal_belongings(id) ON DELETE CASCADE,
 subscription_id INTEGER REFERENCES subscriptions(id) ON DELETE CASCADE,
 CHECK ((belonging_id IS NOT NULL) <> (subscription_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_wallet_purchase_subscription ON wallet_purchase_links(subscription_id);
CREATE TABLE IF NOT EXISTS wallet_benefit_payments (
 id INTEGER PRIMARY KEY AUTOINCREMENT,plan_id INTEGER NOT NULL REFERENCES wallet_benefit_plans(id),planned_date TEXT NOT NULL,
 employee_cents INTEGER NOT NULL,employer_cents INTEGER NOT NULL,mode TEXT NOT NULL,account_id TEXT REFERENCES wallet_accounts(id),
 status TEXT NOT NULL,message TEXT NOT NULL DEFAULT '',entry_id INTEGER,created_at TEXT NOT NULL,UNIQUE(plan_id,planned_date)
);

CREATE TABLE IF NOT EXISTS agent_devices(id TEXT PRIMARY KEY,secret_hash TEXT NOT NULL,token_hash TEXT NOT NULL,user_code TEXT UNIQUE NOT NULL,name TEXT NOT NULL,status TEXT NOT NULL,expires_at INTEGER NOT NULL,last_poll INTEGER NOT NULL DEFAULT 0,token_expires_at INTEGER);
CREATE TABLE IF NOT EXISTS agent_tokens(id TEXT PRIMARY KEY,name TEXT NOT NULL,token_hash TEXT UNIQUE NOT NULL,access TEXT NOT NULL,auth_epoch TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,last_used_at INTEGER);
CREATE TABLE IF NOT EXISTS agent_actions(id TEXT PRIMARY KEY,client_id TEXT NOT NULL,action TEXT NOT NULL,payload TEXT NOT NULL,expected TEXT,result TEXT,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS wallet_custom_categories (
 key TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('EXPENSE','INCOME')),
 group_key TEXT NOT NULL,group_label TEXT NOT NULL,sub_key TEXT NOT NULL,sub_label TEXT NOT NULL,
 label TEXT NOT NULL,created_at TEXT NOT NULL,UNIQUE(kind,group_key,sub_key,label)
);
