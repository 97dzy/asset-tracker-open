// Append-only, shared by local SQLite and Durable Object SQLite.
export const COLUMN_MIGRATIONS=[
  ['wallet_entries','account_pending','account_pending INTEGER NOT NULL DEFAULT 0'],
  ['manual_fund_orders','auto_confirm','auto_confirm INTEGER NOT NULL DEFAULT 1'],
  ['manual_fund_orders','fee_rate','fee_rate REAL'],
  ['manual_fund_orders','auto_message','auto_message TEXT'],
  ['manual_fund_orders','wallet_account_id','wallet_account_id TEXT'],
  ['dca_plans','wallet_account_id','wallet_account_id TEXT'],
  ['dca_plans','wallet_account_since','wallet_account_since TEXT'],
  ['assets','settle_days','settle_days INTEGER'],
  ['assets','price_mode','price_mode TEXT'],
  ['transactions','settle_date','settle_date TEXT'],
  ['dca_plans','paused_at','paused_at TEXT'],
  ['dca_plans','fee_rate','fee_rate REAL'],
  ['dca_executions','fee','fee REAL'],
  ['price_history','open','open REAL'],
  ['price_history','high','high REAL'],
  ['price_history','low','low REAL'],
  ['price_history','volume','volume REAL'],
  ['price_history','is_estimate','is_estimate INTEGER DEFAULT 0'],
];
export function migrateCloudColumns(sql){
  for(const [table,column,ddl] of COLUMN_MIGRATIONS){
    const columns=sql.exec(`PRAGMA table_info(${table})`).toArray();
    if(columns.length&&!columns.some(c=>c.name===column))sql.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`).toArray();
  }
}
