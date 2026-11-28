// ============================================================
//  行情引擎
//  四个数据源适配器 + 统一结构 + 分级 TTL 缓存 + 失败降级
//
//  源矩阵（均已实测可用）：
//   加密货币    data-api.binance.vision  /api/v3/ticker/tradingDay?timeZone=8
//   股票 A/港/美 qt.gtimg.cn/q=...        （GBK 解码）
//   基金官方净值 qt.gtimg.cn/q=jj...      （GBK 解码）
//   基金盘中估值 hq.sinajs.cn/list=fu_... （GBK 解码 + Referer）
//   基金历史净值 api.fund.eastmoney.com/f10/lsjz
//   基金/标的搜索 fundsuggest.eastmoney.com
//   汇率        api.frankfurter.app
// ============================================================

import { all, get, run, tx, getSettings } from './db.js';
import {hedgedSources} from './crypto-fallback.js';
import {searchCandidates} from '../public/instrument-catalog.js';
import {
  MARKETS, tencentCode, binancePair, sinaFundCode,
  ttlFor, decimalsFor, currencyFor, isQdiiFund, qdiiBenchmark,
} from './markets.js';
import { fetchText, fetchJson, chunk, num, round, nowIso, toBeijingDateStr, toDateStr, sleep, quoteBeijingDate, normalizeTencentTime } from './util.js';

const BINANCE_HOST = 'https://data-api.binance.vision';
const BINANCE_ORIGINS = ['https://api-gcp.binance.com', BINANCE_HOST, 'https://api.binance.com'];
const OKX_HOST = 'https://www.okx.com';
const KRAKEN_HOST = 'https://api.kraken.com';
const COINBASE_HOST = 'https://api.coinbase.com';
const TENCENT = 'https://qt.gtimg.cn/q=';
const SINA_FUND = 'https://hq.sinajs.cn/list=';
const EM_HISTORY = 'https://api.fund.eastmoney.com/f10/lsjz';
const EM_PINGZHONG = 'https://fund.eastmoney.com/pingzhongdata';
const EM_FUND_PAGE = 'https://fund.eastmoney.com';
const EM_SEARCH = 'https://fundsuggest.eastmoney.com/FundSearch/api/FundSearchAPI.ashx';
const TENCENT_SEARCH = 'https://smartbox.gtimg.cn/s3/';
const FX_HOST = 'https://api.frankfurter.app';

const SINA_HEADERS = { Referer: 'https://finance.sina.com.cn/' };
const EM_HEADERS = { Referer: 'https://fund.eastmoney.com/' };

const BATCH = 50;

// ------------------------------------------------------------
//  统一行情结构
// ------------------------------------------------------------
function makeQuote(p) {
  const price = num(p.price);
  const prevClose = num(p.prevClose, price);
  let changeAmt = num(p.changeAmt, NaN);
  let changePct = num(p.changePct, NaN);
  if (!Number.isFinite(changeAmt) && prevClose) changeAmt = price - prevClose;
  if (!Number.isFinite(changePct) && prevClose) changePct = ((price - prevClose) / prevClose) * 100;
  return {
    market: p.market,
    symbol: p.symbol,
    name: p.name || '',
    price: round(price, 8),
    prevClose: round(prevClose, 8),
    changeAmt: round(Number.isFinite(changeAmt) ? changeAmt : 0, 8),
    changePct: round(Number.isFinite(changePct) ? changePct : 0, 6),
    high: num(p.high) || null,
    low: num(p.low) || null,
    currency: p.currency || currencyFor(p.market),
    quoteTime: p.quoteTime || '',
    historyDate: p.historyDate || '',
    isEstimate: p.isEstimate ? 1 : 0,
    source: p.source || '',
    updatedAt: nowIso(),
  };
}

// ============================================================
//  适配器 1 · 加密货币（多源兜底）
//
//  为什么要多源：币安**屏蔽了 Cloudflare 的出口 IP**（实测边缘节点拿到的
//  是 403 Forbidden，主站更是 451「restricted location」）。而云端 Worker 的
//  定时任务是唯一在刷行情的地方 —— 结果就是云端永远刷不到 BTC/ETH，
//  报价一直停在播种那天。反过来在用户本机，币安却是通的、OKX 不通。
//  币安短暂优先，OKX / Kraken / Coinbase 以有界延迟快速接力：
//  本机走币安、云端走 OKX，两边都能拿到实时价。
// ============================================================

// 后备源的日基准只取北京时间零点那根小时线的开盘，不用滚动24h/UTC0。
const cryptoDayBases = new Map();
const cryptoDayPending = new Map();
export async function cryptoDayOpen(source, symbol, timestamp = Date.now()) {
  const day = new Date(timestamp + 8 * 3600000).toISOString().slice(0, 10);
  const start = Date.parse(`${day}T00:00:00+08:00`) / 1000;
  const k = `${source}:${symbol}:${day}`;
  for (const [key, entry] of cryptoDayBases) if (entry.day !== day) cryptoDayBases.delete(key);
  if (cryptoDayBases.has(k)) return cryptoDayBases.get(k).price;
  if (cryptoDayPending.has(k)) return cryptoDayPending.get(k);
  const request = (async () => {
    let price;
    if (source === 'kraken') {
      const pair = `${symbol === 'BTC' ? 'XBT' : symbol}USD`;
      const response = await fetchJson(`${KRAKEN_HOST}/0/public/OHLC?pair=${encodeURIComponent(pair)}&interval=60&since=${start}`, { timeout:6000, retry:0 });
      const rows = Object.entries(response.result || {}).find(([key]) => key !== 'last')?.[1] || [];
      price = num(rows.find(row => num(row[0]) === start)?.[1]);
    } else if (source === 'coinbase') {
      const params = new URLSearchParams({granularity:'3600',start:new Date(start*1000).toISOString(),end:new Date((start+3600)*1000).toISOString()});
      const rows = await fetchJson(`https://api.exchange.coinbase.com/products/${encodeURIComponent(symbol+'-USD')}/candles?${params}`, { timeout:6000, retry:0 });
      price = num(Array.isArray(rows) ? rows.find(row => num(row[0]) === start)?.[3] : null);
    }
    if (!(price > 0) || !Number.isFinite(price)) throw new Error('北京时间零点价格暂不可用');
    cryptoDayBases.set(k, {day,price});
    return price;
  })().finally(() => cryptoDayPending.delete(k));
  cryptoDayPending.set(k, request);
  return request;
}

