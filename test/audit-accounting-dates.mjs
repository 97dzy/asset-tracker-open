import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.TRACKER_DB = join(mkdtempSync(join(tmpdir(), 'audit-accounting-')), 'isolated.db');
const NativeDate = Date;
let clock = '2026-10-30T04:00:00Z';
globalThis.Date = class extends NativeDate {
  constructor(...args) { super(...(args.length ? args : [clock])); }
  static now() { return new NativeDate(clock).getTime(); }
};
globalThis.fetch = async () => { throw Error('Network forbidden'); };
const { all, run } = await import('../src/db.js');
const { computePositions, currentQuantity, pendingDetails, pendingInfo, settledTransactions, replayTransactions } = await import('../src/accounting.js');
const { accountingChecks, dataChecks } = await import('../src/ledger-checks.js');
const id = Number(run("INSERT INTO assets(market,symbol,name,currency,created_at) VALUES('CN_STOCK','TEST','隔离测试','CNY',?)", clock).lastInsertRowid);
function insert(type, date, q, p, amount, fee = 0, settle = date) {
  return Number(run("INSERT INTO transactions(asset_id,type,trade_date,settle_date,quantity,price,amount,fee,source,created_at) VALUES (?,?,?,?,?,?,?,?,'MANUAL',?)", id, type, date, settle, q, p, amount, fee, clock).lastInsertRowid);
}
insert('BUY', '2026-10-29', 10, 10, 100);
for (const [type, q, p, amount] of [['SELL', 2, 12, 24], ['DIVIDEND', 0, 0, 5], ['FEE', 0, 0, 3], ['ADJUST', 7, 0, 70]]) {
  insert(type, '2026-10-31', q, p, amount);
}
insert('BUY', '2026-11-02', 2, 10, 20, 0, '2026-11-03');
let state = currentQuantity(id);
assert.equal(state.quantity, 10, 'Future SELL and ADJUST do not alter available shares');
assert.equal(state.cost, 100, 'Future FEE and ADJUST do not alter cost');
assert.equal(state.realized, 0, 'Future DIVIDEND and SELL do not alter profit');
assert.equal(state.netInvested, 100, 'Future cash flows excluded');
let position = computePositions().positions.find(p => p.assetId === id);
assert.equal(position.quantity, 10);
assert.equal(position.pendingCount, 0, 'Future order is not cash already deducted');
assert.equal(pendingDetails().count, 0);
assert.equal(pendingInfo(all('SELECT * FROM transactions'), '2026-10-30').count, 0);
clock = '2026-10-31T04:00:00Z';
state = currentQuantity(id);
assert.equal(state.quantity, 7, 'Effective-day ADJUST applied after SELL');
assert.equal(state.cost, 70);
assert.equal(state.realized, 9, 'Effective-day SELL + DIVIDEND applied');
clock = '2026-11-02T04:00:00Z';
assert.equal(currentQuantity(id).quantity, 7, 'BUY still waits settlement');
assert.equal(pendingDetails().count, 1);
clock = '2026-11-03T04:00:00Z';
assert.equal(currentQuantity(id).quantity, 9, 'BUY available on settlement day');

run('DELETE FROM transactions');
const originalBuy = insert('BUY', '2026-10-29', 10, 10, 100);
const sell = insert('SELL', '2026-10-30', 8, 12, 96);
assert.equal(accountingChecks().issueCount, 0, 'Valid SELL does not warn');
run('DELETE FROM transactions WHERE id=?', originalBuy);
const before = all('SELECT * FROM transactions');
state = currentQuantity(id);
assert.equal(state.quantity, 0, 'Damaged history still renders safely');
assert.equal(state.diagnostics[0].transactionId, sell);
assert.equal(state.diagnostics[0].excessQuantity, 8);
const checks = accountingChecks();
assert.equal(checks.issueCount, 1);
assert.equal(checks.items[0].availableQuantity, 0);
assert.equal(checks.items[0].category, 'accounting');
assert.equal(checks.items[0].transactionId, sell);
assert.equal(dataChecks().accounting.issueCount, 1, 'Accounting problem reported even without held shares');
assert.equal(dataChecks().items.length, 0, 'Quote checks remain a separate category');
assert.deepEqual(all('SELECT * FROM transactions'), before, 'Diagnostics never rewrite historical rows');
const partial = replayTransactions(settledTransactions([
  { id: 1, type: 'BUY', trade_date: '2026-10-29', quantity: 3, price: 10 },
  { id: 2, type: 'SELL', trade_date: '2026-10-30', quantity: 5, price: 12 },
]));
assert.equal(partial.diagnostics[0].availableQuantity, 3);
assert.equal(partial.diagnostics[0].excessQuantity, 2);
assert.equal(partial.realized, 6, 'Existing partial-sell fallback preserved and explicitly flagged');
console.log('Audit accounting effective dates and historical oversell regressions passed');
