import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
process.env.TRACKER_DB = join(mkdtempSync(join(tmpdir(), 'ledger-checks-')), 'isolated.db');
const NativeDate = Date;
let clock = '2026-10-03T04:00:00Z';
globalThis.Date = class extends NativeDate {
  constructor(...args) { super(...(args.length ? args : [clock])); }
  static now() { return new NativeDate(clock).getTime(); }
};
globalThis.fetch = async () => { throw new Error('Network forbidden in read-only checks'); };
const { run, all, setSetting } = await import('../src/db.js');
const { dcaBudget, dataChecks } = await import('../src/ledger-checks.js');
let checks = 0;
function eq(a, b, label) { assert.deepEqual(a, b, label); checks++; }
function asset(symbol, market = 'CN_FUND', name = symbol) {
  return Number(run('INSERT INTO assets(market,symbol,name,currency,created_at) VALUES (?,?,?,?,?)', market, symbol, name, market === 'CRYPTO' ? 'USD' : 'CNY', clock).lastInsertRowid);
}
function plan(assetId, amount, frequency, extra = {}) {
  return Number(run(`INSERT INTO dca_plans(asset_id,amount,frequency,weekday,day_of_month,start_date,status,mode,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`, assetId, amount, frequency, extra.weekday ?? 1, extra.day ?? 1, extra.start || '2026-09-01', extra.status || 'ACTIVE', extra.mode || 'AUTO_RECORD', clock, clock).lastInsertRowid);
}
function buy(assetId, planId, date, net = 98, fee = 2, settle = date) {
  return Number(run("INSERT INTO transactions(asset_id,type,trade_date,settle_date,quantity,price,amount,fee,source,dca_plan_id,created_at) VALUES (?,'BUY',?,?,?,1,?,?,'DCA',?,?)", assetId, date, settle, net, net + fee, fee, planId, clock).lastInsertRowid);
}
function ex(planId, date, status, amount, txId = null) {
  run('INSERT INTO dca_executions(plan_id,planned_date,status,amount,transaction_id) VALUES (?,?,?,?,?)', planId, date, status, amount, txId);
}
function quote(assetId, date, stale = 0, estimate = 0) {
  const a = all('SELECT * FROM assets WHERE id=?', assetId)[0];
  run(`INSERT OR REPLACE INTO quotes_cache(market,symbol,price,prev_close,quote_time,updated_at,is_stale,is_estimate,source)
    VALUES (?,?,1,1,?,?,?,?,?)`, a.market, a.symbol, date, clock, stale, estimate, 'fixture');
}
const a = asset('990991'), daily = plan(a, 100, 'DAILY');
run('INSERT INTO dca_amount_changes(plan_id,effective_from,amount,created_at) VALUES (?,?,?,?)', daily, '2026-10-15', 200, clock);
const pausedA = asset('990992'), paused = plan(pausedA, 999, 'DAILY', { status: 'PAUSED' });
buy(pausedA, paused, '2026-10-01');
const manualA = asset('990993'), manual = plan(manualA, 50, 'MONTHLY', { day: 1, mode: 'REMIND' });
const carryA = asset('990994'), carry = plan(carryA, 75, 'MONTHLY', { day: 31 });
ex(carry, '2026-10-31', 'DEFERRED', null);
const awaitA = asset('990995'), awaitPlan = plan(awaitA, 120, 'DAILY');
ex(awaitPlan, '2026-10-01', 'AWAITING_NAV', 120);
const bookedId = buy(a, daily, '2026-10-01', 99, 1);
ex(daily, '2026-10-01', 'AWAITING_NAV', 100, bookedId);
setSetting('dca_monthly_budget', '3000');
let b = dcaBudget('2026-10');
eq(b.spent, 200, 'Gross cash debit includes fee, including paused plan past spend');
eq(b.awaiting, 120, 'Unbooked awaiting gross only; linked transaction counted once');
eq(b.schedule.filter(s => s.planId === paused).length, 0, 'Paused plans have no future deductions');
eq(b.schedule.some(s => s.planId === daily && s.date === '2026-10-01'), false, 'National holiday no daily deduction');
eq(b.schedule.filter(s => s.planId === daily).map(s => s.grossAmount).includes(200), true, 'Future effective amount change honored');
eq(b.schedule.find(s => s.planId === manual).date, '2026-10-08', 'Monthly holiday deferred to verified reopening');
eq(b.schedule.find(s => s.planId === manual).manual, true, 'Reminder forecast explicitly manual');
eq(b.schedule.some(s => s.plannedDate === '2026-10-31'), false, 'October 31 execution rolls into next month');
eq(b.forecast, b.spent + b.awaiting + b.remaining, 'Forecast adds three disjoint buckets');
eq(b.excess, Math.max(0, b.forecast - 3000), 'Budget excess only forecast difference');
eq(dcaBudget('2026-11').schedule.find(s => s.planId === carry && s.plannedDate === '2026-10-31').date, '2026-11-02', 'Previous month occurrence charged in actual deferred month');
setSetting('dca_monthly_budget', '0');
eq(dcaBudget().enabled, false, 'Zero budget disabled');
eq(dcaBudget().excess, 0, 'Disabled budget has no warning excess');
assert.throws(() => dcaBudget('2026-13'), /月份/); checks++;
quote(a, '2026-09-30');
quote(pausedA, '2026-09-30', 1);
let d = dataChecks();
eq(d.items.find(i => i.assetId === a).state, 'MARKET_CLOSED', 'Recent official quote normal during verified holiday');
eq(d.items.find(i => i.assetId === pausedA).state, 'SOURCE_FAILURE', 'Known source failure stays issue on holiday');
eq(d.items.find(i => i.assetId === awaitA).state, 'MISSING', 'Awaiting-only asset missing cache always issue');
const crypto = asset('TESTBTC', 'CRYPTO'), cp = plan(crypto, 1, 'MONTHLY');
buy(crypto, cp, '2026-10-01', 1, 0);
quote(crypto, '2026-10-03T00:00:00Z');
eq(dataChecks().items.find(i => i.assetId === crypto).state, 'STALE', 'Crypto stale after two hours on same calendar date');
clock = '2026-10-08T04:00:00Z';
quote(a, '2026-09-30');
eq(dataChecks().items.find(i => i.assetId === a).state, 'AWAITING_PUBLICATION', 'First reopening day awaiting normal NAV publication');
quote(a, '2026-10-08', 0, 1);
eq(dataChecks().items.find(i => i.assetId === a).state, 'ESTIMATE', 'Estimate clearly labeled');
quote(pausedA, '2026-09-29');
eq(dataChecks().items.find(i => i.assetId === pausedA).state, 'STALE', 'Quote older than last expected session raises issue');
const qdii = asset('990996', 'CN_FUND', '纳斯达克100 QDII'), qp = plan(qdii, 1, 'MONTHLY');
buy(qdii, qp, '2026-09-20', 1, 0);
quote(qdii, '2026-09-28');
clock = '2026-10-03T04:00:00Z';
eq(dataChecks().items.find(i => i.assetId === qdii).state, 'MARKET_CLOSED', 'QDII normal two-session publication lag across holiday');
const us = asset('CHECK', 'US_STOCK'), up = plan(us, 1, 'MONTHLY');
buy(us, up, '2026-09-20', 1, 0);
quote(us, '2026-09-30T20:00:00Z');
clock = '2026-10-01T12:00:00Z';
eq(dataChecks().items.find(i => i.assetId === us).state, 'MARKET_CLOSED', 'US previous completed close normal before next opening');
const before = JSON.stringify({ plans: all('SELECT * FROM dca_plans'), executions: all('SELECT * FROM dca_executions'), transactions: all('SELECT * FROM transactions'), quotes: all('SELECT * FROM quotes_cache'), notifications: all('SELECT * FROM notify_log') });
dcaBudget('2026-10'); dataChecks();
const after = JSON.stringify({ plans: all('SELECT * FROM dca_plans'), executions: all('SELECT * FROM dca_executions'), transactions: all('SELECT * FROM transactions'), quotes: all('SELECT * FROM quotes_cache'), notifications: all('SELECT * FROM notify_log') });
eq(after, before, 'Checks neither mutate plans/ledger/cache nor send notification');
console.log(`Ledger checks: ${checks} assertions passed; isolated database only.`);