/** 币安：使用 UTC+8 自然日，不把滚动24h涨跌当作今日收益。 */
async function cryptoFromBinance(assets) {
  const out = new Map();
  const byPair = new Map();
  for (const a of assets) byPair.set(binancePair(a.symbol), a);
  for (const group of chunk([...byPair.keys()], BATCH)) {
    const qs = encodeURIComponent(JSON.stringify(group));
    const list = await hedgedSources(BINANCE_ORIGINS.map(origin => async () => {
      const data = await fetchJson(`${origin}/api/v3/ticker/tradingDay?symbols=${qs}&timeZone=8`, { timeout:3500,retry:0,cache:'no-store' });
      return Array.isArray(data) ? data : [data];
    }), rows => rows.some(item => byPair.has(item?.symbol) && num(item.openPrice)>0 && num(item.lastPrice)>0), {delay:200,timeout:4000});
    for (const item of list) {
      const asset = byPair.get(item.symbol);
      if (!asset || !(num(item.openPrice) > 0) || !(num(item.lastPrice) > 0)) continue;
      out.set(key(asset.market, asset.symbol), makeQuote({
        market: asset.market,
        symbol: asset.symbol,
        name: asset.name,
        price: item.lastPrice,
        prevClose: item.openPrice,
        high: item.highPrice,
        low: item.lowPrice,
        currency: 'USD',
        quoteTime: nowIso(),
        source: 'binance',
      }));
    }
  }
  return out;
}

/** OKX：sodUtc8 才是北京时间零点基准，open24h 是滚动24小时。 */
async function cryptoFromOkx(assets) {
  const out = new Map();
  for (const a of assets) {
    const instId = `${String(a.symbol).toUpperCase()}-USDT`;
    const url = `${OKX_HOST}/api/v5/market/ticker?instId=${encodeURIComponent(instId)}`;
    const data = await fetchJson(url, { timeout: 3500, retry:0, cache:'no-store' });
    const item = Array.isArray(data?.data) ? data.data[0] : null;
    if (!item || !num(item.last)) continue;
    const price = num(item.last);
    const open = num(item.sodUtc8);
    if (!(open > 0)) continue;
    out.set(key(a.market, a.symbol), makeQuote({
      market: a.market,
      symbol: a.symbol,
      name: a.name,
      price,
      prevClose: open > 0 ? open : price,
      changeAmt: open > 0 ? price - open : 0,
      changePct: open > 0 ? ((price - open) / open) * 100 : 0,
      high: item.high24h,
      low: item.low24h,
      currency: 'USD',
      quoteTime: item.ts ? new Date(num(item.ts)).toISOString() : nowIso(),
      source: 'okx',
    }));
  }
  return out;
}

/** Kraken：云端可用。BTC 在 Kraken 叫 XBT，结果键名不可预测，取第一个键 */
async function cryptoFromKraken(assets) {
  const out = new Map();
  for (const a of assets) {
    const base = String(a.symbol).toUpperCase() === 'BTC' ? 'XBT' : String(a.symbol).toUpperCase();
    const url = `${KRAKEN_HOST}/0/public/Ticker?pair=${encodeURIComponent(`${base}USD`)}`;
    const data = await fetchJson(url, { timeout: 3500, retry:0, cache:'no-store' });
    const results = data?.result ? Object.values(data.result) : [];
    const item = results[0];
    if (!item || !num(item.c?.[0])) continue;
    const price = num(item.c[0]);
    const open = await cryptoDayOpen('kraken', String(a.symbol).toUpperCase());
    out.set(key(a.market, a.symbol), makeQuote({
      market: a.market,
      symbol: a.symbol,
      name: a.name,
      price,
      prevClose: open > 0 ? open : price,
      changeAmt: open > 0 ? price - open : 0,
      changePct: open > 0 ? ((price - open) / open) * 100 : 0,
      high: item.h?.[1] ?? item.h?.[0] ?? null,
      low: item.l?.[1] ?? item.l?.[0] ?? null,
      currency: 'USD',
      quoteTime: nowIso(),
      source: 'kraken',
    }));
  }
  return out;
}

/** Coinbase：现价配合北京时间零点小时线，不再用现价作基准导致收益恒为0。 */
async function cryptoFromCoinbase(assets) {
  const out = new Map();
  for (const a of assets) {
    const url = `${COINBASE_HOST}/v2/prices/${encodeURIComponent(`${String(a.symbol).toUpperCase()}-USD`)}/spot`;
    const data = await fetchJson(url, { timeout: 3500, retry:0, cache:'no-store' });
    const price = num(data?.data?.amount);
    if (!price) continue;
    const open = await cryptoDayOpen('coinbase', String(a.symbol).toUpperCase());
    out.set(key(a.market, a.symbol), makeQuote({
      market: a.market,
      symbol: a.symbol,
      name: a.name,
      price,
      prevClose: open,
      high: null,
      low: null,
      currency: 'USD',
      quoteTime: nowIso(),
      source: 'coinbase',
    }));
  }
  return out;
}

const CRYPTO_SOURCES = [
  { name: 'binance', fetch: cryptoFromBinance },
  { name: 'okx', fetch: cryptoFromOkx },
  { name: 'kraken', fetch: cryptoFromKraken },
  { name: 'coinbase', fetch: cryptoFromCoinbase },
];

/**
 * 每个标的独立使用主源及快速备用源，健康主源不触发额外请求。
 * 全部失败才抛错（让上层打「旧」标记并退避重试）。
 */
export async function fetchCrypto(assets) {
  assets=assets.filter(a=>String(a.symbol).toUpperCase()!=='ETHS');
  const merged = new Map();
  if (!assets.length) return merged;
  const errors = [];

  await Promise.all(assets.map(async asset=>{
    try {
      const k=key(asset.market,asset.symbol);
      const got=await hedgedSources(CRYPTO_SOURCES.map(src=>()=>src.fetch([asset])),value=>value instanceof Map&&value.has(k));
      for(const [id,quote] of got)merged.set(id,quote);
    } catch(error){errors.push(`${asset.symbol}: ${error.message}`);}
  }));

  if (!merged.size) throw new Error(`所有行情源都失败（${errors.join('；')}）`);
  return merged;
}

// ============================================================
//  适配器 2 · 腾讯行情（A 股 / 港股 / 美股，GBK）
//  字段： [1]名称 [2]代码 [3]现价 [4]昨收 [5]今开
//        [30]时间 [31]涨跌额 [32]涨跌幅% [33]最高 [34]最低
// ============================================================
function parseTencentLines(text) {
  const map = new Map();
  for (const raw of text.split(';')) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^v_([A-Za-z0-9.]+)\s*=\s*"([^"]*)"/.exec(line);
    if (!m) continue;
    const fields = m[2].split('~');
    map.set(m[1].toLowerCase(), fields);
  }
  return map;
}

