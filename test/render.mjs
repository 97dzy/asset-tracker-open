// ============================================================
//  前端渲染冒烟测试
//  在最小 DOM 桩里执行 public/app.js，逐个视图跑一遍，
//  确保没有「未定义函数 / 模板拼接错误」这类只在运行时才炸的问题。
//  node test/render.mjs
// ============================================================

import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
const terminalCss = readFileSync(new URL('../public/terminal-theme.css', import.meta.url), 'utf8');

const noop = () => {};
function makeEl() {
  const el = {
    innerHTML: '', outerHTML: '', textContent: '', value: '', checked: false, files: [],
    style: {}, dataset: {}, children: [],
    addEventListener: noop, removeEventListener: noop, appendChild: noop, remove: noop,
    focus: noop, blur: noop, click: noop, contains: () => false, setSelectionRange: noop, getAttribute: () => null,
    querySelector: () => null, querySelectorAll: () => [], closest: () => null,
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
  };
  return el;
}

const rootEl = makeEl();
const modalEl = makeEl();
const frames = [];
const savedPrefs = new Map();
const mobileQuery = { matches: false, addEventListener: noop };
const document = {
  querySelector: (selector) => selector === '#root' ? rootEl : selector === '#modal-root' ? modalEl : makeEl(),
  getElementById: () => null,
  createElement: () => makeEl(),
  addEventListener: noop,
  hidden: false,
  body: makeEl(),
  documentElement: { dataset: {}, style: { setProperty: noop } },
};
const window = { addEventListener: noop, location: { href: 'http://localhost/' }, __searchTimer: null };
const ctx = {
  createFrameMeter:()=>({start:noop,stop:noop}),patchQuoteDom:noop,
  document,
  window,
  console,
  setTimeout,
  clearTimeout,
  setInterval: () => 0,
  clearInterval: noop,
  requestAnimationFrame: (fn) => { frames.push(fn); return frames.length; },
  matchMedia: (query) => query.includes('720px') ? mobileQuery : { matches: false, addEventListener: noop },
  URL: Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: noop }),
  Blob: class { constructor() { this.size = 0; } },
  AbortSignal,
  fetch: async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '' }),
  localStorage: { getItem: (key) => savedPrefs.get(key) || null, setItem: (key, value) => savedPrefs.set(key, value) },
};
ctx.globalThis = ctx;
vm.createContext(ctx);

