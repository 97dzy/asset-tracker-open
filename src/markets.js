// ============================================================
//  市场元数据 · 代码归一化 · 交易时段判断
// ============================================================

import { cleanSymbol, num, toBeijingDateStr, quoteBeijingDate, isTradingDay } from './util.js';
import { isSessionActive } from './trading-calendar.js';

// ------------------------------------------------------------
//  结算周期（份额确认）与取价模式
// ------------------------------------------------------------
/**
 * 取价模式决定「现价怎么来、今日收益怎么跳」，与结算周期是两码事：
 *
 *  LIVE         7×24 报价，价格与今日收益都实时跳动
 *  INTRADAY     交易时段内穿透显示实时价 / 盘中估值，非交易时段停留在收盘价
 *  CLOSE_FIXED  只用最近一次收盘数据，白天固定不跳（QDII 净值、美股隔夜价）
 */
export const PRICE_MODES = {
  LIVE: { key: 'LIVE', label: '实时', tip: '7×24 实时报价，价格与收益持续跳动' },
  INTRADAY: { key: 'INTRADAY', label: '盘中穿透', tip: '交易时段内实时价 / 盘中估值穿透显示，收盘后停在收盘价' },
  CLOSE_FIXED: { key: 'CLOSE_FIXED', label: '收盘价固定', tip: '只取最近一次收盘数据，白天固定不跳动' },
};

export function priceModeMeta(mode) {
  return PRICE_MODES[mode] || PRICE_MODES.INTRADAY;
}

// ------------------------------------------------------------
//  取价状态（动态）—— 与上面的 priceMode 是两码事
// ------------------------------------------------------------
/**
 * priceMode 是「规则」：这类资产按什么方式取价，由市场 + QDII 判定，长期不变。
 * priceState 是「此刻的状态」：这一条报价现在到底是什么，随行情源变化。
 *
 * 为什么要分开：同样是场外基金，
 *   09:30–15:00 只能拿到盘中估值 → 盘中估值
 *   15:00–20:00 估值停更、今日净值还没出 → 上一交易日净值
 *   20:00 之后   官方净值已公布、份额已确认 → **净值已出**
 * 只按 priceMode 贴一个静态标签，就会出现「份额都确认了还写着盘中穿透」的误导。
 */
export const PRICE_STATES = {
  LIVE: {
    key: 'LIVE', label: '实时', cls: 'live',
    tip: '7×24 实时报价，价格与收益持续跳动',
  },
  // 7×24 品种（加密货币）的报价掉线时用这个：
  // 「实时」是承诺这条价此刻还在跳，而断网的 BTC 报价就只是上一次抓到的那口价。
  // 全站停摆一夜后仍标「实时」属于误导，必须如实降级。
  LIVE_STALE: {
    key: 'LIVE_STALE', label: '报价中断', cls: 'warn',
    tip: '7×24 品种，但已经一段时间没抓到新价，显示的是最后一次抓到的价格（不是此刻的实时价）',
  },
  ESTIMATE: {
    key: 'ESTIMATE', label: '盘中估值', cls: 'intraday',
    tip: '交易时段内的估算净值，仅供参考；官方正式净值一般当晚才公布',
  },
  SETTLED: {
    key: 'SETTLED', label: '净值已出', cls: 'settled',
    tip: '今日官方净值已公布、申购份额已确认，显示的是当日最终净值，今天不再变动',
  },
  QDII_ESTIMATE: {
    key: 'QDII_ESTIMATE', label: '估算净值', cls: 'intraday',
    tip: '官方净值 T+2 尚未公布，按基准指数最新涨跌估算，仅供参考',
  },
  INTRADAY: {
    key: 'INTRADAY', label: '盘中穿透', cls: 'intraday',
    tip: '交易时段内穿透显示实时价，收盘后停在收盘价',
  },
  FIXED: {
    key: 'FIXED', label: '收盘价固定', cls: 'fixed',
    tip: '非交易时段或跨境品种，只取最近一次收盘数据，白天不会跳动',
  },
};

