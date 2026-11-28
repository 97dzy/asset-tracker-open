// 首页指数和经济事件独立更新，保留另一面板的焦点与图表。
const STYLE_V = 'motion-pref-20261127-1';
const RADAR_INTERVAL = 60000;
const NEWS_INTERVAL = 180000;
const numFmt = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function ensureStyle() {
  if (document.querySelector('link[data-radar-style]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = `./index-radar.css?v=${STYLE_V}`;
  link.dataset.radarStyle = '';
  document.head.append(link);
}

// Public market data only. Share requests across homepage visits.
const marketSnapshots = new Map();
let rememberedBriefView='upcoming';
async function sharedMarketSnapshot(api,path) {
  const ttl=path.endsWith('/news')?NEWS_INTERVAL:RADAR_INTERVAL,hit=marketSnapshots.get(path);
  if(hit?.task)return hit.task;
  if(hit?.data&&Date.now()-hit.at<ttl)return hit.data;
  const slot={at:0,data:hit?.data,task:null};marketSnapshots.set(path,slot);
  slot.task=api(path).then(data=>{slot.data=data;slot.at=Date.now();return data;}).catch(error=>{marketSnapshots.delete(path);throw error;}).finally(()=>slot.task=null);
  return slot.task;
}

/** 时间展示：ISO / 'YYYY-MM-DD HH:mm[:ss]' → 今天显示 HH:mm，其余显示 MM-DD HH:mm（北京时间） */
function fmtTime(s) {
  if (!s) return '';
  const d = new Date(s.includes('T') ? s : s.replace(' ', 'T') + '+08:00');
  if (Number.isNaN(d.getTime())) return '';
  const opts = { timeZone: 'Asia/Shanghai', hour12: false };
  const hm = new Intl.DateTimeFormat('en-GB', { ...opts, hour: '2-digit', minute: '2-digit' }).format(d);
  const day=x=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(x);
  if (day(new Date()) === day(d)) return hm;
  const parts=new Intl.DateTimeFormat('en-US',{...opts,month:'2-digit',day:'2-digit'}).formatToParts(d);
  const md=parts.find(x=>x.type==='month').value+'/'+parts.find(x=>x.type==='day').value;
  return `${md} ${hm}`;
}

function pctText(v) { return Number.isFinite(v) ? `${v >= 0 ? '+' : ''}${v.toFixed(2)}%` : '—'; }
function priceText(v) { return Number.isFinite(v) ? numFmt.format(v) : '—'; }


function economicNumber(value){
  if(value==null)return null;
  const match=String(value).replaceAll(',','').trim().match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*([KMBT%]?)$/i);
  if(!match)return null;const unit=match[2].toUpperCase();
  return {number:Number(match[1])*({K:1000,M:1e6,B:1e9,T:1e12}[unit]||1),unit:unit==='%'?'percent':'number'};
}
/** Compare only compatible source units; never invent a forecast or result. */
export function economicComparison(event){
  const rows=[['预期',event.forecast,'var(--accent)'],['公布',event.actual,'var(--ink)'],['前值',event.previous,'var(--ink-3)']].map(([label,raw,color])=>({label,raw,color,parsed:economicNumber(raw)}));
  const valid=rows.filter(r=>r.parsed);
  if(!valid.length||new Set(valid.map(r=>r.parsed.unit)).size>1)return '';
  const lo=Math.min(0,...valid.map(r=>r.parsed.number)),hi=Math.max(0,...valid.map(r=>r.parsed.number)),span=hi-lo||1,x=v=>58+(v-lo)/span*160,zero=x(0);
  const bars=rows.map((r,i)=>{const y=13+i*22,number=r.parsed?.number;return '<text x="0" y="'+y+'" fill="var(--ink-3)">'+r.label+'</text>'+(r.parsed?'<rect x="'+Math.min(zero,x(number)).toFixed(2)+'" y="'+(y-7)+'" width="'+Math.abs(x(number)-zero).toFixed(2)+'" height="5" rx="1" fill="'+r.color+'"/>':'')+'<text x="300" y="'+y+'" text-anchor="end" fill="'+(r.parsed?r.color:'var(--ink-3)')+'">'+esc(r.raw??(r.label==='公布'?'待公布':'—'))+'</text>';}).join('');
  return '<svg class="gb-economic-chart" viewBox="0 0 304 66" role="img" aria-label="'+esc(event.title)+'：预期、公布和前值对比">'+bars+'</svg>';
}

/** Small chart uses actual reported observations; missing history stays empty. */
export function marketSparkline(item) {
  const points=(item.sparkline?.points||[]).filter(p=>Number.isFinite(p.time)&&Number.isFinite(p.price)&&p.price>0).sort((a,b)=>a.time-b.time);
  if(points.length<2)return '<span class="gb-chart-empty">暂无走势</span>';
  const lo=Math.min(...points.map(p=>p.price)),hi=Math.max(...points.map(p=>p.price)),span=hi-lo;
  const x=p=>3+(p.time-points[0].time)/(points.at(-1).time-points[0].time||1)*194;
  const y=p=>span>0?3+(hi-p.price)/span*28:17;
  const path=points.map((p,i)=>(i?'L':'M')+x(p).toFixed(2)+','+y(p).toFixed(2)).join(' ');
  const area=path+'L'+x(points.at(-1)).toFixed(2)+',34L3,34Z';
  return `<svg class="gb-spark" viewBox="0 0 200 34" preserveAspectRatio="none" role="img" aria-label="${esc(item.name)}近一月日线走势"><path d="${area}" fill="currentColor" opacity=".07"/><path d="${path}" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${x(points.at(-1)).toFixed(2)}" cy="${y(points.at(-1)).toFixed(2)}" r="1.8" fill="currentColor"/></svg>`;
}

/** Dashboard replacement for the former transaction/schedule chart. */
export function mountMarketBrief(host,{api,onSelect,eventsHost=null}={}) {
  ensureStyle();
  const grid=document.createElement('div');
  grid.className='gb-index-grid';
  const events=eventsHost||document.createElement('div');
  host.replaceChildren(grid);
  if(!eventsHost)host.append(events);
  events.innerHTML='<div class="gb-news-head"><h3>重要事件</h3><div class="gb-news-tabs" role="group" aria-label="重要事件类型"><button type="button" data-brief-view="upcoming">接下来</button><button type="button" data-brief-view="news">已公布</button></div></div><div class="gb-news-list"></div><small class="gb-source-note" hidden>缓存内容，等待更新</small>';
  const tabs=events.querySelector('.gb-news-tabs'),list=events.querySelector('.gb-news-list'),source=events.querySelector('.gb-source-note');
  let closed=false,busy=false,lastRadar=0,lastNews=0,radar=null,news=null,radarError=false,newsError=false,newsView=rememberedBriefView;
  let newsMotion;
  const paintRadar=()=>{
    if(closed||!host.isConnected)return;
    const focus=document.activeElement,focusKey=grid.contains(focus)?focus.dataset.gbKey:null;
    const items=radar?.items||[];
    const rows=items.map(x=>`<button class="gb-index" type="button" data-gb-key="${esc(x.key)}" title="${esc(x.description||x.name)}${x.stale?' · 缓存报价':''}"><span class="gb-index-name">${esc(x.name)}<small>${esc(x.quoteLabel||(x.terminal?.symbol==='GOVT'?'ETF':''))}</small></span><span class="gb-index-quote"><b class="${x.changePct>0?'ir-chg-up':x.changePct<0?'ir-chg-down':''}">${priceText(x.price)}</b><em class="${x.changePct>0?'ir-chg-up':x.changePct<0?'ir-chg-down':''}">${pctText(x.changePct)}${x.stale?' · 缓存':''}</em></span><span class="gb-chart ${x.changePct>0?'ir-chg-up':x.changePct<0?'ir-chg-down':''}">${marketSparkline(x)}</span></button>`).join('');
    grid.innerHTML=rows||`<p class="gb-empty">${radarError?'指数暂不可用，稍后重试':'正在读取指数…'}</p>`;
    if(focusKey)[...grid.querySelectorAll('[data-gb-key]')].find(button=>button.dataset.gbKey===focusKey)?.focus({preventScroll:true});
  };
  const paintNews=()=>{
    if(closed||!events.isConnected)return;
    const calendar=(news?.upcoming||[]).filter(x=>x.dayOnly||Date.parse(x.scheduledAt)>Date.now()).slice(0,3);
    const released=(news?.released||[]).slice(0,3);
    const selected=newsView==='upcoming'?calendar:released;
    list.innerHTML=selected.map(n=>'<article class="gb-economic-compact"><div><time>'+esc(n.dayOnly?n.dateLabel:fmtTime(n.scheduledAt))+'</time><strong>'+esc(n.title)+'</strong></div><dl><div><dt>预期</dt><dd>'+esc(n.forecast??'—')+'</dd></div><div><dt>公布</dt><dd class="'+(n.actual!=null?'gb-actual':'')+'">'+esc(n.actual??(newsView==='upcoming'?'待公布':'待更新'))+'</dd></div><div><dt>前值</dt><dd>'+esc(n.previous??'—')+'</dd></div></dl></article>').join('')||'<p class="gb-empty">'+(news?(newsView==='upcoming'?(news.calendarAvailable===false?'日程暂不可用':'近期暂无关键数据安排'):(news.releasedAvailable===false?'公布数据暂不可用':'近期暂无已公布的关键数据')):newsError?'数据暂不可用':'正在读取经济数据…')+'</p>';
    for(const button of tabs.querySelectorAll('[data-brief-view]'))button.setAttribute('aria-pressed',String(button.dataset.briefView===newsView));
    source.hidden=!news?.stale;
  };
  grid.addEventListener('click',event=>{
    const key=event.target.closest?.('[data-gb-key]')?.dataset.gbKey;
    const item=key&&radar?.items?.find(x=>x.key===key);
    if(item?.terminal)onSelect?.({...item.terminal,name:item.name});
  });
  tabs.addEventListener('click',event=>{
    const view=event.target.closest?.('[data-brief-view]')?.dataset.briefView;
    if(!view||view===newsView)return;
    rememberedBriefView=newsView=view;
    const opacity=newsMotion?Number(getComputedStyle(list).opacity):.55;
    newsMotion?.cancel();
    paintNews();
    if(event.detail&&document.documentElement.dataset.motion==='on'){
      newsMotion=list.animate?.([{opacity},{opacity:1}],{duration:155,easing:'cubic-bezier(.23,1,.32,1)'});
      if(newsMotion)newsMotion.onfinish=()=>{newsMotion=null;};
    }else newsMotion=null;
  });
  const update=async()=>{
    if(closed||document.hidden||busy)return;
    busy=true;
    const now=Date.now(),jobs=[];
    if(!radar||now-lastRadar>=RADAR_INTERVAL)jobs.push(sharedMarketSnapshot(api,'/api/market/radar').then(data=>{if(!closed){radar=data;radarError=false;lastRadar=Date.now();paintRadar();}}).catch(()=>{if(!closed&&!radar){radarError=true;paintRadar();}}));
    if(!news||now-lastNews>=NEWS_INTERVAL)jobs.push(sharedMarketSnapshot(api,'/api/market/news').then(data=>{if(!closed){news=data;newsError=false;lastNews=Date.now();paintNews();}}).catch(()=>{if(!closed&&!news){newsError=true;paintNews();}}));
    await Promise.all(jobs);busy=false;
  };
  paintRadar();paintNews();update();
  const timer=setInterval(update,RADAR_INTERVAL),visible=()=>{if(!document.hidden)update();};
  document.addEventListener('visibilitychange',visible);
  return {destroy(){closed=true;newsMotion?.cancel();clearInterval(timer);document.removeEventListener('visibilitychange',visible);}};
}