// 构造一份最小但结构完整的假数据（字段与后端返回保持一致）
const harness = `
S.base = 'CNY';
S.settings = { base_currency: 'CNY', quote_refresh_ms: '30000', demo_data: '1' };
S.overview = {
  base: 'CNY', totalValue: 12345.67, netWorth: 13345.67, totalCost: 11000,
  totalUnrealized: 1345.67, totalUnrealizedPct: 12.23, totalRealized: 3400,
  totalPnl: 4745.67, totalPnlPct: 30.1, todayPnl: 88.5, todayPnlPct: 0.72,
  netInvested: 15700, grossBuy: 20000, fees: 45, dividend: 120,
  positionCount: 2, assetCount: 3, pendingValue: 1000, pendingCount: 1,
  categoryCount: 2,
  // 圆盘按「资产类别」分，颜色随类别下发
  allocation: [
    { key: 'NASDAQ100', label: '纳斯达克100', short: '纳指100', color: '#4a8fd4', value: 9000, cost: 8000, pnl: 1000, pct: 72.9, count: 1, markets: ['公募基金'], names: ['大成纳斯达克100ETF联接(QDII)A'] },
    { key: 'DIVIDEND', label: '红利低波', short: '红利低波', color: '#e0a03f', value: 3345.67, cost: 3000, pnl: 345.67, pct: 27.1, count: 1, markets: ['公募基金'], names: ['易方达中证红利低波动ETF联接发起式A'] },
  ],
  updatedAt: '2026-09-21T19:00:00.000Z',
};
S.today = {
  base: 'CNY', date: '2026-09-21', total: 88.5, totalValue: 12345.67, prevValue: 12257.17, pct: 0.72,
  items: [
    { assetId: 1, market: 'CN_STOCK', marketLabel: 'A 股', marketShort: 'A 股', symbol: '600519', name: '贵州茅台',
      currency: 'CNY', category: 'CONSUMER', categoryLabel: '消费', categoryColor: '#d97ba8',
      priceMode: 'INTRADAY', priceModeText: '盘中穿透',
      priceState: 'INTRADAY', priceStateText: '盘中穿透', priceStateTip: '交易时段内穿透显示实时价', priceStateCls: 'intraday',
      settleDays: 1, settleText: 'T+1 确认', shareText: '份额已确认', sharePending: false, pendingCount: 0, dayLabel: '今日',
      price: 1252.57, prevClose: 1257.1, changePct: -0.36, quantity: 100, costBase: 121530, dayChange: -453,
      dayChangeBase: -453, marketValueBase: 125257, quoteTime: '2026-09-21', isEstimate: false, isStale: false, priceMissing: false },
    { assetId: 2, market: 'CRYPTO', marketLabel: '加密货币', marketShort: '币', symbol: 'BTC', name: 'Bitcoin',
      currency: 'USD', category: 'BTC', categoryLabel: 'BTC', categoryColor: '#f7931a',
      priceMode: 'LIVE', priceModeText: '实时',
      priceState: 'LIVE', priceStateText: '实时', priceStateTip: '7×24 实时报价', priceStateCls: 'live',
      settleDays: 0, settleText: '实时确认', shareText: '', sharePending: false, pendingCount: 0, dayLabel: '今日',
      price: 84857, prevClose: 80487, changePct: 5.43, quantity: 0.1, costBase: 57121, dayChange: 437,
      dayChangeBase: 3102.7, marketValueBase: 60353.5, quoteTime: '2026-09-21', isEstimate: false, isStale: false, priceMissing: false },
    // 官方净值当晚已出：必须显示「净值已出」，不能再是「盘中穿透」
    { assetId: 4, market: 'CN_FUND', marketLabel: '公募基金', marketShort: '基金', symbol: '008749',
      name: '富国中证科技50策略ETF联接A',
      currency: 'CNY', category: 'TECH', categoryLabel: '科技', categoryColor: '#4db6a0',
      priceMode: 'INTRADAY', priceModeText: '盘中穿透',
      priceState: 'SETTLED', priceStateText: '净值已出', priceStateTip: '今日官方净值已公布、申购份额已确认', priceStateCls: 'settled',
      settleDays: 1, settleText: 'T+1 确认', shareText: '份额已确认', sharePending: false, pendingCount: 0, dayLabel: '今日',
      price: 1.5298, prevClose: 1.51590071, changePct: 0.9169, quantity: 653.7, costBase: 999.97, dayChange: 9.08,
      dayChangeBase: 9.08, marketValueBase: 1000.02, quoteTime: '2026-09-21', isEstimate: false, isStale: false, priceMissing: false },
    { assetId: 5, market: 'CN_FUND', marketLabel: '公募基金', marketShort: '基金', symbol: '000834',
      name: '大成纳斯达克100ETF联接(QDII)A',
      currency: 'CNY', category: 'NASDAQ100', categoryLabel: '纳斯达克100', categoryColor: '#4a8fd4',
      priceMode: 'CLOSE_FIXED', priceModeText: '收盘价固定',
      priceState: 'FIXED', priceStateText: '收盘价固定', priceStateTip: '只取最近一次收盘数据', priceStateCls: 'fixed',
      settleDays: 2, settleText: 'T+2 确认', shareText: '份额已确认', sharePending: false, pendingCount: 0, dayLabel: '最近交易日',
      price: 6.2704, prevClose: 6.16889697, changePct: 1.6454, quantity: 33.5, costBase: 210.14, dayChange: 3.4,
      dayChangeBase: 3.4, marketValueBase: 210.06, quoteTime: '2026-09-17', isEstimate: false, isStale: false, priceMissing: false },
  ],
  byMarket: [
    { market: 'CN_STOCK', label: 'A 股', short: 'A 股', dayLabel: '今日', value: 125257, dayChangeBase: -453, count: 1, pct: -3.7,
      priceState: 'INTRADAY', priceStateText: '盘中穿透', priceStateTip: '交易时段内穿透显示实时价',
      states: [{ key: 'INTRADAY', label: '盘中穿透', tip: '交易时段内穿透显示实时价', cls: 'intraday', count: 1, value: 125257, dayChangeBase: -453 }] },
    { market: 'CRYPTO', label: '加密货币', short: '币', dayLabel: '今日', value: 60353.5, dayChangeBase: 3102.7, count: 1, pct: 25.3,
      priceState: 'LIVE', priceStateText: '实时', priceStateTip: '7×24 实时报价',
      states: [{ key: 'LIVE', label: '实时', tip: '7×24 实时报价', cls: 'live', count: 1, value: 60353.5, dayChangeBase: 3102.7 }] },
    // 同一市场内两种状态并存：芯片里要能同时渲染「净值已出」和「收盘价固定」
    { market: 'CN_FUND', label: '公募基金', short: '基金', dayLabel: '今日', value: 1210.08, dayChangeBase: 12.48, count: 2, pct: 1.04,
      priceState: 'SETTLED', priceStateText: '净值已出', priceStateTip: '今日官方净值已公布',
      states: [
        { key: 'SETTLED', label: '净值已出', tip: '今日官方净值已公布', cls: 'settled', count: 1, value: 1000.02, dayChangeBase: 9.08 },
        { key: 'FIXED', label: '收盘价固定', tip: '只取最近一次收盘数据', cls: 'fixed', count: 1, value: 210.06, dayChangeBase: 3.4 },
      ] },
  ],
  pending: [{ assetId: 3, market: 'CN_FUND', symbol: '161725', name: '招商中证白酒', quantity: 1888, amountBase: 1000, settleDate: '2026-09-22', settleText: 'T+1 确认', currency: 'CNY' }],
  pendingTotal: 1000,
  updatedAt: '2026-09-21T19:00:00.000Z',
};
// 「待确认」= 在途份额 + 定投等净值，后端已合并成一份清单（items/groups 都含两类）
const pendingInTransit = {
  id: 11, assetId: 3, market: 'CN_FUND', marketLabel: '公募基金', marketShort: '基金', symbol: '161725', name: '招商中证白酒指数A',
  currency: 'CNY', tradeDate: '2026-09-21', settleDate: '2026-09-22', daysLeft: 1, quantity: 1888, price: 0.5296, fee: 0,
  amount: 999.9, amountBase: 999.9, currentPrice: 0.5296, currentValueBase: 999.9, floatingPnlBase: 0, floatingPct: 0,
  isEstimate: true, source: 'DCA', planId: 5, planName: '白酒月定投', note: '定投', settleText: 'T+1 确认',
  priceModeText: '盘中穿透', isQdii: false, waitingNav: false,
};
const pendingWaitingNav = {
  id: 'nav-61', assetId: 3, market: 'CN_FUND', marketLabel: '公募基金', marketShort: '基金', symbol: '016452',
  name: '南方纳斯达克100指数发起(QDII)A', currency: 'CNY', tradeDate: '2026-09-21', settleDate: null, daysLeft: null,
  quantity: 0, price: 0, fee: 0, amount: 10, amountBase: 10, currentPrice: null, currentValueBase: 10,
  floatingPnlBase: 0, floatingPct: 0, isEstimate: false, source: 'DCA', planId: 4, planName: '纳指日投',
  note: '已扣款 10，2026-09-21 净值未出，份额待确认', settleText: '等净值公布', waitingNav: true, overdueDays: 0,
};
S.pending = {
  base: 'CNY', date: '2026-09-21',
  items: [pendingInTransit, pendingWaitingNav],
  groups: [
    { date: '2026-09-22', daysLeft: 1, waitingNav: false, count: 1, amountBase: 999.9, items: [pendingInTransit] },
    { date: null, daysLeft: null, waitingNav: true, count: 1, amountBase: 10, items: [pendingWaitingNav] },
  ],
  count: 2, shareCount: 1, navCount: 1,
  totalAmountBase: 1009.9, totalValueBase: 1009.9, totalPnlBase: 0,
  nearestSettleDate: '2026-09-22', updatedAt: '2026-09-21T19:00:00.000Z',
  awaiting: [
    { id: 61, planId: 4, planName: '纳指日投', assetId: 3, symbol: '016452',
      assetName: '南方纳斯达克100指数发起(QDII)A', currency: 'CNY', market: 'CN_FUND',
      date: '2026-09-21', amount: 10, message: '已扣款 10，2026-09-21 净值未出，份额待确认', overdueDays: 0 },
  ],
};
S.positions = [
  { assetId: 1, market: 'CN_STOCK', marketLabel: 'A 股', marketShort: 'A 股', symbol: '600519', name: '贵州茅台', currency: 'CNY',
    category: 'CONSUMER', categoryLabel: '消费', categoryShort: '消费', categoryColor: '#d97ba8',
    priceMode: 'INTRADAY', priceModeText: '盘中穿透', settleDays: 1, settleText: 'T+1 确认',
    priceState: 'INTRADAY', priceStateText: '盘中穿透', priceStateCls: 'intraday', priceStateTip: '交易时段内穿透显示实时价',
    quantity: 100, avgCost: 1215.3, cost: 121530, costBase: 121530,
    price: 1252.57, prevClose: 1257.1, changePct: -0.36, changeAmt: -4.53, isEstimate: false, isStale: false, priceMissing: false,
    marketValue: 125257, marketValueBase: 125257, unrealized: 3727, unrealizedBase: 3727, unrealizedPct: 3.07,
    realized: 3470, realizedBase: 3470, dayChangeBase: -453, dayChangePct: -0.36, totalPnlBase: 7197,
    totalPnlPct: 45.8, pendingQty: 0, pendingAmount: 0, pendingAmountBase: 0, pendingSettleDate: null, pendingCount: 0,
    isPending: false, hasPosition: true, isClosed: false, txCount: 3, netInvested: 100000, netInvestedBase: 100000,
    grossBuy: 100000, dividend: 0, fees: 10, buyCount: 2, sellCount: 1 },
  { assetId: 2, market: 'CRYPTO', marketLabel: '加密货币', marketShort: '币', symbol: 'BTC', name: 'Bitcoin', currency: 'USD',
    category: 'BTC', categoryLabel: 'BTC', categoryShort: 'BTC', categoryColor: '#f7931a',
    priceMode: 'LIVE', priceModeText: '实时', settleDays: 0, settleText: '实时确认',
    priceState: 'LIVE', priceStateText: '实时', priceStateCls: 'live', priceStateTip: '7×24 实时报价',
    quantity: 0.1, avgCost: 80452, cost: 8045.2, costBase: 57121,
    price: 84857, prevClose: 80487, changePct: 5.43, changeAmt: 4370, isEstimate: false, isStale: false, priceMissing: false,
    marketValue: 8485.7, marketValueBase: 60353.5, unrealized: 440.5, unrealizedBase: 3133.5, unrealizedPct: 5.47,
    realized: 0, realizedBase: 0, dayChangeBase: 3102.7, dayChangePct: 5.43, totalPnlBase: 3133.5,
    totalPnlPct: 38.9, pendingQty: 0, pendingAmount: 0, pendingAmountBase: 0, pendingSettleDate: null, pendingCount: 0,
    isPending: false, hasPosition: true, isClosed: false, txCount: 1, netInvested: 8045.2, netInvestedBase: 57121,
    grossBuy: 8045.2, dividend: 0, fees: 0, buyCount: 1, sellCount: 0 },
  { assetId: 3, market: 'CN_FUND', marketLabel: '公募基金', marketShort: '基金', symbol: '161725', name: '招商中证白酒指数A', currency: 'CNY',
    category: 'CONSUMER', categoryLabel: '消费', categoryShort: '消费', categoryColor: '#d97ba8',
    priceMode: 'INTRADAY', priceModeText: '盘中穿透', settleDays: 1, settleText: 'T+1 确认',
    priceState: 'ESTIMATE', priceStateText: '盘中估值', priceStateCls: 'intraday', priceStateTip: '交易时段内的估算净值',
    quantity: 0, avgCost: 0, cost: 0, costBase: 0,
    price: 0.5296, prevClose: 0.5243, changePct: 1.01, isEstimate: true, isStale: false, priceMissing: false,
    marketValue: 0, marketValueBase: 0, unrealized: 0, unrealizedBase: 0, unrealizedPct: 0, realized: 0, realizedBase: 0,
    dayChangeBase: 0, dayChangePct: 0, totalPnlBase: 0, totalPnlPct: 0,
    pendingQty: 1888, pendingAmount: 999.9, pendingAmountBase: 999.9, pendingSettleDate: '2026-09-22', pendingCount: 1,
    isPending: true, hasPosition: false, isClosed: false, txCount: 1, netInvested: 999.9, netInvestedBase: 999.9,
    grossBuy: 0, dividend: 0, fees: 0, buyCount: 0, sellCount: 0 },
];
S.plans = [{
  id: 5, name: '白酒月定投', status: 'ACTIVE', statusText: '进行中', scheduleText: '每月 15 日', modeText: '自动记账',
  amount: 1500, baseAmount: 1000, next_run_at: '2026-10-15', last_run_at: '2026-09-21',
  amountChanges: [{ id: 1, plan_id: 5, effective_from: '2026-08-01', amount: 1500, note: '涨工资' }],
  priceMode: 'INTRADAY', priceModeText: '盘中穿透',
  settleText: 'T+1 确认', isOverdue: false, nextRunInDays: 24,
  asset: { id: 3, market: 'CN_FUND', symbol: '161725', name: '招商中证白酒指数A', currency: 'CNY', currentPrice: 0.5296, isEstimate: true, priceMissing: false },
  stats: { periods: 4, invested: 4000, investedBase: 4000, shares: 7565.4, avgPrice: 0.5287, price: 0.5296, marketValue: 4006.4,
    marketValueBase: 4006.4, profit: 6.4, profitBase: 6.4, profitPct: 0.16, currency: 'CNY', base: 'CNY',
    counts: { SUCCESS: 4, AWAITING_NAV: 2, PENDING: 0, SKIPPED: 0, FAILED: 0 } },
}];
S.dcaSummary = {
  base: 'CNY', total: 1, active: 1, paused: 0, periods: 4, investedBase: 4000, valueBase: 4006.4,
  profitBase: 6.4, profitPct: 0.16, portfolioValue: 185610.5, portfolioPct: 2.16,
  pendingCount: 0, failedCount: 0, plans: [],
  // 投额统计：今日 / 本月 / 今年（自然年）。金额随定投期内改档而不同。
  // 口径只含「进行中」的计划（暂停的计划不会扣款）
  amountScope: 'ACTIVE', amountScopePlans: 1,
  todayAmount: 1500, todayCount: 1, todayExecuted: 0, todayAwaiting: 2, todayPlans: 1,
  monthAmount: 3000, monthCount: 2, monthExecuted: 1, monthLabel: '2026-09',
  yearAmount: 16500, yearCount: 11, yearExecuted: 7, yearLabel: '2026',
};
S.transactions = [{ id: 1, trade_date: '2026-09-15', asset_name: '招商中证白酒指数A', symbol: '161725', type: 'BUY',
  typeText: '加仓（买入）', quantity: 1888, price: 0.5296, amount: 999.9, source: 'DCA', settle_date: '2026-09-22' }];
S.assets = [{ id: 3, market: 'CN_FUND', symbol: '161725', name: '招商中证白酒指数A', currency: 'CNY', tx_count: 1, plan_count: 1,
  category: 'CONSUMER', categoryManual: null, categoryAuto: 'CONSUMER', categoryLabel: '消费', categoryColor: '#d97ba8',
  rules: { settleDays: 1, priceMode: 'INTRADAY', settleText: 'T+1 确认', priceModeText: '盘中穿透', isQdii: false } }];
S.detail = {
  position: S.positions[0], base: 'CNY',
  transactions: S.transactions, history: [{ date: '2026-09-18', price: 0.5283 }, { date: '2026-09-21', price: 0.5296 }],
};
S.hist = { points: [{ date: '2026-09-18', value: 0.5283 }, { date: '2026-09-21', value: 0.5296 }], loading: false, key: 'CN_FUND:161725' };
S.imp = { kind: 'positions', csv: 'market,symbol,name,quantity,avgCost,fee,tradeDate,note\\nCN_STOCK,600519,贵州茅台,100,1250.5,5,2026-01-10,初始建仓', mode: 'merge', busy: false, err: null,
  preview: { total: 1, valid: 1, invalid: 0, newAssets: 1, transactions: 1, warnings: [], errors: [],
    items: [{ lineNo: 2, market: 'CN_STOCK', symbol: '600519', name: '贵州茅台', quantity: 100, avgCost: 1250.5, tradeDate: '2026-01-10', action: 'create-asset' }] } };
S.meta = { markets: [], priceModes: [], frequencies: {}, transactionTypes: {}, settings: {}, baseCurrency: 'CNY',
  categories: [
    { key: 'NASDAQ100', label: '纳斯达克100', color: '#4a8fd4', short: '纳指100' },
    { key: 'TECH', label: '科技', color: '#4db6a0', short: '科技' },
    { key: 'DIVIDEND', label: '红利低波', color: '#e0a03f', short: '红利低波' },
    { key: 'BTC', label: 'BTC', color: '#f7931a', short: 'BTC' },
    { key: 'ETH', label: 'ETH', color: '#7b8cf0', short: 'ETH' },
    { key: 'OTHER', label: '其他', color: '#9aa8b0', short: '其他' },
  ] };
S.notice = { html: '已补录 4 期，共 ¥4,000.00 已计入总资产。' };
S.version = {
  name: 'asset-tracker', version: '1.2.0', description: '基金 / 股票 / 加密货币资产实时追踪与成本核算',
  engines: { node: '>=22.5.0' }, releaseCount: 3, changeCount: 14,
  latest: { version: '1.2.0', date: '2026-09-21', label: '正式版', latest: true },
  current: { version: '1.2.0', date: '2026-09-21', label: '正式版', latest: true },
  changelogMissing: false, changelogPath: 'CHANGELOG.md',
  changelog: [
    { version: '1.2.0', isVersioned: true, date: '2026-09-21', label: '正式版', subtitle: '定投改档、持仓校正、登录保护。', latest: true, count: 3,
      groups: [
        { key: 'added', label: '新增', tone: 'mint', items: ['登录密码保护', '持仓校正（ADJUST 流水）', '今日 / 本月 / 今年定投金额'] },
        { key: 'fixed', label: '修复', tone: 'accent', items: ['设置里的行情刷新间隔下拉框点开即关'] },
        { key: 'improved', label: '优化', tone: 'purple', items: ['交易流水分页加载 + 表头吸顶'] },
      ] },
    { version: '1.1.0', isVersioned: true, date: '2026-09-21', label: '正式版', subtitle: '第一个对外正式版。', latest: false, count: 3,
      groups: [
        { key: 'added', label: '新增', tone: 'mint', items: ['全站联动：交易流水是唯一真相源', '定投历史自动补录', '待确认明细'] },
        { key: 'fixed', label: '修复', tone: 'accent', items: ['前端模板字符串括号不配对导致整站白屏'] },
        { key: 'changed', label: '变更', tone: 'warn', items: ['基准货币锁定为人民币 CNY'] },
      ] },
    { version: '0.5.0', isVersioned: true, date: '2026-09-21', label: '开发里程碑', subtitle: '', latest: false, count: 1,
      groups: [{ key: 'added', label: '新增', tone: 'mint', items: ['结算周期（T+N）支持'] }] },
  ],
};

// ------------------------------------------------------------
//  v1.2.0 本轮新增的前端状态
// ------------------------------------------------------------
S.auth = { enabled: false, hasPassword: false, authenticated: true, rememberDays: 30 };
S.login = { password: '', remember: true, busy: false, err: null };
S.txLimit = 100; S.txTotal = 3; S.txHasMore = true; S.txBusy = false;
S.planAmount = {
  plan: S.plans[0], planId: 5, effectiveFrom: '2026-10-15', amount: '1500', note: '',
  changes: S.plans[0].amountChanges, cur: 'CNY', err: null, busy: false,
};
S.correct = {
  pos: S.positions[0], assetId: 1, quantity: '100', cost: '121530',
  tradeDate: '2026-09-21', note: '', err: null, busy: false,
};

const results = [];
function probe(name, fn) {
  try {
    const html = fn();
    if (typeof html !== 'string') throw new Error('返回值不是字符串');
    if (html.includes('undefined')) throw new Error('渲染结果含 undefined');
    if (html.includes('NaN')) throw new Error('渲染结果含 NaN');
    if (html.length < 40) throw new Error('渲染结果过短：' + html.slice(0, 80));
    results.push([name, true, html.length]);
  } catch (e) {
    results.push([name, false, e.message]);
  }
}

probe('总览', viewOverview);
probe('今日收益明细', viewTodayDetail);
probe('持仓列表', viewPositions);
probe('待确认板块', viewPending);
probe('标的详情', viewDetail);
probe('定投板块', viewPlans);
probe('交易页', viewTrades);
probe('导入导出页', viewImport);
probe('设置页', viewSettings);
probe('更新日志弹窗', modalChangelog);
probe('整页外壳', viewShell);
probe('总览-无数据', () => { const o = S.overview, p = S.positions, t = S.today, q = S.pending; S.overview = null; S.positions = []; S.today = null; S.pending = null;
  const h = viewShell(); S.overview = o; S.positions = p; S.today = t; S.pending = q; return h; });
// —— v1.2.0 新增的几屏 ——
probe('登录页', viewLogin);
probe('登录外壳（已开启保护且未登录）', () => {
  const a = S.auth;
  S.auth = { enabled: true, hasPassword: true, authenticated: false, rememberDays: 30 };
  const h = viewShell();
  S.auth = a;
  return h;
});
probe('改金额弹窗（定投期内改档）', modalPlanAmount);
probe('持仓校正弹窗', modalCorrect);
probe('执行历史-含待确认期次', () => modalHistory({
  planName: '纳指日投',
  executions: [
    { id: 61, planned_date: '2026-09-21', amount: 10, price: null, quantity: null, transaction_id: null,
      status: 'AWAITING_NAV', statusText: '待确认' },
    { id: 60, planned_date: '2026-09-18', amount: 10, price: 2.292, quantity: 4.36, transaction_id: 134,
      status: 'SUCCESS', statusText: '已记账' },
  ],
}));
// 没有「等净值」条目时，重试取净值入口不该出现
probe('待确认页-只有待确认份额', () => (() => {
  const snap = S.pending;
  const shareItems = snap.items.filter((x) => !x.waitingNav);
  const shareGroups = snap.groups
    .filter((g) => !g.waitingNav)
    .map((g) => ({ ...g, items: g.items.filter((x) => !x.waitingNav) }));
  S.pending = { ...snap, items: shareItems, groups: shareGroups, awaiting: [], count: shareItems.length, navCount: 0 };
  const h = viewPending();
  S.pending = snap;
  return h;
})());
probe('交易页-已全部加载', () => {
  const t = S.txTotal; const m = S.txHasMore;
  S.txTotal = 1; S.txHasMore = false;
  const h = viewTrades();
  S.txTotal = t; S.txHasMore = m;
  return h;
});

// —— v1.8.3 通知中心：首页铃铛 + Telegram 模态框（每类型独立板块 + 发送记录）——
const NT_STATE = {
  config: {
    channels: {
      telegram: { enabled: true, botToken: '••••CDEF', botTokenSet: true, chatId: '424242' },
    },
    types: {
      dca_result: { enabled: true, channels: { telegram: true }, onlyFailures: true },
      dca_confirm: { enabled: true, channels: { telegram: true } },
      settle_done: { enabled: false, channels: { telegram: true } },
      daily_digest: { enabled: true, channels: { telegram: true }, time: '20:30' },
      position_move: { enabled: true, channels: { telegram: true }, thresholdPct: 5 },
      portfolio_move: { enabled: false, channels: { telegram: true }, thresholdPct: 3 },
      nasdaq_quota: { enabled: true, channels: { telegram: true }, time: '08:00' },
      quote_error: { enabled: false, channels: { telegram: true }, quietMinutes: 30 },
      auth_alert: { enabled: true, channels: { telegram: true } },
    },
  },
  types: [
    { key: 'dca_result', label: '定投执行结果', desc: '每期自动记账后推送' },
    { key: 'dca_confirm', label: '定投待手动确认', desc: '提醒确认模式的计划到期后推送' },
    { key: 'settle_done', label: '申购份额到账', desc: '待确认期次拿到净值落账时推送' },
    { key: 'daily_digest', label: '每日持仓汇总', desc: '每天固定时间推送总资产与今日盈亏' },
    { key: 'position_move', label: '个人持仓大幅异动', desc: '持仓超过阈值时推送' },
    { key: 'portfolio_move', label: '组合整体大幅异动', desc: '组合超过阈值时推送' },
    { key: 'nasdaq_quota', label: '纳斯达克100申购额度日报', desc: '每天早上推送额度变化' },
    { key: 'quote_error', label: '行情数据源异常', desc: '某一路行情抓不到了才推送' },
    { key: 'auth_alert', label: '登录保护告警', desc: '连续输错密码触发锁定时推送' },
  ],
  channels: [
    { key: 'telegram', label: 'Telegram', fields: [
      { key: 'botToken', label: 'Bot Token', secret: true, placeholder: '' },
      { key: 'chatId', label: 'Chat ID', secret: false, placeholder: '' },
    ] },
  ],
};
const NT_LOG = [
  { id: 2, createdAt: '2026-09-29T10:01:00.000Z', type: 'daily_digest', typeLabel: '每日持仓汇总', channel: 'telegram', channelLabel: 'Telegram', ok: false, detail: 'HTTP 401：Unauthorized', title: '今日持仓汇总' },
  { id: 1, createdAt: '2026-09-29T10:00:00.000Z', type: 'dca_result', typeLabel: '定投执行结果', channel: 'telegram', channelLabel: 'Telegram', ok: true, detail: '已发送', title: '测试通知' },
];
probe('通知中心-模态框', () => {
  const snapN = S.notify, snapD = S.notifyDraft, snapL = S.notifyLog;
  S.notify = NT_STATE;
  S.notifyDraft = {};
  S.notifyLog = NT_LOG;
  const h = modalNotify();
  S.notify = snapN; S.notifyDraft = snapD; S.notifyLog = snapL;
  return h;
});
// 预取失败 / 还没拉到配置时打开铃铛 → 加载态，不能崩
probe('通知中心-加载态', () => {
  const snapN = S.notify;
  S.notify = null;
  const h = modalNotify();
  S.notify = snapN;
  return h;
});
probe('首页铃铛-有启用通知', () => {
  const snapN = S.notify;
  S.notify = NT_STATE;   // 6 类启用 → 徽标 6
  const h = viewShell();
  S.notify = snapN;
  return h;
});
probe('首页铃铛-未启用', () => {
  const snapN = S.notify;
  S.notify = { ...NT_STATE, config: { ...NT_STATE.config, types: {} } };
  const h = viewShell();
  S.notify = snapN;
  return h;
});

globalThis.__results = results;
globalThis.__render = {
  shell: viewShell(),
  login: viewLogin(),
  changelog: modalChangelog(),
  settings: ['general','security','data'].map(section=>{S.settingsSection=section;const html=viewSettings();S.settingsSection=null;return html;}).join(''),
  overview: viewOverview(),
  today: viewTodayDetail(),
  positions: viewPositions(),
  pending: viewPending(),
  detail: viewDetail(),
  plans: viewPlans(),
  trades: viewTrades(),
  // 流水全部加载完的样子（没有「加载更多」，明确告知到底了）
  tradesFull: (() => {
    const t = S.txTotal, m = S.txHasMore;
    S.txTotal = 1; S.txHasMore = false;
    const h = viewTrades();
    S.txTotal = t; S.txHasMore = m;
    return h;
  })(),
  // 已开启登录保护时的设置页（改密码 / 关闭保护 / 退出登录）
  settingsOn: (() => {
    const a = S.auth;
    S.auth = { enabled: true, hasPassword: true, authenticated: true, rememberDays: 30 };
    S.settingsSection='security';const h = viewSettings();S.settingsSection=null;
    S.auth = a;
    return h;
  })(),
  // 「关过保护但密码还在」的设置页（不该要旧密码，否则用户再也开不回来）
  settingsReopen: (() => {
    const a = S.auth;
    S.auth = { enabled: false, hasPassword: true, authenticated: true, rememberDays: 30 };
    S.settingsSection='security';const h = viewSettings();S.settingsSection=null;
    S.auth = a;
    return h;
  })(),
  planAmount: modalPlanAmount(),
  // 待确定期次（钱已扣、净值未出）
  historyAwaiting: modalHistory({
    planName: '纳指日投',
    executions: [
      { id: 61, planned_date: '2026-09-21', amount: 10, price: null, quantity: null, transaction_id: null,
        status: 'AWAITING_NAV', statusText: '待确认' },
    ],
  }),
  // 通知中心模态框（v1.8.0/1.8.1：铃铛弹出，渠道配置 + 六个类型独立板块 + 发送记录）
  notify: (() => {
    const snapN = S.notify, snapD = S.notifyDraft, snapL = S.notifyLog;
    S.notify = NT_STATE;
    S.notifyDraft = {};
    S.notifyLog = NT_LOG;
    const h=['rules','delivery','history'].map(section=>{S.notifySection=section;return modalNotify();}).join('');S.notifySection=null;
    S.notify = snapN; S.notifyDraft = snapD; S.notifyLog = snapL;
    return h;
  })(),
  // 首页铃铛：有启用通知时带徽标
  shellBell: (() => {
    const snapN = S.notify;
    S.notify = NT_STATE;
    const h = viewShell();
    S.notify = snapN;
    return h;
  })(),
  // 首页铃铛：没有任何类型启用时无徽标
  shellBellOff: (() => {
    const snapN = S.notify;
    S.notify = { ...NT_STATE, config: { ...NT_STATE.config, types: {} } };
    const h = viewShell();
    S.notify = snapN;
    return h;
  })(),
  pendingNoAwaiting: (() => {
    const snap = S.pending;
    const shareItems = snap.items.filter((x) => !x.waitingNav);
    const shareGroups = snap.groups
      .filter((g) => !g.waitingNav)
      .map((g) => ({ ...g, items: g.items.filter((x) => !x.waitingNav) }));
    S.pending = { ...snap, items: shareItems, groups: shareGroups, awaiting: [], count: shareItems.length, navCount: 0 };
    const h = viewPending();
    S.pending = snap;
    return h;
  })(),
  correct: modalCorrect(),
  assetModal: (() => { S.assetForm = null; return modalAsset(); })(),
  summaryAssets: modalSummary({ panel: 'assets' }),
  allocationModal: modalAllocation(),
  allocationCategories: (()=>{const before=S.modal;S.modal={name:'allocation',props:{allocationMode:'categories'}};try{return modalAllocation();}finally{S.modal=before;}})(),
  summaryToday: modalSummary({ panel: 'today' }),
  summaryPending: modalSummary({ panel: 'pending' }),
  summaryTotal: (() => {
    const snap = S.cal;
    S.cal = { loading: false, openDate: null, data: { month: '2026-09',
      days: [{ date: '2026-09-21', pnl: 88.5 }], summary: { pnl: 88.5, winDays: 1, loseDays: 0 },
      range: { min: '2026-08', max: '2026-09' } } };
    const h = modalSummary({ panel: 'total' }); S.cal = snap; return h;
  })(),
  allocationHoldings: (() => {
    const snap = WB_UI.allocation; WB_UI.allocation = 'holdings';
    const h = wbAllocation(); WB_UI.allocation = snap; return h;
  })(),
  collapsedAllocation: (() => {
    WB_UI.collapsed.allocation = true; const h = wbAllocation();
    delete WB_UI.collapsed.allocation; return h;
  })(),
  mobilePositions: (() => {
    MQ_MOBILE.matches = true; const h = viewPositions(); MQ_MOBILE.matches = false; return h;
  })(),
  shellMore: (() => {
    S.moreOpen = true; const h = viewShell(); S.moreOpen = false; return h;
  })(),
  unavailablePosition: posCard({ ...S.positions[0], priceMissing:true, isStale:true }),
  positionMore: modalPositionMore({ id: 1 }),
  positionMoreMissing: modalPositionMore({ id: -1 }),
  positionMoreDialog: (() => {
    const snap = S.modal; S.modal = { name:'positionMore', props:{ id:1 } };
    renderModal(); const h = modalRoot.innerHTML; S.modal = snap; return h;
  })(),
};
`;
// 单测主动驱动视图与加载函数，不启动真实页面的后台 boot / 轮询。
vm.runInContext(src.replace(/^import .* from .*;\r?\n/gm,'').replace(/\nboot\(\);\s*$/, '') + harness, ctx, { filename: 'app.js' });
const results = ctx.__results || globalThis.__results;