async function fetchTencentStock(assets) {
  const out = new Map();
  if (!assets.length) return out;

  // 注意：URL 里必须保留代码原始大小写（腾讯要求 usAAPL 而非 usaapl），
  // 而响应回显的大小写不一定一致，所以查表用小写键。
  const lookup = new Map();
  const codes = [];
  for (const a of assets) {
    const code = tencentCode(a.market, a.symbol);
    lookup.set(code.toLowerCase(), a);
    codes.push(code);
  }

  for (const group of chunk(codes, BATCH)) {
    const url = TENCENT + group.join(',');
    const text = await fetchText(url, { encoding: 'gbk', timeout: 12000 });
    const parsed = parseTencentLines(text);
    for (const [code, f] of parsed) {
      const asset = lookup.get(code);
      if (!asset) continue;
      const price = num(f[3]);
      const prevClose = num(f[4]);
      if (price <= 0 && prevClose <= 0) continue; // 无有效报价
      out.set(key(asset.market, asset.symbol), makeQuote({
        market: asset.market,
        symbol: asset.symbol,
        name: f[1] || asset.name,
        price: price > 0 ? price : prevClose,
        prevClose: prevClose > 0 ? prevClose : price,
        changeAmt: num(f[31], NaN),
        changePct: num(f[32], NaN),
        high: num(f[33]),
        low: num(f[34]),
        currency: currencyFor(asset.market),
        quoteTime: normalizeTencentTime(f[30], asset.market) || '',
        source: 'tencent',
      }));
    }
  }
  return out;
}

// ============================================================
//  适配器 3 · 基金
//   a) 腾讯 jj{code}  → 官方净值（权威，日频）
//   b) 新浪 fu_{code} → 盘中估值（实时，非官方）
//  优先级：官方净值日期 == 今天 → 用官方；否则用今日估值；再否则用官方
// ============================================================
async function fetchFundNav(assets) {
  const out = new Map();
  if (!assets.length) return out;
  const lookup = new Map();
  const codes = [];
  for (const a of assets) {
    const code = tencentCode('CN_FUND', a.symbol);
    lookup.set(code.toLowerCase(), a);
    codes.push(code);
  }

  for (const group of chunk(codes, BATCH)) {
    const text = await fetchText(TENCENT + group.join(','), { encoding: 'gbk', timeout: 12000 });
    for (const [code, f] of parseTencentLines(text)) {
      const asset = lookup.get(code);
      if (!asset) continue;
      const nav = num(f[5]);            // 单位净值
      const growth = num(f[7], NaN);    // 日增长率 %
      const navDate = (f[8] || '').trim();
      if (nav <= 0) continue;
      out.set(asset.symbol, {
        nav,
        growthPct: Number.isFinite(growth) ? growth : null,
        navDate,
        name: f[1] || asset.name,
        cumulative: num(f[6]),
      });
    }
  }
  return out;
}

async function fetchFundEstimate(assets) {
  const out = new Map();
  if (!assets.length) return out;
  const lookup = new Map();
  const codes = [];
  for (const a of assets) {
    const code = sinaFundCode(a.symbol);
    lookup.set(code, a);
    codes.push(code);
  }

  for (const group of chunk(codes, BATCH)) {
    let text;
    try {
      text = await fetchText(SINA_FUND + group.join(','), { encoding: 'gbk', headers: SINA_HEADERS, timeout: 12000 });
    } catch {
      continue; // 估值源失败不影响官方净值
    }
    for (const raw of text.split('\n')) {
      const m = /hq_str_fu_([0-9]{6})\s*=\s*"([^"]*)"/.exec(raw);
      if (!m) continue;
      const asset = lookup.get(`fu_${m[1]}`);
      if (!asset) continue;
      const f = m[2].split(',');
      const estimate = num(f[2]);
      if (estimate <= 0) continue;
      out.set(asset.symbol, {
        estimate,
        prevNav: num(f[3]),
        cumulative: num(f[4]),
        estPct: num(f[6], NaN),
        estDate: (f[7] || '').trim(),
        estTime: (f[1] || '').trim(),
        name: f[0] || asset.name,
      });
    }
  }
  return out;
}

/**
 * 拉取 QDII 基金跟踪的基准指数行情（腾讯美股指数，如 us.NDX）。
 * 官方净值 T+2 未出时，用「最近官方净值 × (1 + 指数涨跌%)」估算。
 * 返回 Map<code(小写), {code,label,price,prevClose,changePct,quoteTime}>
 */
async function fetchBenchmarkIndexes(qdiiAssets) {
  const out = new Map();
  if (!qdiiAssets.length) return out;

  // need 的 key 用小写（parseTencentLines 回显统一小写），codes 保留原始大小写去请求
  // —— 腾讯接口对美股指数区分大小写，us.ndx 小写会返回 none_match，必须发 us.NDX。
  const need = new Map();
  const codes = [];
  for (const a of qdiiAssets) {
    const b = qdiiBenchmark(a.name);
    if (!b) continue;
    const low = b.code.toLowerCase();
    if (!need.has(low)) {
      need.set(low, b);
      codes.push(b.code);
    }
  }
  if (!need.size) return out;

  const text = await fetchText(TENCENT + codes.join(','), { encoding: 'gbk', timeout: 12000 });
  const parsed = parseTencentLines(text);
  for (const [code, f] of parsed) {
    const b = need.get(code);           // code 已是小写
    if (!b) continue;
    const price = num(f[3]);
    const prevClose = num(f[4]);
    if (price <= 0 && prevClose <= 0) continue;
    let pct = num(f[32], NaN);
    if (!Number.isFinite(pct) && prevClose > 0) pct = ((price - prevClose) / prevClose) * 100;
    out.set(code, {
      ...b,
      price,
      prevClose,
      changePct: Number.isFinite(pct) ? pct : 0,
      quoteTime: normalizeTencentTime(f[30], b.code.toLowerCase().startsWith('us') ? 'US_STOCK' : '') || '',
      tradeDate: normalizeTencentTime(f[30]).slice(0, 10),
    });
  }
  return out;
}

