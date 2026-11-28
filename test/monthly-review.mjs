// Synthetic ledger in a fresh temporary DB; no network, real notifications, or production access.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
process.env.TRACKER_DB = join(mkdtempSync(join(tmpdir(), 'tracker-month-review-')), 'test.db');
const NativeDate = Date;
let clock = '2026-10-03T04:00:00Z';
globalThis.Date = class extends NativeDate {
  constructor(...args) { super(...(args.length ? args : [clock])); }
  static now() { return new NativeDate(clock).getTime(); }
};
globalThis.fetch = async () => { throw new Error('External requests forbidden'); };
const { all, run } = await import('../src/db.js');
const { monthlyReview, reviewMonth } = await import('../src/monthly-review.js');
const { handleApi } = await import('../src/api.js');
const now = new Date().toISOString();
function asset(symbol, currency = 'CNY', market = 'CN_STOCK') {
  const id = Number(run('INSERT INTO assets(market,symbol,name,currency,created_at) VALUES(?,?,?,?,?)', market, symbol, `Synthetic ${symbol}`, currency, now).lastInsertRowid);
  return { id, symbol, market, currency };
}
function trade(a, type, date, quantity = 0, price = 0, fee = 0, amount = 0, extra = {}) {
  run('INSERT INTO transactions(asset_id,type,trade_date,settle_date,quantity,price,fee,amount,source,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
    a.id, type, date, extra.settle || date, quantity, price, fee, amount || (quantity * price + (type === 'SELL' ? -fee : fee)), extra.source || 'MANUAL', now);
}
function price(a, date, value, estimate = 0) {
  run('INSERT INTO price_history(market,symbol,date,price,is_estimate) VALUES(?,?,?,?,?)', a.market, a.symbol, date, value, estimate);
}
const item = (report, a) => report.items.find(x => x.assetId === a.id);
const ledgerState = () => JSON.stringify({ transactions: all('SELECT * FROM transactions'), assets: all('SELECT * FROM assets'), plans: all('SELECT * FROM dca_plans'), executions: all('SELECT * FROM dca_executions'), prices: all('SELECT * FROM price_history'), quotes: all('SELECT * FROM quotes_cache'), notifications: all('SELECT * FROM notify_log') });
assert.deepEqual(reviewMonth('2026-09'), { month: '2026-09', start: '2026-09-01', end: '2026-09-30', cutoff: '2026-09-30', previous: '2026-08-31' });
assert.equal(reviewMonth('2026-10').cutoff, '2026-10-03');
assert.equal(reviewMonth('2024-02').end, '2024-02-29');
assert.throws(() => reviewMonth('2026-11'), /未来月份/);
assert.throws(() => reviewMonth('2026-13'), /月份不合法/);
const weighted = asset('900901');
trade(weighted, 'BUY', '2026-08-20', 10, 10, 1);
price(weighted, '2026-08-31', 12);
trade(weighted, 'BUY', '2026-09-02', 5, 14, 2, 0, { source: 'DCA' });
trade(weighted, 'SELL', '2026-09-08', 3, 16, 1);
trade(weighted, 'DIVIDEND', '2026-09-10', 0, 0, 0, 5);
trade(weighted, 'FEE', '2026-09-12', 0, 0, 0, 3);
price(weighted, '2026-09-30', 15);
let stateBefore = ledgerState();
let report = monthlyReview('2026-09');
let w = item(report, weighted);
// Month start: 120 - 101 = 19. End: 180 - 141.4 + 12.4 + 5 = 56.
assert.equal(w.pnl, 37, 'weighted accounting attribution is 56 - 19');
assert.equal(w.buy, 72, 'buy cash includes fee and is never profit');
assert.equal(w.sell, 47, 'sale cash net of fee');
assert.equal(w.dividend, 5);
assert.equal(w.fees, 6, 'buy/sell/standalone fees included exactly once');
assert.equal(w.standaloneFees, 3);
assert.equal(w.dcaAmount, 72);
assert.equal(w.dcaCount, 1);
assert.equal(w.transactions, 4);
assert.equal(report.summary.netCash, 23, '72 - 47 - 5 + 3 is cash movement, distinct from 37 profit');
assert.equal(w.pnl, 180 - 120 - report.summary.netCash, 'market value change less net cash independently reconciles');
assert.equal(report.summary.pnl, 37);
assert.equal(report.summary.knownPnl, 37);
assert.equal(ledgerState(), stateBefore, 'monthly review cannot write ledger or caches');