let pass = 0; let fail = 0;
console.log('\n=== 前端视图渲染冒烟 ===\n');
for (const [name, ok, info] of results) {
  if (ok) { pass += 1; console.log(`  ✓ ${name}（${info} 字节）`); } else { fail += 1; console.log(`  ✗ ${name} → ${info}`); }
}

// 顺手检查 CSS 里被引用的关键类是否存在
const need = ['.tag.mode', '.group-head', '.workbench', '.notice-banner', '.chips',
  '.tag.accent', '.ch-timeline', '.ch-node', '.ch-items', '.ch-summary',
  // 本轮新增：状态标签、类别、分布图、指标强调、持仓投入列
  '.tag.mode.settled', '.cat-dot', '.cat-chip', '.alloc-chart', '.wb-allocation-list',
  '.metric.tone-up', '.metric.tone-down', '.col-invest', '.mv-cell',
  // v1.2.0 新增：登录页、登录保护面板、金额变更痕迹、校正、流水滚动区
  '.login-wrap', '.login-card', '.login-brand', '.login-lock', '.login-err', '.lg-btn',
  '.login-foot', '.check.inline', '.sec-state', '.amt-history', '.amt-chip',
  '.correct-now', '.tx-scroll', '.tx-foot', '.col-act', '.nowrap', '.sub-head',
  '.grid.metrics.three', '.tag.purple',
  // v1.8.0 通知中心
  '.nt-ch-head', '.nt-row', '.chk', '.nt-type'];