async function fetchFund(assets) {
  // 境内基金：官方净值 + 盘中估值（新浪）双源穿透；
  // QDII 跨境基金：官方净值有 T+2 延迟，官方没出就用「基准指数涨跌」估算，让收益跟得上美股。
  const domestic = assets.filter((a) => !isQdiiFund(a.name));
  const qdii = assets.filter((a) => isQdiiFund(a.name));

  const [navMap, estMap, benchMap] = await Promise.all([
    fetchFundNav(assets).catch(() => new Map()),
    domestic.length ? fetchFundEstimate(domestic).catch(() => new Map()) : Promise.resolve(new Map()),
    qdii.length ? fetchBenchmarkIndexes(qdii).catch(() => new Map()) : Promise.resolve(new Map()),
  ]);

  const out = new Map();
  const today = toBeijingDateStr();
  const setQuote = (q) => out.set(key('CN_FUND', q.symbol), makeQuote({ market: 'CN_FUND', currency: 'CNY', ...q }));

  for (const a of assets) {
    const nav = navMap.get(a.symbol);
    const est = estMap.get(a.symbol);

    // ---- QDII 跨境基金 ----
    if (isQdiiFund(a.name)) {
      const usBenchmark = qdiiBenchmark(a.name)?.code?.toLowerCase().startsWith('us');
      const navTime = date => usBenchmark && /^\d{4}-\d{2}-\d{2}$/.test(date || '')
        ? normalizeTencentTime(`${date} 16:00:00`, 'US_STOCK') : date;
      const bench = qdiiBenchmark(a.name);
      const bq = bench ? benchMap.get(bench.code.toLowerCase()) : null;
      if (!nav && !bq) continue;

      const navDateStr = nav ? String(nav.navDate || '') : '';
      // Official NAV date refers to the US trading day, not the following Beijing day.
      const benchDate = bq ? (bq.tradeDate || quoteBeijingDate(bq.quoteTime)) : '';
      // 官方净值是否已覆盖基准指数的最新交易日（净值日 >= 指数交易日，或没有指数可参照）。
      // 关键：跨境基金的「净值日 T」本身就反映「海外交易日 T」的涨跌，
      // 指数的最新涨跌早已含在这份净值里；若再乘一次 (1 + 指数涨幅)，
      // 同一波行情会被重复计入，现价 / 市值 / 涨跌幅一起虚高。
      const officialCovers = Boolean(nav) && (!benchDate || (navDateStr && navDateStr >= benchDate));
      if (officialCovers) {
        // 官方净值已跟上指数交易日 → 直接用官方净值（含它自身的日增长率）
        setQuote({
          symbol: a.symbol, name: nav.name || a.name,
          price: nav.nav,
          prevClose: Number.isFinite(nav.growthPct) ? nav.nav / (1 + nav.growthPct / 100) : nav.nav,
          changePct: nav.growthPct,
          quoteTime: navTime(nav.navDate), historyDate: nav.navDate,
          isEstimate: 0,
          source: 'tencent-nav',
        });
      } else if (nav && bq) {
        // 官方净值还没出、落后于指数交易日 → 用指数涨幅把这段空窗补上（仅此情形才估算）
        const pct = bq.changePct;
        setQuote({
          symbol: a.symbol, name: nav.name || a.name,
          price: nav.nav * (1 + pct / 100),
          prevClose: nav.nav,
          changePct: pct,
          quoteTime: bq.quoteTime || today, historyDate: bq.tradeDate,
          isEstimate: 1,
          source: 'benchmark-estimate',
        });
      } else if (nav) {
        // 识别不到基准指数 → 退回官方净值
        setQuote({
          symbol: a.symbol, name: nav.name || a.name,
          price: nav.nav,
          prevClose: Number.isFinite(nav.growthPct) ? nav.nav / (1 + nav.growthPct / 100) : nav.nav,
          changePct: nav.growthPct,
          quoteTime: navTime(nav.navDate), historyDate: nav.navDate,
          isEstimate: 0,
          source: 'tencent-nav',
        });
      }
      continue;
    }

    // ---- 境内基金（官方净值 + 盘中估值穿透，原逻辑） ----
    if (!nav && !est) continue;

    const navIsToday = nav && nav.navDate === today;
    let price; let prevClose; let isEstimate; let quoteTime = '';

    if (navIsToday) {
      price = nav.nav;
      prevClose = Number.isFinite(nav.growthPct) ? nav.nav / (1 + nav.growthPct / 100) : nav.nav;
      isEstimate = 0;
      quoteTime = nav.navDate;
    } else if (est && est.estDate === today) {
      price = est.estimate;
      prevClose = est.prevNav || (nav ? nav.nav : est.estimate);
      isEstimate = 1;
      quoteTime = `${est.estDate} ${est.estTime}`;
    } else if (nav) {
      price = nav.nav;
      prevClose = Number.isFinite(nav.growthPct) ? nav.nav / (1 + nav.growthPct / 100) : nav.nav;
      isEstimate = 0;
      quoteTime = nav.navDate;
    } else {
      price = est.estimate;
      prevClose = est.prevNav || est.estimate;
      isEstimate = 1;
      quoteTime = `${est.estDate} ${est.estTime}`;
    }

    setQuote({
      symbol: a.symbol,
      name: nav?.name || est?.name || a.name,
      price,
      prevClose,
      changePct: isEstimate ? est?.estPct : nav?.growthPct,
      quoteTime,
      isEstimate,
      source: isEstimate ? 'sina-estimate' : 'tencent-nav',
    });
  }
  return out;
}

// ============================================================
//  组合抓取 + 写缓存
// ============================================================
function key(market, symbol) {
  return `${market}:${symbol}`;
}

/** 抓取分组 → 适配器（键必须与 MARKET.group 一致，全部小写） */
const FETCHERS = {
  crypto: fetchCrypto,
  stock: fetchTencentStock,
  fund: fetchFund,
};

function groupOf(market) {
  return MARKETS[market]?.group ?? null;
}

/** 该市场最近一次成功刷新时间（毫秒） */
function lastUpdatedAt(market) {
  const row = get('SELECT MAX(updated_at) AS t FROM quotes_cache WHERE market = ?', market);
  if (!row?.t) return 0;
  const t = Date.parse(row.t);
  return Number.isFinite(t) ? t : 0;
}

export function isMarketFresh(market, now = Date.now()) {
  return now - lastUpdatedAt(market) <= ttlFor(market);
}

