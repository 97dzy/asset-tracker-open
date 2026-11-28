import {MARKET_INDEXES} from './market-indexes.js?v=allocation-rank-20261115-1';
const crypto=[['BTC','比特币','bitcoin 大饼'],['ETH','以太坊','ethereum 姨太'],['SOL','索拉纳','solana'],['BNB','币安币','binance'],['XRP','瑞波币','ripple'],['DOGE','狗狗币','dogecoin'],['ADA','艾达币','cardano'],['AVAX','雪崩','avalanche'],['LINK','链环','chainlink'],['DOT','波卡','polkadot'],['LTC','莱特币','litecoin'],['BCH','比特币现金','bitcoin cash'],['UNI','Uniswap',''],['TRX','波场','tron'],['USDT','泰达币','tether'],['USDC','美元稳定币','circle']];
export const INSTRUMENT_CATALOG=[
 ...[['000043','嘉实美国成长股票(QDII)人民币','嘉实美国成长 美国成长 嘉实QDII'],['017641','摩根标普500指数(QDII)人民币A','摩根标普500 摩根标普 标普500人民币A']].map(([symbol,name,aliases])=>({market:'CN_FUND',symbol,name,aliases,currency:'CNY'})),
 ...crypto.map(([symbol,name,aliases])=>({market:'CRYPTO',symbol,name,aliases,currency:'USD'})),
 ...MARKET_INDEXES.map(x=>({...x.terminal,name:x.name,currency:x.currency,aliases:({'^NDX':'纳指 纳斯达克 nasdaq ndx 纳指100','^GSPC':'标普 sp500 s&p500 spx','000001.SS':'上证 沪指','000300.SS':'沪深300 csi300','DX-Y.NYB':'美元指数 dxy dollar','GOVT':'美债 国债 美国国债 govt','GC=F':'黄金 gold comex','CL=F':'原油 石油 WTI crude','^KS11':'韩国 kospi 韩股','^N225':'日经225 日本 nikkei'}[x.terminal.symbol]||'')})),
 ...[['AAPL','苹果','apple'],['MSFT','微软','microsoft'],['NVDA','英伟达','nvidia'],['TSLA','特斯拉','tesla'],['GOOGL','谷歌','google alphabet'],['AMZN','亚马逊','amazon'],['META','Meta','脸书 facebook'],['QQQ','纳斯达克100ETF','纳指 invesco'],['SPY','标普500ETF','标普']].map(([symbol,name,aliases])=>({market:'US_STOCK',symbol,name,aliases,currency:'USD'})),
 ...[['600519','贵州茅台','茅台'],['300750','宁德时代','宁德'],['600036','招商银行','招行'],['510300','沪深300ETF','沪深300'],['510500','中证500ETF','中证500'],['159915','创业板ETF','创业板'],['513100','纳指ETF','纳斯达克 纳指']].map(([symbol,name,aliases])=>({market:'CN_STOCK',symbol,name,aliases,currency:'CNY'})),
 ...[['00700','腾讯控股','腾讯 tencent'],['09988','阿里巴巴','阿里 alibaba'],['03690','美团','meituan']].map(([symbol,name,aliases])=>({market:'HK_STOCK',symbol,name,aliases,currency:'HKD'})),
];
const markets=new Set(['CRYPTO','INDEX','US_STOCK','CN_STOCK','HK_STOCK','CN_FUND']);
const fold=value=>String(value||'').toLowerCase().replace(/[\s/._-]/g,'');
export function validCandidate(item){return item&&markets.has(item.market)&&/^[A-Z0-9.^-]{1,20}$/.test(item.symbol)&&item.symbol!=='ETHS'&&typeof item.name==='string';}
export function searchCandidates(query,{preferredMarket='',local=[],extra=[],allowedMarkets,limit=10}={}){
 const q=fold(query).slice(0,80);if(!q)return [];
 const seen=new Map();
 for(const raw of [...local,...INSTRUMENT_CATALOG,...extra]){
  const item={...raw,symbol:String(raw?.symbol||'').toUpperCase(),name:String(raw?.name||raw?.symbol||'').slice(0,160)};
  if(!validCandidate(item)||allowedMarkets&&!allowedMarkets.includes(item.market))continue;
  const code=fold(item.symbol),words=fold(item.name+' '+(item.aliases||''));
  const pair=item.market==='CRYPTO'&&(q===code+'usdt'||q===code+'usd');
  const exactAlias=String(item.aliases||'').split(/\s+/).map(fold).includes(q)&&!(item.symbol==='BCH'&&q==='bitcoin');
  const score=code===q||pair?100:fold(item.name)===q?98:exactAlias?95:code.startsWith(q)?80:words.startsWith(q)?65:words.includes(q)||code.includes(q)?40:extra.includes(raw)?30:0;
  if(!score)continue;const key=item.market+':'+item.symbol,total=score+(item.market===preferredMarket?5:0);
  if(!seen.has(key)||seen.get(key).score<total)seen.set(key,{item,score:total});
 }
 return [...seen.values()].sort((a,b)=>b.score-a.score||a.item.symbol.localeCompare(b.item.symbol)).slice(0,limit).map(r=>r.item);
}