for (const n of need) {
  const ok = css.includes(n);
  if (ok) { pass += 1; console.log(`  ✓ 样式 ${n} 已定义`); } else { fail += 1; console.log(`  ✗ 样式 ${n} 缺失`); }
}

// 内容断言
const R = ctx.__render || {};
function contains(label, haystack, needle) {
  const ok = String(haystack || '').includes(needle);
  if (ok) { pass += 1; console.log(`  ✓ ${label}`); } else { fail += 1; console.log(`  ✗ ${label}（未找到 ${needle}）`); }
}
function lacks(label, haystack, needle) {
  const ok = !String(haystack || '').includes(needle);
  if (ok) { pass += 1; console.log(`  ✓ ${label}`); } else { fail += 1; console.log(`  ✗ ${label}（不该出现 ${needle}）`); }
}
contains('外壳使用终端顶部导航', R.shell, 'workbench terminal-shell');
lacks('终端外壳不再渲染旧侧栏', R.shell, 'class="wb-sidebar"');
contains('设置页显示当前版本号', R.settings, 'v1.2.0');
contains('更新日志含「当前版本」', R.changelog, '当前版本');
contains('更新日志渲染版本节点', R.changelog, 'ch-node');
contains('更新日志渲染新增分类', R.changelog, '新增');
contains('更新日志含具体变更内容', R.changelog, '持仓校正（ADJUST 流水）');
contains('更新日志含历史版本', R.changelog, 'v1.1.0');
contains('更新日志统计累计变更', R.changelog, '累计变更');
contains('设置页含「数据与版本」', R.settings, '数据与版本');
contains('设置页版本角标可点击', R.settings, 'open-changelog');

// —— 本轮需求 1：持仓里能看到「我的投入金额」——
contains('持仓表有市值排序入口', R.positions, 'data-key="marketValueBase"');
contains('详情保留投入金额', R.detail, '¥121,530.00');
contains('详情保留市值占比', R.detail, '占组合 ');
contains('持仓提示原币与净值口径', R.positions, '现价与均价按原币显示');
contains('详情页有「投入金额」', R.detail, '<div class="label">投入金额</div>');
contains('详情页显示类别与取价状态', R.detail, 'cat-dot');

// —— 本轮需求 2：官方净值已出时不再显示「盘中穿透」——
contains('净值已出状态标签渲染', R.today, '净值已出');
contains('净值已出带 settled 样式', R.today, 'tag mode settled');
contains('同一市场并能渲染多种状态', R.today, '收盘价固定');
contains('份额确认状态与取价状态分开', R.today, '已确认');
contains('今日明细不再按静态模式贴标签', R.today, '取价状态');
contains('提示文案解释两者区别', R.today, '是另一件事');

// —— 本轮需求 3：圆盘按资产类别分 ——
contains('持仓图例按实际持仓显示消费', R.overview, '消费');
contains('持仓图例按实际持仓显示BTC', R.overview, 'BTC');
contains('矩形图直接显示类别', R.overview, 'wb-map-tile');
const actualAllocationPct=vm.runInContext('(S.positions[0].marketValueBase/S.positions.filter(p=>p.hasPosition).reduce((sum,p)=>sum+p.marketValueBase,0)*100).toFixed(1)',ctx);
contains('矩形图与实际持仓使用相同分母', R.overview, actualAllocationPct+'<small>%');
contains('矩形图沿用稳定分类色', R.overview, '--tile-tone:var(--allocation-tone-7)');
contains('弹窗图例与矩形分段保持同一分类色', R.allocationCategories, 'background:var(--allocation-tone-7)');
contains('持仓图例显示真实占比而不是旧总览占比', R.overview, actualAllocationPct+'%');
contains('详情资产类别胶囊用后端颜色', R.detail, '#d97ba8');