const pending = asset('990901', 'CNY', 'CN_FUND');
trade(pending, 'BUY', '2026-09-30', 100, 1, 2, 0, { settle: '2026-10-02' });
price(pending, '2026-10-02', 1);
const september = item(monthlyReview('2026-09'), pending);
assert.equal(september.pnl, -2, 'pending purchase fee lost in debit month');
assert.equal(september.buy, 102);
assert.equal(september.fees, 2);
const october = item(monthlyReview('2026-10'), pending);
assert.equal(october.pnl, 0, 'settlement does not double charge already attributed fee');
assert.equal(october.buy, 0, 'settlement is not another contribution');
assert.equal(october.fees, 0);
assert.equal(monthlyReview('2026-10').partialMonth, true);

const estimates = asset('900902');
trade(estimates, 'BUY', '2026-08-20', 10, 1);
price(estimates, '2026-08-31', 1);
price(estimates, '2026-09-30', 1.2, 1);
assert.equal(item(monthlyReview('2026-09'), estimates).pnl, 2);
assert.equal(item(monthlyReview('2026-09'), estimates).estimate, true, 'estimated boundary is disclosed');
const foreign = asset('TESTFX', 'USD', 'US_STOCK');
trade(foreign, 'BUY', '2026-08-20', 2, 10);
price(foreign, '2026-08-31', 10);
price(foreign, '2026-09-30', 11);
run("INSERT INTO fx_rates(base,quote,rate,updated_at) VALUES('USD','CNY',6.8,?)", now);
assert.equal(item(monthlyReview('2026-09'), foreign).pnl, 13.6, '2 USD profit converted at current 6.8');
assert.match(monthlyReview('2026-09').methodology, /当前账本汇率/);
assert.match(monthlyReview('2026-09').methodology, /不含历史汇率波动归因/);
run("UPDATE fx_rates SET rate=7 WHERE base='USD' AND quote='CNY'");
assert.equal(item(monthlyReview('2026-09'), foreign).pnl, 14, 'current FX update changes translation, not local accounting');
report = monthlyReview('2026-09');
assert.equal(report.summary.pnl, 51, '37 weighted - 2 pending + 2 estimate + 14 current FX');
assert.equal(report.summary.pnl, report.items.reduce((sum, i) => sum + i.pnl, 0), 'complete month reconciles per asset');
assert.equal(report.summary.estimated, 1);

const missingStart = asset('900903');
trade(missingStart, 'BUY', '2026-08-20', 10, 1);
price(missingStart, '2026-09-30', 2);
let missing = item(monthlyReview('2026-09'), missingStart);
assert.equal(missing.pnl, null, 'missing start mark must not invent zero profit');
assert.ok(missing.reasons.some(r => r.includes('月初')));
const missingEnd = asset('900904');
trade(missingEnd, 'BUY', '2026-09-12', 10, 1);
run('INSERT INTO quotes_cache(market,symbol,name,price,currency,quote_time,updated_at) VALUES(?,?,?,?,?,?,?)', missingEnd.market, missingEnd.symbol, 'Current quote only', 10, 'CNY', '2026-10-03', now);
missing = item(monthlyReview('2026-09'), missingEnd);
assert.equal(missing.pnl, null, 'present quote must not fill historical month');
assert.equal(missing.endQuoteDate, null);
assert.ok(missing.reasons.some(r => r.includes('期末')));
const correction = asset('900905');
trade(correction, 'BUY', '2026-08-20', 10, 1);
price(correction, '2026-08-31', 1);
trade(correction, 'ADJUST', '2026-09-12', 20, 0, 0, 10);
price(correction, '2026-09-30', 1);
const adjusted = item(monthlyReview('2026-09'), correction);
assert.equal(adjusted.pnl, null, 'ADJUST capital correction cannot be treated as investment profit');
assert.equal(adjusted.corrections, 1);
assert.ok(adjusted.reasons.some(r => r.includes('校正')));
report = monthlyReview('2026-09');
assert.equal(report.summary.pnl, null, 'incomplete total must not look complete');
assert.equal(report.summary.knownPnl, 51);
assert.equal(report.summary.missing, 3);

