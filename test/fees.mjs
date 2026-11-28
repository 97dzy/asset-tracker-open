// Fee accounting regressions: isolated database, fake clock, no external writes.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
process.env.TRACKER_DB = join(mkdtempSync(join(tmpdir(), 'tracker-fees-')), 'test.db');
const NativeDate = Date;
let clock = '2026-09-28T06:00:00Z';
globalThis.Date = class extends NativeDate {
  constructor(...args) { super(...(args.length ? args : [clock])); }
  static now() { return new NativeDate(clock).getTime(); }
};
globalThis.fetch = async () => { throw new Error('External requests forbidden'); };
const { run, get } = await import('../src/db.js');
const { addTransaction, computeOverview, pendingDetails } = await import('../src/accounting.js');
const { createPlan, executeOccurrence, awaitingNavPeriods, dcaSummary } = await import('../src/dca.js');
const { handleApi } = await import('../src/api.js');
let checks = 0;
function eq(actual, expected, label) { assert.equal(actual, expected, label); checks++; }
async function api(path) {
  let body;
  const res = { writeHead() {}, end(raw) { body = JSON.parse(raw); } };
  await handleApi({ method: 'GET', headers: {} }, res, new URL(path, 'http://isolated.test'));
  return body;
}
function asset(symbol) {
  const id = Number(run('INSERT INTO assets (market,symbol,name,currency,created_at) VALUES (?,?,?,?,?)', 'CN_FUND', symbol, 'Fee regression', 'CNY', new Date().toISOString()).lastInsertRowid);
  run("INSERT INTO quotes_cache(market,symbol,name,price,prev_close,currency,quote_time,updated_at,is_stale,is_estimate) VALUES ('CN_FUND',?,'Fee regression',1,1,'CNY','2026-09-28',?,0,0)", symbol, new Date().toISOString());
  return id;
}
const manual = asset('990981');
addTransaction({ assetId: manual, type: 'BUY', quantity: 98, price: 1, fee: 2, tradeDate: '2026-09-28', settleDate: '2026-09-29' });
let ov = await api('/api/overview');
eq(ov.pendingValue, 98, 'Unconfirmed assets exclude fee');
eq(ov.netWorth, 98, 'Total assets exclude fee');
eq(ov.totalValue, 0, 'Pending shares are not confirmed holdings');
eq(ov.totalPnl, -2, 'Pending fee is a loss');
eq(ov.fees, 2, 'Fee reported once');
eq(pendingDetails().items[0].grossAmountBase, 100, 'Actual debit preserved');
eq(pendingDetails().items[0].amountBase, 98, 'Detail shows net subscription');
clock = '2026-09-29T06:00:00Z';
ov = await api('/api/overview');
eq(ov.pendingValue, 0, 'Settled no longer pending');
eq(ov.totalValue, 98, 'Settled market value excludes fee');
eq(ov.netWorth, 98, 'Settlement does not create phantom assets');
eq(ov.totalPnl, -2, 'Settlement does not double deduct fee');
eq(ov.fees, 2, 'Settlement does not double count fee');
eq(ov.totalCost, 100, 'Cost retains actual debit including fee');
const fund = asset('990982');
const plan = createPlan({ assetId: fund, amount: 100, feeRate: 2, frequency: 'DAILY', startDate: '2026-09-29', mode: 'AUTO_RECORD' });
const rawPlan = () => get('SELECT * FROM dca_plans WHERE id=?', plan.id);
eq(executeOccurrence(rawPlan(), '2026-09-29').status, 'AWAITING_NAV', 'No matching NAV awaits confirmation');
let wait = awaitingNavPeriods()[0];
eq(wait.grossAmount, 100, 'DCA stores gross debit');
eq(wait.amountBase, 98.04, 'DCA pending is net of subscription fee');
eq(wait.feeBase, 1.96, 'DCA fee derived from inclusive debit');
eq(wait.feeEstimated, false, 'New DCA freezes actual fee snapshot');
ov = await api('/api/overview');
eq(ov.netWorth, 196.04, 'Mixed pending and confirmed assets exclude fees');
eq(ov.totalPnl, -3.96, 'Both subscription fees recognized as loss');
eq(ov.fees, 3.96, 'Combined fee total');
const dash = await api('/api/dashboard');
for (const field of ['netWorth', 'confirmValue', 'fees', 'totalPnl']) eq(dash.overview[field], ov[field], 'Dashboard consistency ' + field);
let pending = await api('/api/pending');
eq(pending.totalAmountBase, 98.04, 'Pending API net total');
eq(pending.items[0].floatingPnlBase, -1.96, 'Awaiting NAV detail shows fee loss');
eq(dcaSummary().awaitingAmount, 98.04, 'DCA summary net amount');
eq(dcaSummary().todayAwaitingAmount, 98.04, 'Today pending amount excludes fee');
run('UPDATE dca_plans SET fee_rate=10,amount=200 WHERE id=?', plan.id);
executeOccurrence(rawPlan(), '2026-09-29');
wait = awaitingNavPeriods()[0];
eq(wait.amountBase, 98.04, 'Changing plan does not alter pending net subscription');
eq(wait.grossAmount, 100, 'Changing plan does not alter prior debit');
run("INSERT INTO price_history(market,symbol,date,price) VALUES ('CN_FUND','990982','2026-09-29',1)");
eq(executeOccurrence(rawPlan(), '2026-09-29', { price: 1, priceDate: '2026-09-29' }).status, 'SUCCESS', 'Published NAV books frozen subscription');
const booked = get('SELECT fee,amount FROM transactions WHERE dca_plan_id=?', plan.id);
eq(booked.fee, 1.960784, 'Confirmation retains original fee');
eq(Math.round(booked.amount * 100) / 100, 100, 'Confirmation retains original debit');
clock = '2026-09-30T06:00:00Z';
ov = await api('/api/overview');
eq(ov.netWorth, 196.04, 'NAV confirmation preserves net assets');
eq(ov.totalPnl, -3.96, 'NAV confirmation fee deducted only once');
eq(ov.fees, 3.96, 'NAV confirmation fee count unchanged');
eq(ov.confirmValue, 0, 'No pending assets after settlement');
run("INSERT INTO dca_executions(plan_id,planned_date,status,amount) VALUES (?,'2026-09-30','AWAITING_NAV',110)", plan.id);
wait = awaitingNavPeriods()[0];
eq(wait.amountBase, 100, 'Legacy unknown fee uses configured rate');
eq(wait.feeEstimated, true, 'Legacy fee explicitly marked estimated');
eq(get("SELECT fee FROM dca_executions WHERE planned_date='2026-09-30'").fee, null, 'Read does not rewrite legacy history');
eq(computeOverview().totalValue, 196.04, 'Confirmed value remains shares times quote');
console.log(`Fee accounting: ${checks} checks passed`);