export function priceStateMeta(key) {
  return PRICE_STATES[key] || PRICE_STATES.INTRADAY;
}

/**
 * 由「报价实况」推导取价状态。
 *
 * @param {{market?:string, priceMode?:string, isEstimate?:any, quoteDate?:string, now?:Date}} q
 *        quoteDate 为报价所属日期（YYYY-MM-DD），基金取净值日期，其余可留空
 */
export function priceStateOf(q = {}) {
  const now = q.now instanceof Date ? q.now : new Date();
  const market = String(q.market || '');
  const mode = PRICE_MODES[String(q.priceMode)] ? String(q.priceMode) : 'INTRADAY';

  // 注意：LIVE 分支必须在 mode==='LIVE' 就判掉，不能等到后面看 quoteDate。
  // 加密货币的 quoteTime 是「报价时刻」而不是「净值日」，拿它跟今天比没意义
  // （凌晨抓的价天然就是昨天的日期，会被误判成收盘价固定）。
  if (mode === 'LIVE') {
    // 报价日期 ≠ 今天 → 这条价不是此刻的，降级为「报价中断」。
    // 两边都必须按**北京时间**折算：报价时间戳是 UTC 的 ISO 串，
    // 直接 slice(0,10) 取到的是 UTC 日期，北京时间每天 00:00–08:00 会整体偏一天。
    const qd = quoteBeijingDate(q.quoteDate);
    if (qd && qd !== toBeijingDateStr(now)) return PRICE_STATES.LIVE_STALE;
    return PRICE_STATES.LIVE;
  }
  // 还在用估算 → 明确标出「这是估算，不是正式净值」。
  // QDII 跨境基金（CLOSE_FIXED）的估算是「官方净值 T+2 未出、按基准指数估算」，单独标「估算净值」。
  if (q.isEstimate) {
    if (mode === 'CLOSE_FIXED') return PRICE_STATES.QDII_ESTIMATE;
    // 境内基金的盘中估值只认**今天**的：估值源故障 / 停牌留下的几天前的旧估值
    // 不是「交易时段内的估算」，如实落到下面的按日期判定（→ 收盘价固定）
    const qd = quoteBeijingDate(q.quoteDate);
    if (!qd || qd === toBeijingDateStr(now)) return PRICE_STATES.ESTIMATE;
  }
  // 场外基金：官方净值日期已经是今天 → 当天的帐已经结清。
  // 同样按北京时间比：云端 Worker 跑在 UTC 时区，用 toDateStr 会在夜里整体偏一天。
  const todayBJ = toBeijingDateStr(now);
  if (market === 'CN_FUND' && q.quoteDate && quoteBeijingDate(q.quoteDate) === todayBJ) {
    return PRICE_STATES.SETTLED;
  }
  // 场外基金：净值日期还停在往日 → 看到的就是往日收盘净值，盘中也不算穿透
  if (market === 'CN_FUND' && q.quoteDate && quoteBeijingDate(q.quoteDate) < todayBJ) {
    return PRICE_STATES.FIXED;
  }
  // 跨境品种（QDII / 美股）白天一律吃隔夜收盘数据
  if (mode === 'CLOSE_FIXED') return PRICE_STATES.FIXED;
  // 其余 INTRADAY 品种：不在交易时段时看到的就是收盘价
  if (!isMarketActive(market, now)) return PRICE_STATES.FIXED;
  return PRICE_STATES.INTRADAY;
}

/** 结算周期文案 */
export function settleText(days) {
  const n = Number(days) || 0;
  if (n === 0) return '实时确认';
  return `T+${n} 确认`;
}

