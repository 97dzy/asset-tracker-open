import {CHART_INDEX_SYMBOLS} from '../public/market-indexes.js';
import { fetchJson } from './util.js';
import {cryptoBars} from './crypto-chart.js';
import { localHistory, fetchFundHistory } from './quotes.js';
import { PERIODS, periodAllowed, barBucket, providerInterval, providerPeriod,periodSpec } from '../public/market-periods.js';

const intervals = new Set(PERIODS.map(([key])=>key));
const markets = new Set(['INDEX', 'CRYPTO', 'US_STOCK', 'HK_STOCK', 'CN_STOCK', 'CN_FUND']);
const cache = new Map();
const pending = new Map();
const sourceChecks=new Map();
export async function marketSourceStatus(rawSymbol,interval='1d',{force=false}={}){
  const symbol=String(rawSymbol||'').toUpperCase();
  if(!/^[A-Z0-9]{2,20}$/.test(symbol)||symbol==='ETHS'||!periodAllowed('CRYPTO',interval))throw Error('不支持的标的或周期');
  const key=symbol+':'+interval,hit=sourceChecks.get(key);
  if(hit&&Date.now()-hit.at<(force?5000:30000))return hit.task;
  const task=Promise.all(['binance','okx','kraken','coinbase'].map(async provider=>{
    const supported=provider==='coinbase'?periodSpec(interval).type!=='second':providerInterval(provider,interval)!=null;
    const base={provider,currency:['binance','okx'].includes(provider)?'USDT':'USD',supported};
    if(!supported)return {...base,available:false,latencyMs:null,error:'不支持该周期'};
    const started=Date.now();
    try{const data=await cryptoBars(symbol,interval,{normalizeBars,aggregateBars,provider});return {...base,available:true,latencyMs:Date.now()-started,liveSupported:!!data.liveProvider};}
    catch{return {...base,available:false,latencyMs:null,error:'连接失败或超时'};}
  })).then(sources=>({symbol,interval,checkedAt:new Date().toISOString(),measurement:'server-http',sources}));
  if(sourceChecks.size>=20)sourceChecks.delete(sourceChecks.keys().next().value);
  sourceChecks.set(key,{at:Date.now(),task});return task;
}
export function normalizeBars(rows) {
  const unique = new Map();
  for (const r of rows) {
    if (!Number.isFinite(r.time) || !Number.isFinite(r.close) || !(r.close > 0)) continue;
    if (![r.open, r.high, r.low].every(Number.isFinite)) continue;
    if (!(r.low > 0) || r.high < Math.max(r.open, r.close) || r.low > Math.min(r.open, r.close)) continue;
    unique.set(r.time, { ...r, volume: Number.isFinite(r.volume) && r.volume >= 0 ? r.volume : null });
  }
  return [...unique.values()].sort((a, b) => a.time - b.time);
}
export function aggregateBars(bars, interval) {
  if (!intervals.has(interval)) return bars;
  const groups = new Map();
  for (const b of bars) {
    const t = barBucket(b.time,interval);
    const old = groups.get(t);
    if (!old) groups.set(t, { ...b, time: t });
    else { old.high = Math.max(old.high, b.high); old.low = Math.min(old.low, b.low); old.close = b.close; old.volume = old.volume == null || b.volume == null ? null : old.volume + b.volume; }
  }
  return [...groups.values()];
}
async function remoteBars(market, symbol, interval, adjustment = false, options={}) {
  if (market === 'CRYPTO') return cryptoBars(symbol,interval,{normalizeBars,aggregateBars,...options});
  const ticker = market === 'INDEX' ? symbol : market === 'HK_STOCK' ? `${symbol.padStart(4, '0')}.HK` : market === 'CN_STOCK' ? `${symbol}.${/^[69]/.test(symbol) ? 'SS' : 'SZ'}` : symbol;
  const upstreamInterval = providerInterval('yahoo',interval);
  const range = upstreamInterval==='1m'?'7d': ['2m','5m','15m','30m'].includes(upstreamInterval)?'1mo':upstreamInterval==='60m'?'2y':'10y';
  for (const host of ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']) {
    try {
      const data = await fetchJson(`https://${host}/v8/finance/chart/${encodeURIComponent(ticker)}?interval=${upstreamInterval}&range=${range}`, { timeout: 6500, retry: 0 });
      const result = data.chart?.result?.[0];
      const q = result?.indicators?.quote?.[0];
      if (!q) continue;
      const adj = adjustment && interval === '1d' ? result.indicators?.adjclose?.[0]?.adjclose : null;
      const adjusted = !!adj && (result.timestamp || []).every((_,i) => q.close[i] == null || (Number.isFinite(adj[i]) && adj[i]>0));
      const rawBars = normalizeBars((result.timestamp || []).map((time, i) => {
        const factor = adjusted && q.close[i]>0 ? adj[i]/q.close[i] : 1;
        return { time, open: q.open[i]*factor, high: q.high[i]*factor, low: q.low[i]*factor, close: q.close[i]*factor, volume: q.volume?.[i] ?? null };
      }));
      const bars=providerPeriod('yahoo',interval)!==interval?aggregateBars(rawBars,interval):rawBars;
      if (bars.length > 1) return { bars, source: adjusted ? 'Yahoo Finance · 复权日线' : 'Yahoo Finance', currency: result.meta?.currency || 'USD', kind: 'candles', delayed: true, adjusted };
    } catch { /* Try another host. */ }
  }
  // Tencent provides a second independent daily source for indices and stocks.
  // Its index identifiers contain a dot (us.NDX); usNDX silently returns one bar.
  if (['1d', '3d', '1wk', '1mo','3mo'].includes(interval)) {
    const code = market === 'INDEX' ? { '^NDX': 'us.NDX', '^GSPC': 'us.INX', '^HSI': 'hkHSI', '000300.SS': 'sh000300', '000001.SS':'sh000001' }[symbol] : market === 'US_STOCK' ? `us${symbol}` : market === 'HK_STOCK' ? `hk${symbol.padStart(5, '0')}` : `${/^[69]/.test(symbol) ? 'sh' : 'sz'}${symbol}`;
    try {
      if(!code)throw Error('No Tencent identifier');
      const data = await fetchJson(`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${encodeURIComponent(code)},day,,,1500,qfq`, { timeout: 6500, retry: 0 });
      const node = data.data?.[code];
      const bars = aggregateBars(normalizeBars((node?.qfqday || node?.day || []).map(k => ({ time: Date.parse(`${k[0]}T00:00:00Z`) / 1000, open: +k[1], close: +k[2], high: +k[3], low: +k[4], volume: +k[5] }))), interval);
      if (bars.length > 1) return { bars, source: '腾讯证券', currency: market === 'CN_STOCK' || ['000300.SS','000001.SS'].includes(symbol) ? 'CNY' : market === 'HK_STOCK' || symbol === '^HSI' ? 'HKD' : 'USD', kind: 'candles', delayed: true, adjusted:!!node?.qfqday };
    } catch { /* Yahoo remains the primary intraday source. */ }
  }
  throw new Error('上游K线暂不可用，可切换 TradingView 模式');
}
export function marketMiniSeries({bars,kind,source,stale}) {
  return {bars:bars.slice(-28).map(({close})=>({close})),kind,source,stale};
}

