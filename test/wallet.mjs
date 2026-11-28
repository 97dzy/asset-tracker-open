// 我的钱包回归：记账 CRUD、分类白名单、日期校验、债务生命周期、月度汇总口径。
// 隔离数据库 + 禁网；钱包与投资账本完全隔离。
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
process.env.TRACKER_DB = join(mkdtempSync(join(tmpdir(), 'tracker-wallet-')), 'test.db');
const NativeDate = Date;
let clock = '2026-11-15T06:00:00Z';
globalThis.Date = class extends NativeDate {
  constructor(...args) { super(...(args.length ? args : [clock])); }
  static now() { return new NativeDate(clock).getTime(); }
};
globalThis.fetch = async () => { throw new Error('External requests forbidden'); };
const { run, get } = await import('../src/db.js');
const { addWalletEntry, deleteWalletEntry, addWalletDebt, repayWalletDebt, deleteWalletDebt, walletSnapshot, WALLET_EXPENSE_CATEGORIES, WALLET_INCOME_CATEGORIES } = await import('../src/wallet.js');
let checks = 0;
function eq(actual, expected, label) { assert.equal(actual, expected, label); checks++; }
function ok(cond, label) { assert.ok(cond, label); checks++; }

// —— 记账：新增 / 校验 / 删除 ——
const e1 = addWalletEntry({ kind: 'EXPENSE', category: 'dining', amount: '38.5', date: '2026-11-01', note: '午饭' });
ok(e1.id > 0, '支出条目创建成功');
const e2 = addWalletEntry({ kind: 'INCOME', category: 'salary', amount: 12000, date: '2026-11-05' });
ok(e2.id > 0, '收入条目创建成功');
assert.throws(() => addWalletEntry({ kind: 'EXPENSE', category: 'salary', amount: 10, date: '2026-11-01' }), /白名单/, '支出分类不能填收入类');
assert.throws(() => addWalletEntry({ kind: 'EXPENSE', category: 'dining', amount: 0, date: '2026-11-01' }), /大于 0/, '零金额拒绝');
assert.throws(() => addWalletEntry({ kind: 'EXPENSE', category: 'dining', amount: 2e9, date: '2026-11-01' }), /小于 1 亿/, '巨额拒绝');
assert.throws(() => addWalletEntry({ kind: 'EXPENSE', category: 'dining', amount: 10, date: '2026-02-30' }), /真实存在/, '2月30日拒绝');
assert.throws(() => addWalletEntry({ kind: 'EXPENSE', category: 'dining', amount: 10, date: '2026-11-16' }), /未来的账/, '未来日期拒绝');
let snap = walletSnapshot('2026-11');
eq(snap.summary.expense, 38.5, '本月支出汇总');
eq(snap.summary.income, 12000, '本月收入汇总');
eq(snap.summary.net, 11961.5, '净结余 = 收入 − 支出');
eq(snap.byCategory[0].label, '餐饮', '分类标签中文（仅支出进分布）;');
eq(walletSnapshot('2026-10').summary.expense, 0, '其他月份为空');
deleteWalletEntry(e1.id);
snap = walletSnapshot('2026-11');
eq(snap.summary.expense, 0, '删除后支出归零');

// —— 债务：创建 / 还款 / 结清 / 删除 ——
const d1 = addWalletDebt({ name: '花呗账单', direction: 'OWED', principal: 3000, rate: 0, startDate: '2026-11-01' });
ok(d1.id > 0, '债务创建成功');
assert.throws(() => addWalletDebt({ name: '', direction: 'OWED', principal: 100, startDate: '2026-11-01' }), /不能为空/, '空名称拒绝');
assert.throws(() => addWalletDebt({ name: 'x', direction: 'WRONG', principal: 100, startDate: '2026-11-01' }), /方向/, '方向白名单');
assert.throws(() => addWalletDebt({ name: 'x', direction: 'OWED', principal: 100, startDate: '2026-02-30' }), /真实存在/, '坏日期拒绝');
const r1 = repayWalletDebt(d1.id, { amount: 1200, date: '2026-11-10' });
eq(r1.remaining, 1800, '还款后剩余正确');
assert.throws(() => repayWalletDebt(d1.id, { amount: 5000, date: '2026-11-12' }), /超出剩余/, '超剩余还款拒绝');
assert.throws(() => repayWalletDebt(d1.id, { amount: 100, date: '2026-10-31' }), /早于债务起始/, '还款早于起始拒绝');
const r2 = repayWalletDebt(d1.id, { amount: 1800, date: '2026-11-14' });
eq(r2.settled, true, '还清自动结清');
assert.throws(() => repayWalletDebt(d1.id, { amount: 10, date: '2026-11-15' }), /已结清/, '结清后再还款拒绝');
snap = walletSnapshot('2026-11');
eq(snap.debts.list[0].status, 'SETTLED', '状态结清');
eq(snap.debts.owedRemaining, 0, '我欠的剩余为 0');

// 借出方向 + 汇总
const d2 = addWalletDebt({ name: '借给同事', direction: 'LENT', principal: 800, startDate: '2026-11-01', dueDate: '2026-12-01' });
repayWalletDebt(d2.id, { amount: 300, date: '2026-11-15' });
snap = walletSnapshot('2026-11');
eq(snap.debts.owedRemaining, 0, 'OWED 汇总');
eq(snap.debts.lentRemaining, 500, 'LENT 剩余 500');
eq(snap.debts.payments.length >= 2, true, '还款记录可查');

// 删除债务级联删除还款记录
deleteWalletDebt(d2.id);
snap = walletSnapshot('2026-11');
eq(snap.debts.list.length, 1, '债务删除');
eq(get('SELECT COUNT(*) AS n FROM wallet_debt_payments WHERE debt_id = ?', d2.id).n, 0, '还款记录级联删除');

// 与投资账本隔离：钱包数据不进 assets/transactions
eq(get('SELECT COUNT(*) AS n FROM transactions').n, 0, '投资流水不受钱包影响');
eq(get('SELECT COUNT(*) AS n FROM assets').n, 0, '资产表不受钱包影响');

// 路由层：GET 快照 + POST 校验
const { handleApi } = await import('../src/api.js');
async function api(path, { method = 'GET', body } = {}) {
  const req = body != null
    ? { method, headers: { 'content-type': 'application/json' }, webRequest: new Request(`http://isolated.test${path}`, { method, body: JSON.stringify(body) }) }
    : { method, headers: {} };
  let output, status;
  await handleApi(req, { writeHead(code) { status = code; }, end(raw) { output = JSON.parse(raw); } }, new URL(path, 'http://isolated.test'));
  return { status, body: output };
}
await assert.rejects(api('/api/wallet/entries', { method: 'POST', body: { kind: 'EXPENSE', category: 'nope', amount: 10, date: '2026-11-01' } }), /白名单/, '非法分类被路由拒绝');
await assert.rejects(api('/api/wallet/debts', { method: 'POST', body: { name: 'x', direction: 'OWED', principal: -5, startDate: '2026-11-01' } }), /大于 0/, '负本金被路由拒绝');
const okSnap = await api('/api/wallet');
eq(okSnap.status, 200, '钱包快照路由正常');
eq(okSnap.body.month, '2026-11', '快照月份正确');
ok(Array.isArray(okSnap.body.categories.expense) && okSnap.body.categories.expense.length >= 10, '分类白名单随快照下发');

console.log(`wallet: ${checks} checks passed`);
