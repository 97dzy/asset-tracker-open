// Fund purchase receipts and executed DCA instructions are authoritative
// for cash. Share/NAV precision should not change a recorded debit.
const REVISION='fund_cash_amounts_v1';

const RECONCILE_DCA = `
WITH gross AS (
  SELECT e.transaction_id AS id, MAX(e.amount) AS debit
  FROM dca_executions e
  WHERE e.status='SUCCESS' AND e.transaction_id IS NOT NULL AND e.amount>0
  GROUP BY e.transaction_id HAVING COUNT(*)=1
)
UPDATE transactions AS t SET amount=g.debit
FROM gross g, assets a
WHERE t.id=g.id AND a.id=t.asset_id AND a.market='CN_FUND'
  AND t.type='BUY' AND t.source='DCA' AND g.debit>t.fee
  AND t.amount IS NOT g.debit`;

const RECONCILE_ORDERS = `
WITH gross AS (
  SELECT transaction_id AS id,MAX(asset_id) AS asset_id,MAX(gross_amount) AS debit
  FROM manual_fund_orders WHERE status='CONFIRMED' AND transaction_id IS NOT NULL
  GROUP BY transaction_id HAVING COUNT(*)=1
)
UPDATE transactions AS t SET amount=g.debit
FROM gross g, assets a
WHERE t.id=g.id AND t.asset_id=g.asset_id AND a.id=t.asset_id
  AND a.market='CN_FUND' AND t.type='BUY' AND g.debit>t.fee AND t.amount IS NOT g.debit`;

export function reconcileFundCashAmounts({get,run},{force=false}={}) {
  if(!force && get('SELECT value FROM meta WHERE key=?',REVISION)) return;
  run(RECONCILE_DCA);
  run(RECONCILE_ORDERS);
  run('INSERT OR IGNORE INTO meta(key,value) VALUES (?,?)',REVISION,'1');
}
