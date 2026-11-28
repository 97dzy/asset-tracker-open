// ============================================================
//  全站联动专项实测：定投历史回补 + 待确认明细
//  node --experimental-sqlite --no-warnings test/backfill.mjs
// ============================================================

import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { addBusinessDays, daysBetween, toBeijingDateStr } from '../src/util.js';

const TMP_DB = join(tmpdir(), `tracker-backfill-${Date.now()}.db`);
process.env.TRACKER_DB = TMP_DB;

const { start } = await import('../server.js');
start(8901);
await new Promise((r) => setTimeout(r, 400));

const B = 'http://127.0.0.1:8901';
let pass = 0; let fail = 0;

function check(name, ok, extra = '') {
  if (ok) { pass += 1; console.log(`  ✓ ${name}`); } else { fail += 1; console.log(`  ✗ ${name}${extra ? `  → ${extra}` : ''}`); }
}

async function hit(method, path, body) {
  const res = await fetch(B + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

const today = new Date();
const p = (n) => String(n).padStart(2, '0');
// 与后端同口径：一律按北京时间算「今天」，换个时区跑测试也不会差一天
const TODAY = toBeijingDateStr();

// 3 个月前的同一天
const d3 = new Date(today.getFullYear(), today.getMonth() - 3, 15);
const START = `${d3.getFullYear()}-${p(d3.getMonth() + 1)}-15`;

console.log(`\n=== 联动实测（今天 ${TODAY}，计划起始 ${START}）===\n`);

// ------------------------------------------------------------
console.log('【1】新建「起始日在过去」的月定投 → 应自动补录历史期次');
// ------------------------------------------------------------
await hit('POST', '/api/assets', { market: 'CN_FUND', symbol: '161725', name: '招商中证白酒指数A' });
await hit('GET', '/api/quotes?force=1');

const before = (await hit('GET', '/api/overview')).data;

const created = await hit('POST', '/api/dca', {
  assetId: (await hit('GET', '/api/assets')).data.assets[0].id,
  amount: 1000,
  frequency: 'MONTHLY',
  dayOfMonth: 15,
  startDate: START,
  name: '白酒月定投',
});

const bf = created.data.backfill || {};
console.log(`    回补汇总：${JSON.stringify({
  periods: bf.periods, booked: bf.booked, invested: bf.investedAmount,
  exact: bf.exactPrice, approx: bf.approxPrice, failed: bf.failed,
})}`);

check('创建接口 200', created.status === 200, JSON.stringify(created.data).slice(0, 160));
check('触发回补且期数 > 0', bf.booked > 0, `booked=${bf.booked}`);
check('到期期次 = 已入账 + 待净值 + 跳过 + 失败', bf.booked + bf.awaiting + bf.skippedByPrice + bf.failed === bf.periods, JSON.stringify(bf));
check('回补无失败或因价格跳过的期次', bf.failed === 0 && bf.skippedByPrice === 0, JSON.stringify(bf));
check('补录金额 ≈ 已入账期数 × 每期金额', Math.abs(bf.investedAmount - bf.booked * 1000) < Math.max(1,bf.booked) * 5,
  `invested=${bf.investedAmount} 期望≈${bf.booked * 1000}`);
check('用到了历史价（官方净值）', bf.exactPrice > 0, `exact=${bf.exactPrice} approx=${bf.approxPrice}`);
check('返回可读提示', typeof created.data.message === 'string' && created.data.message.includes('已计入总资产'),
  created.data.message);

// ------------------------------------------------------------
console.log('\n【2】联动校验：补录的钱是否真的进了总资产');
// ------------------------------------------------------------
const after = (await hit('GET', '/api/overview')).data;
const costDelta = after.totalCost - before.totalCost;
const valueDelta = after.totalValue - before.totalValue;
const pos = (await hit('GET', '/api/positions')).data.positions.find((x) => x.symbol === '161725');
// On the monthly execution date, the newest subscription is legitimately T+1
// pending. Compare confirmed cost PLUS the pending debit, not confirmed alone.
const pendingDebit = pos.pendingAmount + pos.pendingFee;

check('持仓成本增加 + 在途支出 ≈ 补录总额', Math.abs(costDelta + pendingDebit - bf.investedAmount) < 1,
  `Δ成本=${costDelta.toFixed(2)} 补录=${bf.investedAmount}`);
check('持仓市值随之出现', valueDelta > 0, `Δ市值=${valueDelta.toFixed(2)}`);
check('持仓数量 = 各期份额之和', Math.abs(after.positionCount - before.positionCount) === 1,
  `${before.positionCount} → ${after.positionCount}`);

check('已确认 + 在途份额 ≈ 补录份额', Math.abs(pos.quantity + pos.pendingQty - bf.shares) < 0.01, `${pos.quantity} + ${pos.pendingQty} vs ${bf.shares}`);
check('均价落在合理区间', pos.avgCost > 0.1 && pos.avgCost < 5, `avg=${pos.avgCost}`);

// ------------------------------------------------------------
console.log('\n【3】幂等 & 指针顺延');
// ------------------------------------------------------------
const again = await hit('POST', `/api/dca/${created.data.plan.id}/backfill`);
check('重复回补不再重复入账', again.data.backfill.booked === 0, `booked=${again.data.backfill.booked}`);

const plan = again.data.plan;
check('下一期指针已顺延到未来', plan.next_run_at > TODAY, `next=${plan.next_run_at}`);
check('执行历史条数 = 补录期数', (await hit('GET', `/api/dca/${created.data.plan.id}/history`)).data.executions.length === bf.periods,
  `${(await hit('GET', `/api/dca/${created.data.plan.id}/history`)).data.executions.length} vs ${bf.periods}`);

// ------------------------------------------------------------
console.log('\n【4】未来起始日的计划不应产生任何持仓');
// ------------------------------------------------------------
const fut = await hit('POST', '/api/dca', {
  assetId: (await hit('GET', '/api/assets')).data.assets[0].id,
  amount: 500, frequency: 'MONTHLY', dayOfMonth: 1, startDate: '2027-01-01', name: '明年才开始',
});
check('未来计划不回补', (fut.data.backfill?.booked ?? 0) === 0, JSON.stringify(fut.data.backfill || {}).slice(0, 120));
check('提示文案正确', String(fut.data.message).includes('起始日在未来'), fut.data.message);
check('未知年份不猜下一期交易日期',fut.data.plan.next_run_at === null && !!fut.data.plan.calendarWarning,JSON.stringify(fut.data.plan.calendarWarning));
check('未知年份仍保留原始排期日',fut.data.plan.next_planned_at === '2027-01-01',fut.data.plan.next_planned_at);

// ------------------------------------------------------------
console.log('\n【5】待确认明细：T+1 / T+2 逐笔可见');
// ------------------------------------------------------------
const fundAsset = (await hit('GET', '/api/assets')).data.assets.find((a) => a.symbol === '161725');
// 场外基金买入一律走 T+N（手动加仓与定投同一口径），这里用 source:DCA 模拟定投自动记账
await hit('POST', '/api/transactions', {
  assetId: fundAsset.id, type: 'BUY', quantity: 1000, price: 0.53, tradeDate: TODAY, note: '测试申购', source: 'DCA',
});
// 界面「加仓」不传 source（落为 MANUAL）—— 同样要进待确认，这是和支付宝对账的关键口径
await hit('POST', '/api/transactions', {
  assetId: fundAsset.id, type: 'BUY', quantity: 200, price: 0.53, tradeDate: TODAY, note: '测试手动加仓',
});

const pend = (await hit('GET', '/api/pending')).data;
check('待确认接口可用', Array.isArray(pend.items), JSON.stringify(pend).slice(0, 120));
check('刚买的场外基金出现在待确认', pend.count >= 1, `count=${pend.count}`);
const one = pend.items.find((i) => i.note === '测试申购');
check('T+1 确认文案', one?.settleText === 'T+1 确认', one?.settleText);
// T+1 遇周末会顺延到下周一，所以断言「按工作日算出来的确认日」，别写死 1 天
const expectT1 = addBusinessDays(TODAY, 1);
check('T+1 确认日按工作日顺延', one?.settleDate === expectT1, `${one?.settleDate} vs ${expectT1}`);
check('剩余天数与确认日一致', one?.daysLeft === daysBetween(TODAY, expectT1), `daysLeft=${one?.daysLeft} vs ${daysBetween(TODAY, expectT1)}`);
check('金额已折算人民币', one?.amountBase > 0, `${one?.amountBase}`);
check('按确认日分组', pend.groups.length >= 1 && pend.groups[0].items.length >= 1, JSON.stringify(pend.groups.map((g) => g.date)));
check('汇总金额 = 各笔之和', Math.abs(pend.totalAmountBase - pend.items.reduce((a, i) => a + i.amountBase, 0)) < 0.01);
const manual = pend.items.find((i) => i.note === '测试手动加仓');
check('手动加仓（不传 source）同样进待确认', !!manual, JSON.stringify(pend.items.map((i) => i.note)));
check('手动加仓确认规则同为 T+1', manual?.settleDate === expectT1 && manual?.settleText === 'T+1 确认', (manual?.settleDate) + '/' + (manual?.settleText));

// QDII：名称带「纳斯达克」→ T+2
await hit('POST', '/api/assets', { market: 'CN_FUND', symbol: '270042', name: '广发纳斯达克100指数A' });
const qdii = (await hit('GET', '/api/assets')).data.assets.find((a) => a.symbol === '270042');
await hit('POST', '/api/transactions', { assetId: qdii.id, type: 'BUY', quantity: 100, price: 3.1, tradeDate: TODAY, source: 'DCA' });

const pend2 = (await hit('GET', '/api/pending')).data;
const q = pend2.items.find((i) => i.symbol === '270042');
check('QDII 识别为 T+2', q?.settleText === 'T+2 确认', q?.settleText);
check('QDII 标记 isQdii', q?.isQdii === true, String(q?.isQdii));
// 同理：T+2 跨周末会变成 4 个自然日
const expectT2 = addBusinessDays(TODAY, 2);
check('QDII 确认日按 T+2 工作日顺延', q?.settleDate === expectT2, `${q?.settleDate} vs ${expectT2}`);
check('QDII 剩余天数与确认日一致', q?.daysLeft === daysBetween(TODAY, expectT2), `daysLeft=${q?.daysLeft} vs ${daysBetween(TODAY, expectT2)}`);

// 加密货币 T+0：立即确认，不进待确认
await hit('POST', '/api/assets', { market: 'CRYPTO', symbol: 'BTC', name: 'Bitcoin' });
const btc = (await hit('GET', '/api/assets')).data.assets.find((a) => a.symbol === 'BTC');
const btcTx = await hit('POST', '/api/transactions', { assetId: btc.id, type: 'BUY', quantity: 0.01, price: 80000, tradeDate: TODAY });
check('加密货币即时确认', btcTx.data.transaction.isConfirmed === true, JSON.stringify(btcTx.data.transaction));
check('加密货币不进待确认', !(await hit('GET', '/api/pending')).data.items.some((i) => i.symbol === 'BTC'));

// ------------------------------------------------------------
console.log('\n【6】总资产 = 各持仓市值 + 在途（三者口径自洽）');
// ------------------------------------------------------------
const ov = (await hit('GET', '/api/overview')).data;
const pd = (await hit('GET', '/api/pending')).data;
const tv = (await hit('GET', '/api/today')).data;
check('总览待确认金额 = 待份额 + 待净值汇总', Math.abs(ov.confirmValue - pd.totalAmountBase) < 0.01,
  `${ov.confirmValue} vs ${pd.totalAmountBase}`);
check('在途标的不计入持仓市值', !(await hit('GET', '/api/positions')).data.positions.some((x) => x.isPending && x.pendingQty > 0 && x.quantity > 0 && x.symbol === '270042'));
check('今日明细含取价模式标注', tv.items.every((i) => !!i.priceModeText), JSON.stringify(tv.items.map((i) => i.priceModeText)));
check('今日明细按市场分组', Array.isArray(tv.byMarket) && tv.byMarket.length > 0, `${tv.byMarket.length} 组`);

console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===\n`);
process.exit(fail ? 1 : 0);
