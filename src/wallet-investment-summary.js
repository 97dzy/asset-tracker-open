import {all} from './db.js';
import {awaitingNavPeriods} from './dca.js';
import {investmentRate} from './investment-funding.js';
import {round} from './util.js';

// Use the actual cash date when known. Older awaiting-NAV periods are paid
// according to the ledger; their effective application date is used instead.
export function dailyDcaOutflows(from,to) {
  const rows=all(`SELECT t.trade_date AS date,a.currency,SUM(t.amount) AS amount
    FROM transactions t JOIN assets a ON a.id=t.asset_id
    WHERE t.trade_date BETWEEN ? AND ? AND t.source='DCA' AND t.type='BUY'
      AND NOT EXISTS (SELECT 1 FROM wallet_movements m WHERE m.reference_type='investment' AND m.reference_id=CAST(t.id AS TEXT))
    GROUP BY t.trade_date,a.currency
    UNION ALL SELECT m.movement_date,'CNY',SUM(-m.delta_cents/100.0)
    FROM wallet_movements m JOIN transactions t ON t.id=CAST(m.reference_id AS INTEGER)
    WHERE m.reference_type='investment' AND m.movement_date BETWEEN ? AND ?
      AND t.source='DCA' AND t.type='BUY' GROUP BY m.movement_date
    UNION ALL SELECT movement_date,'CNY',SUM(-delta_cents/100.0) FROM wallet_movements
    WHERE reference_type='investment_dca' AND movement_date BETWEEN ? AND ? GROUP BY movement_date`,from,to,from,to,from,to);
  for(const pending of awaitingNavPeriods({withoutWalletDebit:true})) {
    if(!pending.calendarWarning && pending.date>=from && pending.date<=to && pending.grossAmount>0) {
      rows.push({date:pending.date,currency:pending.currency,amount:pending.grossAmount});
    }
  }
  const totals=new Map(),rates=new Map();
  for(const row of rows) {
    if(!rates.has(row.currency))rates.set(row.currency,investmentRate(row.currency));
    const rate=rates.get(row.currency);
    if(rate)totals.set(row.date,round((totals.get(row.date)||0)+row.amount*rate,2));
  }
  return totals;
}
