// Versioned chart-only state. Never writes ledger or notification settings.
export {PERIODS,periodSpec} from './market-periods.js?v=20261101-okx';
export const TOOLS = ['horizontalStraightLine','segment','rayLine','rect','fibonacciLine'];
export const keyOf = item => `${item.market}:${item.symbol}`;
export function refreshDelay(market){return market==='CN_FUND'?300000:market==='CRYPTO'?5000:10000;}
export function assetIdentity(item){
  const symbol=String(item.symbol||'').toLowerCase();
  if(item.market==='CRYPTO'&&['btc','eth','sol','bnb','xrp','ada','doge','dot','ltc','link','avax','uni','trx','xlm','atom','bch','etc','usdt','usdc'].includes(symbol))return {src:`./asset-icons/${symbol}.svg`,label:symbol.toUpperCase(),kind:'crypto'};
  if(item.market==='INDEX')return {label:item.symbol==='^NDX'?'N':item.symbol==='^GSPC'?'500':({'GC=F':'金','CL=F':'油','^KS11':'韩','^N225':'日','DX-Y.NYB':'D'})[item.symbol]||'指',kind:'index'};
  if(item.market==='CRYPTO')return {label:String(item.symbol||'币').slice(0,3),kind:'crypto'};
  if(item.market==='CN_FUND')return {label:/红利/.test(item.name)?'红':/黄金/.test(item.name)?'金':'基',kind:'fund'};
  return {label:({'US_STOCK':'US','HK_STOCK':'HK','CN_STOCK':'A'})[item.market]||'股',kind:'stock'};
}
export function validItem(x) {
  return !!x && ['INDEX','CRYPTO','US_STOCK','CN_STOCK','HK_STOCK','CN_FUND'].includes(x.market)
    && /^[A-Z0-9.^=-]{1,20}$/.test(x.symbol) && x.symbol!=='ETHS';
}
export function safeDrawings(raw) {
  if(!Array.isArray(raw))return [];
  return raw.slice(-80).filter(x=>x&&TOOLS.includes(x.name)&&Array.isArray(x.points)&&x.points.length>0&&x.points.length<=8
    &&x.points.every(p=>Number.isFinite(p.value)&&p.value>0&&(Number.isFinite(p.timestamp)||Number.isFinite(p.dataIndex))))
    .map(x=>({name:x.name,lock:x.lock===true,visible:x.visible!==false,points:x.points.map(p=>({
      ...(Number.isFinite(p.timestamp)?{timestamp:p.timestamp}:{}),
      ...(Number.isFinite(p.dataIndex)?{dataIndex:p.dataIndex}:{}),value:p.value}))}));
}
export function shortName(item){
  if(item.market==='INDEX')return ({'^NDX':'NDX','^GSPC':'SPX','^HSI':'HSI','000001.SS':'上证','000300.SS':'沪深300','DX-Y.NYB':'DXY','GC=F':'黄金','CL=F':'WTI','^KS11':'KOSPI','^N225':'日经225'})[item.symbol]||item.symbol;
  if(item.market!=='CN_FUND')return item.symbol;
  const name=String(item.name||''),issuer=(name.match(/易方达|华泰柏瑞|汇添富|南方|天弘|广发|华安|富国|嘉实|招商|建信|大成|摩根|宝盈|万家|景顺|国泰/)||[])[0]||'';
  const category=/红利/.test(name)?'红利':/科技/.test(name)?'科技':/黄金/.test(name)?'黄金':/债/.test(name)?'债基':/医药|医疗/.test(name)?'医药':'基金';
  return issuer?`${issuer}${category}`:`${category}${item.symbol.slice(-3)}`;
}
export function toBar(b) {return {timestamp:b.time*1000,open:b.open,high:b.high,low:b.low,close:b.close,...(b.volume==null?{}:{volume:b.volume})};}
const sameBar=(a,b)=>a&&b&&['time','open','high','low','close','volume'].every(k=>(a[k]??null)===(b[k]??null));
export function reconcileLiveHistory(previous,next,live,baseline){
  const last=previous?.bars?.at(-1),tail=next.bars.at(-1);
  if(live&&previous?.source===next.source&&previous?.liveProvider===next.liveProvider&&previous?.currency===next.currency&&last&&last.time>=tail.time){
    next.bars=[...next.bars.filter(b=>b.time<last.time),last];
    return baseline||previous.liveBaseline||null;
  }
  return next.liveBaseline||null;
}
export function barUpdatePlan(previous,next){
  if(previous.length===next.length&&previous.every((b,i)=>sameBar(b,next[i])))return 'none';
  if(previous.length&&(next.length===previous.length||next.length===previous.length+1)
    &&previous.slice(0,-1).every((b,i)=>sameBar(b,next[i]))&&previous.at(-1).time===next[previous.length-1]?.time)return 'tail';
  return 'reset';
}
export function frameQueue(run, schedule=requestAnimationFrame, cancel=cancelAnimationFrame) {
  let id=0,last;
  return {push(value){last=value;if(!id)id=schedule(()=>{id=0;run(last);});},cancel(){if(id)cancel(id);id=0;last=undefined;}};
}
// Continuous wheel input, rendered at the display's own cadence. No permanent loop.
export function smoothZoom(apply,{schedule=requestAnimationFrame,cancel=cancelAnimationFrame,reduced=()=>false}={}){
  let frame=null,pending=0,point,lastTime=null;
  const step=time=>{
    frame=null;
    const elapsed=lastTime===null?16:Math.min(64,Math.max(1,time-lastTime));
    lastTime=time;
    const remainder=reduced()?0:pending*Math.exp(-elapsed/40);
    const next=Math.abs(remainder)<.0009?0:remainder;
    if(pending)apply(Math.exp(pending-next),point);
    pending=next;
    if(pending)frame=schedule(step);
    else lastTime=null;
  };
  return {
    push(delta,coordinate){
      if(!delta||!Number.isFinite(delta))return;
      point=coordinate;
      // Cancel inertia on reversal, but combine input that hasn't been painted yet.
      if(lastTime!==null&&delta*pending<0)pending=0;
      pending=Math.max(-1,Math.min(1,pending+delta));
      if(frame===null)frame=schedule(step);
    },
    cancel(){
      if(frame!==null)cancel(frame);
      frame=null;
      pending=0;
      lastTime=null;
    }
  };
}
