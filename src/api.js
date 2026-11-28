import {instrumentHolidayCalendars} from './instrument-holiday-calendars.js';
import {subscriptions,saveSubscription,renewSubscription,deleteSubscription} from './subscriptions.js';
import {belongingsSnapshot,saveBelonging,deleteBelonging} from './belongings.js';
import {dailyTemplate} from './daily-template.js';
import {walletCategoryCatalog,addWalletCategory} from './wallet-category-store.js';
import {walletDayDetails} from './wallet.js';
// ============================================================
//  REST API 路由
// ============================================================

import { all, get, run, tx, getSettings, setSettings, setSetting } from './db.js';
import {createForceRefreshGate,boundedRefresh} from './quote-refresh-policy.js';
import { computePositions, computeOverview, computeToday, addTransaction, deleteTransaction, snapshotHistory, recordSnapshot, TX_TYPES, BASE_CURRENCY, pendingDetails, portfolioCurve, pnlCalendar } from './accounting.js';
import { refreshQuotes, getQuotesMap, refreshFx, getFxTable, convert, searchInstruments, fetchHistory, localHistory, backfillAllHistory } from './quotes.js';
import { listPlans, getPlan, createPlan, updatePlan, pausePlan, resumePlan, deletePlan, runPlanNow, runDuePlans, dcaExecutions, FREQUENCIES, confirmPending, dcaSummary, backfillPlan, previewBackfill, listAmountChanges, addAmountChange, deleteAmountChange, amountForDate, awaitingNavPeriods } from './dca.js';
import { MARKETS, normalizeSymbol, marketMeta, looksLikeFund, PRICE_MODES, PRICE_STATES, assetRules, isQdiiFund } from './markets.js';
import { CATEGORIES, categoryList, categoryMeta, isCategoryKey, resolveCategory, inferCategory } from './categories.js';
import { importPositions, importDca, exportBackup, restoreBackup, positionTemplate, dcaTemplate, positionsCsv, findOrCreateAsset } from './transfer.js';
import { authState, login, setPassword, disableAuth, isAuthenticated, makeToken, COOKIE, cookieAttrs, REMEMBER_MS, apiTokenState, createApiToken, revokeApiToken } from './auth.js';
import { NOTIFY_TYPES, NOTIFY_CHANNELS, maskConfig, saveNotifyConfig, getNotifyConfig, testChannel, telegramChatIds, notifyLog, maybeNasdaqQuotaDigest } from './notify.js';
import { num, nowIso, toBeijingDateStr, toDateStr, round } from './util.js';
import { versionInfo, appMeta } from './version.js';
import { marketChart,marketMiniSeries,marketSourceStatus } from './market-chart.js';
import { indexRadarSnapshot, marketNewsSnapshot } from './index-radar.js';
import {walletAccountChoices,walletMutation,payHuabeiBill,setAccountBalance,transferAccounts,addBenefitPlan,updateBenefitPlan,processWalletBenefits,cancelBenefitPayment,retryBenefitPayment,recordManualBenefitPayment,setBenefitBalance} from './wallet-finance.js';
import {WALLET_CATEGORY_GROUPS,WALLET_EXPENSE_CATEGORIES,WALLET_INCOME_CATEGORIES} from './wallet-categories.js';
import {aiConfig,saveAiConfig,parseGlobalCommand} from './ai-provider.js';
import {startAgentDevice,pollAgentDevice,agentDevice,approveAgentDevice,agentGrants,revokeAgent} from './agent-access.js';
import {agentRpc} from './agent-rpc.js';
import {siteFormCatalog} from './agent-site-forms.js';
import { walletPendingAccounts,resolveWalletEntryAccount,walletExpenseDetails,walletBrief, walletExport, walletSnapshot, addWalletEntry, deleteWalletEntry, addWalletDebt, repayWalletDebt, deleteWalletDebt, undoWalletPayment } from './wallet.js';
import { getAdvice } from './advice.js';
import {assistantQuotas,cachedAssistantQuota} from './assistant-quota.js';
import {planFingerprint,quotaProposal} from '../public/assistant-parser.js';
import { calendarMetadata, calendarStatus, nextOpenDate, nextSessionDate, exchangeDate } from './trading-calendar.js';
import { addDays } from './util.js';
import { monthlyReview } from './monthly-review.js';
import { addAwaitingAssets } from './investment-overview.js';
import { cashForecast,personalAssetHistory } from './personal-finance.js';
import { returnExplanation } from './return-explanation.js';
import { previewWalletStatement,commitWalletStatement } from './wallet-statement.js';
import { dcaBudget, dataChecks } from './ledger-checks.js';
import { previewTransaction } from './transaction-preview.js';
import {readBoundedWebBody} from './http-policy.js';
import { listFundOrders, createFundOrder, markFundOrderDeducted, updateFundOrder, cancelFundOrder, confirmFundOrder } from './fund-orders.js';
import {describeFundOrder,processFundOrders} from './fund-order-auto.js';

function tradingSchedules() {
  const now = new Date();
  return ['CN_FUND','US_STOCK','HK_STOCK','CRYPTO'].map(market => {
    const meta = calendarMetadata(market);
    const today = exchangeDate(now,market);
    const upcoming = [];
    for (const date of meta.holidays.filter(d=>d>=today)) {
      const last = upcoming.at(-1);
      if (last && addDays(last.to,1) === date) last.to = date;
      else upcoming.push({from:date,to:date});
    }
    for (const item of upcoming) item.reopen = nextOpenDate(addDays(item.to,1),market);
    return {market,years:meta.years,timeZone:meta.timeZone,sources:meta.sources,verifiedAt:meta.verifiedAt,
      today,status:calendarStatus(today,market),nextOpen:nextSessionDate(now,market),alwaysOpen:meta.alwaysOpen,
      upcoming,earlyCloses:meta.earlyCloses.filter(d=>d.date>=today),provisional:meta.provisional,note:meta.note};
  });
}

// ------------------------------------------------------------
//  极小路由实现
// ------------------------------------------------------------
const routes = [];

function route(method, pattern, handler) {
  const keys = [];
  const regex = new RegExp(
    `^${pattern
      .split('/')
      .map((seg) => {
        if (seg.startsWith(':')) { keys.push(seg.slice(1)); return '([^/]+)'; }
        return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      })
      .join('/')}$`,
  );
  routes.push({ method, regex, keys, handler });
}

const GET = (p, h) => route('GET', p, h);
const POST = (p, h) => route('POST', p, h);
const PATCH = (p, h) => route('PATCH', p, h);
const PUT = (p, h) => route('PUT', p, h);
const DEL = (p, h) => route('DELETE', p, h);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function bad(message) { throw new HttpError(400, message); }
function notFound(message) { throw new HttpError(404, message); }

/** 允许手动指定的币种：汇率表里有直接报价的都在这里 */
const KNOWN_CURRENCIES = new Set(['CNY', 'USD', 'HKD']);

/**
 * 包裹「领域层」处理器：核算 / 定投 / 导入这些模块抛出的都是
 * 参数校验类错误，统一转成 400，而不是含混的 500。
 */
function dom(fn) {
  return async (...args) => {
    try {
      return await fn(...args);
    } catch (e) {
      if (e instanceof HttpError) throw e;
      // 认证类错误自带状态码（401 未登录 / 429 尝试过频），原样透出
      if (e && e.status >= 400 && e.status < 600) throw new HttpError(e.status, e.message);
      console.warn('[api] 业务校验拦截：', e.message);
      throw new HttpError(400, e.message || '请求参数有误');
    }
  };
}

