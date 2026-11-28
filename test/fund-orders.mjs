import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'fund-orders-'));
process.env.TRACKER_DB = join(dir, 'test.db');
try {
  const db = await import('../src/db.js');
  const orders = await import('../src/fund-orders.js');
  const { toBeijingDateStr } = await import('../src/util.js');
  const today = toBeijingDateStr();
  const day = (n) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  const at = new Date().toISOString();
  const fund = Number(db.run("INSERT INTO assets(market,symbol,name,currency,created_at) VALUES('CN_FUND','F001','基金一','CNY',?)", at).lastInsertRowid);
  const stock = Number(db.run("INSERT INTO assets(market,symbol,name,currency,created_at) VALUES('CN_STOCK','600001','股票','CNY',?)", at).lastInsertRowid);
  const make = (extra = {}) => orders.createFundOrder({ assetId: fund, grossAmount: 100, fee: 0, applicationDate: today, applicationTime: '10:15', ...extra });

  assert.throws(() => orders.createFundOrder({ assetId: stock, grossAmount: 100, fee: 0, applicationDate: today, applicationTime: '10:00' }), /CN_FUND/);
  assert.throws(() => make({ applicationDate: day(1) }), /不能晚于今天/);
  const applied = make({ requestId: 'applied' });
  assert.equal(db.get('SELECT status FROM manual_fund_orders WHERE id=?', applied).status, 'APPLIED');
  assert.equal(orders.listFundOrders().find((x) => x.id === applied).assetName, '基金一');
  assert.equal(orders.cancelFundOrder(applied).status, 'CANCELLED');
  assert.equal(orders.createFundOrder({ assetId: fund, grossAmount: 100, fee: 0, applicationDate: today, applicationTime: '10:15', requestId: 'applied' }), applied);
  assert.throws(() => orders.createFundOrder({ assetId: fund, grossAmount: 101, fee: 0, applicationDate: today, applicationTime: '10:15', requestId: 'applied' }), /requestId/);

  const noFee = make({ fee: null, requestId: 'noFee' });
  orders.markFundOrderDeducted(noFee);
  await assert.rejects(() => orders.confirmFundOrder(noFee, { quantity: 10, price: 9.99, tradeDate: today, settleDate: today }), /手续费/);
  const confirmed = await orders.confirmFundOrder(noFee, { quantity: 10, price: 9.99, fee: 0.1, tradeDate: today, settleDate: today });
  assert.equal(confirmed.type, 'BUY');
  assert.equal(db.get('SELECT status FROM manual_fund_orders WHERE id=?', noFee).status, 'CONFIRMED');
  assert.equal(db.get('SELECT fee FROM manual_fund_orders WHERE id=?', noFee).fee, 0.1);
  assert.equal((await orders.confirmFundOrder(noFee, { quantity: 10, price: 9.99, fee: 0.1, tradeDate: today, settleDate: today })).id, confirmed.id);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM transactions').n, 1);
  assert.equal(orders.createFundOrder({ assetId: fund, grossAmount: 100, fee: null, applicationDate: today, applicationTime: '10:15', requestId: 'noFee' }), noFee);

  const deducted = make({ deducted: true, fee: null });
  assert.throws(() => orders.cancelFundOrder(deducted), /退款/);
  assert.equal(orders.cancelFundOrder(deducted, { refundConfirmed: true }).status, 'CANCELLED');
  const unknownFee = make({ fee: null });
  assert.equal(orders.updateFundOrder(unknownFee, { fee: 0 }).fee, 0);
  await assert.rejects(() => orders.confirmFundOrder(unknownFee, { quantity: 10, price: 9.99, tradeDate: day(1), settleDate: day(1) }), /扣款/);
  orders.markFundOrderDeducted(unknownFee);
  await assert.rejects(() => orders.confirmFundOrder(unknownFee, { quantity: 10, price: 9.99, fee: 0.1, tradeDate: today, settleDate: day(1) }), /平台已实际发生/);
  await assert.rejects(() => orders.confirmFundOrder(unknownFee, { quantity: 10, price: 9.98, fee: 0.1, tradeDate: today, settleDate: today }), /差额/);
  await orders.confirmFundOrder(unknownFee, { quantity: 10, price: 9.99, fee: 0.1, tradeDate: today, settleDate: today });
  assert.throws(() => orders.cancelFundOrder(noFee), /已确认申购/);
} catch (error) {
  // Kept outside cleanup so assertion failures retain their useful stack.
  throw error;
} finally {
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* SQLite releases this temporary DB when Node exits on Windows. */ }
}