async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  const req = { method, headers: { 'content-type': 'application/json' }, webRequest: new Request(`https://synthetic.test${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }) };
  let result, status;
  const res = { writeHead(code) { status = code; }, end(raw) { result = JSON.parse(raw); } };
  await handleApi(req, res, new URL(`https://synthetic.test${path}`));
  return { status, result };
}
stateBefore = ledgerState();
const reviewed = await api('/api/review?month=2026-09');
assert.equal(reviewed.status, 200);
assert.equal(reviewed.result.monthly.month, '2026-09');
assert.equal(reviewed.result.monthly.summary.knownPnl, 51);
assert.ok(reviewed.result.data);
assert.ok(reviewed.result.budget);
assert.equal(ledgerState(), stateBefore, 'GET review is read-only');
const savedBudget = await api('/api/settings', {dca_monthly_budget:1234.56}, 'PUT');
assert.equal(savedBudget.result.dca_monthly_budget,'1234.56');
assert.equal((await api('/api/review/budget')).result.limit,1234.56);
for (const value of [-1,'',null,true,[],{},'NaN',1e10]) await assert.rejects(()=>api('/api/settings',{dca_monthly_budget:value},'PUT'),e=>e.status===400);
await api('/api/settings',{dca_monthly_budget:0},'PUT');
assert.equal((await api('/api/review/budget')).result.enabled,false);
const candidate = { assetId: weighted.id, type: 'BUY', quantity: 2, price: 15, fee: 1, tradeDate: '2026-10-03' };
const p = await api('/api/transactions/preview', candidate);
assert.equal(p.status, 200);
assert.equal(p.result.after.quantity, 14);
assert.equal(ledgerState(), stateBefore, 'POST preview has no mutation');
await assert.rejects(() => api('/api/transactions', { ...candidate, reviewFingerprint: 'stale' }), e => e.status === 409);
assert.equal(ledgerState(), stateBefore, 'stale preview must not write');
await api('/api/transactions', { ...candidate, reviewFingerprint: p.result.fingerprint });
const duplicatePreview = (await api('/api/transactions/preview', candidate)).result;
assert.ok(duplicatePreview.requiresConfirmation);
stateBefore = ledgerState();
await assert.rejects(() => api('/api/transactions', { ...candidate, reviewFingerprint: duplicatePreview.fingerprint }), e => e.status === 400);
assert.equal(ledgerState(), stateBefore, 'unacknowledged warning must not write');
const confirmed = await api('/api/transactions', { ...candidate, reviewFingerprint: duplicatePreview.fingerprint, confirmWarnings: true });
assert.equal(confirmed.status, 200, 'explicitly acknowledged duplicate remains possible');
await assert.rejects(() => api('/api/transactions', { ...candidate, reviewFingerprint: duplicatePreview.fingerprint, confirmWarnings: true }), e => e.status === 409);
assert.equal(all('SELECT * FROM notify_log').length, 0, 'tests never notify real recipients');

// Cash debited while official NAV is unavailable: no transaction/held shares yet.
const awaiting = asset('990902', 'CNY', 'CN_FUND');
const planId = Number(run('INSERT INTO dca_plans(asset_id,name,amount,fee_rate,frequency,start_date,status,mode,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)', awaiting.id, 'Synthetic waiting NAV', 100, 0, 'MONTHLY', '2026-09-30', 'ACTIVE', 'AUTO_RECORD', now, now).lastInsertRowid);
const executionId = Number(run('INSERT INTO dca_executions(plan_id,planned_date,executed_at,amount,fee,status,message) VALUES(?,?,?,?,?,?,?)', planId, '2026-09-30', '2026-09-30T06:00:00Z', 100, 2, 'AWAITING_NAV', 'Synthetic official NAV unavailable').lastInsertRowid);
stateBefore = ledgerState();
const beforeConfirmation = item(monthlyReview('2026-09'), awaiting);
assert.ok(beforeConfirmation, 'awaiting-only asset must appear even with no booked transaction');
assert.equal(beforeConfirmation.pnl, -2, 'unbooked awaiting NAV fee attributed at debit date');
assert.equal(beforeConfirmation.buy, 100, 'awaiting NAV gross cash debit included');
assert.equal(beforeConfirmation.fees, 2);
assert.equal(beforeConfirmation.dcaCount, 0, 'awaiting debit is not a confirmed execution');
assert.equal(beforeConfirmation.awaitingCount, 1);
assert.deepEqual(beforeConfirmation.reasons, [], 'no held shares means no missing-price defect');
assert.equal(beforeConfirmation.endQuoteDate, null, 'no price needed for awaiting fee attribution');
assert.equal(ledgerState(), stateBefore, 'awaiting review remains read-only');

// A linked transaction becomes the single source, even if awaiting execution status lags.
const linkedId = Number(run('INSERT INTO transactions(asset_id,type,trade_date,settle_date,quantity,price,fee,amount,source,dca_plan_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)', awaiting.id, 'BUY', '2026-09-30', '2026-10-09', 98, 1, 2, 100, 'DCA', planId, now).lastInsertRowid);
run('UPDATE dca_executions SET transaction_id=? WHERE id=?', linkedId, executionId);
const linkedSeptember = item(monthlyReview('2026-09'), awaiting);
assert.equal(linkedSeptember.pnl, -2, 'linked pending transaction does not duplicate fee loss');
assert.equal(linkedSeptember.buy, 100, 'linked awaiting execution does not duplicate gross debit');
assert.equal(linkedSeptember.fees, 2);
assert.equal(linkedSeptember.awaitingCount, 0, 'linked awaiting status cannot add another unbooked occurrence');
run("UPDATE dca_executions SET status='SUCCESS',quantity=98,price=1 WHERE id=?", executionId);
clock = '2026-10-10T04:00:00Z';
price(awaiting, '2026-10-09', 1);
const afterSettlement = item(monthlyReview('2026-10'), awaiting);
assert.equal(afterSettlement.pnl, 0, 'later NAV settlement cannot duplicate previous-month fee loss');
assert.equal(afterSettlement.buy, 0);
assert.equal(afterSettlement.fees, 0);
assert.equal(afterSettlement.awaitingCount, 0);
assert.equal(item(monthlyReview('2026-09'), awaiting).pnl, -2, 'historical debit-month fee remains stable after confirmation');
const estimatedFeeAsset = asset('990903', 'CNY', 'CN_FUND');
const estimatedFeePlan = Number(run('INSERT INTO dca_plans(asset_id,name,amount,fee_rate,frequency,start_date,status,mode,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)', estimatedFeeAsset.id, 'Synthetic legacy fee estimate', 100, 2, 'MONTHLY', '2026-09-30', 'ACTIVE', 'AUTO_RECORD', now, now).lastInsertRowid);
run('INSERT INTO dca_executions(plan_id,planned_date,executed_at,amount,fee,status) VALUES(?,?,?,?,?,?)', estimatedFeePlan, '2026-09-30', '2026-09-30T06:00:00Z', 100, null, 'AWAITING_NAV');
const legacyFee = item(monthlyReview('2026-09'), estimatedFeeAsset);
assert.equal(legacyFee.fees, 1.96, 'legacy missing fee uses standard external-charge fee split');
assert.equal(legacyFee.pnl, -1.96);
assert.equal(legacyFee.buy, 100);
assert.equal(legacyFee.feesEstimated, true, 'fallback fee estimate is disclosed');
assert.equal(legacyFee.awaitingCount, 1);
assert.equal(monthlyReview('2026-09').summary.feesEstimated, true);
console.log('monthly-review: weighted reconciliation, cash separation, settlement and awaiting NAV fees, incomplete boundaries, estimates, current FX, read-only API and reviewed writes passed');
