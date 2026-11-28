import { adviceDecision } from './advice-copy.js?v=no-exposure-cap-1';
let host=null,context=null,timer=null,controller=null,busy=false,data=null,error='',filter='all',signature='',loadedAt=0;
const RECHECK_MS=300000;
const expanded=new Set();
let notificationRevision=0;
const toggling=new Set();
let overviewStale=false;
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=(v,d=2)=>v==null || !Number.isFinite(v) ? '—' : v.toLocaleString('zh-CN',{minimumFractionDigits:d,maximumFractionDigits:d});
const pct=v=>v==null ? '—' : `${v>0?'+':''}${fmt(v,1)}%`;
const color=v=>v>0 ? 'up' : v<0 ? 'down' : '';
const time=v=>v ? new Date(v).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}) : '等待更新';
const rank={buy:0,trial:1,wait:2,stop:3,unknown:4};
const overviewGroups=[['ready','buy','可考虑分批','条件已通过'],['trial','trial','仅小额试探','还需专项核对'],['observe','wait','继续观察','条件未齐'],['stop','stop','暂缓加仓','先看下跌风险'],['unknown','unknown','待评估','数据不足 / 专项']];
export function summarizeAdvice(items=[]) {
  const counts={buy:0,trial:0,wait:0,stop:0,unknown:0},holdings=new Set();
  for(const item of items){counts[adviceDecision(item).kind]++;for(const p of item.members||[])if(p.id!=null)holdings.add(p.id);}
  return {total:items.length,holdings:holdings.size,counts};
}
export function renderAdviceOverview(items=null,{busy=false,selected='all',stale=false}={}) {
  const loaded=items!==null,s=summarizeAdvice(items||[]),c=s.counts;
  const headline=stale?'更新失败，先不据此加仓':!loaded?'正在读取持仓分析':!s.total?'记入持仓后开始分析':c.buy?`${c.buy}组可考虑分批加仓`:c.trial?`${c.trial}组仅适合小额试探`:c.unknown===s.total?'先补齐评估，再判断加仓':'当前没有通过筛选的加仓信号';
  const note=stale?'以下统计为上次结果，不作为当前加仓信号；系统会自动重试。':!loaded?'数据未加载完成，不把等待当成没有机会。':!s.total?'添加持仓后会自动生成建议。':'小额试探≠可分批；未知不当成买点。';
  return `<section class="advice-overview" aria-label="加仓建议总览"><header class="advice-intro"><div><span class="advice-eyebrow">加仓建议总览 · 平衡模式</span><h2>${headline}</h2><p>${loaded?`${s.total}个分析组 · 覆盖${s.holdings}个持仓标的`:'正在汇总'} · 同指数基金合并分析</p></div><span class="advice-auto"><i></i>${busy?'自动分析中':'自动运行'}</span></header>
    <div class="advice-overview-stats">${overviewGroups.map(([key,kind,label,hint])=>`<button type="button" class="advice-overview-stat ${kind} ${selected===key?'selected':''}" data-advice="filter" data-filter="${key}" aria-pressed="${selected===key}" ${!loaded?'disabled':''}><span>${label}</span><strong>${loaded?c[kind]:'—'}<small>组</small></strong><small>${hint}</small></button>`).join('')}</div>
    <div class="advice-overview-foot"><p>${note}</p><button type="button" class="btn sm" data-advice="filter" data-filter="all" ${!loaded?'disabled':''}>${selected==='all'?'全部分析':'恢复全部'}${loaded?` · ${s.total}组`:''}</button></div></section>`;
}
// Vector status marks keep the same shape on iOS / Windows, without font glyph clipping.
function decisionIcon(kind) {
  const shapes={buy:'<path d="m6 12 4 4 8-8"/>',trial:'<path d="m6 12 4 4 8-8"/>',
    stop:'<path d="M9 6v12M15 6v12"/>',unknown:'<path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2-3 4"/><path d="M12 17h.01"/>',
    wait:'<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>'};
  return `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${shapes[kind]||shapes.unknown}</svg>`;
}
async function request(ctx,path,signal,options={}) {
  const timeout=new AbortController(), abort=()=>timeout.abort();
  signal.addEventListener('abort',abort,{once:true}); if(signal.aborted) abort();
  const deadline=setTimeout(abort,60000);
  try { return await ctx.api(path,{...options,signal:timeout.signal}); }
  finally { clearTimeout(deadline); signal.removeEventListener('abort',abort); }
}
function checkReading(check,m,digits) {
  if(!m) return '';
  switch(check.name) {
    case '回调位置':return `高点回撤 ${pct(m.drawdown)} · EMA50偏离 ${pct(m.discount50)}`;
    case '动量修复':return `日RSI14 ${fmt(m.rsi14,1)} · 较3日前 ${m.rsiChange>0?'+':''}${fmt(m.rsiChange,1)}点`;
    case '小时企稳':return `小时RSI14 ${fmt(m.hourlyRsi14,1)} · 小时EMA20 ${fmt(m.hourlyEma20,digits)}`;
    case '长期风险':return `距日EMA200 ${m.ema200>0?pct((m.price/m.ema200-1)*100):'—'} · 均线20日趋势 ${pct(m.slope200)}`;
    case '波动约束':return `20日日波动 ${fmt(m.vol20)}% · 120日基准 ${fmt(m.vol120)}%`;
    case '量价辅助确认':return m.volumeRatio==null ? '小时成交量缺失' : `小时成交量 / 前20小时均量 ${fmt(m.volumeRatio)}倍`;
    default:return '';
  }
}
export function renderAdviceCard(item) {
  const d=adviceDecision(item),m=item.metrics,key=esc(item.key),crypto=item.target.market==='CRYPTO';
  const passed=item.checks.filter(c=>c.pass).length, positive=['buy','trial'].includes(d.kind);
  const digits=item.kind==='nav' ? 4 : crypto && m?.price>0 && m.price<1 ? Math.min(8,Math.max(2,Math.ceil(-Math.log10(m.price))+3)) : 2;
  const historical=item.needsUpdate || item.tier==='unavailable';
  return `<article class="advice-card ${d.kind}" data-key="${key}">
    <div class="advice-card-head"><div><h2>${esc(item.name)}</h2><span>${item.members.length>1 ? `${item.members.length}只持仓合并 · ` : ''}${crypto?'加密资产 · 每小时':'收盘策略 · 每日'}</span></div><span class="advice-badge ${d.kind}">${esc(d.short)}</span></div>
    <div class="advice-card-content"><div class="advice-decision-column">
      <div class="advice-callout"><span class="advice-decision-icon" aria-hidden="true">${decisionIcon(d.kind)}</span><div><h3>${esc(d.headline)}</h3><p>${esc(d.action)}</p></div></div>
      <p class="advice-reason"><span>为什么</span>${esc(d.reason)}</p>
      ${positive && item.zone ? `<div class="advice-zone"><span>分批观察区${item.target.proxy?' · 指数点位':''}</span><b>${fmt(item.zone.lower,digits)} – ${fmt(item.zone.upper,digits)} <small>${esc(item.currency)}</small></b><small>参考区间不是限价指令，条件失效就暂停追加</small></div>` : ''}
      <div class="advice-glance">${m ? `<span>${historical?'上次条件':'判断条件'} <b>${passed}/${item.checks.length}</b></span>` : '<span>不拼凑缺失指标</span>'}<span>按行情条件判断 · 不设集中度限制</span></div>
      <div class="advice-freshness">${crypto ? `小时收盘 ${time(item.priceAsOf)} · 日线 ${esc(item.dataDate || '—')}` : `日线 ${esc(item.dataDate || '—')} · 收盘后更新一次`}<span>${item.needsUpdate ? '等待自动更新' : `分析 ${time(item.analyzedAt)}`}</span></div>
    </div><div class="advice-evidence-column">
      <section class="advice-conditions" aria-label="${esc(item.name)}加仓依据"><h4 class="advice-section-title">加仓依据 <small>${historical?'旧数据仅供回看':'逐项核对 · 同时满足才提醒'}</small></h4>
      <ul class="advice-checks">${item.checks.map(c=>`<li><div class="advice-check-head"><b>${esc(c.name)}</b><span class="${historical?'historical':c.pass?'pass':'wait'}">${historical?'上次':''}${c.pass?'通过':'未满足'}</span></div>${m?`<p class="advice-reading">${esc(checkReading(c,m,digits))}</p>`:''}<p class="advice-rule">${esc(c.detail)}</p></li>`).join('') || '<li class="advice-data-note">尚未形成完整依据。等待有效行情，或按专项评估提示核对；不使用估算数据补齐。</li>'}</ul></section>
      <section class="advice-indicators" aria-label="${esc(item.name)}关键指标"><h4 class="advice-section-title">关键指标 <small>${historical?'历史值 · 非当前买点':'已收盘数据'}</small></h4>
      ${m ? `<dl class="advice-averages"><div><dt>分析价 · ${esc(item.currency)}</dt><dd>${fmt(m.price,digits)}</dd></div><div><dt>距日EMA50</dt><dd class="${color(m.discount50)}">${pct(m.discount50)}</dd></div>${[20,50,100,200].map(n=>`<div><dt>日EMA${n}</dt><dd>${fmt(m['ema'+n],digits)}</dd></div>`).join('')}<div><dt>日RSI14</dt><dd>${fmt(m.rsi14,1)}</dd></div><div><dt>20日日波动</dt><dd>${fmt(m.vol20)}%</dd></div>${crypto ? `<div><dt>小时RSI14</dt><dd>${fmt(m.hourlyRsi14,1)}</dd></div><div><dt>小时EMA20</dt><dd>${fmt(m.hourlyEma20,digits)}</dd></div>` : ''}</dl>` : ''}
      ${!m ? '<p class="advice-data-note">暂无完整指标，先不据此加仓。</p>' : ''}
      ${m ? `<p class="advice-source">日ATR14/价格 ${m.atrPct==null?'不适用':fmt(m.atrPct)+'%'} · ${crypto?'小时':'日'}成交量/前20期均量 ${m.volumeRatio==null?'不适用':fmt(m.volumeRatio)+'倍'}。基金净值不伪造振幅或成交量。</p>` : ''}
      <p class="advice-source">来源 ${esc(item.source || '等待有效来源')}${crypto?` / 小时：${esc(item.hourlySource || '—')}`:''}<br>加仓信号不受持仓占比限制；仍需满足该标的的行情与风险条件。</p>
      ${!positive && item.zone ? `<p class="advice-source">仅观察区 ${fmt(item.zone.lower,digits)}–${fmt(item.zone.upper,digits)} ${esc(item.currency)}，尚不满足加仓条件。</p>` : ''}
      </section></div></div>
    <div class="advice-card-footer"><section><h4 class="advice-section-title">下单前核对</h4><ul class="advice-risks">${[...item.risks,'技术条件不是最低点保证；不借钱、不加杠杆，分批投入。'].map(r=>`<li>${esc(r)}</li>`).join('')}</ul></section>
      <section><h4 class="advice-section-title">对应持仓 <small>${item.members.length}只</small></h4><div class="advice-members">${item.members.map(p=>`<button data-advice="holding" data-id="${p.id}"><span>${esc(p.name)}<small>${esc(p.symbol)}${p.pending?' · 含在途':''}</small></span><span aria-hidden="true">↗</span></button>`).join('')}</div></section>
    </div></article>`;
}
function notificationPanel() {
  const n=data?.notifications, ready=n?.channelReady;
  return `<details class="advice-notifications" data-detail="notifications" ${expanded.has('notifications')?'open':''}><summary><span><b>只在有机会时提醒</b><small>${ready?`基金14:30${n?.dailyEnabled?' · 开':' · 关'} / 加密新信号${n?.cryptoEnabled?' · 开':' · 关'}`:'通知渠道未连接 · 点击设置提醒'}</small></span><span class="advice-notification-arrow">设置 ⌄</span></summary><div class="advice-notification-title"><p>${ready?'通知渠道已连接 · 没有信号，不打扰':'连接 Telegram 后才会收到提醒'}</p><button class="btn" data-advice="notify">${ready?'通知中心':'连接通知渠道'}</button></div><div class="advice-notification-rules">${[['advice_daily','基金与股票','14:30 · 最新已收盘日线',n?.dailyEnabled],['advice_crypto','加密货币','每小时分析 · 新信号立即提醒',n?.cryptoEnabled]].map(([type,name,rule,on])=>`<div><span><b>${name}</b><small>${rule}</small></span><button class="advice-toggle ${on?'on':''}" data-advice="toggle" data-type="${type}" aria-pressed="${!!on}" aria-label="${name}加仓通知${on?'已开启':'已关闭'}" ${!n || toggling.has(type)?'disabled':''}>${on?'已开启':'已关闭'}</button></div>`).join('')}</div></details>`;
}
function render() {
  if(!host) return;
  host.querySelectorAll('details[data-detail]').forEach(d=>{if(d.open)expanded.add(d.dataset.detail);else expanded.delete(d.dataset.detail);});
  const focus=document.activeElement?.closest('[data-advice]'), focusKey=focus && [focus.dataset.advice,focus.dataset.filter,focus.dataset.type,focus.dataset.id];
  const focusedDetail=document.activeElement?.tagName==='SUMMARY' ? document.activeElement.parentElement?.dataset.detail : null;
  const items=data?.items || [];
  const selectedGroup=overviewGroups.find(([key])=>key===filter);
  const visible=items.filter(i=>!selectedGroup || adviceDecision(i).kind===selectedGroup[1])
    .sort((a,b)=>rank[adviceDecision(a).kind]-rank[adviceDecision(b).kind] || (b.weight || 0)-(a.weight || 0));
  host.innerHTML=`<section class="advice-workspace">${renderAdviceOverview(data?.items??null,{busy,selected:filter,stale:overviewStale})}
    ${notificationPanel()}
    ${error ? `<div class="banner warn" role="alert">${esc(error)}；系统会自动重试。旧指标不作为新买点。</div>` : ''}
    ${selectedGroup?`<p class="advice-filter-note" role="status">当前显示：${selectedGroup[2]} · ${visible.length}组</p>`:''}
    <div class="advice-grid">${visible.map(i=>renderAdviceCard(i)).join('') || `<div class="advice-empty">${!data?'正在读取持仓和最新结论…':!items.length?'持仓记入账本后，会自动在这里分析。':filter==='buy'?'现在没有可加仓的信号。继续等，不必勉强出手。':'没有此类结果。'}</div>`}</div>
    <details class="advice-method" data-detail="method" ${expanded.has('method')?'open':''}><summary>怎么判断 · 更新与通知规则 <span aria-hidden="true">⌄</span></summary><p>基金和股票只用最近已收盘日线，每个收盘日成功分析一次；净值未公布则自动等候。纳指与标普同指数基金合并分析。加密资产用日线EMA、回撤与波动筛选大方向，再用已收盘小时RSI、EMA20、价格与成交量确认企稳，每小时成功分析一次。数据出错自动重试，不靠手动刷新。</p><p>基金与股票有可分批或小额试探信号才在北京时间14:30发送，每组每天一次。A股14:30还未收盘，提醒依据上一交易日收盘；场外基金申购休市日不发提醒。延迟补发仅限14:30–14:59，过了收盘不补发旧的买入提醒。</p><p>加密货币每小时分析后出现新信号立即提醒；连续信号不重复，消失后再形成才再提醒，同一币同一小时最多一次。未知或过期数据不触发，也不重置信号去重。通知失败自动重试，关闭通知不影响分析；本功能从不自动下单。</p><p>多个均线不是多个独立证据。阈值是公开经验规则，尚未做含手续费、汇率与确认时差的策略回测；没有估值、盈利或信用数据时，不声称低估。<a href="https://www.fidelity.com/learning-center/trading-investing/technical-analysis/technical-indicator-guide/RSI" target="_blank" rel="noopener noreferrer">了解RSI局限</a> · <a href="https://www.investor.gov/introduction-investing/getting-started/asset-allocation" target="_blank" rel="noopener noreferrer">资产配置与分散风险</a></p></details></section>`;
  if(focusKey) [...host.querySelectorAll('[data-advice]')].find(e=>e.dataset.advice===focusKey[0] && e.dataset.filter===focusKey[1] && e.dataset.type===focusKey[2] && e.dataset.id===focusKey[3])?.focus({preventScroll:true});
  if(focusedDetail) [...host.querySelectorAll('details[data-detail]')].find(d=>d.dataset.detail===focusedDetail)?.querySelector('summary')?.focus({preventScroll:true});
}
async function load() {
  if(!host || busy) return;
  const active=controller,ctx=context,revision=notificationRevision; busy=true; error=''; render();
  try {
    const reply=await request(ctx,'/api/advice',active.signal);
    if(controller!==active) return;
    // A summary request that began before a toggle must not visually undo it.
    if(revision!==notificationRevision && data?.notifications) reply.notifications=data.notifications;
    data=reply;overviewStale=false;
    render();
    const queue=data.items.filter(i=>i.needsUpdate); let index=0;
    await Promise.all(Array.from({length:Math.min(3,queue.length)},async()=>{
      while(index<queue.length && !active.signal.aborted) {
        const item=queue[index++];
        try {
          const result=await request(ctx,`/api/advice?asset=${item.members[0].id}`,active.signal);
          if(controller!==active) return;
          data.items=result.item ? data.items.map(i=>i.key===item.key ? result.item : i) : data.items.filter(i=>i.key!==item.key);
        } catch(e) {
          if(active.signal.aborted || controller!==active) return;
          data.items=data.items.map(i=>i.key!==item.key ? i : {...i,tier:'unavailable',needsUpdate:true,zone:null,reasons:['暂时未取得完整行情，先不据此加仓。'],risks:[e.message,...i.risks]});
        }
      }
    }));
    if(controller===active && !active.signal.aborted) loadedAt=Date.now();
  } catch(e) { if(!active.signal.aborted && controller===active) {error=e.message;overviewStale=true;} }
  finally { if(controller===active) {busy=false; render();} }
}
async function click(event) {
  const button=event.target.closest('[data-advice]'); if(!button || !host?.contains(button)) return;
  if(button.dataset.advice==='filter') {filter=button.dataset.filter;render();}
  if(button.dataset.advice==='holding') context.openDetail(Number(button.dataset.id));
  if(button.dataset.advice==='notify') context.openNotify();
  if(button.dataset.advice==='toggle') {
    const active=controller,ctx=context,type=button.dataset.type,on=button.getAttribute('aria-pressed')==='true';
    if(toggling.has(type)) return;
    toggling.add(type); button.disabled=true;
    try {
      const reply=await request(ctx,'/api/notify/config',active.signal,{method:'PUT',body:{types:{[type]:{enabled:!on}}}});
      if(controller!==active) return;
      const key=type==='advice_daily'?'dailyEnabled':'cryptoEnabled';
      notificationRevision++;
      if(data?.notifications) data.notifications[key]=reply.config?.types?.[type]?.enabled ?? !on;
      if(reply.config) ctx.onNotificationConfig?.(reply.config);
      render();
    } catch(e) {if(controller===active){error=e.message; render();}}
    finally {toggling.delete(type);if(controller===active) render();}
  }
}
export function attach(element,ctx) {
  const positions=(ctx.positions||[]).map(p=>[p.assetId,p.quantity,p.pendingAmountBase,p.category]);
  const next=JSON.stringify([ctx.sessionEpoch,positions]);
  if(element===host && signature===next){context=ctx;return;}
  detach({clear:signature!==next});
  host=element;context=ctx;signature=next;controller=new AbortController();
  if(!document.querySelector('link[data-advice-style]')) {const link=document.createElement('link');link.rel='stylesheet';link.href='./advice.css?v=experience-audit-20261127-1';link.dataset.adviceStyle='1';document.head.appendChild(link);}
  host.addEventListener('click',click);
  if(Date.now()-loadedAt>=RECHECK_MS)load();else render();
  timer=setInterval(()=>{if(!document.hidden)load();},RECHECK_MS);
}
export function detach({clear=false}={}) {
  controller?.abort();controller=null;clearInterval(timer);timer=null;
  host?.removeEventListener('click',click);host=null;context=null;busy=false;
  if(clear){
    data=null;error='';loadedAt=0;signature='';filter='all';
    notificationRevision=0;overviewStale=false;expanded.clear();
  }
}
