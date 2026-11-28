import { get, run } from './db.js';
import { computePositions } from './accounting.js';
import { fetchFundHistory, localHistory } from './quotes.js';
import { marketChart } from './market-chart.js';
import { adviceTarget, analyzeSeries, applyExposure, completedDate, MODEL_VERSION, PROFILES } from './advice-engine.js';
import { toBeijingDateStr } from './util.js';
import { getNotifyConfig, channelReady } from './notify.js';

const pending=new Map();
const PREFIX='advice_balanced_v1:';
function read(key) {
  try { return JSON.parse(get('SELECT value FROM meta WHERE key = ?',PREFIX+key)?.value || 'null'); }
  catch { return null; }
}
function write(key,value) {
  run('INSERT INTO meta (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',PREFIX+key,JSON.stringify(value));
}
export function groupsFor(positions) {
  const groups=new Map();
  for (const p of positions.filter(p=>p.hasPosition || p.pendingAmountBase>0)) {
    const target=adviceTarget(p);
    if (!groups.has(target.key)) groups.set(target.key,{target,members:[]});
    groups.get(target.key).members.push(p);
  }
  return [...groups.values()];
}
export async function loadAdviceSeries(target,now) {
  if(target.market==='CRYPTO') {
    const [daily,hourly]=await Promise.all([marketChart(target.market,target.symbol,'1d'),marketChart(target.market,target.symbol,'1h',{freshAfter:Math.floor(now.getTime()/3600000)*3600000})]);
    if(daily.currency!==hourly.currency) throw new Error('日线与小时线报价币种不一致，等待同币种数据');
    return {...daily,hourlyBars:hourly.bars,hourlyStale:hourly.stale,hourlySource:hourly.source,hourlyUpdatedAt:hourly.fetchStartedAt || hourly.updatedAt};
  }
  if (target.market!=='CN_FUND') return marketChart(target.market,target.symbol,'1d',{adjusted:target.market.endsWith('_STOCK'),freshAfter:now.getTime()-500});
  const local=localHistory('CN_FUND',target.symbol,1200,true);
  try {
    const remote=await fetchFundHistory(target.symbol,1200);
    // Official daily growth rates provide a distribution-aware return series.
    // Never infer returns or volume from fund estimates / flat OHLC fields.
    const expected=completedDate(now,target.session);
    const rows=[...new Map(remote.filter(r=>expected && r.date<=expected).map(r=>[r.date,r])).values()].sort((a,b)=>a.date.localeCompare(b.date));
    if (!rows.length) throw new Error('没有已收盘官方净值');
    let level=100;
    const adjusted=rows.length>1 && rows.slice(1).every(r=>Number.isFinite(r.growthPct) && r.growthPct>-100);
    const bars=rows.map((r,i)=>{
      if (i && adjusted) level*=1+r.growthPct/100;
      return {time:Date.parse(`${r.date}T00:00:00Z`)/1000,close:adjusted ? level : r.price};
    });
    // Anchor adjusted indicators to latest official unit NAV for readable units.
    const factor=adjusted ? rows.at(-1).price/bars.at(-1).close : 1;
    bars.forEach(b=>b.close*=factor);
    return {bars,kind:'nav',adjusted,currency:'CNY',stale:false,
      source:adjusted ? '官方净值日增长率 · 收益序列' : '官方单位净值 · 未复权'};
  } catch {
    if (!local.length) throw new Error('基金官方净值历史不可用');
    return {bars:local.map(r=>({time:Date.parse(`${r.date}T00:00:00Z`)/1000,close:r.price})),kind:'nav',adjusted:false,
      currency:'CNY',stale:true,source:'本地官方单位净值 · 上游暂不可用'};
  }
}
export function adviceSlot(target,now=new Date()) {
  return target.market==='CRYPTO' ? `hour:${Math.floor(now.getTime()/3600000)}` : `close:${completedDate(now,target.session)}`;
}
export function due(stored,target,now) {
  return !stored || stored.model!==MODEL_VERSION || stored.analysisSlot!==adviceSlot(target,now)
    || (stored.tier==='unavailable' && now.getTime()-Date.parse(stored.analyzedAt)>=(target.market==='CRYPTO' ? 5 : 30)*60000);
}
function waiting(target,now) {
  return {model:MODEL_VERSION,tier:'unavailable',label:'等待分析',profile:PROFILES[target.profile].label,
    analyzedAt:null,expectedDate:completedDate(now,target.session),dataDate:null,reasons:['首次打开将逐个读取历史行情，结果分批出现。'],risks:[],checks:[],metrics:null,zone:null,bars:0};
}
async function update(target,now,loader) {
  const old=read(target.key);
  if (pending.has(target.key)) return pending.get(target.key);
  // No manual bypass. Successful daily conclusions are frozen for that close;
  // crypto runs once per hour. Failed providers may be retried without trading.
  if (old && !due(old,target,now)) return old;
  const task=(async()=>{
    let result;
    try {
      result=PROFILES[target.profile].manual ? analyzeSeries(null,target,now) : analyzeSeries(await loader(target,now),target,now);
    } catch {
      const fallback=old?.model===MODEL_VERSION ? old : waiting(target,now);
      result={...fallback,model:MODEL_VERSION,analyzedAt:now.toISOString(),expectedDate:completedDate(now,target.session),
        tier:'unavailable',label:'行情暂不可用',reasons:['本次上游读取失败，旧指标仅供回看，不发出加仓信号。'],
        risks:['系统会自动重试；没有使用估算价格补齐缺失历史。'],zone:null};
    }
    result.analysisSlot=adviceSlot(target,now);
    write(target.key,result);
    return result;
  })();
  pending.set(target.key,task);
  try { return await task; } finally { pending.delete(target.key); }
}
function present(group,stored,positions,now) {
  const {target,members}=group;
  let analysis=stored || waiting(target,now);
  const needsUpdate=due(stored,target,now);
  if (stored && (stored.model!==MODEL_VERSION || stored.analysisSlot!==adviceSlot(target,now))) {
    analysis={...analysis,tier:'unavailable',label:'等待最新日线分析',zone:null,
      reasons:['显示的是上次指标，系统正在等待新一轮分析。'],risks:[...analysis.risks,'未把过期加仓信号直接延用到下一更新周期。']};
  }
  return {key:target.key,name:target.name,target,needsUpdate,
    members:members.map(p=>({id:p.assetId,name:p.name,symbol:p.symbol,market:p.market,
      pending:p.pendingAmountBase>0,weight:p.marketValueBase})),
    ...applyExposure(analysis,target,members,positions)};
}
// Default GET is fast and cache-only. Updating one held group lets the UI show
// partial results; it never blocks the first paint on every provider at once.
export async function getAdvice({assetId=null,now=new Date(),loader=loadAdviceSeries}={}) {
  let positions=computePositions().positions, groups=groupsFor(positions);
  if (assetId!=null) {
    const group=groups.find(g=>g.members.some(p=>p.assetId===assetId));
    if (!group) throw new Error('该标的已不在持仓或在途资产中');
    await update(group.target,now,loader);
    // A trade can occur during the provider await. Do not return obsolete weights.
    positions=computePositions().positions; groups=groupsFor(positions);
    const current=groups.find(g=>g.target.key===group.target.key);
    return {item:current ? present(current,read(current.target.key),positions,now) : null};
  }
  const config=getNotifyConfig();
  return {date:toBeijingDateStr(now),model:MODEL_VERSION,mode:'平衡 · 分标的策略',
    notifications:{dailyEnabled:config.types.advice_daily.enabled,cryptoEnabled:config.types.advice_crypto.enabled,
      channelReady:channelReady(config,'telegram'),dailyTime:'14:30'},
    items:groups.map(g=>present(g,read(g.target.key),positions,now))};
}
export async function refreshDailyAdvice({now=new Date(),loader=loadAdviceSeries}={}) {
  const {positions}=computePositions(), groups=groupsFor(positions);
  let index=0,updated=0;
  await Promise.all(Array.from({length:Math.min(3,groups.length)},async()=>{
    while (index<groups.length) {
      const target=groups[index++].target;
      if (due(read(target.key),target,now)) { await update(target,now,loader); updated++; }
    }
  }));
  return {groups:groups.length,updated};
}

let scheduledPending=null;
export function scheduledAdviceSlot(now=new Date()) {
  return `hour:${Math.floor(now.getTime()/3600000)}`;
}
export async function maybeScheduledAdvice({now=new Date(),refresh=refreshDailyAdvice}={}) {
  if (scheduledPending) return scheduledPending;
  scheduledPending=(async()=>{
    // The existing five-minute job checks inexpensive per-group slots. New
    // closes and new holdings need not wait for a shared global timer marker.
    return refresh({now});
  })();
  try { return await scheduledPending; } finally { scheduledPending=null; }
}