// ============================================================
//  健康检查 & 元信息
// ============================================================
/**
 * 对外暴露的设置项必须脱敏。
 * settings 表里存着 auth_password_hash 与 auth_secret —— 前者泄漏等于把口令交给别人
 * 离线爆破，后者泄漏等于可以直接伪造会话令牌；notify_config（通知渠道的
 * Bot Token / AppSecret）同属密钥。这些键只允许在服务端内部流转：
 * 通知配置走独立的 /api/notify/config，有自己的掩码逻辑。
 */
const SECRET_SETTINGS = new Set([
  'auth_password_hash', 'auth_secret', 'notify_config', 'notify_digest_last',
    'notify_nasdaq_quota_last', 'notify_quota_manual_last', 'notify_position_move_state', 'notify_portfolio_move_state',
  'notify_settle_pending', 'notify_dca_sent', 'api_token',
]);

export function publicSettings() {
  const s = getSettings();
  const out = {};
  for (const [k, v] of Object.entries(s)) if (!SECRET_SETTINGS.has(k)&&!k.startsWith('life_')&&k!=='notify_life_last'&&!k.startsWith('ai_')&&!k.startsWith('health_sync_')) out[k] = v;
  return out;
}
GET('/api/health', () => ({
  ok: true,
  time: nowIso(),
  today: toBeijingDateStr(),
  version: appMeta().version,
  securityRevision: get("SELECT value FROM meta WHERE key='audit_session_rotation_20261101'")?'audit-20261101':null,
  // 数据迁移标记（公开字段、不含任何财务信息）：
  // 用来确认「历史确认日修正」这次迁移在云端也跑过了（见 settle-fix.js）
  settleFix: get("SELECT value FROM meta WHERE key = 'settle_holiday_fix'")?.value || null,
}));

function metaPayload() {
  const s = publicSettings();
  const auth = authState();
  return {
    markets: Object.values(MARKETS).map((m) => ({
      key: m.key, label: m.label, short: m.short, currency: m.currency,
      settleDays: m.settleDays, priceMode: m.priceMode, venue: m.venue,
    })),
    priceModes: Object.values(PRICE_MODES),
    priceStates: Object.values(PRICE_STATES),
    categories: categoryList(),
    frequencies: FREQUENCIES,
    transactionTypes: TX_TYPES,
    settings: s,
    auth: { enabled: auth.enabled, hasPassword: auth.hasPassword },
    baseCurrency: BASE_CURRENCY,
    lockedBaseCurrency: true,
    version: appMeta().version,
  };
}
GET('/api/meta', () => metaPayload());

