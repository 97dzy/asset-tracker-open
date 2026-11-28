import { get, run } from './db.js';
import { getAdvice } from './advice.js';
import { notify, getNotifyConfig, targetsFor } from './notify.js';
import { calendarStatus, exchangeDate } from './trading-calendar.js';
import { toBeijingDateStr } from './util.js';
import { adviceDecision } from '../public/advice-copy.js';
import {fundDcaSuspension} from './fund-holiday-notices.js';

const STATE_KEY='advice_signal_notifications_v2';
const actionable=item=>['ready','trial'].includes(item.tier) && !item.needsUpdate;
const esc=v=>String(v??'').replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
const short=(v,n=48)=>String(v??'').length>n ? String(v).slice(0,n-1)+'…' : String(v??'');
const amount=(v,d=2)=>Number.isFinite(v) ? v.toLocaleString('zh-CN',{minimumFractionDigits:d,maximumFractionDigits:d}) : '—';
const pct=v=>Number.isFinite(v) ? `${v>0?'+':''}${v.toFixed(1)}%` : '—';
const bjTime=v=>new Date(v).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
function readState() {
  try { const s=JSON.parse(get('SELECT value FROM meta WHERE key=?',STATE_KEY)?.value || '{}'); return {daily:s.daily || {},crypto:s.crypto || {}}; }
  catch { return {daily:{},crypto:{}}; }
}
function writeState(state) {
  run('INSERT INTO meta(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',STATE_KEY,JSON.stringify(state));
}
export function dailyAdviceWindow(now=new Date()) {
  const bj=new Date(now.getTime()+8*3600000), minute=bj.getUTCHours()*60+bj.getUTCMinutes();
  // Never send a late pre-purchase alert after CN's close. The five-minute cron
  // retries only within the same 14:30–14:59 decision window.
  return minute>=870 && minute<900;
}
export function purchaseDay(item,now) {
  return item.members.some(p=>{
    const day=exchangeDate(now,p.market);
    return calendarStatus(day,p.market).open&&!fundDcaSuspension(p,day);
  });
}
export function signalBlock(item,crypto=false) {
  const m=item.metrics || {}, digits=item.kind==='nav' ? 4 : 2;
  const decision=adviceDecision(item);
  const lines=[`<b>${esc(short(item.name))}｜${decision.headline}</b>`,
    `<b>行动：${esc(decision.action)}</b>`,
    `位置：收盘高点回撤 ${pct(m.drawdown)} · EMA50偏离 ${pct(m.discount50)}`,
    crypto ? `确认：小时RSI ${amount(m.hourlyRsi14,1)}，小时线企稳条件通过` : '确认：回调、动量修复、长期风险与波动筛选通过',
    item.zone ? `参考观察区：<b>${amount(item.zone.lower,digits)}–${amount(item.zone.upper,digits)} ${esc(item.currency)}</b>` : '',
    crypto ? `小时收盘：${esc(bjTime(item.priceAsOf))} 北京时间 · ${amount(m.price)} ${esc(item.currency)}`
      : `日线依据：${esc(item.dataDate)}${['CN_FUND','CN_STOCK'].includes(item.target.market) ? '（上一交易日收盘 / 公布净值）' : '（最近交易日收盘）'}`,
    item.target.proxy ? `持有：${esc(short(item.members.map(p=>p.name).join('、'),100))}` : '',
    `注意：${esc(short(item.risks?.[0] || '技术条件不等于基本面低估；条件失效就暂停追加',140))}`,
  ];
  return lines.filter(Boolean).join('\n');
}
let pending=null;
export async function notifyAdviceSignals({now=new Date(),read=getAdvice,send=notify}={}) {
  if(pending) return pending;
  pending=(async()=>{
    const cfg=getNotifyConfig();
    const dailyReady=targetsFor(cfg,'advice_daily').length>0;
    const cryptoReady=targetsFor(cfg,'advice_crypto').length>0;
    if(!dailyReady && !cryptoReady) return {skipped:true};
    const response=await read({now}), items=response.items || [], state=readState();
    const today=toBeijingDateStr(now);
    const sent=[];
    if(dailyReady && dailyAdviceWindow(now)) {
      if(state.daily.date!==today) state.daily={date:today,sent:[]};
      const eligible=items.filter(i=>i.target.market!=='CRYPTO' && actionable(i) && purchaseDay(i,now)
        && !state.daily.sent.includes(i.key));
      // Cap each message below Telegram's 4096-character limit. Mark every
      // successful chunk so partial failures never resend completed groups.
      for(let index=0;index<eligible.length;index+=4) {
        const chunk=eligible.slice(index,index+4);
        const delayed=new Date(now.getTime()+8*3600000).toISOString().slice(11,16);
        const text=`<b>今日加仓机会｜${chunk.length}组可考虑</b>\n${today} · 计划14:30 北京时间${delayed!=='14:30' ? ` · 本次${delayed}` : ''}\n\n`
          + chunk.map(i=>signalBlock(i)).join('\n\n')+'\n\n不自动下单，不保证最低点。进入加仓建议核对额度与确认时差。';
        const result=await send('advice_daily',{title:'今日加仓机会',telegramHtml:text});
        if(result.sent?.length) { state.daily.sent.push(...chunk.map(i=>i.key)); writeState(state); sent.push(...chunk.map(i=>i.key)); }
      }
    }
    if(cryptoReady) {
      const cryptoItems=items.filter(i=>i.target.market==='CRYPTO');
      const keys=new Set(cryptoItems.map(i=>i.key));
      for(const key of Object.keys(state.crypto)) if(!keys.has(key)) delete state.crypto[key];
      for(const item of cryptoItems) {
        // Bad / unfinished data does not reset an existing episode and cannot
        // cause a duplicate alert when the provider recovers.
        if(item.needsUpdate || item.tier==='unavailable') continue;
        const previous=state.crypto[item.key] || {};
        if(previous.observedSlot===item.analysisSlot) continue;
        if(!actionable(item)) { state.crypto[item.key]={...previous,active:false,observedSlot:item.analysisSlot}; continue; }
        const upgrade=previous.tier==='trial' && item.tier==='ready';
        if(previous.active && !upgrade) {state.crypto[item.key]={...previous,observedSlot:item.analysisSlot};continue;}
        if(previous.sentSlot===item.analysisSlot) continue;
        const text=`<b>加密加仓机会｜${esc(short(item.target.symbol,16))}</b>\n新信号形成 · 每小时分析\n\n${signalBlock(item,true)}\n\n先小额分批；持续信号不重复提醒。技术筛选不是最低点预测。`;
        const result=await send('advice_crypto',{title:`${item.target.symbol}加仓机会`,telegramHtml:text});
        if(result.sent?.length) {
          state.crypto[item.key]={active:true,tier:item.tier,sentSlot:item.analysisSlot,observedSlot:item.analysisSlot,sentAt:now.toISOString()};
          writeState(state); sent.push(item.key);
        }
      }
      // Persist negative transitions and removal of sold holdings. A failed
      // send leaves the episode unsent, so the next cron can retry.
      const encoded=JSON.stringify(state);
      if(get('SELECT value FROM meta WHERE key=?',STATE_KEY)?.value!==encoded) writeState(state);
    }
    return {sent,silent:sent.length===0};
  })();
  try { return await pending; } finally { pending=null; }
}