// —— 编辑标的里能改类别 ——
contains('标的编辑表单有类别选择', R.assetModal, 'a-category');
contains('类别下拉含纳斯达克100', R.assetModal, '纳斯达克100');
contains('类别可恢复自动识别', R.assetModal, '自动识别');

// ============================================================
//  v1.2.0：老大提的 6 条
// ============================================================

// —— 需求 1：定投期间会改金额 ——
contains('定投卡片显示「已变更 N 次」', R.plans, '已变更 1 次');
contains('定投卡片给出当前每期金额', R.plans, '每期 <strong>¥1,500.00</strong>');
contains('定投卡片列出变更生效日', R.plans, '2026-08-01');
contains('定投卡片保留初始金额', R.plans, '初始 ¥1,000.00');
contains('改金额弹窗可填生效日与金额', R.planAmount, 'pa-from');
contains('改金额弹窗说明历史期次不受影响', R.planAmount, '已经发生的历史期次不会被动');
contains('改金额弹窗列出已有变更', R.planAmount, '已有的金额变更');
contains('改金额弹窗可删除某条变更', R.planAmount, 'plan-amount-del');

// —— 需求 2：今日 / 本月 / 今年（自然年）——
contains('定投页有今日应投', R.plans, '今日应投');
contains('定投页有本月应投', R.plans, '本月应投');
contains('定投页有今年应投', R.plans, '今年应投');
contains('今日金额取当天到期合计', R.plans, '¥1,500.00');
contains('本月卡片标注月份', R.plans, '2026-09');
contains('今年卡片强调自然年', R.plans, '自然年');
contains('投额指标采用紧凑布局', R.plans, 'wb-plan-metrics');
contains('投额口径只算进行中的计划', R.plans.replace(/<[^>]*>/g, ''), '只统计进行中的计划');
contains('今年应投保留年度金额', R.plans, '¥16,500.00');
contains('应投金额和已入账金额区分', R.plans, '应投金额不等于已入账金额');

// —— 需求 3：交易流水显示不全 ——
contains('流水标题显示总笔数', R.trades, '共 3 笔');
contains('流水标题显示已显示笔数', R.trades, '已显示最近 1 笔');
contains('流水区可独立滚动', R.trades, 'tx-scroll');
contains('流水页脚显示进度', R.trades, '已显示最近 1 / 3 笔');
contains('有「加载更多」按钮', R.trades, 'load-more-tx');
contains('加载更多标注剩余笔数', R.trades, '还有 2 笔');
contains('全部加载完时明确告知已到底', R.tradesFull, '全部 1 笔都在这里了');
lacks('全部加载完时不再显示加载更多', R.tradesFull, 'load-more-tx');

// —— 需求 5：持仓可校正 ——
contains('持仓表有「操作」列表头', R.positions, '<th>操作</th>');
contains('每行有更多操作入口', R.positions, 'data-act="wb-position-more"');
contains('校正弹窗展示账面份额', R.correct, '账面份额');
contains('校正弹窗展示账面成本', R.correct, '账面成本');
contains('校正弹窗展示账面均价', R.correct, '账面均价');
contains('校正弹窗可填实际份额与成本', R.correct, 'cr-qty');
contains('校正弹窗实时预览校正后结果', R.correct, '校正后：');
contains('校正弹窗说明是补流水而非改数字', R.correct, '持仓校正');

// —— 需求 6：登录密码 ——
contains('登录页有密码输入框', R.login, 'lg-pw');
contains('登录页有记住我', R.login, '记住我');
contains('登录页说明 30 天免密', R.login, '30 天内自动登录');
contains('登录页提示不分享密码，不再误称云端数据只在本机', R.login, '不要向他人分享密码');
contains('设置页有登录保护面板', R.settings, '登录保护');
lacks('未开启保护时不再提示「已开启」', R.settings, '已开启');
contains('设置页可设置密码', R.settings, 'data-form="pw-set"');
contains('开启后显示「已开启」状态', R.settingsOn, '已开启');
contains('开启后显示退出登录', R.settingsOn, 'data-act="logout"');
contains('开启后可改密码（需原密码）', R.settingsOn, 'data-form="pw-change"');
contains('开启后可关闭保护（需密码）', R.settingsOn, 'data-form="pw-disable"');
contains('关过保护但密码还在时提示「重新开启」', R.settingsReopen, '重新开启保护');
contains('重新开启时不索要旧密码（后端也不校验）', R.settingsReopen, 'data-form="pw-set"');
lacks('重新开启时不渲染改密码表单', R.settingsReopen, 'data-form="pw-change"');
contains('设置页说明密码为 scrypt 哈希', R.settings, 'scrypt 加盐哈希');
contains('设置页说明备份不含签名密钥', R.settings, '不含');
contains('设置页说明忘密码怎么救', R.settings, 'reset-password.mjs');
contains('设置页说明救援不会丢数据', R.settings, '一条都不会丢');

// —— v1.8.3 通知中心：首页铃铛 + Telegram 模态框（每类型独立板块）——
contains('首页有通知铃铛', R.shellBell, 'data-act="open-notify"');
contains('通知中心位于终端顶部操作区', R.shellBell.match(/class="tl-header-actions"[\s\S]*?<\/button>/)?.[0], 'open-notify');
check('通知徽标显示启用数（6 类启用）', /class="tl-badge"[^>]*>6</.test(R.shellBell));
lacks('未启用通知时铃铛无徽标', R.shellBellOff, 'tl-badge');
lacks('未启用通知时铃铛徽标区为空', R.shellBellOff, 'class="tl-badge"');
contains('通知中心是模态框', R.notify, 'modal-head');
contains('通知中心有渠道配置卡', R.notify, '通知分类');
contains('Telegram 渠道有 Token 输入', R.notify, 'Bot Token');
contains('Telegram 已设置时提示留空不改', R.notify, '尾号 CDEF');
contains('有「获取 Chat ID」入口', R.notify, 'notify-chatid');
lacks('通知中心不再显示微信渠道', R.notify, '微信');
lacks('通知中心不再显示 AppSecret', R.notify, 'AppSecret');
contains('渠道配置有保存按钮', R.notify, 'notify-save-ch');
contains('渠道有测试发送按钮', R.notify, 'notify-test');
contains('每个类型一个独立板块（共 9 个）', R.notify.split('card nt-type').length - 1, 9);
contains('类型板块有总开关', R.notify, 'data-nt="enabled"');
contains('类型板块可选渠道', R.notify, 'data-nt="ch-telegram"');
contains('定投结果可调「只发失败」', R.notify, 'onlyFailures');
contains('每日汇总可调推送时间', R.notify, 'data-nt="time"');
contains('持仓异动可调涨跌阈值', R.notify, 'thresholdPct');
contains('额度日报可调北京时间', R.notify, '纳斯达克100申购额度日报');
contains('行情异常可调静默分钟', R.notify, 'quietMinutes');
contains('发送记录显示失败原因', R.notify, 'HTTP 401：Unauthorized');
contains('发送记录带成功标记', R.notify, '>成功<');
contains('发送记录带失败标记', R.notify, '>失败<');
contains('发送记录可刷新', R.notify, 'notify-log-refresh');
lacks('设置页不再放通知中心', R.settings, '通知渠道');
contains('通知弹窗监听渠道输入', src, "S.modal.name === 'notify' && ev.target.dataset?.nt");
contains('通知弹窗监听开关 change', src, "S.modal.name === 'notify'");

// —— 需求 4：行情刷新间隔下拉框（渲染层面确认不再是 click 触发）——
const clickBlock = src.slice(src.indexOf("root.addEventListener('click'"), src.indexOf("root.addEventListener('click'") + 400);
contains('click 处理里跳过表单控件', clickBlock, 'isFormControl(ev.target)');
contains('渲染会在 select 聚焦时延后', src, 'selectBusy');
contains('下拉框走 change 事件', src, "act && ACTIONS[act]");
contains('设置页下拉框带 data-act', R.settings, 'data-act="set-interval"');
contains('刷新间隔下拉框渲染出各档位', R.settings, 'value="300"');
contains('刷新间隔设置项读的是 quote_refresh_ms', src, 'quote_refresh_ms');

// —— 待确认：在途份额 + 定投等净值，已合并成一份清单 ——
contains('待确认页只有一个统一清单', R.pending, '待确认清单');
contains('清单里有「等净值」的标的', R.pending, '南方纳斯达克100指数发起(QDII)A');
contains('清单显示已扣金额', R.pending, '¥10.00');
contains('等净值的那组单独标出来', R.pending, '等净值公布');
contains('带「重试取净值」入口', R.pending, 'retry-awaiting');
contains('提示不拿昨天的净值顶账', R.pending, '不拿昨天的净值顶账');
contains('顶部指标叫「待确认笔数」', R.pending, '待确认笔数');
contains('顶部指标叫「待确认金额」', R.pending, '待确认金额');
contains('顶部笔数是两类合并后的值', R.pending, '>2<');
lacks('不再出现旧叫法「在途」', R.pending, '在途');
lacks('不再出现旧叫法「待确定」', R.pending, '待确定');
lacks('没有等净值条目时不出重试入口', R.pendingNoAwaiting, 'retry-awaiting');
contains('执行历史把待确认期次单独标色', R.historyAwaiting, '待确认');
contains('执行历史待确认不给「确认记账」按钮', R.historyAwaiting, '待确认');
lacks('执行历史待确认行没有确认按钮', R.historyAwaiting, 'ex-confirm');
contains('定投卡片显示待确认期数', R.plans, '待确认 2 期');
contains('定投页今日卡显示待确认', R.plans, '待确认');
contains('前端区分 AWAITING_NAV 状态', src, 'AWAITING_NAV');
contains('待确认笔数用的是合并口径', src, '待确认笔数');