export const MARKETS = {
  CN_FUND: {
    key: 'CN_FUND',
    label: '公募基金',
    short: '基金',
    currency: 'CNY',
    decimals: 4,
    group: 'fund',           // 行情抓取分组
    settleDays: 1,           // 场外基金：T+1 确认份额（QDII 例外，见 isQdiiFund）
    priceMode: 'INTRADAY',   // 盘中估值穿透
    venue: '场外',
  },
  CN_STOCK: {
    key: 'CN_STOCK',
    label: 'A 股',
    short: 'A 股',
    currency: 'CNY',
    decimals: 2,
    group: 'stock',
    settleDays: 1,           // A 股 T+1 交收
    priceMode: 'INTRADAY',
    venue: '场内',
  },
  HK_STOCK: {
    key: 'HK_STOCK',
    label: '港股',
    short: '港股',
    currency: 'HKD',
    decimals: 3,
    group: 'stock',
    settleDays: 2,           // 港股 T+2 交收
    priceMode: 'INTRADAY',
    venue: '场内',
  },
  US_STOCK: {
    key: 'US_STOCK',
    label: '美股',
    short: '美股',
    currency: 'USD',
    decimals: 2,
    group: 'stock',
    settleDays: 1,           // 美股 T+1 交收
    priceMode: 'CLOSE_FIXED',// 北京时间白天美股已收盘，白天固定显示隔夜收盘价
    venue: '场内',
  },
  CRYPTO: {
    key: 'CRYPTO',
    label: '加密货币',
    short: '币',
    currency: 'USD',
    decimals: 6,
    group: 'crypto',
    settleDays: 0,           // 现货即时到账
    priceMode: 'LIVE',
    venue: '链上',
  },
};

export const MARKET_KEYS = Object.keys(MARKETS);

export function marketMeta(market) {
  return MARKETS[market] || null;
}

// ------------------------------------------------------------
//  QDII 判定
// ------------------------------------------------------------
/**
 * QDII / 跨境基金：T+2 确认，且净值按海外收盘价固定显示。
 * 用名称关键词判定——基金名称里带这些词的绝大多数就是跨境品种。
 * 判错了也不怕：资产的 settle_days / price_mode 可以手动覆盖。
 */
const QDII_KEYWORDS = [
  'QDII', '全球', '海外', '美元', '美国', '纳斯达克', '纳指', '标普', 'S&P',
  '道琼斯', '日经', '日本', '德国', '法国', '欧洲', '英国', '印度', '越南',
  '新兴市场', '亚太', '中概', '海外中国', '亚洲', '金砖', '沙特', '东南亚',
];

export function isQdiiFund(name) {
  const s = String(name || '').toUpperCase();
  if (!s) return false;
  return QDII_KEYWORDS.some((k) => s.includes(k.toUpperCase()));
}

// ------------------------------------------------------------
//  QDII 基准指数（官方净值未出时，用指数涨跌估算）
// ------------------------------------------------------------
/**
 * QDII 基金官方净值有 T+1~T+2 的公布延迟：美股周一收盘，净值往往周二晚甚至周三才公布。
 * 在官方净值出来之前，用「最近官方净值 × (1 + 基准指数涨跌%)」估算，收益才跟得上美股。
 *
 * code 是腾讯行情接口的美股指数代码（带点，如 us.NDX）。
 * 注意 keywords 要按「更具体在前」排序，避免「纳斯达克100」被「纳斯达克」抢先误配到错误项——
 * 不过当前纳指/标普/道指都是不同的映射目标，顺序影响不大，但仍按具体度排好。
 */
const QDII_BENCHMARKS = [
  { keywords: ['纳斯达克100', '纳指100', '纳指', '纳斯达克'], code: 'us.NDX', label: '纳斯达克100' },
  { keywords: ['标普500', '标普', 'S&P500', 'S&P 500', 'S&P'], code: 'us.INX', label: '标普500' },
  { keywords: ['道琼斯', '道指'], code: 'us.DJI', label: '道琼斯' },
];

/** 按基金名称关键词识别其跟踪的基准指数，识别不到返回 null */
export function qdiiBenchmark(name) {
  const s = String(name || '').toUpperCase();
  if (!s) return null;
  for (const b of QDII_BENCHMARKS) {
    if (b.keywords.some((k) => s.includes(k.toUpperCase()))) return b;
  }
  return null;
}