function upsertQuote(q) {
  run(
    `INSERT INTO quotes_cache
       (market, symbol, name, price, prev_close, change_amt, change_pct, high, low,
        currency, quote_time, is_estimate, is_stale, source, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0,?,?)
     ON CONFLICT(market, symbol) DO UPDATE SET
       name = excluded.name, price = excluded.price, prev_close = excluded.prev_close,
       change_amt = excluded.change_amt, change_pct = excluded.change_pct,
       high = excluded.high, low = excluded.low, currency = excluded.currency,
       quote_time = excluded.quote_time, is_estimate = excluded.is_estimate,
       is_stale = 0, source = excluded.source, updated_at = excluded.updated_at`,
    q.market, q.symbol, q.name, q.price, q.prevClose, q.changeAmt, q.changePct,
    q.high, q.low, q.currency, q.quoteTime, q.isEstimate, q.source, q.updatedAt,
  );
  // 快照的日期必须是「这个价对应的那一天」。
  // 场外基金的 price 是「最近一次已公布净值」，它的日期是 quote_time；
  // 一律写成 toBeijingDateStr() 会把 9/18 的净值挂到 9/21 名下 ——
  // 定投结算时就会误判成「9/21 的净值已经出了」，把还没确认的期次记成已确认的假账。
  // 股票也可能返回休市前的旧报价，不能盖上今天的日期。
  //
  // 场外基金的估值 / 估算（isEstimate）也写进来，但打上 is_estimate 标记：
  //   · 写进来 —— 官方净值 T+2 未出时，曲线的最后几天不至于断档，收益日历也算得出数；
  //   · 打标记 —— 定投结算只认官方净值，会跳过这些点（拿估算定份额就是假账）。
  // 官方净值公布后会覆盖同一天，标记随之回到 0。
  const snapDate = q.historyDate || quoteBeijingDate(q.quoteTime) || toBeijingDateStr();
  const est = (q.market === 'CN_FUND' && q.isEstimate) ? 1 : 0;
  run(
    `INSERT INTO price_history (market, symbol, date, price, is_estimate) VALUES (?,?,?,?,?)
     ON CONFLICT(market, symbol, date) DO UPDATE SET
       price = excluded.price, is_estimate = excluded.is_estimate
     -- 估算值**不得覆盖**已落库的官方净值（v1.7.21 修）：
     -- 盘中估值先到、官方净值后到是常态，但盘中估值也会在官方净值之后再来一轮
     -- （每个交易时段刷新一次），无条件覆盖就会把当天那条「官方」打成「估算」。
     -- 后果不是显示错，而是**定投结算拿不到可用净值**（dca.js 只认 is_estimate=0 的点），
     -- 期次于是长期卡在「等净值公布」——云端尤其明显（它拉不到东财时就只剩本地快照可用）。
     -- 规则：新来的是官方 → 覆盖；只有「现有那条本身就是估算」时才让估算改写它。
     WHERE price_history.is_estimate = 1 OR excluded.is_estimate = 0`,
    q.market, q.symbol, snapDate, q.price, est,
  );
}

function markStale(market, symbols) {
  for (const s of symbols) {
    run('UPDATE quotes_cache SET is_stale = 1 WHERE market = ? AND symbol = ?', market, s);
  }
}

/**
 * 抓取失败后的降级处理。
 *
 * 关键：**不能把 updated_at 留在过去**。
 * TTL使用最近尝试时间；失败时也记录尝试，防止后台/用户/定时器连续打爆上游。
 * updated_at不是行情发生时间，真实quote_time保持不动，旧价依旧标为中断。
 * 把 updated_at 推到「现在」= 承认这次尝试过了、失败，等下一个周期重试，
 * 同时靠 priceState 把这口价如实降级为「报价中断」。
 */
function markStaleAndBackoff(market, symbols) {
  markStale(market, symbols);
  run('UPDATE quotes_cache SET updated_at = ? WHERE market = ?', nowIso(), market);
}

/**
 * 刷新行情
 *
 * 同一时刻只允许一个「按市场」的回源在途 —— TTL 判断与写入之间隔着整个抓取时长
 *（网络差时可到 10 秒以上），后台 tick、用户强制刷新、云端 cron 三方并发时，
 * 没有去重的话同一个市场会被重复回源，行情源也更容易封。与 refreshFx 的
 * fxInflight 同一套路：后来的调用直接复用在途 Promise 的结果。
 */
const quoteInflight = new Map();
const marketInflight = new Map();

export function refreshQuotes(opts = {}) {
  const { force = false, markets } = opts;
  const sig = `${force ? 'F' : 'T'}:${markets ? markets.slice().sort().join(',') : '*'}`;
  if (quoteInflight.has(sig)) return quoteInflight.get(sig);
  const p = refreshQuotesInner(opts).finally(() => quoteInflight.delete(sig));
  quoteInflight.set(sig, p);
  return p;
}

async function refreshQuotesInner(opts = {}) {
  const { force = false, markets } = opts;
  const assets = all('SELECT market, symbol, name FROM assets ORDER BY id');
  const byMarket = new Map();
  for (const a of assets) {
    if (markets && !markets.includes(a.market)) continue;
    if (!byMarket.has(a.market)) byMarket.set(a.market, []);
    byMarket.get(a.market).push(a);
  }

  const result = { refreshed: [], skipped: [], failed: [] };
  const now = Date.now();

  await Promise.all([...byMarket].map(async ([market, list]) => {
    if (marketInflight.has(market)) {
      const outcome = await marketInflight.get(market);
      if (outcome.error) result.failed.push(outcome); else result.refreshed.push(outcome);
      return;
    }
    if (!force && now - lastUpdatedAt(market) <= ttlFor(market)) { result.skipped.push(market); return; }
    const g = groupOf(market);
    const fetcher = FETCHERS[g];
    if (!fetcher) return;
    const task = (async () => { try {
      const quotes = await fetcher(list);
      if (!quotes.size) throw new Error('返回空数据');
      tx(() => {
        for (const q of quotes.values()) upsertQuote(q);
        // 未拿到报价的标的标记为过期
        const got = new Set([...quotes.values()].map((q) => q.symbol));
        markStale(market, list.filter((a) => !got.has(a.symbol)).map((a) => a.symbol));
      });
      return { market, count: quotes.size };
    } catch (e) {
      markStaleAndBackoff(market, list.map((a) => a.symbol));
      return { market, error: e.message };
    } })();
    marketInflight.set(market, task);
    const outcome = await task.finally(() => marketInflight.delete(market));
    if (outcome.error) result.failed.push(outcome); else result.refreshed.push(outcome);
  }));
  // A newly purchased token must not wait until the nightly sweep for its history.
  // Repair only genuine gaps; failures are bounded and never block other markets.
  if (byMarket.has('CRYPTO') && result.refreshed.some(r=>r.market==='CRYPTO'&&!r.error)) await repairMissingCryptoHistory();
  return result;
}