// 工作台重构：保留业务入口，验证主次信息与渐进展开行为。
function check(label, ok) {
  if (ok) { pass += 1; console.log(`  ✓ ${label}`); }
  else { fail += 1; console.log(`  ✗ ${label}`); }
}
const mainNav = R.shell.match(/<nav class="wb-nav"[\s\S]*?<\/nav>/)?.[0] || '';
const mobileNav = R.shell.match(/<nav class="wb-mobile-nav"[\s\S]*?<\/nav>/)?.[0] || '';
check('正式版顶部导航13项（物品第11、订阅第12）含导入导出，不混入预览', (mainNav.match(/data-act="tab"/g) || []).length === 13 && mainNav.indexOf('data-tab="belongings"')<mainNav.indexOf('data-tab="subscriptions"') && mainNav.includes('复盘与检查') && mainNav.includes('data-tab="wallet"') && mainNav.includes('我的资产') && !mainNav.includes('我的生活') && !mainNav.includes('data-tab="life"') && !mainNav.includes('data-tab="events"') && mainNav.includes('data-tab="import"') && !mainNav.includes('全球市场'));
contains('顶部保留独立加仓建议', mainNav, 'data-tab="advice"');
check('手机底部导航恰好五项', (mobileNav.match(/class="wb-nav-button/g) || []).length === 5);
for (const key of ['overview', 'positions', 'market', 'plans']) contains(`手机导航保留 ${key}`, mobileNav, `data-tab="${key}"`);
contains('手机第五项展开更多', mobileNav, 'data-act="open-more"');
for (const key of ['trades', 'pending', 'import', 'settings']) contains(`手机更多面板保留 ${key}`, R.shellMore.match(/<div class="sheet"[\s\S]*?<\/div>\s*<\/div>/)?.[0] || R.shellMore.slice(R.shellMore.indexOf('class="sheet"')), `data-tab="${key}"`);
contains('顶部快捷操作支持刷新行情', R.shell.match(/class="wb-quick-actions"[\s\S]*?<\/div>/)?.[0], 'data-act="refresh"');
contains('顶部快捷操作支持记一笔', R.shell.match(/class="wb-quick-actions"[\s\S]*?<\/div>/)?.[0], 'data-act="trade"');
lacks('所有页面删除顶部工具横栏',R.shell,'class="wb-toolbar"');
const adviceShell=vm.runInContext(`(()=>{const before=S.tab;S.tab='advice';try{return viewShell();}finally{S.tab=before;}})()`,ctx);
const adviceToolbar=adviceShell.match(/class="wb-quick-actions"[\s\S]*?<\/div>/)?.[0];
lacks('加仓建议取消行情手动刷新',adviceToolbar,'data-act="refresh"');
lacks('加仓建议取消手动分析',adviceToolbar,'advice-refresh');
contains('加仓建议明确自动更新',adviceToolbar,'按收盘 / 整点自动更新');
contains('加仓建议保留通知入口',adviceToolbar,'data-act="open-notify"');
const primaryMetrics = R.overview.match(/class="tl-metrics"[\s\S]*?<\/div>/)?.[0] || '';
const todayStatus=vm.runInContext(`(() => {
  const original=S.today;
  try {
    return [{isTodayQuote:true,isEstimate:true},{isTodayQuote:true,isEstimate:false},{isTodayQuote:false,isEstimate:true}].map(item=>{
      S.today={items:[item]};
      return viewOverview().match(/<span>今日收益<\\/span>[\\s\\S]*?<\\/button>/)[0];
    });
  } finally { S.today=original; }
})()`,ctx);
check('只有今日估值才显示含估值',todayStatus[0].includes('含估值')&&!todayStatus[1].includes('含估值'));
check('只有历史报价时明确提示暂无今日报价',todayStatus[2].includes('暂无今日报价')&&!todayStatus[2].includes('含估值'));
const secondaryMetrics = R.overview.split('class="tl-secondary-metrics"')[1]?.split('class="tl-trend-grid"')[0] || '';
check('总览主指标与辅助指标各六项', (primaryMetrics.match(/class="tl-metric"/g) || []).length === 6 && (secondaryMetrics.match(/class="tl-metric(?: |")/g) || []).length === 6);
contains('总览使用终端仪表盘', R.overview, 'class="wb-overview tl-dashboard"');
contains('待确认保留原有金额区域', R.overview, '待确认金额');
contains('账户洞察保留账本状态', R.overview, 'tl-account');
lacks('首页按要求移除底部长口径说明', R.overview, 'class="tl-method-note"');
const terminalHistory = vm.runInContext(`(() => {
  const previous=S.curve;
  try {
    S.curve={points:[{date:'2026-09-01',value:100,cost:80},{date:'2026-09-20',value:150,cost:90}],trades:[],loading:false};
    return viewOverview();
  } finally { S.curve=previous; }
})()`,ctx);
check('终端三图分别显示市值、净投入及收益', ['value','cost','pnl'].every(key => terminalHistory.includes(`data-trend-key="${key}"`)));
lacks('用户要求删除下方完整走势图及其挂载入口', terminalHistory, 'data-portfolio-chart');
lacks('不残留完整走势图折叠项',terminalHistory,'data-terminal-history');
lacks('不再生成白色虚线网格',terminalHistory,'tl-grid-line');
contains('涨跌趋势分别生成红绿线段',terminalHistory,'data-trend-direction="up"');
lacks('首页不再显示底部方法段落', terminalHistory, '缺失报价不插值填补');
contains('趋势收益取实际市值减净投入', terminalHistory, 'data-trend-value>+¥60.00');
lacks('没有历史时不生成虚构趋势线', R.overview, 'class="tl-data-line"');
// 年化基准与组合体检已按需求整体移除：总览不出现年化徽章，也不虚构指标
for (const invented of ['夏普比率','最大回撤','胜率','年化收益']) lacks(`总览不虚构或残留 ${invented}`, terminalHistory, invented);
lacks('年化徽章已移除', terminalHistory, 'data-annualized');
lacks('年化徽章样式残留', terminalHistory, 'tl-annualized');
contains('资产净值来自账本含待确认净资产', primaryMetrics, '¥13,345.67');
contains('持仓市值与净资产分开显示', secondaryMetrics, '¥12,345.67');
contains('累计明细保留真实已实现盈亏', R.summaryTotal, '+¥3,400.00');
for (const key of ['assets', 'today', 'total', 'pending']) contains(`总览指标打开 ${key} 明细`, R.overview, `data-panel="${key}"`);
lacks('首页默认不展开今日收益明细', R.overview, '今日收益明细');
lacks('首页默认不展开收益日历', R.overview, 'cal-grid');
lacks('首页不再显示巨型页头', R.shell, 'class="hero');
lacks('首页不再显示横向旧导航', R.shell, 'class="tabbar');
for (const key of ['Assets', 'Today', 'Total', 'Pending']) {
  const h = R['summary' + key];
  contains(`${key} 明细有关闭入口`, h, 'data-act="close-modal"');
  check(`${key} 明细保留四个切换标签`, (h.match(/role="tab"/g) || []).length === 4);
  contains(`${key} 明细正确选中标签`, h, `aria-selected="true" class="btn on" data-act="wb-summary" data-panel="${key.toLowerCase()}"`);
}
contains('资产明细保留持仓投入', R.summaryAssets, '持仓投入');
contains('资产明细能打开标的详情', R.summaryAssets, 'data-act="wb-summary-detail"');
contains('今日明细保留报价状态口径', R.summaryToday, '今日收益明细');
contains('累计明细保留收益日历', R.summaryTotal, 'cal-grid');
contains('累计明细保留日历月份切换', R.summaryTotal, 'data-act="cal-month"');
contains('待确认明细保留重试净值入口', R.summaryPending, 'retry-awaiting');
contains('资产占比可切换具体持仓', R.overview, 'data-mode="holdings"');
const overviewAllocation = R.overview.match(/<section class="tl-panel tl-allocation home-allocation"[\s\S]*?<\/section>/)?.[0] || '';
contains('柱状分布位于独立占比面板', overviewAllocation, 'class="wb-map wb-column-chart"');
check('下方三栏依次显示环球市场、占比及持仓行情', R.overview.indexOf('tl-global') < R.overview.indexOf('tl-allocation home-allocation') && R.overview.indexOf('tl-allocation home-allocation') < R.overview.indexOf('tl-account'));
check('首页只有一个柱状分布且不再有圆盘', (R.overview.match(/class="wb-map wb-column-chart"/g) || []).length === 1 && !R.overview.includes('class="chart wb-dial"'));
lacks('圆盘不再使用外围刻度', R.overview, 'wb-dial-ticks');
lacks('圆盘不再使用内圈描边', R.overview, 'wb-dial-inner');
contains('矩形图提供悬停读数', overviewAllocation, 'wb-map-readout');
lacks('首页移除占比明细列表', R.overview, 'wb-allocation-list');
lacks('首页移除持仓异动列表', R.overview, 'wb-movers');
lacks('首页移除底部空容器', R.overview, 'home-footer');
contains('点击圆盘进入独立占比弹窗', R.overview, 'data-act="wb-allocation-open" aria-haspopup="dialog"');
contains('占比弹窗仍可切换完整方向明细', R.allocationCategories, '消费');
contains('点击图表默认打开持仓标的',R.allocationModal,'aria-pressed="true">持仓标的');
lacks('圆盘下面不再显示提示文字',R.overview,'wb-allocation-hint');
contains('占比弹窗有关闭入口', R.allocationModal, 'aria-label="关闭占比明细"');
contains('占比弹窗保留模式切换', R.allocationModal, 'data-mode="holdings"');
contains('今日收益弹窗包含持仓异动', R.summaryToday, 'id="wb-movers-heading"');
lacks('资产明细不混入持仓异动', R.summaryAssets, 'wb-movers-heading');
contains('异动跳转详情会关闭弹窗', R.summaryToday, 'data-act="wb-summary-detail"');
const singleDial=vm.runInContext(`wbAllocationDial([{label:'唯一资产',value:100,pct:100,color:'#2269f5'}],1)`,ctx);
contains('单一资产圆环没有虚构缺口',singleDial,'stroke-dasharray="552.9203070318035 0"');
check('零资产圆环不出现除零或虚构占比',vm.runInContext(`wbAllocationDial([{label:'空资产',value:0,pct:0}],0)`,ctx).includes('暂无持仓'));
const longDial=vm.runInContext(`wbAllocationDial([{label:'<img src=x>超长资产名称测试文本安全',value:123,pct:100,color:'#2269f5'}],1)`,ctx);
check('圆盘长名称安全转义并保留完整可访问名称',!longDial.includes('<img') && longDial.includes('&lt;img') && longDial.includes('…'));
const allocationRules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selector]) => selector.trim().split(',').some(s => s.trim() === '.wb-allocation-list'));
check('资产占比列表不定义内部滚动或限高', allocationRules.length > 0 && allocationRules.every(([, , declarations]) => !/overflow(?:-y)?\s*:\s*(?:auto|scroll)|max-height\s*:/.test(declarations)));
contains('持仓占比正确显示持仓名称', R.allocationHoldings, '贵州茅台');
contains('持仓占比可点击详情', R.allocationHoldings, 'data-act="wb-summary-detail" data-id="1"');
lacks('持仓占比排除仅待确认份额', R.allocationHoldings, '招商中证白酒');
contains('收起板块带正确展开语义', R.collapsedAllocation, 'aria-expanded="false"');
contains('收起板块隐藏内容', R.collapsedAllocation, 'id="wb-content-allocation" hidden');
lacks('收起板块不挂载图表', R.collapsedAllocation, 'alloc-chart');
for (const h of [R.positions, R.mobilePositions]) {
  contains('持仓保留买入入口', h, 'data-type="BUY"');
  contains('持仓保留卖出入口', h, 'data-type="SELL"');
  contains('持仓更多按钮打开独立弹窗', h, 'data-act="wb-position-more"');
  contains('持仓更多按钮声明对话框语义', h, 'aria-haspopup="dialog"');
  contains('持仓列表直接显示成本', h, '¥121,530.00');
  contains('持仓列表直接显示原币均价', h, '均价');
}
contains('手机持仓使用紧凑卡片', R.mobilePositions, 'wb-position-row');
contains('更多操作弹窗保留持仓详情', R.positionMore, 'data-act="wb-summary-detail" data-id="1"');
contains('更多操作弹窗保留校正', R.positionMore, 'data-act="correct" data-id="1"');
contains('更多操作弹窗保留删除入口', R.positionMore, 'class="btn danger" data-act="del-asset" data-id="1"');
contains('更多操作弹窗明确删除影响', R.positionMore, '删除标的会连同交易流水和定投计划一并删除');
contains('更多操作弹窗有关闭入口', R.positionMore, 'aria-label="关闭更多操作"');
contains('更多操作弹窗标的缺失时保留安全反馈', R.positionMoreMissing, '该标的已不存在');
lacks('标的缺失时不渲染删除入口', R.positionMoreMissing, 'del-asset');
contains('更多操作包裹层具有对话框语义', R.positionMoreDialog, 'role="dialog" aria-modal="true"');
contains('持仓保留行情缺失提示', R.unavailablePosition, '行情缺失');
contains('持仓保留旧行情提示', R.unavailablePosition, '旧行情');
contains('详情保留持仓份额', R.detail, '持仓数量');
contains('详情保留流水来源', R.detail, '<th>来源</th>');
lacks('通知徽标没有未读语义', R.shellBell, '未读');
lacks('未启用时没有启用数徽标', R.shellBellOff, 'title="已启用通知类型"');

