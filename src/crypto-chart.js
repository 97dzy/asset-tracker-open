import {fetchJson} from './util.js';
import {providerInterval,providerPeriod,periodSpec} from '../public/market-periods.js';
import {hedgedSources} from './crypto-fallback.js';

// All HTTP requests originate on the server. The browser needs only our domain;
// exchange WebSockets are optional progressive enhancement, never a prerequisite.
export async function cryptoBars(symbol,interval,{normalizeBars,aggregateBars,provider,avoid=[]}) {
  const options={timeout:3500,retry:0,cache:'no-store'};
  const build=(rows,period,source,currency,liveProvider=null)=>{
    const raw=normalizeBars(rows),resampled=period!==interval;
    const bars=resampled?aggregateBars(raw,interval):raw;
    if(bars.length<2)throw Error('上游历史不足');
    return {bars,source,currency,kind:'candles',liveProvider,liveBaseline:resampled?raw.at(-1):null};
  };
  const binance=async()=>{
    // All are documented Binance spot endpoints, never another venue.
    return hedgedSources(['api-gcp.binance.com','data-api.binance.vision','api.binance.com'].map(host=>async()=>{
      const data=await fetchJson(`https://${host}/api/v3/klines?symbol=${symbol}USDT&interval=${providerInterval('binance',interval)}&limit=1000`,options);
      return build((Array.isArray(data)?data:[]).map(k=>({time:+k[0]/1000,open:+k[1],high:+k[2],low:+k[3],close:+k[4],volume:+k[5]})),providerPeriod('binance',interval),'Binance · USDT','USDT','binance');
    }),value=>value?.bars?.length>1,{delay:200,timeout:4000});
  };
  const okx=async()=>{
    if(periodSpec(interval).type==='second')throw Error('OKX不提供该秒级K线');
    const period=providerPeriod('okx',interval),bar=providerInterval('okx',interval);
    const data=await fetchJson(`https://www.okx.com/api/v5/market/candles?instId=${symbol}-USDT&bar=${bar}&limit=300`,options);
    if(data.code!=='0'&&data.code!==0)throw Error('OKX暂不可用');
    return build((data.data||[]).map(k=>({time:+k[0]/1000,open:+k[1],high:+k[2],low:+k[3],close:+k[4],volume:+k[5]})),period,'OKX · USDT','USDT','okx');
  };
  const kraken=async()=>{
    const mins=providerInterval('kraken',interval);if(mins==null)throw Error('Kraken不提供该周期');
    const data=await fetchJson(`https://api.kraken.com/0/public/OHLC?pair=${symbol==='BTC'?'XBT':symbol}USD&interval=${mins}`,options);
    const rows=Object.entries(data.result||{}).find(([k])=>k!=='last')?.[1]||[];
    return build(rows.map(k=>({time:+k[0],open:+k[1],high:+k[2],low:+k[3],close:+k[4],volume:+k[6]})),providerPeriod('kraken',interval),'Kraken','USD','kraken');
  };
  const coinbase=async()=>{
    const spec=periodSpec(interval);if(spec.type==='second')throw Error('Coinbase不提供该秒线');
    const seconds=({minute:60,hour:3600,day:86400,week:604800,month:2592000})[spec.type]*spec.span;
    const granularity=[86400,21600,3600,900,300,60].find(n=>n<=seconds&&seconds%n===0)||86400;
    const period=granularity>=86400?'1d':granularity>=3600?`${granularity/3600}h`:`${granularity/60}m`;
    const data=await fetchJson(`https://api.exchange.coinbase.com/products/${symbol}-USD/candles?granularity=${granularity}`,options);
    return build((Array.isArray(data)?data:[]).map(k=>({time:+k[0],low:+k[1],high:+k[2],open:+k[3],close:+k[4],volume:+k[5]})),period,'Coinbase','USD');
  };
  const sources={binance,okx,kraken,coinbase};
  if(provider){if(!sources[provider])throw Error('不支持的行情来源');return sources[provider]();}
  const candidates=Object.entries(sources).filter(([name])=>!avoid.includes(name)).map(([,fn])=>fn);
  if(!candidates.length)throw Error('行情源冷却中，请稍后自动重试');
  return hedgedSources(candidates,value=>value?.bars?.length>1);
}
