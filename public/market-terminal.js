import {CHART_INDEX_SYMBOLS,MARKET_INDEXES} from './market-indexes.js?v=wallet-charts-20261115-6';
// Self-hosted, lazy loaded chart workspace; no ledger writes or trading execution.
import {instrumentPrefs,readInstrumentPrefs} from './market-prefs.js?v=wallet-charts-20261115-6';
import {openCandleStream,mergeLiveBar} from './market-live.js?v=recovery-1';
import {PERIODS,TOOLS,keyOf,validItem,safeDrawings,periodSpec,toBar,frameQueue,barUpdatePlan,refreshDelay,assetIdentity,shortName,reconcileLiveHistory,smoothZoom} from './market-terminal-state.js?v=terminal-motion-20261128-1';
import {PERIOD_GROUPS,periodAllowed} from './market-periods.js?v=20261101-okx';
import {attachInstrumentSearch} from './instrument-search.js?v=wallet-charts-20261115-6';
const STORE='market-terminal-v1', UP='#ff202f', DOWN='#00ff00';
const SOURCES=[['auto','自动'],['binance','币安'],['okx','OKX'],['kraken','Kraken'],['coinbase','Coinbase']];
const prices=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2}),precisePrices=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:4});
const clock=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
const BASE=[{market:'INDEX',symbol:'^NDX',name:'纳斯达克100'},{market:'INDEX',symbol:'^GSPC',name:'标普500'},
  {market:'CRYPTO',symbol:'BTC',name:'比特币'},{market:'CRYPTO',symbol:'ETH',name:'以太坊'}];
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number=n=>Number.isFinite(n)?(Math.abs(n)<10?precisePrices:prices).format(n):'—';
const paths={cursor:'M4 3l5 17 3-7 7-3L4 3Z',line:'M4 12h16',segment:'M4 19L20 5M3 18h2v2H3zM19 4h2v2h-2z',ray:'M4 18L20 4M3 17h2v2H3z',rect:'M4 5h16v14H4z',fib:'M4 5h16M4 10h12M4 15h16M4 20h12',undo:'M9 5L4 10l5 5M4 10h10a6 6 0 0 1 0 12',trash:'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7',list:'M4 5h16M4 12h16M4 19h16',full:'M9 3H3v6M15 3h6v6M3 15v6h6M21 15v6h-6',close:'M5 5l14 14M19 5L5 19',plus:'M12 4v16M4 12h16',refresh:'M20 7a9 9 0 1 0 1 8M20 3v5h-5',up:'M6 14l6-6 6 6',down:'M6 10l6 6 6-6',lock:'M6 10h12v11H6zM8 10V6a4 4 0 0 1 8 0v4',eye:'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12ZM9 12a3 3 0 1 0 6 0 3 3 0 0 0-6 0',image:'M4 4h16v16H4zM4 16l5-5 4 4 3-3 4 4M14 8h.01'};
const icon=name=>`<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]||paths.cursor}"/></svg>`;
const button=(act,label,glyph)=>`<button type="button" data-action="${act}" title="${label}" aria-label="${label}">${icon(glyph)}</button>`;
paths.indicators='M3 6h6m4 0h8M3 12h10m4 0h4M3 18h3m4 0h11M9 3v6M13 9v6M6 15v6';
paths.list='M3 4h18v16H3zM15 4v16';
const layoutIcon=n=>`<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="1"/>${n>1?'<path d="M12 3v18"/>':''}${n===3?'<path d="M12 12h9"/>':n===4?'<path d="M3 12h18"/>':''}</svg>`;
const assetIcon=item=>{const a=assetIdentity(item);return `<span class="mt-asset-icon mt-asset-${a.kind}" aria-hidden="true">${a.src?`<img src="${a.src}" width="24" height="24" alt="" loading="lazy" decoding="async">`:`<svg viewBox="0 0 32 32" width="24" height="24"><circle cx="16" cy="16" r="15" fill="currentColor"/><text x="16" y="20" text-anchor="middle" fill="white" font-size="${a.label.length>2?10:13}" font-family="system-ui" font-weight="650">${esc(a.label)}</text></svg>`}</span>`;};
const read=(key,fallback)=>{try{return JSON.parse(localStorage.getItem(key))??fallback;}catch{return fallback;}};
let enginePromise;
function library(){
  if(window.klinecharts)return Promise.resolve(window.klinecharts);
  return enginePromise||=new Promise((resolve,reject)=>{const s=document.createElement('script');s.src='./vendor/klinecharts-10.1.0.min.js';s.async=true;
    s.onload=()=>resolve(window.klinecharts);s.onerror=()=>{s.remove();enginePromise=null;reject(Error('图表引擎加载失败，请重试'));};document.head.append(s);});
}
const styleURL='./market-terminal.css?v=terminal-motion-20261128-1';
function ensureStyles(){
  if(document.querySelector('link[data-terminal-style]'))return;
  const link=document.createElement('link');link.rel='stylesheet';link.href=styleURL;link.dataset.terminalStyle='';document.head.append(link);
}
export function preload(){ensureStyles();return library();}
function mapHolding(p){
  if(p.market==='CN_FUND'&&/纳斯达克|纳指/.test(p.name||''))return BASE[0];
  if(p.market==='CN_FUND'&&/标普.*500/.test(p.name||''))return BASE[1];
  return {market:p.market,symbol:p.symbol,name:p.name||p.symbol};
}
export function attach(host,options){
  if(active&&active.session===options.session&&active.preview===!!options.preview){
    if(active.el.parentNode!==host)host.replaceChildren(active.el);
    active.update(options);active.resume();return;
  }
  detach();active=new Terminal(host,options);
}
let active;
export function pause(){active?.pause();}
export function detach(){active?.destroy();active=null;}
export function command(c){if(!active||active.paused)throw Error('请等待看盘加载');return active.command(c);}