// ============================================================
//  登录保护（/api/auth/* 在未登录时也可访问，其余接口由 server.js 拦截）
// ============================================================
function clientIp(req) {
  // X-Forwarded-For 可由客户端随意伪造：默认只信 TCP 来源地址（锁定不过可被绕过），
  // 只有显式声明「在本机受信代理后面」（TRUST_PROXY=1）时才采信它。
  // 采信时取**最右**一段（离自己最近的代理追加的那段）——最左段是客户端可控的，
  // 攻击者每请求伪造一个新 IP 就能绕开防爆破锁定；最右一段由受信代理写入，才不可伪造。
  if (process.env.TRUST_PROXY === '1') {
    const parts = String(req?.headers?.['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return req?.socket?.remoteAddress || '';
}

function setSessionCookie(res, token, maxAgeSec, req) {
  // Cloud requests carry their original URL; Node trusts TLS, not spoofable headers.
  const secure = !!req?.socket?.encrypted || req?.webRequest?.url?.startsWith('https://') === true;
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(token)}; ${cookieAttrs(maxAgeSec, secure)}`);
}

GET('/api/auth/status', (_, __, query, req) => {
  const st = authState();
  const authenticated=isAuthenticated(req);
  const result={
    enabled: st.enabled,
    hasPassword: st.hasPassword,
    authenticated,
    rememberDays: Math.round(st.rememberMs / 86400000),
  };
  if(authenticated&&query.get('dashboard')==='1'){
    try{result.dashboard=dashboardPayload(true);}catch(error){console.warn('[首屏账本]',error.name);}
  }
  return result;
});

POST('/api/auth/login', dom((body, _p, _q, req, res) => {
  const remember = body.remember !== false;
  const r = login(String(body.password || ''), { remember, ip: clientIp(req) });
  if (r.token) setSessionCookie(res, r.token, r.maxAge, req);
  return { ok: true, enabled: r.enabled, remember: !!r.remember };
}));

POST('/api/auth/logout', (_, __, ___, _req, res) => {
  setSessionCookie(res, '', 0, _req);
  return { ok: true };
});

/** 设置 / 修改密码并即时开启保护 */
POST('/api/auth/password', dom((body, _p, _q, _req, res) => {
  const st = setPassword(body.password, body.oldPassword || '');
  // 换密码会作废所有旧会话（防泄漏），这里顺手给当前这位补签一张，免得刚设完就被踢出去
  setSessionCookie(res, makeToken({ ttlMs: REMEMBER_MS }), Math.floor(REMEMBER_MS / 1000), _req);
  return { auth: { enabled: st.enabled, hasPassword: st.hasPassword } };
}));

/** 关闭密码保护（需给出当前密码） */
POST('/api/auth/disable', dom((body) => {
  const st = disableAuth(body.password || '');
  return { auth: { enabled: st.enabled, hasPassword: st.hasPassword } };
}));

// ============================================================
//  版本与更新日志
// ============================================================
/**
 * 版本号 + 解析后的更新日志。
 * 数据源：package.json 的 version、根目录 CHANGELOG.md。
 * 改版本号只需改 package.json 并在 CHANGELOG.md 顶部加一条。
 */
// —— API 令牌（只读自动化通道）：创建/撤销需要登录态，令牌本身只放行 GET ——
GET('/api/auth/token', () => apiTokenState());
POST('/api/auth/token', dom((body) => {
  if (body?.action === 'revoke') return revokeApiToken();
  if (body?.action === 'create') return createApiToken();
  bad('action 只能是 create 或 revoke');
}));

GET('/api/version', () => versionInfo());

/** 只要版本号（轻量，供页面角标轮询用） */
GET('/api/version/latest', () => {
  const m = appMeta();
  const info = versionInfo();
  return { version: m.version, latest: info.latest, releaseCount: info.releaseCount };
});

// ============================================================
//  总览
// ============================================================

GET('/api/overview', () => {
  const ov = computeOverview();
  // 「待确认」= 在途申购（已成交、等确认日到）+ 定投等净值（当天净值没出、份额还没算出来）。
  // 两者对用户都是「钱扣了、份额还没到账」，所以只给一个合并口径，前端不再分两个名字。
  const awaiting = awaitingNavPeriods();
  return addAwaitingAssets(ov, awaiting);
});

/** 今日收益：按资产 / 按市场拆开，并标注各自用的是哪种取价模式 */
GET('/api/today', () => computeToday());
GET('/api/portfolio/explain',dom((_,__,query)=>returnExplanation(query.get('metric'),query.get('date'))));

/**
 * 待确认清单：钱已扣、份额还没到账的逐笔明细。
 *
 * 内部其实是两个阶段（等确认日 / 等净值公布），但对用户是同一件事 ——
 * 钱都出去了、都还没到账 —— 所以这里合并成一份清单，前端只渲染一个列表。
 *    · 已经有流水、只等确认日到 → settleDate 就是预计到账日
 *    · 连份额都还算不出来（定投等净值）→ settleDate 为空，归到「等净值公布」一组
 */
function pendingPayload(awaitingInput = null) {
  const d = pendingDetails();
  const manualOrders = listFundOrders().map(o=>({...o,automation:describeFundOrder(o)}));
  const base = getSettings().base_currency || BASE_CURRENCY;
  const fx = getFxTable();
  const manualItems = manualOrders.filter(o => o.status === 'DEDUCTED').map(o => {
    const feeKnown = o.fee != null;
    const meta = marketMeta(o.market);
    const toBase = v => round(convert(v,o.currency || 'CNY',base,fx),2);
    const amount = feeKnown ? o.gross_amount - o.fee : 0;
    return {id:`manual-${o.id}`,manualOrderId:o.id,assetId:o.asset_id,market:o.market,
      marketLabel:meta?.label || o.market,marketShort:meta?.short || o.market,
      symbol:o.symbol,name:o.assetName,currency:o.currency,tradeDate:o.application_date,
      settleDate:null,daysLeft:null,quantity:null,price:null,fee:o.fee,feeUnknown:!feeKnown,
      amount,amountBase:toBase(amount),grossAmount:o.gross_amount,grossAmountBase:toBase(o.gross_amount),
      feeBase:feeKnown?toBase(o.fee):0,currentPrice:null,currentValueBase:toBase(amount),
      floatingPnlBase:feeKnown?-toBase(o.fee):0,isEstimate:false,source:'MANUAL',waitingNav:true,
      settleText:'等待平台确认',note:o.note || ''};
  });
  const awaiting = awaitingInput || awaitingNavPeriods();
  // 把「等净值」的期次也转成同一种条目形状，缺的字段给安全默认值
  const navItems = awaiting.map((a) => {
    const meta = marketMeta(a.market);
    return {
      id: `nav-${a.id}`,
      assetId: a.assetId,
      market: a.market,
      marketLabel: meta?.label ?? a.market,
      marketShort: meta?.short ?? a.market,
      symbol: a.symbol,
      name: a.assetName || a.symbol || '定投期次',
      currency: a.currency || 'CNY',
      tradeDate: a.date,
      plannedDate:a.plannedDate,
      expectedSettleDate:a.expectedSettleDate,
      waitingTradingDays:a.waitingTradingDays,
      calendarWarning:a.calendarWarning,
      settleDate: null,
      daysLeft: null,
      quantity: 0,
      price: 0,
      fee: num(a.fee),
      feeBase: num(a.feeBase),
      feeEstimated: a.feeEstimated,
      amount: num(a.amount),
      amountBase: num(a.amountBase),
      grossAmount: num(a.grossAmount),
      grossAmountBase: num(a.grossAmountBase),
      currentPrice: null,
      currentValueBase: num(a.amountBase),
      floatingPnlBase: -num(a.feeBase),
      floatingPct: a.grossAmount > 0 ? round(-num(a.fee) / a.grossAmount * 100, 2) : 0,
      isEstimate: false,
      source: 'DCA',
      planId: a.planId,
      planName: a.planName || null,
      note: a.message || '',
      settleText: '等净值公布',
      waitingNav: true,
      overdueDays: a.overdueDays || 0,
    };
  });
  const items = [...d.items, ...navItems, ...manualItems];
  const extraItems = [...navItems,...manualItems];

  // 重新分组：有确认日的按日期排，等净值的单列一组
  const groups = [];
  for (const it of items) {
    let g = groups.find((x) => !!x.waitingNav === !!it.waitingNav && x.date === it.settleDate);
    if (!g) {
      g = {
        date: it.settleDate, daysLeft: it.daysLeft, waitingNav: !!it.waitingNav,
        count: 0, amountBase: 0, items: [],
      };
      groups.push(g);
    }
    g.count += 1;
    g.amountBase = round(g.amountBase + num(it.amountBase), 2);
    g.items.push(it);
  }
  groups.sort((a, b) => (a.waitingNav ? 1 : 0) - (b.waitingNav ? 1 : 0)
    || String(a.date || '').localeCompare(String(b.date || '')));

  return {
    ...d,
    items,
    groups,
    awaiting,
    manualOrders,
    // 合并后的口径：count / totalAmountBase 都是「在途 + 等净值」的合计
    count: items.length,
    grossDebitedBase: round(items.reduce((sum,i)=>sum+num(i.grossAmountBase),0),2),
    shareCount: d.count,
    navCount: extraItems.length,
    totalAmountBase: round(d.totalAmountBase + extraItems.reduce((a, x) => a + num(x.amountBase), 0), 2),
    totalValueBase: round(d.totalValueBase + extraItems.reduce((a, x) => a + num(x.amountBase), 0), 2),
    totalPnlBase: round(d.totalPnlBase + extraItems.reduce((a, x) => a + num(x.floatingPnlBase), 0), 2),
  };
}
GET('/api/pending', () => pendingPayload());
GET('/api/fund-orders', () => ({orders:listFundOrders({activeOnly:false}).map(o=>({...o,automation:describeFundOrder(o)}))}));
POST('/api/fund-orders', dom(async body => {
  const id=createFundOrder(body);await processFundOrders({fetchMissing:false});
  return {id,order:get('SELECT * FROM manual_fund_orders WHERE id=?',id)};
}));
PATCH('/api/fund-orders/:id', dom((body,p) => ({order:updateFundOrder(p.id,body)})));
POST('/api/fund-orders/:id/deduct', dom((body,p) => ({order:markFundOrderDeducted(p.id,body)})));
POST('/api/fund-orders/:id/cancel', dom((body,p) => ({order:cancelFundOrder(p.id,body)})));
POST('/api/fund-orders/:id/confirm', dom(async (body,p) => {
  const {quantity,price,fee,tradeDate,settleDate}=body;
  return {transaction:await confirmFundOrder(p.id,{quantity,price,fee,tradeDate,settleDate})};
}));

/**
 * 首屏 / 刷新专用聚合接口：一次 Durable Object 往返完成整页核算。
 * 旧版前端要并发请求 8~10 个接口，而且 overview / today / positions 会各自
 * 重放同一遍全部流水。这里共享一次持仓计算，减少网络排队和 SQLite 扫描。
 */
export function dashboardPayload(includeStatic = false) {
  const positionData = computePositions();
  const awaiting = awaitingNavPeriods();
  const overview = computeOverview(positionData);
  addAwaitingAssets(overview, awaiting);
  const plans = listPlans();
  const payload = {
    overview,
    today:computeToday(positionData),
    pending:pendingPayload(awaiting),
    positions:{ positions:positionData.positions, base:positionData.base, fx:positionData.fx },
    plans:{ plans },
    dcaSummary:{...dcaSummary(plans, awaiting, overview),tradingCalendars:tradingSchedules()},
  };
  if (includeStatic) {
    payload.meta = metaPayload();
    payload.settings = publicSettings();
    payload.notify = notifyConfigPayload();
    payload.version = (() => {
      const m = appMeta();
      const info = versionInfo();
      return { version:m.version, latest:info.latest, releaseCount:info.releaseCount, changeCount:info.changeCount };
    })();
  }
  return payload;
}

GET('/api/dashboard', (_, __, query) => dashboardPayload(query.get('init') === '1'));

GET('/api/portfolio/history', (_, __, query) => {
  const limit = Math.max(1, Math.min(2000, Math.trunc(num(query.get('limit'), 180))));
  return { snapshots: snapshotHistory(limit) };
});

/** 首页大 K 线：组合市值曲线 + 累计净投入 + 买卖点（用历史价格反推） */
GET('/api/portfolio/curve', (_, __, query) => {
  const days = num(query.get('days'), 365);
  return portfolioCurve(days, {includeTrades:query.get('pointsOnly') !== '1'});
});

/** 收益日历：按月取每日盈亏 + 当日各标的贡献 + 当日买卖 */
GET('/api/calendar', (_, __, query) => {
  const month = String(query.get('month') || '').trim();
  return pnlCalendar(month ? { month } : {});
});

// ============================================================
//  资产
// ============================================================
/** 给资产补上「解析后的类别」——category 是手动值，categoryAuto 是自动推断 */
function withCategory(a) {
  const key = resolveCategory(a);
  const m = categoryMeta(key);
  return {
    ...a,
    category: key,
    categoryManual: a.category ?? null,
    categoryAuto: inferCategory(a),
    categoryLabel: m.label,
    categoryColor: m.color,
    rules: assetRules(a),
  };
}

GET('/api/assets', () => {
  const rows = all(`
    SELECT a.*,
           (SELECT COUNT(*) FROM transactions t WHERE t.asset_id = a.id) AS tx_count,
           (SELECT COUNT(*) FROM dca_plans p WHERE p.asset_id = a.id) AS plan_count
      FROM assets a ORDER BY a.market, a.symbol`);
  return { assets: rows.map(withCategory) };
});

GET('/api/assets/:id', (_, params) => {
  const a = get('SELECT * FROM assets WHERE id = ?', Number(params.id));
  if (!a) notFound('标的不存在');
  return { asset: withCategory(a) };
});

POST('/api/assets', dom((body) => {
  const market = String(body.market || '').toUpperCase();
  if (!MARKETS[market]) bad('未知市场');
  const symbol = normalizeSymbol(market, body.symbol);
  if (!symbol) bad('标的代码不合法');
  const exists = get('SELECT * FROM assets WHERE market = ? AND symbol = ?', market, symbol);
  if (exists) bad(`标的已存在：${exists.name}`);
  if (body.category !== undefined && body.category !== null && body.category !== ''
    && !isCategoryKey(body.category)) {
    bad('未知的资产类别');
  }
  const { asset, created } = findOrCreateAsset({
    market, symbol,
    name: body.name || `${market} ${symbol}`,
    currency: body.currency,
    note: body.note,
    category: body.category || null,
    settleDays: body.settleDays,
    priceMode: body.priceMode,
  });
  return { asset: withCategory(asset), created };
}));

PATCH('/api/assets/:id', dom((body, params) => {
  const a = get('SELECT * FROM assets WHERE id = ?', Number(params.id));
  if (!a) notFound('标的不存在');
  if (body.name !== undefined) run('UPDATE assets SET name = ? WHERE id = ?', String(body.name), a.id);
  if (body.note !== undefined) run('UPDATE assets SET note = ? WHERE id = ?', body.note ? String(body.note) : null, a.id);
  // 币种白名单：未知币种会被汇率表兜底成 1:1，估值与盈亏静默算错，宁可不改
  if (body.currency !== undefined) {
    const v = String(body.currency).trim().toUpperCase();
    if (!KNOWN_CURRENCIES.has(v)) bad(`不支持的币种：${v || '(空)'}（支持 USD / HKD / CNY）`);
    run('UPDATE assets SET currency = ? WHERE id = ?', v, a.id);
  }

  // 资产类别：传空表示恢复「按名称自动推断」
  if (body.category !== undefined) {
    const v = body.category ? String(body.category) : null;
    if (v !== null && !isCategoryKey(v)) bad('未知的资产类别');
    run('UPDATE assets SET category = ? WHERE id = ?', v, a.id);
  }

  // 结算周期 / 取价模式的手动覆盖：传空字符串或 null 表示恢复自动判定
  if (body.settleDays !== undefined) {
    const v = body.settleDays === null || body.settleDays === '' ? null : Math.trunc(Number(body.settleDays));
    if (v !== null && (!Number.isFinite(v) || v < 0 || v > 10)) bad('结算周期应为 0 到 10 之间的整数');
    run('UPDATE assets SET settle_days = ? WHERE id = ?', v, a.id);
  }
  if (body.priceMode !== undefined) {
    const v = body.priceMode ? String(body.priceMode) : null;
    if (v !== null && !PRICE_MODES[v]) bad('取价模式只能是 LIVE / INTRADAY / CLOSE_FIXED');
    run('UPDATE assets SET price_mode = ? WHERE id = ?', v, a.id);
  }

  const next = get('SELECT * FROM assets WHERE id = ?', a.id);
  return { asset: withCategory(next) };
}));

DEL('/api/assets/:id', dom((_, params) => {
  const a = get('SELECT * FROM assets WHERE id = ?', Number(params.id));
  if (!a) notFound('标的不存在');
  run('DELETE FROM assets WHERE id = ?', a.id);
  return { deleted: true };
}));

GET('/api/search', dom(async (_, __, query) => {
  const q = query.get('q') || '';
  const results = await searchInstruments(q,{market:query.get('market')||''});
  return { query: q, results };
}));

// ============================================================
//  行情
// ============================================================
const allowForcedQuoteRefresh=createForceRefreshGate();
GET('/api/quotes', dom(async (_, __, query, req) => {
  const force = allowForcedQuoteRefresh(query.get('force') === '1');
  const fxTask=refreshFx(false);
  const fxQuiet=fxTask.catch(()=>{});req?.waitUntil?.(fxQuiet);
  const hasFx=!!get('SELECT 1 AS x FROM fx_rates LIMIT 1');
  if(!hasFx)await fxTask;
  const task=refreshQuotes({force});
  const result=getQuotesMap().size?await boundedRefresh(task,{waitUntil:req?.waitUntil}):await task;
  // Read-only endpoint: fund confirmation belongs to explicit writes/maintenance.
  const dashboard = query.get('dashboard') === '1';
  const payload = { refresh: result };
  if (!dashboard || query.get('compact') !== '1') {
    payload.quotes = [...getQuotesMap().values()];
    payload.fx = getFxTable();
  }
  if (dashboard) payload.dashboard = dashboardPayload(false);
  return payload;
}));

GET('/api/advice', dom(async (_, __, query) => {
  const raw=query.get('asset');
  if (raw!=null && (!/^\d+$/.test(raw) || Number(raw)<=0)) bad('无效的持仓标识');
  return getAdvice({assetId:raw==null ? null : Number(raw)});
}));

GET('/api/market/chart', dom(async (_, __, query) => {
  try {
    const chart=await marketChart(query.get('market'),query.get('symbol'),query.get('interval')||'1d',{provider:query.get('provider')||undefined,avoid:(query.get('avoid')||'').split(',')});
    return query.get('view')==='mini'?marketMiniSeries(chart):chart;
  }
  catch (e) { bad(e.message); }
}));
GET('/api/market/sources',dom(async(_,__,query)=>{
  try{return await marketSourceStatus(query.get('symbol'),query.get('interval')||'1d',{force:query.get('fresh')==='1'});}
  catch(e){bad(e.message);}
}));

// 指数速览 + 7×24 要闻：只读聚合，独立于持仓行情链路（见 src/index-radar.js）。
// 默认继承登录 + 同源校验，不进 AUTH_OPEN；错误对前端隐藏上游细节。
GET('/api/market/radar', dom(async () => {
  try { return await indexRadarSnapshot(); }
  catch { bad('指数速览暂不可用，请稍后重试'); }
}));
GET('/api/market/news', dom(async () => {
  try { return await marketNewsSnapshot(); }
  catch { bad('要闻快讯暂不可用，请稍后重试'); }
}));
// —— 我的钱包：记账与债务，独立于投资账本（钱包的钱不进持仓/收益核算） ——
GET('/api/ai/config',dom(()=>aiConfig()));
PUT('/api/ai/config',dom(body=>saveAiConfig(body)));
POST('/api/ai/assistant',dom(body=>parseGlobalCommand(body.text)));
POST('/api/agent/device/start',dom((body,_,__,req,_res,url)=>{
  const site = new URL(process.env.PUBLIC_ORIGIN || url.origin);
  const origin = ['https:', 'http:'].includes(site.protocol) ? site.origin : '';
  return startAgentDevice(body, clientIp(req), origin);
}));
POST('/api/agent/device/poll',dom(body=>pollAgentDevice(body)));
GET('/api/agent/device',dom((_,__,q)=>agentDevice(q.get('code'))));
POST('/api/agent/device/approve',dom(body=>approveAgentDevice(body)));
GET('/api/agent/grants',dom(()=>agentGrants()));
DEL('/api/agent/grants/:id',dom((_,p)=>revokeAgent(p.id)));
POST('/api/agent/rpc',dom((body,_,__,req)=>agentRpc(body,req)));
GET('/api/agent/forms',dom((_,__,query)=>siteFormCatalog(query.get('form'))));
GET('/api/subscriptions',()=>({items:subscriptions(),accounts:walletAccountChoices({includeHuabei:true})}));
POST('/api/subscriptions',dom(body=>saveSubscription(body)));
PATCH('/api/subscriptions/:id',dom((body,p)=>saveSubscription(body,Number(p.id))));
POST('/api/subscriptions/:id/renew',dom((body,p)=>renewSubscription(Number(p.id),body)));
DEL('/api/subscriptions/:id',dom((_,p)=>deleteSubscription(Number(p.id))));
GET('/api/belongings',dom(()=>belongingsSnapshot({images:false})));
POST('/api/belongings',dom(body=>saveBelonging(body)));
PATCH('/api/belongings/:id',dom((body,p)=>saveBelonging(body,Number(p.id))));
DEL('/api/belongings/:id',dom((body,p)=>deleteBelonging(Number(p.id),body)));
GET('/api/agent/daily-template',dom((_,__,q)=>dailyTemplate(q.get('day')||undefined)));
GET('/api/wallet/account-choices', () => ({accounts:walletAccountChoices()}));
GET('/api/wallet/forecast',dom(()=>cashForecast()));
GET('/api/wallet/net-worth',dom((_,__,query)=>personalAssetHistory(query.get('days')??90)));
POST('/api/wallet/statement/preview',dom(previewWalletStatement));
POST('/api/wallet/statement/commit',dom(commitWalletStatement));
GET('/api/wallet', dom(async (_, __, query) => walletSnapshot(query.get('month'),{limit:query.get('limit'),offset:query.get('offset'),kind:query.get('kind')})));
POST('/api/wallet/categories',dom(body=>addWalletCategory(body)));
GET('/api/wallet/day',dom((_,__,q)=>walletDayDetails(q.get('date'),q.get('offset'))));
GET('/api/wallet/entries/pending',dom((_,__,q)=>walletPendingAccounts(q.get('offset'))));
POST('/api/wallet/entries/:id/account',dom((body,p)=>resolveWalletEntryAccount(p.id,body)));
GET('/api/wallet/expenses',dom((_,__,q)=>walletExpenseDetails(q.get('period')||'month',q.get('offset'))));
GET('/api/wallet/brief', () => walletBrief());
GET('/api/wallet/export', dom(async (_, __, query) => walletExport(query.get('month'))));
POST('/api/wallet/entries', dom(async (body) => addWalletEntry(body)));
DEL('/api/wallet/entries/:id', dom(async (_, params) => deleteWalletEntry(params.id)));
POST('/api/wallet/debts', dom(async (body) => addWalletDebt(body)));
POST('/api/wallet/debts/:id/repay', dom(async (body, params) => repayWalletDebt(params.id, body)));
DEL('/api/wallet/debts/:id', dom(async (_, params) => deleteWalletDebt(params.id)));
POST('/api/wallet/huabei/pay',dom(body=>payHuabeiBill(body)));
POST('/api/wallet/accounts/:id/balance', dom(async(body,params)=>setAccountBalance(params.id,body)));
POST('/api/wallet/transfers', dom(async(body)=>transferAccounts(body)));
DEL('/api/wallet/payments/:id',dom(async(_,params)=>undoWalletPayment(params.id)));
POST('/api/wallet/benefits',dom(async(body)=>addBenefitPlan(body)));
POST('/api/wallet/benefit-payments',dom(body=>recordManualBenefitPayment(body)));
POST('/api/wallet/benefit-accounts/:type/balance',dom((body,params)=>setBenefitBalance(params.type,body)));
PATCH('/api/wallet/benefits/:id',dom(async(body,params)=>updateBenefitPlan(Number(params.id),body)));
POST('/api/wallet/benefits/:id/record',dom(async(_,params)=>processWalletBenefits({planId:Number(params.id)})));
POST('/api/wallet/benefit-payments/:id/retry',dom(async(body,params)=>retryBenefitPayment(Number(params.id),body)));
DEL('/api/wallet/benefit-payments/:id',dom(async(_,params)=>cancelBenefitPayment(Number(params.id))));






GET('/api/quotes/history', dom(async (_, __, query) => {
  const market = query.get('market') || 'CN_FUND';
  const symbol = query.get('symbol') || '';
  if (!symbol) bad('缺少 symbol');
  return { market, symbol, points: await fetchHistory(market, symbol) };
}));

/** 历史价格回补：场外基金走官方净值、加密货币走币安日线、股票走腾讯日 K */
POST('/api/history/backfill', dom(async () => backfillAllHistory()));

// ============================================================
//  持仓
// ============================================================
GET('/api/positions', () => {
  const { positions, base, fx } = computePositions();
  return { positions, base, fx };
});

GET('/api/positions/:id', dom(async (_, params) => {
  const id = Number(params.id);
  const { positions, base } = computePositions();
  const position = positions.find((p) => p.assetId === id);
  if (!position) notFound('标的不存在');
  const transactions = all('SELECT * FROM transactions WHERE asset_id = ? ORDER BY trade_date DESC, id DESC', id)
    .map((t) => ({ ...t, typeText: TX_TYPES[t.type] ?? t.type }));
  const history = await fetchHistory(position.market, position.symbol).catch(() => []);
  return { position, transactions, history, base };
}));

/**
 * 持仓校正：把账面份额 / 总成本对齐到券商里的实际值。
 * 不直接改持仓数字（那会破坏「流水是唯一真相源」），而是落一条 ADJUST 流水 ——
 * 所以它照样出现在「交易」页里，随时可以查看和删除，删掉就回到校正前的账面。
 */
POST('/api/positions/:assetId/correct', dom((body, params) => {
  const assetId = Number(params.assetId);
  const asset = get('SELECT * FROM assets WHERE id = ?', assetId);
  if (!asset) notFound('标的不存在');

  // 严格数值：避免 "abc" 被 num() 静默当成 0 → 生成 quantity=0 的校正流水把持仓清零
  const qraw = body.quantity;
  const craw = body.cost;
  const quantity = (qraw === '' || qraw == null) ? NaN : Number(qraw);
  const cost = (craw === '' || craw == null) ? NaN : Number(craw);
  if (!Number.isFinite(quantity)) bad('校正份额必须是数字');
  if (!Number.isFinite(cost)) bad('校正成本必须是数字');
  if (quantity < 0) bad('校正份额不能为负');
  if (cost < 0) bad('校正成本不能为负');
  if (quantity > 0 && cost <= 0) bad('有持仓就必须填对应的成本（总投入本金）');
  if (quantity <= 0 && cost > 0) bad('份额为 0 时应把成本也填成 0');

  const { positions } = computePositions();
  const pos = positions.find((p) => p.assetId === assetId);
  const before = {
    quantity: pos?.quantity ?? 0,
    cost: pos?.cost ?? 0,
    avgCost: pos?.avgCost ?? 0,
  };

  const res = addTransaction({
    assetId,
    type: 'ADJUST',
    tradeDate: body.tradeDate ? String(body.tradeDate) : toBeijingDateStr(),
    quantity,
    amount: cost,
    note: body.note ? String(body.note) : '持仓校正',
    source: 'CORRECT',
  });

  return {
    transaction: { ...res, typeText: TX_TYPES.ADJUST },
    before,
    after: { quantity, cost, avgCost: quantity > 0 ? cost / quantity : 0 },
  };
}));

POST('/api/transactions/preview', dom(body => previewTransaction(body)));
POST('/api/transactions', dom((body) => {
  const save = () => {
    // Reviewed writes recheck the account, amount and position before inserting.
    if (body.reviewFingerprint !== undefined) {
      const preview = previewTransaction(body);
      if (body.reviewFingerprint !== preview.fingerprint) throw new HttpError(409, '持仓、扣款或输入已变化，请重新核对交易预览');
      if (preview.requiresConfirmation && body.confirmWarnings !== true) bad('请明确确认异常提醒后再保存');
    }
    return { transaction: addTransaction(body) };
  };
  return body.walletAccountId && body.walletAccountId !== 'unlinked'
    ? walletMutation('investment.buy',body.requestId,body,save) : save();
}));
GET('/api/review', dom((_body, _params, url) => {
  const monthly = monthlyReview(url.get('month') || undefined);
  return { monthly, data: dataChecks(), budget: dcaBudget(monthly.month) };
}));
GET('/api/review/budget', dom((_body, _params, url) => dcaBudget(url.get('month') || undefined)));

GET('/api/transactions', (_, __, query) => {
  const assetId = query.get('assetId');
  const limit = Math.max(1, Math.min(2000, num(query.get('limit'), 200)));
  const offset = Math.max(0, num(query.get('offset'), 0));
  const where = assetId ? 'WHERE t.asset_id = ?' : '';
  const args = assetId ? [Number(assetId)] : [];

  const total = num(get(`SELECT COUNT(*) AS n FROM transactions t ${where}`, ...args)?.n);
  const rows = all(
    `SELECT t.*, a.name AS asset_name, a.symbol, a.market, a.currency
       FROM transactions t JOIN assets a ON a.id = t.asset_id
       ${where}
      ORDER BY t.trade_date DESC, t.id DESC
      LIMIT ? OFFSET ?`,
    ...args, limit, offset,
  );

  return {
    transactions: rows.map((t) => ({ ...t, typeText: TX_TYPES[t.type] ?? t.type })),
    total,
    limit,
    offset,
    hasMore: offset + rows.length < total,
  };
});

DEL('/api/transactions/:id', dom((_, params) => {
  deleteTransaction(Number(params.id));
  return { deleted: true };
}));

// ============================================================
//  定投（独立板块）
//  注意：/api/dca/summary 必须注册在 /api/dca/:id 之前，否则会被当成 id 吞掉
// ============================================================
GET('/api/dca', () => ({ plans: listPlans() }));

GET('/api/dca/summary', () => ({...dcaSummary(),tradingCalendars:tradingSchedules()}));
GET('/api/dca/asset-calendar', dom((_,__,query)=>{
  const year=Number(query.get('year'));
  if(year!==2026&&year!==2027)bad('请选择 2026 或 2027 年');
  const assets=all('SELECT id,market,symbol,name FROM assets ORDER BY market,symbol');
  return {year,assets:instrumentHolidayCalendars(assets,year)};
}));

GET('/api/dca/:id', dom((_, params) => {
  const plan = getPlan(params.id);
  if (!plan) notFound('定投计划不存在');
  return { plan, executions: dcaExecutions(plan.id) };
}));

/** 把回补结果翻译成一句人话 */
function dcaCreateMessage(bf) {
  if (!bf) return '计划已创建（未回补历史期次）';
  if (bf.error) return `计划已创建，但回补失败：${bf.error}`;
  if (!bf.booked) {
    return bf.pending
      ? '计划已创建，暂无可补录的期次'
      : '计划已创建，起始日在未来，将从第一期开始按期记账';
  }
  const approx = bf.approxPrice > 0 ? `，其中 ${bf.approxPrice} 期用了就近价` : '';
  return `已补录 ${bf.booked} 期，共 ${bf.investedAmount} ${bf.currency} 已计入总资产${approx}`;
}

/**
 * 新建定投 —— 这是「全站联动」的入口。
 *
 * 计划起始日若在过去（比如「从 3 月起每月投 1000」），创建时会自动把
 * 3 月至今的每一期都按「当日成交价」补成真实流水：
 *   · 累计已投入的钱立刻计入总资产、持仓成本、盈亏与今日收益
 *   · 之后到期的期次继续按周期自动记账
 * 传 backfill:false 可只建计划、不补历史。
 */
POST('/api/dca', dom(async (body) => {
  const plan = createPlan(body);
  let backfill = null;
  if (body.backfill !== false) {
    try {
      backfill = await backfillPlan(plan.id);
    } catch (e) {
      backfill = { error: e.message, booked: 0 };
    }
  }
  return {
    plan: getPlan(plan.id),
    backfill,
    booked: !!(backfill && backfill.booked > 0),
    message: dcaCreateMessage(backfill),
  };
}));

/** 建计划前先预览：起始日若在过去，会补多少期、共多少钱 */
POST('/api/dca/preview', dom((body) => {
  const startDate = String(body.startDate || toBeijingDateStr());
  const preview = previewBackfill({
    assetId: Number(body.assetId),
    frequency: String(body.frequency || 'MONTHLY').toUpperCase(),
    weekday: body.weekday != null && body.weekday !== '' ? Number(body.weekday) : 1,
    day_of_month: body.dayOfMonth != null && body.dayOfMonth !== ''
      ? Number(body.dayOfMonth)
      : Number(startDate.slice(8, 10)),
    start_date: startDate,
    end_date: body.endDate ? String(body.endDate) : null,
    amount: num(body.amount),
  });
  return { preview };
}));

/** 手动补录：把某计划缺失的历史期次补齐（改过金额或起始日之后用） */
POST('/api/dca/:id/backfill', dom(async (body, params) => {
  const id = Number(params.id);
  if (!getPlan(id)) notFound('定投计划不存在');
  const summary = await backfillPlan(id, { dryRun: body?.dryRun === true });
  return { backfill: summary, plan: getPlan(id) };
}));

PATCH('/api/dca/:id', dom((body, params) => ({ plan: updatePlan(params.id, body) })));

// ---- 金额变更（定投期内调整每期金额）----
GET('/api/dca/:id/amounts', dom((_, params) => {
  const plan = getPlan(params.id);
  if (!plan) notFound('定投计划不存在');
  return {
    changes: listAmountChanges(plan.id),
    baseAmount: plan.baseAmount,
    currentAmount: plan.amount,
  };
}));

POST('/api/dca/:id/amounts', dom((body, params) => {
  const id = Number(params.id);
  const r = addAmountChange(id, body);
  return { ...r, changes: listAmountChanges(id) };
}));

DEL('/api/dca/:id/amounts/:changeId', dom((_, params) => {
  const id = Number(params.id);
  const r = deleteAmountChange(id, params.changeId);
  return { ...r, changes: listAmountChanges(id) };
}));

DEL('/api/dca/:id', dom((_, params) => { deletePlan(params.id); return { deleted: true }; }));

POST('/api/dca/:id/pause', dom((_, params) => ({ plan: pausePlan(params.id) })));

POST('/api/dca/:id/resume', dom((_, params) => ({ plan: resumePlan(params.id) })));

GET('/api/assistant/quotas', dom(async(_,__,query)=>assistantQuotas(query.has('planId')?{planId:query.get('planId')}:{})));
export function applyAssistantPlanActions(body) {
  const actions=body.actions;
  if(!Array.isArray(actions)||!actions.length||actions.length>30)throw new Error('请提供1到30项明确操作');
  const ids=new Set(), today=toBeijingDateStr();
  // Validate everything before making changes; the existing SQLite tx is atomic.
  return tx(()=>{
    for(const a of actions){
      if(ids.has(Number(a.planId)))throw new Error('同一计划不能重复操作');ids.add(Number(a.planId));
      const p=getPlan(a.planId);if(!p)throw new Error('定投计划不存在');
      if(a.expected!==planFingerprint(p))throw new Error('计划已被其他操作或设备修改，请重新生成方案');
      if(!['plan_amount','plan_pause','plan_resume'].includes(a.kind))throw new Error('不支持该操作');
      if(a.kind==='plan_amount'){
        const date=String(a.effectiveFrom||'');
        if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date+'T12:00:00Z'))||new Date(date+'T12:00:00Z').toISOString().slice(0,10)!==date||date<today)throw new Error('生效日期必须为今天或未来的真实日期');
        if(!Number.isFinite(a.amount)||a.amount<=0)throw new Error('金额必须大于0，0元请暂停');
        if(p.end_date&&date>p.end_date)throw new Error('生效日期超过计划结束日');
      }else {
        if(!a.quotaCode&&a.effectiveFrom!==today)throw new Error('暂停和恢复只支持立即生效');
        if(a.kind==='plan_resume'&&p.end_date&&p.end_date<today)throw new Error('已结束计划不能恢复');
      }
      if(a.quotaCode){
        const q=cachedAssistantQuota(a.quotaCode);
        if(!q||q.stale||q.fetchedAt!==a.quotaFetchedAt||Date.now()-Date.parse(q.fetchedAt)>5*60000)throw new Error('额度数据已失效，请重新查询');
        const proposal=quotaProposal(listPlans(),[q],today).actions.find(x=>x.planId===p.id);
        if(!proposal||proposal.kind!==a.kind||proposal.amount!==a.amount||proposal.effectiveFrom!==a.effectiveFrom)throw new Error('额度或计划已变化，请重新生成调整方案');
      }
    }
    const plans=actions.map(a=>a.kind==='plan_amount'?addAmountChange(a.planId,{effectiveFrom:a.effectiveFrom,amount:a.amount,note:'一句话助手：确认后调整；历史流水不变'}).plan:a.kind==='plan_pause'?pausePlan(a.planId):resumePlan(a.planId));
    return {plans,applied:plans.length};
  });
}
POST('/api/assistant/plan-actions', dom(applyAssistantPlanActions));

POST('/api/dca/:id/run', dom((_, params) => ({ result: runPlanNow(params.id), plan: getPlan(params.id) })));

GET('/api/dca/:id/history', dom((_, params) => ({ executions: dcaExecutions(params.id, 200) })));

POST('/api/dca/executions/:id/confirm', dom((_, params) => ({ result: confirmPending(params.id) })));

POST('/api/dca/run-due', dom(async () => ({ results: await runDuePlans() })));

// ============================================================
//  导入导出
// ============================================================
GET('/api/import/positions/template', () => ({ csv: positionTemplate(), filename: '持仓导入模板.csv' }));
GET('/api/import/dca/template', () => ({ csv: dcaTemplate(), filename: '定投计划导入模板.csv' }));
GET('/api/export/positions.csv', () => ({ csv: positionsCsv(), filename: '持仓列表.csv' }));

POST('/api/import/positions', dom((body) => {
  const csv = String(body.csv || '');
  if (!csv.trim()) bad('CSV 内容为空');
  return importPositions(csv, {
    dryRun: body.dryRun !== false,
    mode: body.mode === 'replace' ? 'replace' : 'merge',
    tradeDate: body.tradeDate,
    idempotencyKey: body.idempotencyKey,
  });
}));

POST('/api/import/dca', dom((body) => {
  const csv = String(body.csv || '');
  if (!csv.trim()) bad('CSV 内容为空');
  return importDca(csv, { dryRun: body.dryRun !== false });
}));

GET('/api/export/backup', () => exportBackup());

POST('/api/restore', dom((body) => {
  const payload = body.backup || body;
  return restoreBackup(payload);
}));

// ============================================================
//  设置
// ============================================================
GET('/api/settings', () => publicSettings());

PUT('/api/settings', (body) => {
  // 计价货币固定为人民币：所有仓位一律折算 CNY，不允许切换
  if (body.base_currency !== undefined && String(body.base_currency).toUpperCase() !== BASE_CURRENCY) {
    bad(`所有仓位按人民币计价，基准货币固定为 ${BASE_CURRENCY}，不支持切换`);
  }
  const patch = { base_currency: BASE_CURRENCY };
  if (body.dca_auto_execute !== undefined) {
    const v = String(body.dca_auto_execute);
    if (!['0', '1'].includes(v)) bad('定投自动执行只能是 0 或 1');
    patch.dca_auto_execute = v;
  }
  if (body.quote_refresh_ms !== undefined) {
    const n = Number(body.quote_refresh_ms);
    if (!Number.isFinite(n) || n < 10000 || n > 3600000) bad('行情刷新间隔需在 10 秒 ~ 60 分钟之间');
    patch.quote_refresh_ms = String(Math.trunc(n));
  }
  if (body.dca_default_fee_rate !== undefined) {
    const n = Number(body.dca_default_fee_rate);
    if (!Number.isFinite(n) || n < 0 || n > 10) bad('默认申购费率需在 0 ~ 10（%）之间');
    patch.dca_default_fee_rate = String(n);
  }
    if (body.dca_monthly_budget !== undefined) {
    const n = Number(body.dca_monthly_budget);
    if (!['string','number'].includes(typeof body.dca_monthly_budget) || String(body.dca_monthly_budget).trim() === '' || !Number.isFinite(n) || n < 0 || n > 1e9) bad('月度定投预算需为 0～10 亿元，0 表示关闭预警');
    patch.dca_monthly_budget = String(n);
  }
  setSettings(patch);
  return publicSettings();
});

// ============================================================
//  通知中心（Telegram Bot，每类型独立板块）
// ============================================================

/** 通知配置：密钥字段只以「尾 4 位掩码」出现 */
function notifyConfigPayload() {
  return {
    config: maskConfig(getNotifyConfig()),
    types: Object.entries(NOTIFY_TYPES).map(([key, t]) => ({ key, label:t.label, desc:t.desc })),
    channels: Object.entries(NOTIFY_CHANNELS).map(([key, c]) => ({
      key, label:c.label,
      fields:c.fields.map((f) => ({ key:f.key, label:f.label, secret:!!f.secret, placeholder:f.placeholder })),
    })),
  };
}
GET('/api/notify/config', () => notifyConfigPayload());

/**
 * 保存通知配置（深合并：只传要改的部分）。
 * 密钥字段的特殊约定：传空 / 传「••••」开头的掩码 = 保留原值，
 * 前端只在用户真正输入了新值时才提交该字段。
 */
PUT('/api/notify/config', dom((body) => {
  const patch = { channels: {}, types: {} };
  if (body.channels && typeof body.channels === 'object') {
    for (const [ch, p] of Object.entries(body.channels)) {
      if (!NOTIFY_CHANNELS[ch] || typeof p !== 'object') continue;
      const clean = {};
      for (const f of NOTIFY_CHANNELS[ch].fields) {
        if (p[f.key] === undefined) continue;
        const v = String(p[f.key]).trim();
        if (f.secret && (v === '' || v.startsWith('••••'))) continue;   // 空 / 掩码 = 不改
        clean[f.key] = v;
      }
      if (p.enabled !== undefined) clean.enabled = !!p.enabled;
      patch.channels[ch] = clean;
    }
  }
  if (body.types && typeof body.types === 'object') {
    for (const [key, p] of Object.entries(body.types)) {
      if (NOTIFY_TYPES[key] && p && typeof p === 'object') patch.types[key] = p;
    }
  }
  saveNotifyConfig(patch);
  return { config: maskConfig(getNotifyConfig()) };
}));

/** Owner-authenticated one-off report; leaves the daily schedule/dedup untouched. */
POST('/api/notify/quota/send', dom(async () => {
  const result = await maybeNasdaqQuotaDigest(new Date(), { manual:true });
  if (!result.sent?.length) bad(result.error || '发送失败，请查看通知记录并确认 Telegram 渠道');
  return { ok:true, rows:result.rows, failed:result.failed, message:'明日额度参考已发送到 Telegram' };
}));

/** 渠道连通性测试：真实发一条测试消息 */
POST('/api/notify/test', dom(async (body) => {
  const ch = String(body.channel || '');
  if (!NOTIFY_CHANNELS[ch]) bad(`未知渠道：${ch}`);
  const r = await testChannel(ch);
  if (!r.ok) bad(r.message || '测试发送失败');
  return r;
}));

/** 用 Bot Token 换最近对话的 Chat ID（前端一键填充） */
POST('/api/notify/telegram/chatid', dom(async (body) => {
  const ids = await telegramChatIds(body.botToken || '');
  return { chats: ids };
}));

/** 最近发送记录（成功与失败都在，方便排查「为什么没收到」） */
GET('/api/notify/log', (_, __, query) => {
  const limit = Number(query.get('limit') || 30);
  return { items: notifyLog(limit) };
});

// ============================================================
//  示例数据
// ============================================================
const DEMO = [
  { market: 'CN_STOCK', symbol: '600519', name: '贵州茅台', buys: [[100, 1250.5, 5, '2026-01-10'], [100, 1180.0, 5, '2026-06-18']], sells: [[50, 1320.0, 5, '2026-08-12']] },
  { market: 'CN_FUND', symbol: '161725', name: '招商中证白酒指数A', buys: [[3000, 0.5283, 0, '2026-02-15'], [2000, 0.4900, 0, '2026-05-15']], sells: [] },
  { market: 'CN_FUND', symbol: '161125', name: '易方达标普500指数(QDII)', buys: [[2000, 1.8340, 0, '2026-03-20'], [1500, 1.9120, 0, '2026-07-06']], sells: [] },
  { market: 'HK_STOCK', symbol: '00700', name: '腾讯控股', buys: [[200, 419.0, 15, '2026-03-05']], sells: [] },
  { market: 'US_STOCK', symbol: 'AAPL', name: '苹果', buys: [[30, 337.0, 1, '2026-04-02'], [20, 310.0, 1, '2026-07-15']], sells: [] },
  { market: 'CRYPTO', symbol: 'BTC', name: 'Bitcoin', buys: [[0.15, 80452, 0, '2026-05-20']], sells: [[0.05, 84778, 0, '2026-09-01']] },
];

POST('/api/demo/seed', dom(() => {
  const created = [];
  tx(() => {
    for (const d of DEMO) {
      const { asset } = findOrCreateAsset({ market: d.market, symbol: d.symbol, name: d.name });
      for (const [q, p, fee, date] of d.buys) {
        // 示例数据是历史成交，确认日直接取交易日（早就到账了）
        run(
          `INSERT INTO transactions (asset_id, type, trade_date, settle_date, quantity, price, fee, amount, note, source, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,'IMPORT',?)`,
          asset.id, 'BUY', date, date, q, p, fee, q * p + fee, '示例数据', nowIso(),
        );
      }
      for (const [q, p, fee, date] of d.sells) {
        run(
          `INSERT INTO transactions (asset_id, type, trade_date, settle_date, quantity, price, fee, amount, note, source, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,'IMPORT',?)`,
          asset.id, 'SELL', date, date, q, p, fee, q * p - fee, '示例数据', nowIso(),
        );
      }
      created.push(asset.symbol);
    }

    const fund = get('SELECT * FROM assets WHERE market = ? AND symbol = ?', 'CN_FUND', '161725');
    const at = nowIso();
    run(
      `INSERT INTO dca_plans (asset_id, name, amount, frequency, weekday, day_of_month, start_date, end_date,
         status, mode, next_run_at, last_run_at, executed_count, created_at, updated_at)
       VALUES (?,?,?,?,NULL,?,?,NULL,'ACTIVE','AUTO_RECORD',?,NULL,0,?,?)`,
      fund.id, '白酒指数月定投', 1000, 'MONTHLY', 15, toBeijingDateStr(), toBeijingDateStr(), at, at,
    );
    const btc = get('SELECT * FROM assets WHERE market = ? AND symbol = ?', 'CRYPTO', 'BTC');
    run(
      `INSERT INTO dca_plans (asset_id, name, amount, frequency, weekday, day_of_month, start_date, end_date,
         status, mode, next_run_at, last_run_at, executed_count, created_at, updated_at)
       VALUES (?,?,?,?,NULL,NULL,?,NULL,'PAUSED','AUTO_RECORD',NULL,NULL,0,?,?)`,
      btc.id, 'BTC 周定投（已暂停）', 200, 'WEEKLY', toBeijingDateStr(), at, at,
    );
  });
  setSetting('demo_data', '1');
  return { created };
}));

POST('/api/demo/clear', dom((body) => {
  if (getSettings().demo_data !== '1') bad('当前不是示例模式，不能通过示例清理接口清空账本');
  if (body.confirm !== 'CLEAR_ALL_DATA') bad('清理会删除全部账本数据，请明确确认 CLEAR_ALL_DATA');
  tx(() => {
    for (const t of ['manual_fund_orders', 'dca_amount_changes', 'dca_executions', 'dca_plans', 'transactions', 'assets', 'quotes_cache', 'price_history', 'portfolio_snapshots']) {
      run(`DELETE FROM ${t}`);
    }
    run("DELETE FROM meta WHERE key GLOB 'position_import:*'");
    setSetting('demo_data', '0');
  });
  return { cleared: true };
}));

// ============================================================
//  分发
// ============================================================
export async function handleApi(req, res, url) {
  const override = req.method === 'POST' ? url.searchParams.get('_method') : null;
  if (override !== null && !['PUT','PATCH','DELETE'].includes(String(override).toUpperCase())) {
    bad('POST _method 仅支持 PUT、PATCH 或 DELETE');
  }
  const method = override === null ? req.method : String(override).toUpperCase();

  for (const r of routes) {
    if (r.method !== method) continue;
    const m = r.regex.exec(url.pathname);
    if (!m) continue;

    const params = {};
    r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });

    let body = {};
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      body = await readBody(req);
    }

    const result = await r.handler(body, params, url.searchParams, req, res, url);
    sendJson(res, 200, result);
    return true;
  }
  return false;
}

function readBody(req) {
  const limit=20*1024*1024;
  if (req?.webRequest) {
    return readBoundedWebBody(req.webRequest,limit).catch(e=>{throw new HttpError(e.status||400,e.message);}).then((raw) => {
      if (!raw.trim()) return {};
      const ct = String(req.headers['content-type'] || '');
      if (!ct.includes('application/json')) return { csv: raw, raw };
      try { return JSON.parse(raw); } catch { throw new HttpError(400, 'JSON 解析失败'); }
    });
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        // 拒绝后立即断开：不停下来的话，对方会继续把剩余字节堆进这里，白白放大内存
        reject(new HttpError(413, '请求体过大（上限 20MB）'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) { resolve({}); return; }
      const ct = String(req.headers['content-type'] || '');
      if (ct.includes('application/json')) {
        try { resolve(JSON.parse(raw)); } catch (e) { reject(new HttpError(400, 'JSON 解析失败')); }
      } else {
        resolve({ csv: raw, raw });
      }
    });
    req.on('error', reject);
  });
}

export function sendJson(res, status, data) {
  // node:sqlite 的整数字段可能是 BigInt，JSON.stringify 会直接抛错
  const body = JSON.stringify(data ?? null, (_, v) => (typeof v === 'bigint' ? Number(v) : v));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

export function sendError(res, err) {
  const status = err instanceof HttpError ? err.status : 500;
  if (status >= 500) console.error('[api]', err);
  sendJson(res, status, { error: err?.message || '服务器内部错误' });
}

export { HttpError, localHistory, round, looksLikeFund, marketMeta, recordSnapshot };