// 执行渲染保护，而非仅靠源代码字符串断言。
ctx.__drainFrame = () => frames.shift()?.();
vm.runInContext(`
globalThis.__behavior = [];
const oldTab = S.tab;
const oldRenderModal = renderModal, oldMountCharts = mountCharts, oldMarket = mountMarketWorkspace;
renderModal = () => {}; mountCharts = () => {}; mountMarketWorkspace = () => {};
root.contains = () => true; modalRoot.contains = () => false;
for (const tag of ['INPUT','TEXTAREA','SELECT']) {
  root.innerHTML = 'draft-preserved'; document.activeElement = { tagName: tag, id:'draft' };
  renderTimer = null; render(); __drainFrame();
  __behavior.push([tag + ' 聚焦时后台刷新不替换界面', root.innerHTML === 'draft-preserved' && pendingRender]);
  document.activeElement = null; flushPendingRender(); __drainFrame();
  __behavior.push([tag + ' 失焦后补充渲染', root.innerHTML !== 'draft-preserved' && !pendingRender]);
}
WB_UI.collapsed.curve = false;
ACTIONS['wb-collapse']({ dataset:{ section:'curve' } }); __drainFrame();
__behavior.push(['板块收起动作保存独立偏好', WB_UI.collapsed.curve && !WB_UI.collapsed.allocation]);
ACTIONS['wb-allocation']({ dataset:{ mode:'holdings' } }); __drainFrame();
__behavior.push(['占比切换保留各板块收起偏好', WB_UI.allocation === 'holdings' && WB_UI.collapsed.curve]);
WB_UI.allocation = 'categories'; delete WB_UI.collapsed.curve;
S.tab = 'market'; root.innerHTML = 'mounted-market';
let replacements = 0;
const oldQuery = root.querySelector, oldCreate = document.createElement;
root.querySelector = selector => selector===topNavSelector ? null : selector === '#market-host .mt-terminal' ? {} : { replaceWith: () => replacements++ };
document.createElement = () => ({ innerHTML:'', content:{ querySelector: () => ({}), querySelectorAll:()=>[] } });
renderTimer = null; render(); __drainFrame();
__behavior.push(['行情后台刷新保留已挂载图表容器', root.innerHTML === 'mounted-market']);
__behavior.push(['行情保留图表时同步更新顶部、页头与手机导航', replacements === 3]);
S.tab='advice'; root.innerHTML='mounted-advice'; replacements=0;
root.querySelector = selector => selector===topNavSelector ? null : selector === '#advice-host .advice-workspace' ? {} : { replaceWith: () => replacements++ };
renderTimer=null; render(); __drainFrame();
__behavior.push(['分析后台刷新保留阅读与展开状态',root.innerHTML==='mounted-advice' && replacements===3]);
root.querySelector = oldQuery; document.createElement = oldCreate;
S.tab = oldTab; renderModal = oldRenderModal; mountCharts = oldMountCharts; mountMarketWorkspace = oldMarket;
`, ctx);
for (const [label, ok] of ctx.__behavior) check(label, ok);
check('工作台偏好使用独立存储键', savedPrefs.has('tracker-workbench-ui-v1'));
check('偏好保存同时包含占比方式和收起状态', (() => {
  const p = JSON.parse(savedPrefs.get('tracker-workbench-ui-v1') || '{}');
  return p.allocation === 'holdings' && p.collapsed.curve === true;
})());

const calendarHtml = vm.runInContext(`tradingCalendarView([{market:'CN_FUND',years:[2025,2026],status:{known:true,open:false},nextOpen:'2026-10-08',today:'2026-10-01',timeZone:'Asia/Shanghai',verifiedAt:'2026-10-01',note:'2027日历待核验',upcoming:[{from:'2026-10-01',to:'2026-10-07',reopen:'2026-10-08'}],earlyCloses:[],sources:[]}])`,ctx);
check('定投显示官方日历覆盖年份',calendarHtml.includes('2026 年'));
check('定投显示明确恢复交易日期',calendarHtml.includes('2026-10-08'));
check('未来安排默认收起，不撑高定投界面',calendarHtml.includes('<details ') && !calendarHtml.includes('" open>'));
check('未知下一年保留日历待核验提示',calendarHtml.includes('2027日历待核验'));
check('日历遵循独立折叠偏好',calendarHtml.includes('trading-calendar'));
const restoredShell = vm.runInContext('viewShell()', ctx);
check('完整改版使用顶部终端导航', restoredShell.includes('tl-header-nav') && !restoredShell.includes('class="wb-sidebar"'));
check('持仓小图替换收益构成且待确认入口保留', restoredShell.includes('tl-mini-grid') && restoredShell.includes('data-panel="pending"'));
lacks('按要求删除资产走势范围整行',restoredShell,'class="tl-trend-toolbar"');
contains('首页市场速览为独立懒加载区域',restoredShell,'data-market-brief-host');
check('详情历史图按需加载引擎', src.includes("if (document.querySelector('[data-tv]')) ensureChartLibrary()"));
const entryHtml = vm.runInContext('viewLocalEntry()',ctx);
check('一句话助手明确本地规则且不自动执行',entryHtml.includes('本地助手') && entryHtml.includes('修改前先核对'));
check('记账助手有原句输入与解析表单',entryHtml.includes('entry-text') && entryHtml.includes('data-form="entry-parse"'));
vm.runInContext(`S.entry.result={errors:[],warnings:[],draft:{assetId:1,type:'BUY',tradeDate:'2026-10-01',quantity:'',price:'',fee:'',amount:100,amountMode:'exclusive',currency:'CNY',note:'<img src=x onerror=alert(1)>'}}`,ctx);
const draftHtml = vm.runInContext('viewLocalEntry()',ctx);
check('草稿可补齐实际价格及手续费',draftHtml.includes('entry-price') && draftHtml.includes('entry-fee'));
check('备注HTML仅按文本显示',!draftHtml.includes('<img src=x') && draftHtml.includes('&lt;img'));
check('草稿只进入下一步核对，不直接保存',draftHtml.includes('data-act="entry-review"') && !draftHtml.includes('data-act="t-save"'));
vm.runInContext(`S.entry.result.errors=['拒绝不明确的多笔交易']`,ctx);
check('有语义错误时下一步禁用',vm.runInContext('viewLocalEntry()',ctx).includes('data-act="entry-review" disabled'));
check('解析模块按需加载',src.includes("import('./ledger-parser.js?v=local-entry-2')"));
check('跨设备相对日期统一北京时间',src.includes('Date.now()+8*3600000'));
vm.runInContext(`S.entry.result={kind:'plan_amount',errors:[],warnings:[],draft:{planId:'',amount:2,effectiveFrom:'2026-10-03'}}`,ctx);
const planHtml=vm.runInContext('viewLocalEntry()',ctx);
check('定投草稿有计划、金额与生效日期',planHtml.includes('entry-planId')&&planHtml.includes('entry-amount')&&planHtml.includes('entry-effectiveFrom'));
check('定投操作只进入确认，不直接写入',planHtml.includes('entry-plan-review')&&!planHtml.includes('modal-ok'));
vm.runInContext(`S.entry.result={kind:'quota_adjust',errors:[],warnings:[],quota:{note:'test'},proposal:{details:[{name:'<unsafe>',amount:100,date:'2026-10-08',reason:'额度未知',quota:null}],actions:[]}}`,ctx);
const quotaHtml=vm.runInContext('viewLocalEntry()',ctx);
check('额度未知不可应用',quotaHtml.includes('entry-quota-review" disabled'));
check('额度名称按文本转义',!quotaHtml.includes('<unsafe>')&&quotaHtml.includes('&lt;unsafe&gt;'));
vm.runInContext(`S.entry.result={kind:'lookup',target:'today',errors:[],warnings:[]}`,ctx);
check('收益查询只提供明细入口',vm.runInContext('viewLocalEntry()',ctx).includes('entry-open'));

