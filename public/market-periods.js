// Shared calendar and provider rules. Seconds require actual second candles.
export const PERIOD_GROUPS = [
  {label:'秒',keys:['1s','5s','15s','30s']},
  {label:'分钟',keys:['1m','2m','3m','5m','10m','15m','30m','45m']},
  {label:'小时',keys:['1h','2h','4h','6h','8h','12h']},
  {label:'天',keys:['1d','3d']}, {label:'周',keys:['1wk']}, {label:'月',keys:['1mo','3mo']},
];
export const PERIODS = PERIOD_GROUPS.flatMap(g=>g.keys.map(key=>[key,key.replace('wk','周').replace('mo','月')]));
const keys = new Set(PERIODS.map(([key])=>key));
export function periodSpec(key) {
  if(!keys.has(key)) return null;
  const [,span,unit]=key.match(/^(\d+)(s|m|h|d|wk|mo)$/);
  return {type:{s:'second',m:'minute',h:'hour',d:'day',wk:'week',mo:'month'}[unit],span:Number(span)};
}
export function periodAllowed(market,key) {
  const spec=periodSpec(key);
  return !!spec && (market!=='CN_FUND'||['day','week','month'].includes(spec.type)) && (market==='CRYPTO'||spec.type!=='second');
}
export function barBucket(time,key) {
  const spec=periodSpec(key);
  if(!spec||!Number.isFinite(time))return NaN;
  const d=new Date(time*1000);
  if(spec.type==='month')return Date.UTC(d.getUTCFullYear(),Math.floor(d.getUTCMonth()/spec.span)*spec.span,1)/1000;
  if(spec.type==='week')return Math.floor((time-345600)/604800)*604800+345600;
  const step={second:1,minute:60,hour:3600,day:86400}[spec.type]*spec.span;
  return Math.floor(time/step)*step;
}
export function providerInterval(provider,key) {
  const spec=periodSpec(key); if(!spec)return null;
  if(provider==='binance')return ({'5s':'1s','15s':'1s','30s':'1s','2m':'1m','10m':'5m','45m':'15m','1wk':'1w','1mo':'1M','3mo':'1M'})[key]||key;
  if(spec.type==='second')return null;
  if(provider==='okx'){
    const period=({'2m':'1m','10m':'5m','45m':'15m','8h':'4h'})[key]||key;
    return period.replace('wk','W').replace('mo','M').replace('h','H').replace('d','D')+(/(?:d|wk|mo)$/.test(period)?'utc':'');
  }
  if(provider==='kraken')return ({'1m':1,'2m':1,'3m':1,'5m':5,'10m':5,'15m':15,'30m':30,'45m':15,'1h':60,'2h':60,'4h':240,'6h':60,'8h':240,'12h':240,'1d':1440,'3d':1440,'1wk':10080,'1mo':1440,'3mo':1440})[key]??null;
  if(provider==='yahoo')return ({'3m':'1m','10m':'5m','45m':'15m','1h':'60m','2h':'60m','4h':'60m','6h':'60m','8h':'60m','12h':'60m','3d':'1d','3mo':'1mo'})[key]||key;
  return null;
}
export function providerPeriod(provider,key) {
  const upstream=providerInterval(provider,key);
  if(upstream==null)return null;
  if(provider==='okx')return ({'2m':'1m','10m':'5m','45m':'15m','8h':'4h'})[key]||key;
  if(provider==='kraken')return upstream===10080?'1wk':upstream>=1440?`${upstream/1440}d`:upstream>=60?`${upstream/60}h`:`${upstream}m`;
  return upstream==='1w'?'1wk':upstream==='1M'?'1mo':upstream==='60m'?'1h':upstream;
}