/** 从缓存读取行情，返回 Map<`market:symbol`, quote> */
export function getQuotesMap() {
  const map = new Map();
  for (const row of all('SELECT * FROM quotes_cache')) {
    map.set(key(row.market, row.symbol), {
      market: row.market,
      symbol: row.symbol,
      name: row.name,
      price: num(row.price),
      prevClose: num(row.prev_close),
      changeAmt: num(row.change_amt),
      changePct: num(row.change_pct),
      high: num(row.high),
      low: num(row.low),
      currency: row.currency,
      quoteTime: row.quote_time,
      isEstimate: !!row.is_estimate,
      isStale: !!row.is_stale,
      source: row.source,
      updatedAt: row.updated_at,
    });
  }
  return map;
}

export function getQuote(market, symbol) {
  // The primary key already indexes (market,symbol). Reading one quote must not
  // scan every instrument twice for each DCA plan on every dashboard refresh.
  const row = get('SELECT * FROM quotes_cache WHERE market = ? AND symbol = ?', market, symbol);
  if (!row) return null;
  return {
    market:row.market, symbol:row.symbol, name:row.name,
    price:num(row.price), prevClose:num(row.prev_close),
    changeAmt:num(row.change_amt), changePct:num(row.change_pct),
    high:num(row.high), low:num(row.low), currency:row.currency,
    quoteTime:row.quote_time, isEstimate:!!row.is_estimate,
    isStale:!!row.is_stale, source:row.source, updatedAt:row.updated_at,
  };
}

// ============================================================
//  汇率
// ============================================================
const FX_FALLBACK = { USD: 7.1, HKD: 0.91, CNY: 1 };
let fxInflight = null;
let fxAttemptAt=0;

/** 抓取 USD 计价汇率并写入缓存（带在途去重，避免并发重复请求） */
export async function refreshFx(force = false) {
  if (fxInflight) return fxInflight;
  fxInflight = (async () => {
    const setting = getSettings();
    const base = setting.base_currency || 'CNY';
    const last = get('SELECT MAX(updated_at) AS t FROM fx_rates');
    const hasData = !!get('SELECT 1 AS x FROM fx_rates LIMIT 1');
    if (!force && hasData && last?.t && Date.now() - Date.parse(last.t) < 3600 * 1000) return;
    if(!force&&hasData&&Date.now()-fxAttemptAt<300000)return;
    fxAttemptAt=Date.now();

    const at = nowIso();
    try {
      const url = `${FX_HOST}/latest?from=USD&to=${['CNY', 'HKD'].join(',')}`;
      const data = await fetchJson(url, { timeout: 3500, retry:0 });
      const rates = data.rates || {};
      if (!Object.keys(rates).length) throw new Error('汇率返回为空');
      tx(() => {
        for (const [quote, rate] of Object.entries(rates)) {
          run(
            `INSERT INTO fx_rates (base, quote, rate, updated_at) VALUES ('USD',?,?,?)
             ON CONFLICT(base, quote) DO UPDATE SET rate = excluded.rate, updated_at = excluded.updated_at`,
            quote, num(rate), at,
          );
        }
        run(
          `INSERT INTO fx_rates (base, quote, rate, updated_at) VALUES (?,?,1,?)
           ON CONFLICT(base, quote) DO UPDATE SET updated_at = excluded.updated_at`,
          base, base, at,
        );
      });
    } catch {
      // 兜底汇率，只在完全没数据时写入，避免覆盖已有真实汇率
      if (!hasData) {
        tx(() => {
          run('INSERT OR REPLACE INTO fx_rates (base, quote, rate, updated_at) VALUES (?,?,?,?)', 'USD', 'CNY', FX_FALLBACK.USD, at);
          run('INSERT OR REPLACE INTO fx_rates (base, quote, rate, updated_at) VALUES (?,?,?,?)', 'USD', 'HKD', FX_FALLBACK.USD / FX_FALLBACK.HKD, at);
          run('INSERT OR REPLACE INTO fx_rates (base, quote, rate, updated_at) VALUES (?,?,?,?)', base, base, 1, at);
        });
      }
    }
  })().finally(() => { fxInflight = null; });
  return fxInflight;
}

/** 读取全部汇率，返回 { 'USD/CNY': 6.7, ... } */
export function getFxTable() {
  const t = {};
  for (const r of all('SELECT base, quote, rate FROM fx_rates')) {
    t[`${r.base}/${r.quote}`] = num(r.rate);
  }
  return t;
}

/** 求 from -> to 的汇率 */
export function rateOf(from, to, table = getFxTable()) {
  if (!from || !to || from === to) return 1;
  const direct = table[`${from}/${to}`];
  if (Number.isFinite(direct) && direct > 0) return direct;
  const inverse = table[`${to}/${from}`];
  if (Number.isFinite(inverse) && inverse > 0) return 1 / inverse;
  // 经由 USD 交叉
  const a = table[`${from}/USD`] ?? (table[`USD/${from}`] ? 1 / table[`USD/${from}`] : null);
  const b = table[`USD/${to}`] ?? (table[`${to}/USD`] ? 1 / table[`${to}/USD`] : null);
  if (Number.isFinite(a) && Number.isFinite(b) && a > 0 && b > 0) return a * b;
  // 兜底：FX_FALLBACK 的值是「1 单位该币 = 多少人民币」，交叉汇率用两个人民币比值相除
  const cny = (c) => (FX_FALLBACK[c] ?? 1);
  return cny(from) / cny(to);
}

export function convert(amount, from, to, table = getFxTable()) {
  return num(amount) * rateOf(from, to, table);
}

export { rateOf as getRate };