class Terminal{
  constructor(host,options){
    this.embedded=options.paneIndex>0;this.paneIndex=options.paneIndex||0;this.storageKey=this.embedded?`${STORE}-pane${this.paneIndex}`:STORE;this.children=[];
    this.api=options.api;this.session=options.session;this.preview=!!options.preview;this.positions=options.positions||[];this.closed=false;this.seq=0;this.viewRestoring=false;
    const old=read('market-preferences',{}), saved=read(this.storageKey,{});
    this.saved=saved&&typeof saved==='object'&&!Array.isArray(saved)?saved:{};
    this.assetPrefs=readInstrumentPrefs(this.saved.assetPrefs||read('market-asset-preferences',{}),old,old.views||{});
    this.selected=validItem(this.saved.selected)?this.saved.selected:validItem(options.initialItem)?options.initialItem:validItem(old.selected)?old.selected:BASE[0];
    this.custom=read('market-watchlist',[]);if(!Array.isArray(this.custom))this.custom=[];this.custom=this.custom.filter(validItem).slice(0,30);
    const hidden=read('market-hidden',[]);this.hidden=new Set(Array.isArray(hidden)?hidden.filter(x=>typeof x==='string').slice(0,100):[]);this.order=Array.isArray(old.order)?old.order.filter(x=>typeof x==='string').slice(0,100):[];
    this.side=!this.embedded&&(typeof this.saved.side==='boolean'?this.saved.side:window.innerWidth>720);this.full=false;this.search='';this.restorePrefs();
    this.redUp=this.saved.redUp!==false;this.favorites=Array.isArray(this.saved.favorites)?this.saved.favorites.filter(k=>PERIODS.some(([p])=>p===k)).slice(0,4):['1m','1h'];
    this.sideWidth=Math.max(110,Math.min(300,Number(this.saved.sideWidth)||144));this.chartCount=!this.embedded&&[1,2,3,4].includes(this.saved.chartCount)?this.saved.chartCount:1;
    ensureStyles();
    this.el=document.createElement('section');this.el.className='mt-terminal';this.el.setAttribute('aria-label','行情看盘');
    this.el.innerHTML=`<header class="mt-header"><div class="mt-instrument"><span data-asset-icon></span><div><h2 data-title></h2><span data-code></span></div></div><div class="mt-quote"><strong data-price>—</strong><span data-change>等待行情</span></div><div class="mt-actions">${button('add','添加自选','plus')}${button('refresh','刷新行情','refresh')}${button('sidebar','持仓与自选','list')}${button('fullscreen','纯图全屏','full')}</div></header>
      <div class="mt-work"><main class="mt-main"><div class="mt-toolbar"><div class="mt-periods" role="group" aria-label="K线周期"></div><details class="mt-settings"><summary title="指标与设置" aria-label="指标与设置">${icon('indicators')}</summary><div class="mt-settings-body"><fieldset><legend>EMA 均线</legend>${[20,50,100,200].map(n=>`<label><input type="checkbox" data-ema="${n}">EMA ${n}</label>`).join('')}</fieldset><fieldset><legend>副图</legend>${['VOL','MACD','RSI','BOLL'].map(n=>`<label><input type="checkbox" data-indicator="${n}">${{VOL:'成交量',MACD:'MACD',RSI:'RSI',BOLL:'布林带'}[n]}</label>`).join('')}</fieldset><label><input type="checkbox" data-setting="line">价格线模式</label><label><input type="checkbox" data-setting="log">对数坐标</label><p>每个标的独立保存到本设备。场外基金仅显示日净值。</p></div></details></div>
      <div class="mt-stage"><nav class="mt-drawbar" aria-label="画线工具">${button('cursor','取消画线 · Esc','cursor')}${TOOLS.map((n,i)=>button('draw:'+n,['水平线','趋势线','射线','矩形','斐波那契'][i],['line','segment','ray','rect','fib'][i])).join('')}<hr>${button('undo','撤销最后一条画线','undo')}${button('hide','显示或隐藏画线','eye')}${button('lock','锁定或解锁画线','lock')}${button('delete','删除选中画线','trash')}${button('clear','清空当前标的画线','close')}${button('screenshot','保存图表图片','image')}</nav>
      <div class="mt-plot"><div class="mt-legend" data-legend></div><div class="mt-canvas" tabindex="0" role="img" aria-label="可拖动缩放的行情图，长按查看十字光标"></div><div class="mt-chart-strip"><span data-status role="status"></span><div class="mt-axis-controls"><button data-action="auto-y" title="自动适配价格轴" aria-label="自动适配价格轴" aria-pressed="true">A</button><button data-action="log-y" title="对数坐标" aria-label="对数坐标" aria-pressed="false">L</button></div></div><div class="mt-loading" data-loading role="status">正在加载图表…</div></div></div>
      </main><aside class="mt-sidebar" aria-label="持仓与自选"><div class="mt-sidehead"><strong>持仓与自选</strong><span data-count></span></div><input class="mt-search" type="search" placeholder="搜索名称 / 代码" aria-label="搜索自选"><div class="mt-watchlist"></div><button data-action="restore" class="mt-restore">恢复已移除的持仓与默认标的</button><details class="mt-add"><summary>添加自选</summary><form><label>市场<select name="market"><option value="CRYPTO">加密货币</option><option value="INDEX">指数</option><option value="US_STOCK">美股</option><option value="CN_STOCK">A股</option><option value="HK_STOCK">港股</option><option value="CN_FUND">场外基金</option></select></label><label>代码<input name="symbol" required maxlength="20" placeholder="BTC / AAPL / 600519"></label><label>名称<input name="name" maxlength="40" placeholder="选填"></label><button type="submit">加入自选</button><p>支持环球指数中的上证、沪深300、美元指数、纳指和标普。移除自选不会删除真实持仓。</p></form></details><p class="mt-help">滚轮缩放，拖动查看历史；拖动右侧价格轴调整高度。纳指、标普基金合并查看基准指数，与基金成交净值不同。</p></aside></div>
      <div class="mt-focus-controls">${button('fullscreen','退出全屏 · Esc','close')}</div>`;
    host.replaceChildren(this.el);
    const oldAdd=this.el.querySelector('.mt-add');this.addDialog=document.createElement('dialog');this.addDialog.className='mt-add mt-add-dialog';this.addDialog.setAttribute('aria-label','添加自选');
    this.addDialog.innerHTML=`<div class="mt-dialog-head"><h3>添加自选</h3>${button('close-add','关闭添加自选','close')}</div>`;this.addDialog.append(oldAdd.querySelector('form'));this.addDialog.querySelector('form').insertAdjacentHTML('beforeend','<p data-add-error role="alert"></p>');oldAdd.remove();this.el.append(this.addDialog);
    const addForm=this.addDialog.querySelector('form'),code=addForm.elements.symbol;code.maxLength=80;code.placeholder='名称、简称或代码，例如 比特币 / 纳指 / AAPL';
    this.addSearch=attachInstrumentSearch(code,{api:this.preview?null:this.api,market:()=>addForm.elements.market.value,local:()=>this.list(),onPick:item=>{addForm.elements.market.value=item.market;addForm.elements.symbol.value=item.symbol;addForm.elements.name.value=item.name;this.addDialog.querySelector('[data-add-error]').textContent='';}});
    addForm.elements.market.addEventListener('change',()=>this.addSearch.refresh());
    if(this.embedded){this.el.classList.add('mt-embedded');this.el.querySelector('.mt-header').insertAdjacentHTML('afterbegin',`<span class="mt-pane-number">图${this.paneIndex+1}</span><select class="mt-pane-symbol" aria-label="图${this.paneIndex+1}标的"></select>${button('tools','显示画线工具','cursor')}`);const style=document.createElement('link');style.rel='stylesheet';style.href=styleURL;host.prepend(style);}
    else{
      this.el.querySelector('.mt-actions').insertAdjacentHTML('afterbegin',`<label class="mt-layout-control" title="图表布局"><span class="mt-layout-glyph">${layoutIcon(this.chartCount)}</span><select data-chart-count aria-label="图表数量">${[1,2,3,4].map(n=>`<option value="${n}">${n}图</option>`).join('')}</select></label>`);
      const stage=this.el.querySelector('.mt-stage'),plot=this.el.querySelector('.mt-plot');this.panels=document.createElement('div');this.panels.className='mt-panels';stage.append(this.panels);this.panels.append(plot);plot.insertAdjacentHTML('afterbegin','<div class="mt-panel-label" data-panel-label></div>');
      this.el.insertAdjacentHTML('beforeend','<div class="mt-sidebar-resize" role="separator" tabindex="0" aria-label="调整自选栏宽度" aria-orientation="vertical" aria-valuemin="110" aria-valuemax="300"></div><div class="mt-height-resize" role="separator" tabindex="0" aria-label="调整图表高度" aria-orientation="horizontal" aria-valuemin="400" aria-valuemax="1200"></div>');
    }
    this.el.querySelector('.mt-settings-body').insertAdjacentHTML('beforeend','<label><input type="checkbox" data-red-up>红涨绿跌</label><p><span data-save>本设备自动保存</span> · <a href="https://github.com/klinecharts/KLineChart" target="_blank" rel="noopener noreferrer">KLineChart</a></p>');
    this.el.insertAdjacentHTML('beforeend',`<div class="mt-telemetry"><details class="mt-source-menu"><summary aria-label="选择行情来源" title="选择来源并查看服务器到各源的HTTP实测耗时"><span data-latency>接口延迟 — ms</span><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></summary><div class="mt-source-options"><header><strong>行情来源</strong><button data-action="probe-sources" aria-label="重新测速" title="重新测速">${icon('refresh')}</button></header><div data-source-options></div><p data-source-note>服务端 HTTP 耗时 · 非推送延迟</p></div></details>${this.embedded?'':'<time data-clock></time>'}</div>`);
    if(!this.embedded){this.tick=()=>{if(!document.hidden)this.el.querySelector('[data-clock]').textContent=clock.format(Date.now())+' UTC+8';};this.tick();}
    this.el.querySelector('.mt-telemetry').insertAdjacentHTML('afterbegin','<span data-plain-latency title="最近一次图表接口完整响应耗时，非推送延迟">接口延迟 — ms</span>');
    this.paint();this.bind();
    this.canvas=this.el.querySelector('.mt-canvas');
    this.resizeFrame=frameQueue(()=>{if(!this.paused){this.chart?.resize();this.applyStyles();}});
    this.observer=new ResizeObserver(([entry])=>{
      const {width,height}=entry.contentRect;
      if(!width||!height||this.observedWidth===width&&this.observedHeight===height)return;
      this.observedWidth=width;this.observedHeight=height;this.resizeFrame.push();
    });
    this.quoteFrame=frameQueue(b=>this.paintBar(b));this.liveFrame=frameQueue(b=>{if(this.closed||this.paused||!this.chart||!this.data)return;this.pushBar?.(toBar(b));this.paintQuote(b);if(!this.hoverBar)this.paintBar(b);});
    this.wheelZoom=smoothZoom((scale,point)=>{if(!this.closed&&!this.paused)this.chart?.zoomAtCoordinate(scale,point,0);},{reduced:()=>(document.documentElement.dataset.motion??(matchMedia('(prefers-reduced-motion: reduce)').matches?'off':'on'))==='off'});
    this.themeObserver=new MutationObserver(()=>this.refreshAppearance());
    if(!this.embedded){this.setChartCount(this.chartCount,false);this.bindResize();}
    this.startActivity();
    this.load();
  }
  refreshAppearance(){
    const motion=document.documentElement.dataset.motion;
    if(this.el.dataset.motion!==motion)this.el.dataset.motion=motion;
    this.applyStyles();
  }
  startActivity(){
    this.observer.observe(this.canvas);
    this.refreshAppearance();
    this.themeObserver.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme','data-motion']});
    if(this.tick&&!this.clockTimer)this.clockTimer=setInterval(this.tick,1000);
    if(!this.preview&&!this.timer)this.timer=setInterval(()=>{
      if(document.hidden||navigator.onLine===false)return;
      const repair=this.repairPending||(this.selected.market==='CRYPTO'&&this.liveState==='live'&&Date.now()-this.loadedAt>=60000);
      if(repair||this.liveState!=='live'||this.selected.market!=='CRYPTO')this.load(!!repair);
    },5000);
  }
  pause(){
    if(this.closed||this.paused)return;
    this.paused=true;
    this.children.forEach(({terminal})=>terminal.pause());
    if(this.addDialog.open)this.addDialog.close();
    this.wheelZoom.cancel();this.cancelDrawing();this.snapshot();
    const view=this.sessionView,last=this.chart?.getDataList().at(-1);
    this.resetOnResume=!!(view&&(view.space!==7||view.offset!==36||view.end!==last?.timestamp));
    this.sessionView=null;this.hoverBar=null;
    clearInterval(this.timer);clearInterval(this.clockTimer);this.timer=null;this.clockTimer=null;
    cancelAnimationFrame(this.resumeFrame);cancelAnimationFrame(this.paneFrame);this.paneFrame=0;
    this.resizeQueues?.forEach(queue=>queue.cancel());
    this.seq++;this.busy=false;this.abort?.abort();
    this.sourceAbort?.abort();this.sourceChecking=false;
    this.stopLive();this.quoteFrame.cancel();this.resizeFrame.cancel();
    this.observer.disconnect();this.themeObserver.disconnect();
    this.full=false;document.body.classList.remove('market-expanded-open','mt-resizing');
  }
  resume(){
    if(!this.paused||this.closed)return;
    this.paused=false;
    this.children.forEach(({terminal})=>terminal.resume());
    this.startActivity();this.tick?.();this.queuePanes();
    this.el.classList.remove('mt-full');
    this.el.querySelector('[data-action="fullscreen"]').setAttribute('aria-pressed','false');
    if(this.data){
      this.status('恢复行情 · 保留上次数据');
      this.paintBar(this.data.bars.at(-1));
    }
    this.resumeFrame=requestAnimationFrame(()=>{
      if(this.closed||this.paused)return;
      if(this.resetOnResume&&this.chart)this.restoreView();
      this.resetOnResume=false;
      this.applyStyles();
      if(!this.sourceSwitch)this.startLive();
      this.load(!!(this.repairPending||this.sourceSwitch));
    });
  }
  prefs(){return this.assetPrefs[keyOf(this.selected)]||instrumentPrefs({},this.selected.market);}
  restorePrefs(){const p=this.prefs();this.interval=p.interval;this.emas=p.emas;this.line=p.line;this.log=p.log;this.vol=p.showVolume;
    this.sourceAbort?.abort();this.sourceAbort=null;this.sourceChecking=false;this.sourceResults=null;this.sourceCheckedAt=0;this.sourceSignature=null;this.sourceSwitch=false;this.sourceError=false;
    const menu=this.el?.querySelector('.mt-source-menu');if(menu)menu.open=false;
    const s=this.saved[keyOf(this.selected)]||{};this.autoY=s.autoY!==false;this.frozenRange=null;this.extra=Array.isArray(s.extra)?s.extra.filter(x=>['MACD','RSI','BOLL'].includes(x)):[];this.drawings=safeDrawings(s.drawings);
    this.sourceMode=SOURCES.some(([key])=>key===s.sourceMode)?s.sourceMode:this.selected.market==='CRYPTO'&&['BTC','ETH'].includes(this.selected.symbol)?'binance':'auto';
    if(!s.drawings)this.drawings=p.lines.map(value=>({name:'horizontalStraightLine',points:[{timestamp:Date.now(),value}],visible:true,lock:false}));
  }
  list(){const rank=new Map(this.order.map((k,i)=>[k,i]));return [...new Map([...this.positions.filter(p=>p.hasPosition).map(mapHolding),...BASE,...this.custom].filter(validItem).map(p=>[keyOf(p),p])).values()]
    .filter(p=>!this.hidden.has(keyOf(p))).sort((a,b)=>(rank.get(keyOf(a))??999)-(rank.get(keyOf(b))??999));}
  paint(){
    const $=s=>this.el.querySelector(s);$('[data-title]').textContent=shortName(this.selected);$('[data-title]').title=this.selected.name||this.selected.symbol;
    if(!this.embedded)$('[data-panel-label]').textContent=`图1 · ${shortName(this.selected)}`;
    const identity=keyOf(this.selected);if(this.iconIdentity!==identity){$('[data-asset-icon]').innerHTML=assetIcon(this.selected);this.iconIdentity=identity;}
    const currency=this.data?.currency||(this.selected.market==='CN_FUND'?'CNY':this.selected.market==='CRYPTO'&&['binance','okx'].includes(this.sourceMode)?'USDT':'USD');
    const pair=this.selected.market==='CRYPTO'?this.selected.symbol+currency:this.selected.symbol;
    if(this.selected.market==='CRYPTO')$('[data-title]').textContent=pair;
    $('[data-code]').textContent=`${pair} · ${this.data?.source||''}${this.selected.market==='CN_FUND'?' · 日净值':''}`;
    $('.mt-source-menu').hidden=this.selected.market!=='CRYPTO';$('[data-plain-latency]').hidden=this.selected.market==='CRYPTO';this.paintSources();
    this.paintPeriods();
    this.el.classList.toggle('mt-side-closed',!this.side);this.el.classList.toggle('mt-full',this.full);
    $('[data-action="sidebar"]').setAttribute('aria-expanded',String(this.side));$('[data-action="fullscreen"]').setAttribute('aria-pressed',String(this.full));
    $('[data-action="sidebar"]').title=this.side?'收起自选栏':'展开自选栏';
    this.el.querySelectorAll('[data-ema]').forEach(e=>e.checked=this.emas.includes(+e.dataset.ema));
    this.el.querySelectorAll('[data-indicator]').forEach(e=>{e.checked=e.dataset.indicator==='VOL'?this.vol:this.extra.includes(e.dataset.indicator);e.disabled=this.selected.market==='CN_FUND'&&e.dataset.indicator==='VOL';});
    this.el.querySelectorAll('[data-setting]').forEach(e=>e.checked=this[e.dataset.setting]);$('[data-red-up]').checked=this.redUp;
    this.paintAxes();
    if(!this.embedded){$('[data-chart-count]').value=String(this.chartCount);this.el.style.setProperty('--mt-sidebar-width',this.sideWidth+'px');if(Number.isFinite(this.saved.chartHeight))this.el.style.setProperty('--mt-work-height',Math.max(400,Math.min(1200,this.saved.chartHeight))+'px');const splitter=$('.mt-sidebar-resize');splitter.setAttribute('aria-valuenow',String(this.sideWidth));splitter.hidden=!this.side;}
    this.paintList();
  }
  paintPeriods(){
    const signature=JSON.stringify([this.interval,this.selected.market,this.favorites]);if(this.periodSignature===signature)return;this.periodSignature=signature;
    const disabled=k=>!periodAllowed(this.selected.market,k),label=k=>PERIODS.find(([p])=>p===k)?.[1]||k;
    this.el.querySelector('.mt-periods').innerHTML=this.favorites.map(k=>`<button data-period="${k}" aria-pressed="${k===this.interval}" ${disabled(k)?'disabled':''}>${esc(label(k))}</button>`).join('')+`<details class="mt-time-menu"><summary aria-label="选择K线周期">${esc(label(this.interval))}<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></summary><div class="mt-time-options">${PERIOD_GROUPS.map(g=>`<section><h4>${esc(g.label)}</h4>${g.keys.map(k=>`<div><button data-period="${k}" aria-pressed="${k===this.interval}" ${disabled(k)?'disabled title="该市场不提供此周期"':''}>${esc(label(k))}</button><button data-favorite="${k}" class="mt-star ${this.favorites.includes(k)?'on':''}" aria-label="收藏${esc(label(k))}" aria-pressed="${this.favorites.includes(k)}"><svg viewBox="0 0 20 20" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="m10 2 2.5 5 5.5.8-4 3.9.9 5.5L10 14.6l-4.9 2.6.9-5.5-4-3.9L7.5 7Z"/></svg></button></div>`).join('')}</section>`).join('')}</div></details>`;
  }
  paintList(){const items=this.list();
    const filtered=items.filter(p=>`${p.name} ${p.symbol}`.toLowerCase().includes(this.search));
    const signature=JSON.stringify([items.map(p=>[keyOf(p),p.name]),this.search,keyOf(this.selected),this.hidden.size]);if(signature===this.listSignature)return;this.listSignature=signature;
    if(this.embedded){const choices=items;this.el.querySelector('.mt-pane-symbol').innerHTML=choices.map(p=>`<option value="${esc(keyOf(p))}" ${keyOf(p)===keyOf(this.selected)?'selected':''}>${esc(shortName(p))}</option>`).join('');return;}
    this.el.querySelector('.mt-sidehead [data-count]').textContent=`${items.length} 个`;
    this.el.querySelector('.mt-watchlist').innerHTML=filtered.map(p=>`<div class="mt-watch ${keyOf(p)===keyOf(this.selected)?'mt-selected':''}"><button data-select="${esc(keyOf(p))}" title="${esc(p.name)} · ${esc(p.symbol)}" aria-pressed="${keyOf(p)===keyOf(this.selected)}">${assetIcon(p)}<span class="mt-watch-copy"><strong>${esc(shortName(p))}</strong><small>${esc(shortName(p)===p.symbol?({CRYPTO:'加密',US_STOCK:'美股',CN_STOCK:'A股',HK_STOCK:'港股'})[p.market]||p.symbol:p.symbol)}</small></span></button><div class="mt-watch-actions">${[['up','上移'],['down','下移'],['close','移除']].map(([g,label],i)=>`<button data-watch="${esc(keyOf(p))}" data-op="${i}" title="${label}" aria-label="${label}${esc(p.name)}" ${i===0&&items.indexOf(p)===0||i===1&&items.indexOf(p)===items.length-1?'disabled':''}>${icon(g)}</button>`).join('')}</div></div>`).join('')||'<p class="mt-no-results">没有匹配的自选</p>';
    this.children.forEach(({terminal})=>{terminal.custom=this.custom;terminal.hidden=new Set(this.hidden);terminal.order=this.order;terminal.paintList();});
    this.el.querySelector('[data-action="restore"]').hidden=this.hidden.size===0;
  }
  paintSources(){
    const node=this.el.querySelector('[data-source-options]');if(!node)return;
    const sources=this.sourceResults?.sources||[];
    const signature=JSON.stringify([this.sourceMode,this.sourceChecking,sources]);if(signature===this.sourceSignature)return;this.sourceSignature=signature;
    node.innerHTML=SOURCES.map(([key,label])=>{const status=sources.find(s=>s.provider===key),value=key==='auto'?'故障自动切换':this.preview?'预览 · 不测速':status?status.available?`${status.latencyMs} ms`:status.supported?'不可用':'不支持':this.sourceChecking?'测速中…':'— ms';
      return `<button type="button" data-source="${key}" aria-pressed="${key===this.sourceMode}" ${status?.supported===false?'disabled':''}><span>${label}</span><small>${key==='auto'?'':key==='binance'||key==='okx'?'USDT':'USD'}</small><b>${esc(value)}</b></button>`;}).join('');
    this.el.querySelector('[data-source-note]').textContent=this.sourceError?'测速失败，可重试或直接选择来源':'服务端 HTTP 耗时 · 非推送延迟';
  }
  async probeSources(force=false){
    if(this.preview||this.selected.market!=='CRYPTO'||this.sourceChecking)return;
    const key=keyOf(this.selected)+':'+this.interval;
    if(!force&&key===this.sourceCheckKey&&Date.now()-(this.sourceCheckedAt||0)<30000)return;
    this.sourceAbort?.abort();const abort=new AbortController();this.sourceAbort=abort;const timer=setTimeout(()=>abort.abort(),6500);
    this.sourceChecking=true;this.sourceError=false;this.paintSources();
    try{const result=await this.api(`/api/market/sources?symbol=${encodeURIComponent(this.selected.symbol)}&interval=${this.interval}&fresh=${force?1:0}`,{signal:abort.signal});
      if(this.closed||abort.signal.aborted||key!==keyOf(this.selected)+':'+this.interval)return;
      this.sourceResults=result;this.sourceCheckKey=key;this.sourceCheckedAt=Date.now();
    }catch{if(!this.closed&&this.sourceAbort===abort)this.sourceError=true;}
    finally{clearTimeout(timer);if(!this.closed&&this.sourceAbort===abort){this.sourceChecking=false;this.paintSources();}}
  }
  selectSource(mode){
    if(!SOURCES.some(([key])=>key===mode)||this.selected.market!=='CRYPTO')return;
    this.snapshot();this.stopLive();this.abort?.abort();this.seq++;this.busy=false;this.failedSources?.clear();
    this.sourceMode=mode;this.sourceSwitch=true;this.repairPending=true;this.hoverBar=null;this.quoteFrame.cancel();this.persist();this.paintSources();
    this.el.querySelector('.mt-source-menu').open=false;this.el.querySelector('[data-latency]').textContent=`${SOURCES.find(([key])=>key===mode)[1]} · 切换中`;
    this.load(true);
  }
  status(s){if(!this.closed){const el=this.el.querySelector('[data-status]');el.title=s;
    const label=/失败|断开|离线|暂不可用|检查|核对|先点击|最多/.test(s)?s.split(' · ').slice(0,2).join(' · '):this.preview?'预览 · 非实时':this.data?.stale?'缓存 · 旧行情':this.data?.kind==='nav'?'官方净值':this.liveState==='live'?'实时 · '+this.data.source:this.data?.delayed?'延迟行情 · '+this.data.source:this.data?.source||s;
    if(el.textContent!==label)el.textContent=label;el.dataset.warning=String(/失败|断开|离线|暂不可用/.test(s));}}
  paintQuote(b){if(!b||this.closed)return;const price=this.el.querySelector('[data-price]'),text=number(b.close);if(price.textContent!==text)price.textContent=text;
    const delta=b.close-b.open,pct=b.open?delta/b.open*100:0,up=delta>=0;
    const change=this.el.querySelector('[data-change]');change.className=up?'mt-up':'mt-down';change.textContent=`${up?'+':''}${number(delta)} (${pct>=0?'+':''}${pct.toFixed(2)}%) · 本根`;
  }
  paintBar(b){if(!b||this.closed)return;this.paintQuote(this.data?.bars?.at(-1)||b);
    const delta=b.close-b.open,pct=b.open?delta/b.open*100:0,up=delta>=0;
    const host=this.el.querySelector('[data-legend]');if(!host.firstElementChild){host.innerHTML='<div class="mt-ohlc">'+['O','H','L','C'].map(k=>`<span>${k} <b></b></span>`).join('')+'<strong data-bar-change></strong></div><div class="mt-volume">Vol <b></b></div>';this.legendNumbers=[...host.querySelectorAll('b')];this.legendChange=host.querySelector('[data-bar-change]');host.lastElementChild.append(this.el.querySelector('[data-status]'));}
    const values=[b.open,b.high,b.low,b.close,b.volume];this.legendNumbers.forEach((e,i)=>{const value=number(values[i]);if(e.textContent!==value)e.textContent=value;});
    this.legendChange.className=up?'mt-up':'mt-down';this.legendChange.textContent=`${up?'+':''}${number(delta)} (${pct>=0?'+':''}${pct.toFixed(2)}%)`;
  }
  paintAxes(){this.el.querySelector('[data-action="auto-y"]').setAttribute('aria-pressed',String(this.autoY));this.el.querySelector('[data-action="log-y"]').setAttribute('aria-pressed',String(this.log));}
  applyAxis(){if(!this.chart)return;this.chart.overrideYAxis({paneId:'candle_pane',name:this.log?'logarithm':'normal',scrollZoomEnabled:!this.autoY,createRange:p=>this.autoY?p.defaultRange:(this.frozenRange||=p.defaultRange)});this.paintAxes();}
  workspace(){return this.saved[keyOf(this.selected)]||{};}
  persist(){if(this.closed)return;
    const old=this.assetPrefs[keyOf(this.selected)]||{};
    this.assetPrefs[keyOf(this.selected)]={...old,interval:this.interval,emas:this.emas,showVolume:this.vol,line:this.line,log:this.log,mode:'native'};
    const {views:discardedViews,...workspace}=this.workspace();
    this.saved[keyOf(this.selected)]={...workspace,autoY:this.autoY,extra:this.extra,drawings:this.drawings,sourceMode:this.sourceMode};this.saved.selected=this.selected;this.saved.side=this.side;this.saved.redUp=this.redUp;this.saved.favorites=this.favorites;this.saved.sideWidth=this.sideWidth;this.saved.chartCount=this.chartCount;
    if(this.embedded){this.saved.assetPrefs=this.assetPrefs;try{localStorage.setItem(this.storageKey,JSON.stringify(this.saved));this.el.querySelector('[data-save]').textContent='已保存';}catch{}return;}
    try{localStorage.setItem(this.storageKey,JSON.stringify(this.saved));localStorage.setItem('market-asset-preferences',JSON.stringify(this.assetPrefs));
      localStorage.setItem('market-watchlist',JSON.stringify(this.custom));localStorage.setItem('market-hidden',JSON.stringify([...this.hidden]));
      const legacy=read('market-preferences',{});localStorage.setItem('market-preferences',JSON.stringify({...legacy,order:this.order,selected:this.selected,expanded:false}));
      this.el.querySelector('[data-save]').textContent='已自动保存 · 本设备';
    }catch{this.el.querySelector('[data-save]').textContent='存储已满，设置未保存';}
  }
  saveView(immediate=true){if(!this.chart||this.viewRestoring)return;
    clearTimeout(this.saveTimer);if(!immediate){this.saveTimer=setTimeout(()=>this.saveView(),180);return;}
    const range=this.chart.getVisibleRange(),bars=this.chart.getDataList();
    // Transient only: preserve the current viewport during data repair, never on re-entry.
    this.sessionView={space:this.chart.getBarSpace().bar,end:bars[Math.max(0,Math.min(bars.length-1,range.to-1))]?.timestamp,offset:this.chart.getOffsetRightDistance()};
  }
  snapshot(){if(!this.chart)return;this.drawings=safeDrawings(this.chart.getOverlays().filter(o=>!o.isDrawing()));this.saveView();this.persist();}
  restoreView(){const s=this.sessionView;this.viewRestoring=true;
    if(s&&Number.isFinite(s.space)&&s.space>=1&&s.space<=100){this.chart.setBarSpace(s.space);if(Number.isFinite(s.offset))this.chart.setOffsetRightDistance(s.offset);if(Number.isFinite(s.end))this.chart.scrollToTimestamp(s.end,0);}
    else {this.chart.setBarSpace(7);this.chart.setOffsetRightDistance(36);this.chart.scrollToRealTime(0);}
    this.viewRestoring=false;
  }
  async load(force=false){
    if(this.closed||this.paused||this.busy||document.hidden)return;
    if(globalThis.navigator?.onLine===false){this.data?this.status('离线 · 保留最近行情与画线'):this.failure(Error('当前离线'));return;}
    if(!force&&this.data&&Date.now()-this.loadedAt<refreshDelay(this.selected.market))return;
    this.busy=true;const started=performance.now(),seq=++this.seq;this.abort?.abort();this.abort=new AbortController();const request=this.abort,timeout=setTimeout(()=>request.abort(),20000);
    if(!this.data){const loading=this.el.querySelector('[data-loading]');loading.hidden=false;if(loading.querySelector?.('button'))loading.textContent='正在加载行情…';}
    if(!this.data||force)this.status(this.data?'正在更新行情…':'正在加载行情…');
    try{
      this.failedSources||=new Map();for(const [source,until] of this.failedSources)if(Date.now()>=until)this.failedSources.delete(source);
      const avoid=[...this.failedSources.keys()];
      const fixed=this.sourceMode&&this.sourceMode!=='auto'?this.sourceMode:null;
      const pinned=this.selected.market==='CRYPTO'?(fixed||(!this.sourceSwitch&&!avoid.includes(this.data?.liveProvider)?this.data?.liveProvider:null)):null;
      const policy=this.selected.market==='CRYPTO'?`&avoid=${avoid.join(',')}${pinned?'&provider='+pinned:''}`:'';
      const [engine,d]=await Promise.all([this.K||library(),this.api(`/api/market/chart?market=${encodeURIComponent(this.selected.market)}&symbol=${encodeURIComponent(this.selected.symbol)}&interval=${this.interval}${policy}`,{signal:request.signal})]);
      this.K=engine;
      if(this.closed||seq!==this.seq)return;if(!d?.bars?.length)throw Error('行情源暂未返回K线数据');
      // A failed history repair must not tear down a healthy live stream.
      if(d.stale&&this.liveState==='live'&&this.data?.liveProvider===d.liveProvider){this.loadedAt=Date.now();this.repairPending=false;return;}
      this.requestMs=Math.round(performance.now()-started);const latency=this.el.querySelector('[data-latency]');latency.textContent=this.preview?'预览 · — ms':`${d.source} · ${this.requestMs} ms`;
      const plain=this.el.querySelector('[data-plain-latency]');if(plain)plain.textContent=this.preview?'预览 · — ms':`接口延迟 ${this.requestMs} ms`;
      const baseline=reconcileLiveHistory(this.data,d,this.liveState==='live',this.baseline);
      if(this.live&&(d.stale||this.data?.liveProvider!==d.liveProvider||this.data?.currency!==d.currency))this.stopLive();
      const previous=this.data;this.data=d;this.baseline=baseline;this.loadedAt=Date.now();this.repairPending=false;this.sourceSwitch=false;
      if(!this.chart)this.createChart();else{
        const old=previous?.bars||[],plan=previous?.source!==d.source||previous?.currency!==d.currency?'reset':barUpdatePlan(old,d.bars);
        if(plan==='tail'&&this.pushBar)d.bars.slice(old.length-1).forEach(b=>this.pushBar(toBar(b)));
        else if(plan!=='none'){this.saveView();this.chart.resetData();this.restoreView();}
      }
      this.paint();this.paintQuote(d.bars.at(-1));if(!this.hoverBar)this.paintBar(d.bars.at(-1));this.el.querySelector('[data-loading]').hidden=true;
      this.status(`${this.preview?'虚构行情 · 隔离预览（非实时）':d.stale?'缓存行情 · 更新失败':d.kind==='nav'?'官方日净值 · 无盘中成交量':d.delayed?'10秒自动更新 · 上游可能延迟':d.liveProvider?'正在连接实时推送 · 5秒轮询备用':'自动更新'} · ${d.source} · ${d.currency} · 最新 ${new Date(d.bars.at(-1).time*1000).toLocaleString('zh-CN')}${d.warning?' · '+d.warning:''}`);
      this.startLive();
    }catch(e){if(this.closed||seq!==this.seq)return;request.abort();this.failure(e);}finally{clearTimeout(timeout);if(seq===this.seq)this.busy=false;}
  }
  failure(e){this.status(`${this.data?'更新失败，保留已有图表':'图表加载失败'} · ${e.message}`);
    if(this.sourceSwitch)this.el.querySelector('[data-latency]').textContent=`${SOURCES.find(([key])=>key===this.sourceMode)?.[1]||'行情源'} · 连接失败`;
    const loading=this.el.querySelector('[data-loading]');loading.hidden=!!this.data;
    if(!this.data)loading.innerHTML='<strong>暂时无法读取图表</strong><p>检查网络后重试，不影响账本数据。</p><button data-action="refresh">重新加载</button>';
  }
  createChart(){const K=this.K,canvas=this.el.querySelector('.mt-canvas');
    if(!K.getSupportedOverlays().includes('rect'))K.registerOverlay({name:'rect',totalStep:3,needDefaultPointFigure:true,needDefaultXAxisFigure:true,needDefaultYAxisFigure:true,
      createPointFigures:({coordinates:c})=>c.length<2?[]:[{type:'rect',attrs:{x:Math.min(c[0].x,c[1].x),y:Math.min(c[0].y,c[1].y),width:Math.abs(c[1].x-c[0].x),height:Math.abs(c[1].y-c[0].y)},styles:{style:'stroke',color:'#4285f4',borderColor:'#4285f4',borderSize:1}}]});
    this.chart=K.init(canvas,{locale:'zh-CN',timezone:this.selected.market==='CN_FUND'?'UTC':'Asia/Shanghai'});this.styleKey=null;this.applyStyles();
    this.chart.setDataLoader({getBars:({type,callback})=>callback(type==='init'?this.data.bars.map(toBar):[],false),subscribeBar:({callback})=>{this.pushBar=callback;},unsubscribeBar:()=>{this.pushBar=null;}});
    this.chart.setSymbol({ticker:this.selected.symbol,pricePrecision:this.data.bars.at(-1).close<10?4:2,volumePrecision:2});this.chart.setPeriod(periodSpec(this.interval));
    this.syncIndicators();this.drawings.forEach(d=>this.chart.createOverlay(this.overlay(d)));this.restoreView();
    this.chart.subscribeAction('onCrosshairChange',p=>{const i=Number.isFinite(p.x)?this.chart.convertFromPixel({x:p.x},{paneId:'candle_pane'}).dataIndex:NaN;this.hoverBar=Number.isFinite(i)?this.chart.getDataList()[Math.round(i)]||null:null;this.quoteFrame.push(this.hoverBar||this.data.bars.at(-1));});
    for(const action of ['onZoom','onScroll'])this.chart.subscribeAction(action,()=>this.saveView(false));
  }
  applyStyles(){if(!this.chart)return;const styleKey=JSON.stringify([document.documentElement.dataset.theme,window.innerWidth<=720,this.line,this.log,this.data?.kind,this.redUp,this.embedded,this.chartCount]);if(this.styleKey===styleKey)return;this.styleKey=styleKey;
    const dark=document.documentElement.dataset.theme==='dark',ink=dark?'#a3acb8':'#596474',grid=dark?'#1d2229':'#edf0f3';
    const green=dark?DOWN:'#008000',up=this.redUp?UP:green,down=this.redUp?green:UP;this.el.style.setProperty('--mt-up',up);this.el.style.setProperty('--mt-down',down);
    this.chart.setStyles(dark?'dark':'light');this.chart.setStyles({grid:{show:false,horizontal:{show:false},vertical:{show:false}},
      candle:{type:this.line||this.data?.kind==='nav'?'area':'candle_solid',bar:{upColor:up,downColor:down,noChangeColor:ink,upBorderColor:up,downBorderColor:down,upWickColor:up,downWickColor:down},
        area:{lineColor:'#4285f4',lineSize:2,backgroundColor:'transparent',point:{animation:false}},tooltip:{showRule:'none'},priceMark:{last:{compareRule:'current_open',upColor:up,downColor:down,noChangeColor:ink,text:{size:10}}}},
      indicator:{tooltip:{showRule:'none',title:{size:10},legend:{size:10}},ohlc:{upColor:up,downColor:down,noChangeColor:ink},bars:[{upColor:up,downColor:down,noChangeColor:ink}],lines:[{color:'#f0a020'},{color:'#4285f4'},{color:'#a977e8'},{color:'#e45d9e'}]},
      xAxis:{tickText:{color:ink,size:10},axisLine:{show:false}},yAxis:{tickText:{color:ink,size:10},axisLine:{show:false}},separator:{color:grid,activeBackgroundColor:dark?'#30363d':'#e4e8ee'},
      crosshair:{horizontal:{text:{size:10}},vertical:{text:{size:10}}},
      overlay:{line:{color:'#4285f4',size:1},point:{color:'#4285f4',borderColor:dark?'#000':'#fff'}}});
    this.applyAxis();
  }
  syncIndicators(){if(!this.chart)return;
    const need=[...(this.emas.length?['EMA']:[]),...(this.vol&&this.data?.kind!=='nav'?['VOL']:[]),...this.extra];
    for(const i of this.chart.getIndicators())if(!need.includes(i.name))this.chart.removeIndicator({id:i.id});
    for(const name of need){const exists=this.chart.getIndicators({name})[0];const config={name,...(name==='EMA'?{calcParams:this.emas}:{}),...(['EMA','BOLL'].includes(name)?{paneId:'candle_pane'}:{})};
      if(exists)this.chart.overrideIndicator({...config,id:exists.id});else this.chart.createIndicator(config,true);
    }
  }
  overlay(d){return {...d,onDrawEnd:()=>{this.tool=null;this.snapshot();this.paintTool();return false;},onPressedMoveEnd:()=>{this.snapshot();return false;},onRemoved:()=>{queueMicrotask(()=>{if(!this.closed)this.snapshot();});return false;},onSelected:e=>{this.selectedDrawing=e.overlay.id;return false;}};}
  paintTool(){this.el.querySelectorAll('[data-action^="draw:"]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.action==='draw:'+this.tool)));}
  stopLive(){this.live?.close();this.live=null;this.liveState='off';this.baseline=null;this.liveFrame.cancel();}
  startLive(){if(this.closed||this.paused||this.preview||this.live||!this.data?.liveProvider||this.data.stale||document.hidden||globalThis.navigator?.onLine===false||this.selected.market!=='CRYPTO'||this.sourceMode&&this.sourceMode!=='auto'&&this.sourceMode!==this.data.liveProvider||(this.failedSources?.get(this.data.liveProvider)||0)>Date.now())return;
    this.live=openCandleStream({symbol:this.selected.symbol,interval:this.interval,provider:this.data.liveProvider,
      onUnavailable:source=>{if(this.closed)return;if(this.sourceMode&&this.sourceMode!=='auto'){this.status('推送暂不可用 · 固定来源重连中，或点击延迟切源');return;}this.failedSources||=new Map();this.failedSources.set(source,Date.now()+120000);this.stopLive();this.repairPending=true;queueMicrotask(()=>{if(!this.closed)this.load(true);});},
      onRecovered:()=>{this.repairPending=true;},
      onState:s=>{this.liveState=s;this.status(`${s==='live'?'实时推送 · 随行情更新':s==='fallback'?'推送暂不可用 · 5秒备用更新 · 自动恢复':'正在连接实时推送'} · ${this.data.source} · ${this.data.currency}`);},onBar:b=>{
      if(this.closed||!this.data)return false;const next=mergeLiveBar(this.data.bars,b,this.interval,this.baseline||this.data.liveBaseline,this.data.liveProvider);if(!next)return false;
      this.baseline=b;this.data.bars=next;this.liveFrame.push(next.at(-1));return true;
    }});
  }
  choose(item,period){this.wheelZoom?.cancel();this.snapshot();this.stopLive();this.quoteFrame.cancel();this.abort?.abort();this.seq++;this.busy=false;this.data=null;this.hoverBar=null;this.chart&&this.K.dispose(this.el.querySelector('.mt-canvas'));this.chart=null;this.styleKey=null;this.pushBar=null;this.selectedDrawing=null;this.tool=null;this.legendNumbers=null;
    this.sessionView=null;this.selected=item;this.restorePrefs();if(period&&periodAllowed(item.market,period))this.interval=period;if(!periodAllowed(item.market,this.interval))this.interval='1d';if(window.innerWidth<=720)this.side=false;this.persist();this.paint();this.paintTool();this.el.querySelector('[data-price]').textContent='—';this.el.querySelector('[data-change]').textContent='等待行情';this.el.querySelector('.mt-chart-strip').prepend(this.el.querySelector('[data-status]'));this.el.querySelector('[data-legend]').textContent='';this.load(true);
  }
  setChartCount(n,persist=true){
    if(this.embedded||![1,2,3,4].includes(n))return;this.chartCount=n;
    while(this.children.length>n-1){const old=this.children.pop();old.terminal.destroy();old.host.remove();}
    this.queuePanes();
    const toolbar=this.el.querySelector('.mt-toolbar');if(n>1)this.panels.firstElementChild.append(toolbar);else this.el.querySelector('.mt-main').insertBefore(toolbar,this.el.querySelector('.mt-stage'));
    this.panels.dataset.count=String(n);this.el.classList.toggle('mt-multi',n>1);this.el.querySelector('[data-chart-count]').value=String(n);this.el.querySelector('.mt-layout-glyph').innerHTML=layoutIcon(n);this.resizeFrame?.push();if(persist)this.persist();
  }
  queuePanes(){
    if(this.embedded||this.closed||this.paused||this.paneFrame||this.children.length>=this.chartCount-1)return;
    this.paneFrame=requestAnimationFrame(()=>{
      this.paneFrame=0;
      if(this.closed||this.paused||this.children.length>=this.chartCount-1)return;
      const index=this.children.length+1,host=document.createElement('div');host.className='mt-pane-host';host.dataset.pane=String(index+1);this.panels.append(host);const shadow=host.attachShadow({mode:'open'});
      const initial=[BASE[2],BASE[3],BASE[0],BASE[1]].filter(p=>keyOf(p)!==keyOf(this.selected))[index-1]||BASE[index];const terminal=new Terminal(shadow,{api:this.api,positions:this.positions,preview:this.preview,paneIndex:index,initialItem:initial});this.children.push({terminal,host});
      this.queuePanes();
    });
  }
  bindResize(){
    for(const [selector,vertical] of [['.mt-sidebar-resize',true],['.mt-height-resize',false]]){
      const splitter=this.el.querySelector(selector);let dragging=false,lastValue;
      const apply=value=>{const n=Math.round(Math.max(vertical?110:400,Math.min(vertical?300:1200,value)));if(vertical){this.sideWidth=n;this.el.style.setProperty('--mt-sidebar-width',n+'px');}else{this.saved.chartHeight=n;this.el.style.setProperty('--mt-work-height',n+'px');}splitter.setAttribute('aria-valuenow',String(n));};
      const frame=frameQueue(value=>apply(value));this.resizeQueues||=[];this.resizeQueues.push(frame);
      const end=()=>{if(!dragging)return;dragging=false;frame.cancel();if(Number.isFinite(lastValue))apply(lastValue);lastValue=undefined;document.body.classList.remove('mt-resizing');this.persist();};
      splitter.addEventListener('pointerdown',e=>{if(e.button!==0)return;dragging=true;splitter.setPointerCapture(e.pointerId);document.body.classList.add('mt-resizing');e.preventDefault();});
      splitter.addEventListener('pointermove',e=>{if(!dragging)return;const box=this.el.getBoundingClientRect();lastValue=vertical?box.right-e.clientX:e.clientY-this.el.querySelector('.mt-work').getBoundingClientRect().top;frame.push(lastValue);});
      for(const event of ['pointerup','pointercancel','lostpointercapture'])splitter.addEventListener(event,end);
      splitter.addEventListener('keydown',e=>{const directions=vertical?['ArrowLeft','ArrowRight']:['ArrowUp','ArrowDown'];if(!directions.includes(e.key)&&!['Home','End'].includes(e.key))return;e.preventDefault();const current=vertical?this.sideWidth:this.saved.chartHeight||this.el.querySelector('.mt-work').clientHeight;
        apply(e.key==='Home'?(vertical?110:400):e.key==='End'?(vertical?300:1200):current+(e.key===directions[0]?(vertical?8:-16):(vertical?-8:16)));this.persist();});
    }
  }
  fit(){if(!this.chart||!this.data)return;const w=this.chart.getSize('candle_pane','main')?.width||this.el.querySelector('.mt-canvas').clientWidth;
    this.chart.setBarSpace(Math.max(1,Math.min(30,(w-36)/this.data.bars.length)));this.chart.setOffsetRightDistance(24);this.chart.scrollToRealTime(0);
    this.autoY=true;this.frozenRange=null;this.applyAxis();this.saveView();
  }
  range(key){if(!this.chart)return;if(key==='all')return this.fit();const days={'1m':30,'3m':90,'1y':365,'5y':1826}[key];if(!days)return;
    const end=this.data.bars.at(-1).time,idx=this.data.bars.findIndex(b=>b.time>=end-days*86400),count=this.data.bars.length-Math.max(0,idx);
    const w=this.el.querySelector('.mt-canvas').clientWidth-90;this.chart.setBarSpace(Math.max(1,Math.min(100,w/count)));this.chart.scrollToRealTime(0);this.saveView();
  }
  bind(){
    this.el.querySelector('.mt-source-menu').addEventListener('toggle',e=>{if(e.target.open)this.probeSources();});
    this.click=e=>{const b=e.target.closest('button');if(!b)return;
      if(b.dataset.source){this.selectSource(b.dataset.source);return;}
      if(b.dataset.action==='probe-sources'){this.sourceCheckedAt=0;this.probeSources(true);return;}
      if(b.dataset.favorite){const k=b.dataset.favorite;this.favorites=this.favorites.includes(k)?this.favorites.filter(p=>p!==k):[...this.favorites.slice(-3),k];this.persist();this.paintPeriods();this.el.querySelector('.mt-time-menu').open=true;return;}
      if(b.dataset.period){this.el.querySelector('.mt-time-menu').open=false;this.choose(this.selected,b.dataset.period);return;}
      if(b.dataset.select){this.choose(this.list().find(p=>keyOf(p)===b.dataset.select));return;}
      if(b.dataset.watch){const items=this.list(),keys=items.map(keyOf),i=keys.indexOf(b.dataset.watch),op=+b.dataset.op;
        if(op===2){this.custom=this.custom.filter(p=>keyOf(p)!==b.dataset.watch);this.hidden.add(b.dataset.watch);}
        else{const j=i+(op===0?-1:1);if(j<0||j>=keys.length)return;[keys[i],keys[j]]=[keys[j],keys[i]];this.order=keys;}
        this.persist();this.paintList();return;}
      if(b.dataset.range){this.range(b.dataset.range);return;}
      const a=b.dataset.action;if(!a)return;
      if(a==='tools'){this.el.classList.toggle('mt-show-tools');this.resizeFrame.push();return;}
      if(a==='fullscreen'){this.full=!this.full;document.body.classList.toggle('market-expanded-open',this.full);this.paint();this.resizeFrame.push();return;}
      if(a==='sidebar'){this.side=!this.side;this.paint();this.resizeFrame.push();this.persist();return;}
      if(a==='add'){
        this.addDialog.querySelector('[data-add-error]').textContent='';
        if(!this.addDialog.open){
          this.addDialog.toggleAttribute('data-pointer-open',e.detail>0);
          this.addDialog.showModal();
        }
        this.addDialog.querySelector('[name=symbol]').focus();return;
      }
      if(a==='close-add'){this.addDialog.close();return;}
      if(a==='refresh'){if(this.K)this.load(true);else library().then(K=>{this.K=K;this.load(true);}).catch(e=>this.failure(e));return;}
      if(a==='restore'){this.hidden.clear();this.persist();this.paintList();return;}
      if(!this.chart)return;
      if(a==='fit')this.fit();
      if(a==='auto-y'){this.autoY=!this.autoY;this.frozenRange=null;this.applyAxis();this.persist();}
      if(a==='log-y'){this.log=!this.log;this.frozenRange=null;this.applyAxis();this.el.querySelector('[data-setting="log"]').checked=this.log;this.persist();}
      if(a.startsWith('draw:')){if(this.chart.getOverlays().length>=80){this.status('当前标的最多保存80条画线，请先删除部分画线');return;}this.cancelDrawing();this.tool=a.slice(5);this.chart.createOverlay(this.overlay({name:this.tool}));this.paintTool();}
      if(a==='cursor')this.cancelDrawing();
      if(a==='undo'){const all=this.chart.getOverlays();if(all.length)this.chart.removeOverlay({id:all.at(-1).id});this.snapshot();}
      if(a==='delete'){if(this.selectedDrawing)this.chart.removeOverlay({id:this.selectedDrawing});else this.status('先点击一条画线，再删除；也可撤销最后一条');this.snapshot();}
      if(a==='clear'&&confirm('清空当前标的的全部画线？其他标的不受影响。')){this.chart.removeOverlay();this.snapshot();}
      if(a==='hide'||a==='lock'){const all=this.chart.getOverlays(),flag=a==='hide'?'visible':'lock',value=a==='hide'?!all.some(o=>o.visible):!all.every(o=>o.lock);all.forEach(o=>this.chart.overrideOverlay({id:o.id,[flag]:value}));this.snapshot();}
      if(a==='screenshot'){const a=document.createElement('a');a.download=`${this.selected.symbol}-${this.interval}.png`;a.href=this.chart.getConvertPictureUrl(true,'png',document.documentElement.dataset.theme==='dark'?'#000':'#fff');a.click();}
    };this.el.addEventListener('click',this.click);
    this.el.addEventListener('change',e=>{const t=e.target;if(t.hasAttribute('data-chart-count')){this.setChartCount(+t.value);return;}if(t.matches('.mt-pane-symbol')){const item=this.list().find(p=>keyOf(p)===t.value);if(item)this.choose(item);return;}if(t.hasAttribute('data-red-up')){this.redUp=t.checked;this.applyStyles();this.persist();return;}if(t.dataset.ema){const p=+t.dataset.ema;this.emas=t.checked?[...this.emas,p].sort((a,b)=>a-b):this.emas.filter(n=>n!==p);}
      else if(t.dataset.indicator){const n=t.dataset.indicator;if(n==='VOL')this.vol=t.checked;else this.extra=t.checked?[...this.extra,n]:this.extra.filter(x=>x!==n);}
      else if(t.dataset.setting){this[t.dataset.setting]=t.checked;if(t.dataset.setting==='log')this.frozenRange=null;}else return;
      this.syncIndicators();this.applyStyles();this.paintAxes();this.persist();});
    const canvas=this.el.querySelector('.mt-canvas');this.wheel=e=>{if(!this.chart||this.tool||e.ctrlKey||e.metaKey||!e.deltaY||Math.abs(e.deltaX)>Math.abs(e.deltaY))return;
      const rect=canvas.getBoundingClientRect(),x=e.clientX-rect.left,y=e.clientY-rect.top,size=this.chart.getSize('candle_pane','main');if(!size||x<0||x>size.width||y<0)return;
      e.preventDefault();e.stopImmediatePropagation();const delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?rect.height:1);this.wheelZoom.push(-Math.max(-240,Math.min(240,delta))*.0015,{x,y});
    };canvas.addEventListener('wheel',this.wheel,{capture:true,passive:false});this.stopZoom=()=>this.wheelZoom.cancel();canvas.addEventListener('pointerdown',this.stopZoom,{capture:true});
    this.el.querySelector('.mt-search').addEventListener('input',e=>{this.search=e.target.value.trim().toLowerCase();this.paintList();});
    this.el.querySelector('form').addEventListener('submit',e=>{e.preventDefault();const f=new FormData(e.target),item={market:f.get('market'),symbol:String(f.get('symbol')).trim().toUpperCase(),name:String(f.get('name')).trim()||String(f.get('symbol')).trim().toUpperCase()};
      if(!this.validAdd(item)){this.addDialog.querySelector('[data-add-error]').textContent=this.el.querySelector('[data-status]').title;return;}if(!this.custom.some(p=>keyOf(p)===keyOf(item)))this.custom.push(item);this.hidden.delete(keyOf(item));this.search='';this.el.querySelector('.mt-search').value='';this.choose(item);e.target.reset();this.addDialog.close();});
    this.key=e=>{if(this.paused)return;if(e.key==='Escape'){const menu=this.el.querySelector('.mt-source-menu');if(menu.open){menu.open=false;menu.querySelector('summary').focus();return;}if(this.addDialog.open)return;this.cancelDrawing();if(this.full){this.full=false;document.body.classList.remove('market-expanded-open');this.paint();this.resizeFrame.push();}}};document.addEventListener('keydown',this.key);
    this.visibility=()=>{if(this.paused)return;if(document.hidden||navigator.onLine===false){this.wheelZoom.cancel();this.snapshot();this.stopLive();if(navigator.onLine===false)this.status('离线 · 保留最近行情与画线');}else{this.tick?.();this.load(true);this.startLive();}};
    document.addEventListener('visibilitychange',this.visibility);window.addEventListener('online',this.visibility);window.addEventListener('offline',this.visibility);
    this.pagehide=()=>{if(!this.paused)this.snapshot();};window.addEventListener('pagehide',this.pagehide);
  }
  cancelDrawing(){if(this.chart)this.chart.getOverlays().filter(o=>o.isDrawing()).forEach(o=>this.chart.removeOverlay({id:o.id}));this.tool=null;this.paintTool();}
  validAdd(item,adding=true){if(!validItem(item)||(['CN_FUND','CN_STOCK'].includes(item.market)&&!/^\d{6}$/.test(item.symbol))||(item.market==='HK_STOCK'&&!/^\d{1,5}$/.test(item.symbol))||(item.market==='INDEX'&&!CHART_INDEX_SYMBOLS.includes(item.symbol))){this.status('请核对市场和代码；请从环球指数选择或搜索指数名称');return false;}if(adding&&this.custom.length>=30&&!this.custom.some(p=>keyOf(p)===keyOf(item))){this.status('自选最多30个，请先移除一个');return false;}return true;}
  update(options){if(this.positions===options.positions)return;this.positions=options.positions||[];this.paintList();this.children.forEach(c=>c.terminal.update(options));}
  command(c){
    if(!['fullscreen','restore','mode','ema','volume','range','tool','select','add','remove','move'].includes(c.action))throw Error('不支持的看盘操作');
    if(c.interval&&!periodAllowed(c.market||this.selected.market,c.interval))throw Error('该标的不支持这个K线周期');
    if(c.action==='fullscreen'){if(this.full!==c.enabled)this.el.querySelector('[data-action="fullscreen"]').click();return;}
    if(c.action==='restore'){this.el.querySelector('[data-action="restore"]').click();return;}
    if(c.action==='mode'){if(c.value==='tv')throw Error('新版使用本站独立图表，请直接设置指标与画线。');return;}
    if(c.action==='ema'){const t=this.el.querySelector(`[data-ema="${Number(c.period)}"]`);if(t&&t.checked!==c.enabled)t.click();return;}
    if(c.action==='volume'){const t=this.el.querySelector('[data-indicator="VOL"]');if(t.checked!==c.enabled)t.click();return;}
    if(c.action==='range'){this.range(c.value);return;}
    if(c.action==='tool'){if(c.value==='auto'||c.value==='reset')this.fit();else if(c.value==='clear')this.el.querySelector('[data-action="clear"]').click();else{const t=this.el.querySelector(`[data-setting="${c.value==='log'?'log':'line'}"]`);if(t.checked!==c.enabled)t.click();}return;}
    if(c.action==='select'&&!c.symbol){if(c.interval&&periodAllowed(this.selected.market,c.interval))this.choose(this.selected,c.interval);return;}
    const item=this.list().find(p=>p.market===c.market&&p.symbol===c.symbol)||{market:c.market,symbol:c.symbol,name:c.name||MARKET_INDEXES.find(x=>x.terminal.market===c.market&&x.terminal.symbol===c.symbol)?.name||c.symbol};if(!this.validAdd(item,c.action==='add'))throw Error('请核对标的');
    if(c.action==='remove'){this.hidden.add(keyOf(item));this.persist();this.paintList();return;}
    if(c.action==='move'){const keys=this.list().map(keyOf),i=keys.indexOf(keyOf(item));if(i<0)return;const j=c.direction==='top'?0:Math.max(0,Math.min(keys.length-1,i+(c.direction===-1?-1:1)));keys.splice(i,1);keys.splice(j,0,keyOf(item));this.order=keys;this.persist();this.paintList();return;}
    if(c.action==='add'&&!this.custom.some(p=>keyOf(p)===keyOf(item)))this.custom.push(item);
    if(['select','add'].includes(c.action)){this.hidden.delete(keyOf(item));this.choose(item,c.interval);}
  }
  destroy(){if(this.addDialog.open)this.addDialog.close();this.children.forEach(c=>c.terminal.destroy());this.children=[];this.resizeQueues?.forEach(q=>q.cancel());this.wheelZoom.cancel();this.el.querySelector('.mt-canvas').removeEventListener('wheel',this.wheel,true);this.el.querySelector('.mt-canvas').removeEventListener('pointerdown',this.stopZoom,true);if(!this.paused)this.snapshot();this.closed=true;cancelAnimationFrame(this.resumeFrame);cancelAnimationFrame(this.paneFrame);clearInterval(this.timer);clearInterval(this.clockTimer);clearTimeout(this.saveTimer);this.seq++;this.abort?.abort();this.stopLive();this.quoteFrame.cancel();this.resizeFrame.cancel();this.observer.disconnect();this.themeObserver.disconnect();
    this.addSearch?.destroy();this.sourceAbort?.abort();document.removeEventListener('keydown',this.key);document.removeEventListener('visibilitychange',this.visibility);window.removeEventListener('online',this.visibility);window.removeEventListener('offline',this.visibility);window.removeEventListener('pagehide',this.pagehide);document.body.classList.remove('market-expanded-open','mt-resizing');if(this.chart)this.K.dispose(this.el.querySelector('.mt-canvas'));this.chart=null;this.el.remove();
  }
}