// 慢响应与失败重试：全部 mock，无真实请求、记账或推送。
await new Promise(resolve => setTimeout(resolve,0));
await vm.runInContext(`(async () => {
  render = () => {};
  const originalApi = api;
  const results = globalThis.__resilience = [];
  const verify = (label, ok) => results.push([label,!!ok]);
  S.tab='detail'; S.detail={position:{market:'CRYPTO',symbol:'BTC'}};
  S.hist={points:null,loading:false,key:null,request:0,err:null};
  let calls=0;
  api=async()=>{ if(++calls===1)throw new Error('synthetic failure');return {points:[{date:'2026-10-01',price:100}]}; };
  await loadHistory();
  verify('历史请求失败展示错误并解除缓存锁',S.hist.err==='synthetic failure' && S.hist.key===null);
  await loadHistory();
  verify('重新进入同一标的可重试历史行情',calls===2 && S.hist.points[0].value===100 && !S.hist.err);
  await loadHistory(); verify('成功历史缓存不重复发请求',calls===2);
  let release; calls=0;
  S.curve={points:null,trades:[],loading:false,loadedAt:0,refreshQueued:false};
  api=()=>{calls++; return calls===1 ? new Promise(r=>release=r) : Promise.resolve({points:[{date:'2026-10-02',value:200,cost:100}]});};
  const initial=loadCurve(); await loadCurve({force:true}); await loadCurve({force:true});
  verify('加载途中刷新合并，不并发重复取走势',calls===1);
  release({points:[{date:'2026-10-01',value:100,cost:100}]}); await initial;
  verify('初始慢响应完成后补取最新走势',calls===2 && S.curve.points[0].value===200 && !S.curve.loading);
  const responses={};
  S.cal={month:null,data:null,loading:false,openDate:null,request:0,requestedMonth:null,err:null};
  api=path=>new Promise(r=>responses[path]=r);
  const first=loadCalendar('2026-09'),last=loadCalendar('2026-10');
  responses['/api/calendar?month=2026-10']({month:'2026-10'});await last;
  responses['/api/calendar?month=2026-09']({month:'2026-09'});await first;
  verify('日历最后选择的月份不被旧响应覆盖',S.cal.month==='2026-10' && !S.cal.loading);
  api=async()=>{throw new Error('synthetic calendar failure');};
  await loadCalendar('2026-08');
  verify('日历失败保留旧缓存和明确重试入口',S.cal.data.month==='2026-10' && viewCalendar().includes('cal-retry'));
  const requests=[];api=()=>new Promise(r=>requests.push(r));
  const txA=loadTransactions(),txB=loadTransactions();
  requests[1]({transactions:[{id:2}],total:1});await txB;
  requests[0]({transactions:[{id:1}],total:1});await txA;
  verify('旧流水请求不覆盖最新结果',S.transactions[0].id===2 && !S.txLoading);
  S.detail={position:{...S.positions.find(p=>p.currency==='USD'),fees:2},transactions:[]};S.detailLoading=false;
  verify('外币手续费显示原币金额并说明损失口径',viewDetail().includes('累计手续费 $2.00 · 已计入盈亏'));
  S.positions=[{market:'CRYPTO',symbol:'BTC',name:'Bitcoin',categoryLabel:'比特币'}];
  S.posQuery='no-match';verify('持仓搜索无结果提供清除入口',viewPositions().includes('wb-pos-reset') && !viewPositions().includes('还没有标的'));
  S.posQuery='<unsafe>';verify('持仓搜索文本被转义',viewPositions().includes('&lt;unsafe&gt;') && !viewPositions().includes('value="<unsafe>"'));
  for(const dir of [-1,1]){S.posSort={key:'price',dir};verify('缺失价格在'+dir+'排序仍放末尾',sortPosRows([{assetId:1,priceMissing:true},{assetId:2,price:100}])[1].assetId===1);}
  const originalDate=Date;
  Date=class extends originalDate{static now(){return originalDate.parse('2026-10-02T16:15:00Z');}};
  verify('记账默认日期按北京午夜切换',todayStr()==='2026-10-03');Date=originalDate;
  S.positions=[{assetId:99}]; api=async()=>{throw new Error('offline');}; await ACTIONS.logout();
  verify('退出失败不清空账本或假报成功',S.positions[0].assetId===99);
  api=originalApi;
  let resolveResponse; fetch=()=>new Promise(r=>resolveResponse=r);
  S.curve={points:null,trades:[],loading:false,loadedAt:0,refreshQueued:false};
  const oldSession=loadCurve();S.sessionEpoch++;
  resolveResponse({status:200,ok:true,text:async()=>JSON.stringify({points:[{date:'2026-10-02',value:999,cost:100}]})});await oldSession;
  verify('退出或换会话后迟到的账本响应不再回填',S.curve.points===null);
})()`,ctx);
for (const [label,ok] of ctx.__resilience) check(label,ok);
check('密码和通知时间输入使用统一样式',css.includes('input[type=password]') && css.includes('input[type=time]'));
check('窄桌面顶部导航可横向滚动',/\.terminal-shell \.wb-nav \{[^}]*overflow-x:\s*auto/.test(terminalCss));
check('手机更多面板限高且可滚动',/\.sheet \{[^}]*max-height: calc\(100dvh - 16px\)[^}]*overflow-y: auto/.test(css));
vm.runInContext(`
globalThis.__fundChecks=[];
{
 const verify=(name,condition)=>__fundChecks.push([name,condition]);
 S.positions=[{assetId:1,market:'CN_FUND',name:'测试基金',currency:'CNY',quantity:100,cost:100,avgCost:1,price:1,hasPosition:true}];
 S.trade={type:'BUY',assetId:1,entryMode:'amount',grossAmount:'100',fee:'',deducted:true,tradeDate:todayStr(),applicationTime:'15:30',requestId:'test-ui',note:''};
 let html=modalTrade({});
 verify('金额申购无需份额或估算价格',html.includes('id="t-amount"')&&!html.includes('id="t-qty"')&&!html.includes('id="t-price"')&&!html.includes('t-usemarket'));
 verify('空手续费保持未知而非零',tradeBody().fee===null&&tradePreviewHTML().includes('暂不计入资产合计'));
 verify('金额申购不显示虚构均价',!tradePreviewHTML().includes('成交后均价'));
 S.trade.fee='0';verify('明确填零才免手续费',tradeBody().fee===0&&tradePreviewHTML().includes('待确认净资产'));
 S.trade.fee='';S.trade.feeRate='0.15';verify('费率一次录入后可自动拆费',tradeBody().feeRate===0.15&&amountTradeFee(S.trade)===0.15&&tradePreviewHTML().includes('官方净值公布后自动核算份额'));
 verify('自动核算为默认且可关闭',modalTrade({}).includes('id="t-auto-confirm" checked')&&tradeBody().autoConfirm===true);
 S.trade.feeRate='';S.trade.autoConfirm=false;verify('保留手动确认模式',tradeBody().autoConfirm===false&&tradePreviewHTML().includes('手动核对模式'));
 S.trade.deducted=false;verify('未扣款不计入资产投入',tradePreviewHTML().includes('不计入资产和投入'));
 S.trade.review={assetName:'测试基金',currency:'CNY'};S.trade.reviewBody=JSON.stringify(tradeBody());
 verify('保存前明确核对申购',tradeReviewHTML().includes('不会添加虚拟份额')&&tradeSaveLabel()==='确认记录申购');
 S.trade.entryMode='confirmed';verify('原份额录入方式保留',modalTrade({}).includes('id="t-qty"')&&modalTrade({}).includes('id="t-price"'));
 const order={id:1,asset_id:1,assetName:'测试基金',symbol:'990991',currency:'CNY',application_date:todayStr(),application_time:'15:30',gross_amount:100,fee:null,status:'DEDUCTED'};
 html=manualFundOrdersHTML([order]);
 verify('待确认可补录确认结果或撤销退款',html.includes('fund-order-open')&&html.includes('录入平台确认结果')&&html.includes('fund-order-cancel'));
 verify('未知手续费申请明确标识',html.includes('净申购额未知')&&html.includes('暂不计入资产合计'));
 verify('待确认页可暂停自动核算',html.includes('fund-order-toggle')&&html.includes('暂停自动核算'));
 S.fundOrderForm={order,mode:'confirm',quantity:'',price:'',fee:'',tradeDate:'',settleDate:''};html=modalFundOrder();
 verify('确认表单不预填猜测净值与日期',html.includes('id="fo-price" type="number" min="0" step="any" value=""')&&html.includes('id="fo-tradeDate" type="date"  value=""'));
 verify('确认表单要求平台实际日期和手续费',html.includes('平台实际确认日期')&&html.includes('实际手续费'));
}
`,ctx);
for(const [name,ok] of ctx.__fundChecks) check(name,ok);
vm.runInContext(`
globalThis.__singleQuotaChecks=[];
{
 const old=S.plans;
 S.plans=[{id:91,name:'虚构<b>单计划',asset:{symbol:'040046',currency:'CNY'},amount:5},{id:92,name:'不应出现的计划',asset:{symbol:'018043',currency:'CNY'},amount:2}];
 const r={kind:'quota_adjust',quotaScope:'single',sourceText:'匹配额度',errors:[],warnings:[],candidates:[91],draft:{planId:91}};
 const html=viewAssistantPanel(r);
 __singleQuotaChecks.push(['单计划匹配提供选择与查询入口',html.includes('entry-quota-plan')&&html.includes('entry-quota-query')]);
 __singleQuotaChecks.push(['选择范围不包含其他计划',!html.includes('不应出现的计划')]);
 __singleQuotaChecks.push(['计划名称按文本转义',html.includes('虚构&lt;b&gt;单计划')]);
 __singleQuotaChecks.push(['未查询不会直接提供保存方案',!html.includes('data-act="entry-quota-review"')]);
 S.plans=old;
}
`,ctx);
for(const [name,ok] of ctx.__singleQuotaChecks)check(name,ok);
mobileQuery.matches=true;
check('窄窗口默认手机排版',vm.runInContext('isMobile()',ctx)===true);
check('窄窗口更多菜单提供电脑版入口',vm.runInContext('viewMoreSheet([])',ctx).includes('切换电脑版'));
vm.runInContext("ACTIONS['set-layout']({dataset:{layout:'desktop'}})",ctx);
check('电脑版偏好持久化',savedPrefs.get('tracker.layout.v1')==='desktop');
check('电脑版使用桌面模板',vm.runInContext('isMobile()',ctx)===false);
check('电脑版样式状态同步',document.documentElement.dataset.layout==='desktop');
vm.runInContext("ACTIONS['set-layout']({dataset:{layout:'auto'}})",ctx);
check('可恢复手机自适应',vm.runInContext('isMobile()',ctx)===true);
console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===\n`);
process.exit(fail ? 1 : 0);