// ============================================================
//  标的搜索
// ============================================================
const searchCache=new Map();
export async function searchInstruments(keyword,{market=''}={}){
  const q=String(keyword||'').trim().slice(0,80);
  if(!q||/eths/i.test(q))return [];
  if(!['CN_FUND','CN_STOCK','US_STOCK','HK_STOCK','CRYPTO','INDEX'].includes(market))market='';
  const key=market+':'+q.toLowerCase(),hit=searchCache.get(key);
  if(hit&&Date.now()-hit.at<60000)return hit.task;
  const task=searchRemoteInstruments(q,market);if(searchCache.size>=100)searchCache.delete(searchCache.keys().next().value);searchCache.set(key,{at:Date.now(),task});return task;
}
async function searchRemoteInstruments(keyword,market) {
  const q = String(keyword || '').trim();
  if (!q) return [];
  if (/eths/i.test(q)) return [];
  const results = [];
  const seen = new Set();
  const push = (item) => {
    if(market&&item.market!==market)return;
    const k = `${item.market}:${item.symbol}`;
    if (seen.has(k)) return;
    seen.add(k);
    results.push(item);
  };
  searchCandidates(q,{allowedMarkets:market?[market]:undefined,limit:20}).forEach(push);
  if(q.length<2||market==='INDEX')return results;
  const jobs=[];

  // 1) 基金搜索
  if(!market||market==='CN_FUND')jobs.push((async()=>{try {
    const data = await fetchJson(`${EM_SEARCH}?m=1&key=${encodeURIComponent(q)}`, {
      headers: EM_HEADERS, timeout: 2500,retry:0,
    });
    for (const d of data?.Datas || []) {
      if (d.CATEGORYDESC && d.CATEGORYDESC !== '基金') continue;
      push({ market: 'CN_FUND', symbol: String(d.CODE), name: String(d.NAME || ''), currency: 'CNY' });
      if (results.length >= 12) break;
    }
  } catch { /* Local matches remain usable. */ }})());

  // 2) 股票搜索（腾讯 smartbox：名称以 \uXXXX 转义返回，需要解码）
  if(!market||['CN_STOCK','US_STOCK','HK_STOCK'].includes(market))jobs.push((async()=>{try {
    const text = await fetchText(
      `${TENCENT_SEARCH}?v=2&t=all&q=${encodeURIComponent(q)}`,
      { encoding: 'gbk', timeout: 2500,retry:0 },
    );
    const raw = text.split('="')[1]?.replace(/";?\s*$/, '') ?? '';
    const body = raw.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
    for (const line of body.split('^')) {
      const f = line.split('~');
      if (f.length < 3 || !f[2]) continue;
      const kind = f[0];       // sh / sz / hk / us / bj
      const code = f[1];
      const name = f[2];
      let market = null;
      if (kind === 'sh' || kind === 'sz' || kind === 'bj') market = 'CN_STOCK';
      else if (kind === 'hk') market = 'HK_STOCK';
      else if (kind === 'us') market = 'US_STOCK';
      if (!market) continue;
      push({ market, symbol: code, name, currency: currencyFor(market) });
      if (results.length >= 20) break;
    }
  } catch { /* Local matches remain usable. */ }})());

  // 3) 币安交易对
  if ((!market||market==='CRYPTO')&&/^[A-Za-z][A-Za-z0-9]{1,9}$/.test(q)&&!results.some(r=>r.market==='CRYPTO'&&r.symbol===q.toUpperCase()))jobs.push((async()=>{
    try {
      const sym = `${q.toUpperCase()}USDT`;
      const data = await fetchJson(`https://api-gcp.binance.com/api/v3/ticker/price?symbol=${encodeURIComponent(sym)}`, { timeout: 2500,retry:0 });
      if (data?.price) {
        push({ market: 'CRYPTO', symbol: q.toUpperCase(), name: `${q.toUpperCase()} / USDT`, currency: 'USD' });
      }
    } catch { /* 忽略 */ }
  })());
  await Promise.all(jobs);
  return results.slice(0,20);
}

// ============================================================
//  基金历史净值
// ============================================================
/**
 * 基金历史净值（按日期升序）。
 *
 * 主源用 pingzhongdata：一次返回成立以来的**全部**净值（老基金常见几千条），
 * 回补历史定投期次时就靠它还原每一期的真实成本。
 *
 * ⚠️ 踩过的坑：东财 lsjz 接口的 pageSize 一旦 > 20，
 *    会返回 `LSJZList: []` 而 ErrCode 依然是 0 —— 静默返空、不报错。
 *    所以这里只把它当兜底，且 pageSize 固定 20。
 *
 * @param {string} code 基金代码
 * @param {number} limit 只取最近 N 条（0 = 全部）
 */
export async function fetchFundHistory(code, limit = 0) {
  try {
    const text = await fetchText(`${EM_PINGZHONG}/${encodeURIComponent(code)}.js`, {
      headers: { Referer: `${EM_FUND_PAGE}/${code}.html` },
      timeout: 12000,
    });
    const m = /var\s+Data_netWorthTrend\s*=\s*(\[[\s\S]*?\]);/.exec(text);
    if (m) {
      const rows = JSON.parse(m[1])
        .map((d) => ({
          // 东财的 x 是「净值日当天的北京午夜」毫秒时间戳；直接 toISOString() 会按 UTC
          // 减 8 小时、把日期整体往前错一天（9/18 的净值记成 9/17）。这里 +8 小时回正。
          date: new Date(Number(d.x) + 8 * 3600 * 1000).toISOString().slice(0, 10),
          price: num(d.y),
          growthPct: num(d.equityReturn, null),
        }))
        .filter((r) => r.price > 0);
      if (rows.length) return limit > 0 ? rows.slice(-limit) : rows;
    }
  } catch { /* 落到 lsjz 兜底 */ }

  const url = `${EM_HISTORY}?fundCode=${encodeURIComponent(code)}&pageIndex=1&pageSize=20`;
  const data = await fetchJson(url, { headers: EM_HEADERS, timeout: 10000 });
  const rows = (data?.Data?.LSJZList || [])
    .map((r) => ({ date: r.FSRQ, price: num(r.DWJZ), growthPct: num(r.JZZZL, null) }))
    .filter((r) => r.price > 0)
    .reverse();
  return limit > 0 ? rows.slice(-limit) : rows;
}

/** 通用历史序列（优先用本地 price_history 表） */
export function localHistory(market, symbol, limit = 90, officialOnly = false) {
  return all(
    `SELECT date, price, open, high, low, volume FROM price_history WHERE market = ? AND symbol = ? ${officialOnly ? 'AND is_estimate = 0' : ''} ORDER BY date DESC LIMIT ?`,
    market, symbol, limit,
  ).reverse().map((r) => ({
    date: r.date,
    price: r.price,
    open: r.open, high: r.high, low: r.low, volume: r.volume,
  }));
}

export async function fetchHistory(market, symbol) {
  // 回补之后 price_history 已持久化全量历史，优先走本地，比每次都联网快一个量级
  const local = localHistory(market, symbol, 500);
  if (local.length >= 2) return local;
  if (market === 'CN_FUND') {
    try {
      const rows = await fetchFundHistory(symbol, 90);   // 曲线只用最近 90 个交易日
      if (rows.length) return rows;
    } catch { /* 回退本地 */ }
  }
  return local;
}

// ============================================================
//  历史价格回补（持久化到 price_history，首页/详情 K 线的数据底座）
// ============================================================

/** 写一条日线（幂等：主键 market+symbol+date，重复回补不会产生脏数据） */
export function upsertPricePoint(market, symbol, date, price, open = null, high = null, low = null, volume = null) {
  if (!date || !(price > 0)) return;
  run(
    `INSERT INTO price_history (market, symbol, date, price, open, high, low, volume, is_estimate)
     VALUES (?,?,?,?,?,?,?,?,0)
     ON CONFLICT(market, symbol, date) DO UPDATE SET
       price = excluded.price, open = excluded.open, high = excluded.high,
       low = excluded.low, volume = excluded.volume, is_estimate = 0`,
    market, symbol, date, round(price, 8), open, high, low, volume,
  );
}

/** 回补某只场外基金成立以来的全部官方净值 */
export async function backfillFundHistory(code) {
  const rows = await fetchFundHistory(code, 0);
  for (const r of rows) upsertPricePoint('CN_FUND', code, r.date, r.price);
  return { market: 'CN_FUND', symbol: code, rows: rows.length };
}

/**
 * 回补某只加密货币的日 K（含 OHLC）。
 * 币安在云端被墙（403/451），所以失败时转 Kraken 日线兜底 —— 否则云端
 * 每天 02:15 的历史回补任务对 BTC/ETH 永远是空转。
 */
export async function backfillCryptoHistory(symbol) {
  if (String(symbol).toUpperCase() === 'ETHS') return {market:'CRYPTO',symbol,rows:0,skipped:true};
  const pair = binancePair(symbol);
  try {
    const data = await hedgedSources(BINANCE_ORIGINS.map(origin => () => fetchJson(
      `${origin}/api/v3/klines?symbol=${encodeURIComponent(pair)}&interval=1d&limit=1000&timeZone=8`,
      {timeout:3500,retry:0,cache:'no-store'},
    )), rows=>Array.isArray(rows)&&rows.some(k=>Array.isArray(k)&&num(k[4])>0), {delay:200,timeout:4000});
    let n = 0;
    for (const k of (Array.isArray(data) ? data : [])) {
      const date = new Date(Number(k[0])+8*3600000).toISOString().slice(0, 10);
      const open = num(k[1]); const high = num(k[2]); const low = num(k[3]);
      const close = num(k[4]); const volume = num(k[5]);
      upsertPricePoint('CRYPTO', symbol, date, close, open, high, low, volume);
      n += 1;
    }
    if (n) return { market: 'CRYPTO', symbol, rows: n, source: 'binance' };
  } catch { /* 落到 Kraken 兜底 */ }

  // Kraken：BTC 要换成 XBT，日线 interval=1440（分钟）
  const base = String(symbol).toUpperCase() === 'BTC' ? 'XBT' : String(symbol).toUpperCase();
  const url = `${KRAKEN_HOST}/0/public/OHLC?pair=${encodeURIComponent(`${base}USD`)}&interval=1440`;
  const data = await fetchJson(url, { timeout: 15000 });
  const rows = data?.result ? Object.values(data.result)[0] : null;
  if (!Array.isArray(rows)) return { market: 'CRYPTO', symbol, rows: 0, skipped: true };
  let n = 0;
  for (const k of rows) {
    // Kraken 的 K 线首元素是「该周期的开始时间」，不是收盘时间，
    // 但日线粒度下用它当日期即可（北京 +8 后也是同一天）。
    const date = new Date(Number(k[0]) * 1000).toISOString().slice(0, 10);
    const open = num(k[1]); const high = num(k[2]); const low = num(k[3]);
    const close = num(k[4]); const volume = num(k[6]);
    upsertPricePoint('CRYPTO', symbol, date, close, open, high, low, volume);
    n += 1;
  }
  return { market: 'CRYPTO', symbol, rows: n, source: 'kraken' };
}

/** Retry first-holding history gaps at most every six hours, at most two per refresh. */
export async function repairMissingCryptoHistory() {
  const today=toBeijingDateStr(),results=[];
  const candidates=all(`SELECT a.symbol, MIN(COALESCE(NULLIF(t.settle_date,''),t.trade_date)) AS first_date
    FROM assets a JOIN transactions t ON t.asset_id=a.id
    WHERE a.market='CRYPTO' AND t.type='BUY' AND COALESCE(NULLIF(t.settle_date,''),t.trade_date)<=?
    GROUP BY a.symbol`,today);
  for(const a of candidates){
    if(a.symbol==='ETHS'||get("SELECT 1 AS present FROM price_history WHERE market='CRYPTO' AND symbol=? AND date<=? LIMIT 1",a.symbol,a.first_date))continue;
    const key='crypto_history_retry:'+a.symbol,last=Number(get('SELECT value FROM meta WHERE key=?',key)?.value)||0;
    if(Date.now()-last<6*3600000)continue;
    run('INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)',key,String(Date.now()));
    try{results.push(await backfillCryptoHistory(a.symbol));}catch(error){results.push({symbol:a.symbol,error:String(error.message)});}
    if(results.length>=2)break;
  }
  return results;
}

/** 回补某只股票的日 K（腾讯日线，含 OHLC） */
export async function backfillStockHistory(market, symbol) {
  const code = tencentCode(market, symbol);
  if (!code) return { market, symbol, rows: 0, skipped: true };
  const url = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${encodeURIComponent(code)},day,,,1000,qfq`;
  const data = await fetchJson(url, { timeout: 15000 });
  const node = data?.data?.[code] || {};
  const days = node.qfqday || node.day || [];
  let n = 0;
  for (const k of days) {
    const date = String(k[0] || '');
    const open = num(k[1]); const close = num(k[2]);
    const high = num(k[3]); const low = num(k[4]); const volume = num(k[5]);
    upsertPricePoint(market, symbol, date, close, open, high, low, volume);
    n += 1;
  }
  return { market, symbol, rows: n };
}

/** 回补全部标的的历史价格，返回每个标的的结果 */
export async function backfillAllHistory() {
  const assets = all('SELECT market, symbol FROM assets ORDER BY market, symbol');
  const results = [];
  for (const a of assets) {
    try {
      if (a.market === 'CN_FUND') results.push(await backfillFundHistory(a.symbol));
      else if (a.market === 'CRYPTO') results.push(await backfillCryptoHistory(a.symbol));
      else results.push(await backfillStockHistory(a.market, a.symbol));
    } catch (e) {
      results.push({ market: a.market, symbol: a.symbol, rows: 0, error: e.message });
    }
    await sleep(150);   // 温和限流，别把公开接口打爆
  }
  const total = all('SELECT COUNT(*) AS n FROM price_history')[0]?.n ?? 0;
  return { results, totalPoints: Number(total) };
}

export { sleep };