export async function marketChart(market, rawSymbol, interval = '1d', options = {}) {
  const symbol = String(rawSymbol || '').toUpperCase();
  if (market==='CRYPTO'&&symbol==='ETHS')throw new Error('该标的已移除');
  if (!markets.has(market) || !intervals.has(interval) || !/^[A-Z0-9.^=-]{1,20}$/.test(symbol)) throw new Error('不支持的标的或周期');
  if (market === 'INDEX' && !CHART_INDEX_SYMBOLS.includes(symbol)) throw new Error('不支持的指数');
  if (!periodAllowed(market,interval)) throw new Error(market==='CN_FUND'?'场外基金每日公布净值，不提供日线以下周期':'该市场不提供秒级K线');
  const allowed=['binance','okx','kraken','coinbase'];
  if(options.provider&&!allowed.includes(options.provider))throw Error('不支持的行情来源');
  const avoid=[...new Set(options.avoid||[])].filter(p=>allowed.includes(p)).sort();
  const key = `${market}:${symbol}:${interval}${options.adjusted ? ':adjusted' : ''}:${options.provider||''}:${avoid.join(',')}`;
  const hit = cache.get(key);
  const ttl=market==='CRYPTO'?5000:market==='CN_FUND'?300000:10000;
  if (hit && (!options.freshAfter || Date.parse(hit.data.fetchStartedAt || hit.data.updatedAt)>=options.freshAfter) && Date.now() - hit.at < ttl) return { ...hit.data, cached: true };
  if (pending.has(key)) {
    const data=await pending.get(key);
    // A chart request started before the close may contain a forming candle,
    // even if its response arrives after it. Advice waits and then re-fetches.
    if(!options.freshAfter || Date.parse(data.fetchStartedAt || data.updatedAt)>=options.freshAfter) return data;
    return marketChart(market,rawSymbol,interval,options);
  }
  const fetchStartedAt=new Date().toISOString();
  const task = (async () => {
    try {
      let data;
      if (market === 'CN_FUND') {
        let rows = localHistory(market, symbol, 10000, true), stale = false;
        const newest = rows.at(-1)?.date;
        if (rows.length < 2 || (newest && newest < new Date(Date.now() - 3 * 86400000).toISOString().slice(0,10))) {
          try { const recent = await fetchFundHistory(symbol, 90); rows = [...new Map([...rows, ...recent].map(r => [r.date, r])).values()].sort((a,b) => a.date.localeCompare(b.date)); } catch { if (rows.length < 2) throw new Error('基金净值历史暂不可用'); stale = true; }
        }
        data = { bars: aggregateBars(normalizeBars(rows.map(r => ({ time: Date.parse(r.date + 'T00:00:00Z') / 1000, open: r.price, high: r.price, low: r.price, close: r.price, volume: null }))), interval), source: '官方净值历史', currency: 'CNY', kind: 'nav', stale };
      } else data = await remoteBars(market, symbol, interval, !!options.adjusted,{provider:options.provider,avoid});
      if (data.bars.length < 2) throw new Error('该标的历史数据不足');
      data = { ...data, market, symbol, interval, fetchStartedAt, updatedAt: new Date().toISOString(), stale: !!data.stale };
      if (cache.size >= 50) cache.delete(cache.keys().next().value);
      cache.set(key, { at: Date.now(), data });
      return data;
    } catch (e) {
      if (hit) return { ...hit.data, stale: true, warning: e.message };
      throw e;
    } finally { pending.delete(key); }
  })();
  pending.set(key, task);
  return task;
}