/**
 * 汇总某标的的结算与取价规则。
 * 优先级：资产上的手动覆盖 > QDII 特例 > 市场默认。
 *
 * @param {{market?:string, symbol?:string, name?:string, settle_days?:any, price_mode?:any}} asset
 */
export function assetRules(asset = {}) {
  const market = String(asset.market || '');
  const meta = MARKETS[market] || {};
  const qdii = market === 'CN_FUND' && isQdiiFund(asset.name);

  let settleDays = meta.settleDays ?? 1;
  let priceMode = meta.priceMode || 'INTRADAY';

  if (qdii) {
    settleDays = 2;            // QDII 申购 T+2 确认
    priceMode = 'CLOSE_FIXED'; // 按海外收盘价固定显示
  }

  if (asset.settle_days !== null && asset.settle_days !== undefined && asset.settle_days !== '') {
    const n = Number(asset.settle_days);
    if (Number.isFinite(n) && n >= 0 && n <= 10) settleDays = Math.trunc(n);
  }
  if (asset.price_mode && PRICE_MODES[String(asset.price_mode)]) {
    priceMode = String(asset.price_mode);
  }

  const modeMeta = priceModeMeta(priceMode);
  return {
    settleDays,
    priceMode,
    isQdii: qdii,
    isManual: asset.settle_days != null && asset.settle_days !== ''
      || (asset.price_mode && PRICE_MODES[String(asset.price_mode)]),
    settleText: settleText(settleDays),
    priceModeText: modeMeta.label,
    priceModeTip: modeMeta.tip,
    venue: meta.venue || '',
  };
}

/** A 股交易所前缀推断 */
export function cnExchange(code) {
  const c = String(code);
  // 北交所新号段 92 开头必须放在 9 之前 —— 9 开头其余是沪市 B 股（900xxx），
  // 顺序反了 920xxx 会被拼成 sh920xxx，行情永远抓不到
  if (/^92/.test(c)) return 'bj';
  if (/^(4|8)/.test(c)) return 'bj';
  if (/^(6|9)/.test(c)) return 'sh';
  if (/^(0|2|3)/.test(c)) return 'sz';
  return 'sh';
}

/**
 * 归一化用户输入的标的代码
 *  - A 股 / 基金：保留 6 位数字，去掉可能带的 sh/sz 前缀或 .SS 后缀
 *  - 港股：补齐 5 位
 *  - 美股 / 币：大写字母
 */
export function normalizeSymbol(market, raw) {
  let s = cleanSymbol(raw);
  if (!s) return '';

  switch (market) {
    case 'CN_FUND':
      s = s.replace(/^(SH|SZ|OF)/, '').replace(/\.(OF|SS|SZ)$/, '');
      return s.replace(/\D/g, '').padStart(6, '0').slice(0, 6);
    case 'CN_STOCK':
      s = s.replace(/^(SH|SZ|BJ)/, '').replace(/\.(SS|SZ|SH|BJ)$/, '');
      return s.replace(/\D/g, '').padStart(6, '0').slice(0, 6);
    case 'HK_STOCK':
      s = s.replace(/^HK/, '').replace(/\.HK$/, '');
      return s.replace(/\D/g, '').padStart(5, '0').slice(0, 5);
    case 'US_STOCK':
      return s.replace(/\.(OQ|N|US|O)$/, '').replace(/^US/, '');
    case 'CRYPTO':
      // 只留字母数字：币安 / Kraken / Coinbase 的交易对都是纯字母数字，
      // 放进 & = . 之类的字符会被拼进行情 URL 的查询参数里
        {const symbol=s.replace(/(USDT|USDC|BUSD|USD|\/)$/g, '').replace(/[^A-Z0-9]/g, '');return symbol==='ETHS'?'':symbol;}
    default:
      return s;
  }
}

/** 腾讯行情接口使用的代码 */
export function tencentCode(market, symbol) {
  switch (market) {
    case 'CN_STOCK':
      return `${cnExchange(symbol)}${symbol}`;
    case 'HK_STOCK':
      return `hk${symbol}`;
    case 'US_STOCK':
      return `us${symbol}`;
    case 'CN_FUND':
      return `jj${symbol}`;
    default:
      return symbol;
  }
}

/** 币安交易对：默认以 USDT 计价 */
export function binancePair(symbol, quote = 'USDT') {
  return `${symbol}${quote}`.toUpperCase();
}

/** 新浪基金估值代码 */
export function sinaFundCode(symbol) {
  return `fu_${symbol}`;
}

/**
 * 6 位数字是否为「公募基金」而非股票。
 * 用排除法：先剔除 A 股各交易所的代码段，剩下的 6 位数字按基金处理。
 */
export function looksLikeFund(code) {
  const c = String(code);
  if (!/^\d{6}$/.test(c)) return false;
  if (/^(600|601|603|605|688|689|900|110|113|118|132|204)/.test(c)) return false; // 沪市股票/可转债/国债逆回购
  if (/^(000|001|002|003|300|301|200|100|112|115|117|123|127|128|131)/.test(c)) return false; // 深市股票/可转债
  if (/^(430|830|831|832|833|834|835|836|837|838|839|870|871|872|873|874|875|920)/.test(c)) return false; // 北交所
  return true;
}

/** 自动猜测市场（用于导入时用户没写市场的情况） */
export function guessMarket(raw) {
  const s = cleanSymbol(raw);
  if (!s) return null;
  if (/^\d{6}$/.test(s)) return looksLikeFund(s) ? 'CN_FUND' : 'CN_STOCK';
  if (/^\d{4,5}$/.test(s)) return 'HK_STOCK';
  if (/^[A-Z][A-Z0-9.\-]{0,9}$/.test(s)) return 'US_STOCK';
  return null;
}

/** 市场显示排序权重 */
export const MARKET_ORDER = ['CN_STOCK', 'CN_FUND', 'HK_STOCK', 'US_STOCK', 'CRYPTO'];

export function marketRank(market) {
  const i = MARKET_ORDER.indexOf(market);
  return i < 0 ? 99 : i;
}

// ------------------------------------------------------------
//  交易时段
// ------------------------------------------------------------

/**
 * 判断某市场的行情是否处于活跃刷新时段。
 *
 * 一律按**北京时间**判断：这套代码同样跑在 Cloudflare Workers 上（运行时是 UTC），
 * 而 A 股/基金的交易时段是北京时间 —— 用 getHours()/getDay() 会整体错位 8 小时，
 * 于是真正的盘中会被判成「非活跃」，ttlFor 跟着走 30 分钟/1 小时那档，
 * 报价半小时才刷一次，取价状态也会误标成「收盘价固定」。
 */
export function isMarketActive(market, now = new Date()) {
  return isSessionActive(market, now);
}

/** 各市场的缓存 TTL（毫秒） */
export function ttlFor(market, now = new Date()) {
  const active = isMarketActive(market, now);
  switch (market) {
    case 'CRYPTO':
      return 5 * 1000;
    case 'CN_STOCK':
      return active ? 60 * 1000 : 30 * 60 * 1000;
    case 'HK_STOCK':
      return active ? 60 * 1000 : 30 * 60 * 1000;
    case 'US_STOCK':
      return active ? 60 * 1000 : 30 * 60 * 1000;
    case 'CN_FUND':
      return active ? 5 * 60 * 1000 : 60 * 60 * 1000;
    default:
      return 5 * 60 * 1000;
  }
}

export function decimalsFor(market) {
  return MARKETS[market]?.decimals ?? 4;
}

export function currencyFor(market) {
  return MARKETS[market]?.currency ?? 'CNY';
}

/** 该市场一手的数量步进（用于校验数量合法性） */
export function lotStep(market) {
  if (market === 'CN_STOCK') return 100;
  return 0; // 0 表示不限制
}

export function parseNumeric(v) {
  return num(String(v ?? '').replace(/[,¥$%]/g, ''), 0);
}
