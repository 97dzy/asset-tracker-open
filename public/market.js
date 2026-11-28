import {MARKET_INDEXES,CHART_INDEX_SYMBOLS} from './market-indexes.js?v=allocation-rank-20261115-1';
// Independent chart workspace. Loaded only when the user enters the market tab.
import { instrumentPrefs, readInstrumentPrefs, fitChartToScreen } from './market-prefs.js?v=allocation-rank-20261115-1';
import { openCandleStream, mergeLiveBar } from './market-live.js?v=recovery-1';
import {attachInstrumentSearch} from './instrument-search.js?v=allocation-rank-20261115-1';
let addSearch;
const escape = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const defaults = [
  { market: 'INDEX', symbol: '^NDX', name: '纳斯达克100', tv: 'NASDAQ:NDX' },
  { market: 'INDEX', symbol: '^GSPC', name: '标普500', tv: 'SP:SPX' },
  ...MARKET_INDEXES.filter(x=>!['^NDX','^GSPC'].includes(x.terminal.symbol)).map(x=>({...x.terminal,name:x.name,tv:x.tv})),
  { market: 'CRYPTO', symbol: 'BTC', name: '比特币', tv: 'BINANCE:BTCUSDT' },
  { market: 'CRYPTO', symbol: 'ETH', name: '以太坊', tv: 'BINANCE:ETHUSDT' },
];
const periods = [['15m', '15分钟'], ['1h', '1小时'], ['4h', '4小时'], ['1d', '日'], ['1wk', '周'], ['1mo', '月']];
const colors = ['#f0a020', '#4285f4', '#a977e8', '#e45d9e'];
const fmt = (n, precision = Number(n) < 10 ? 4 : 2) => Number(n).toLocaleString('zh-CN', { maximumFractionDigits: precision });
let el, chart, candle, volume, emaSeries = [], api, library, holdings = [], timer, abort, generation = 0, theme, signature;
let data, busy = false, error = '', selected = defaults[0], interval = '1d', mode = 'native', line = false, log = false, drawing = false, priceLines = [];
let emas = [20, 50, 100, 200], showVolume = true, autoScale = false, search = '';
let hidden = new Set(), barByTime = new Map();
let custom = [];
let preview = false;
let order = [], expanded = false, panelsOpen = false, views = {}, chartKey = '', persistTimer;
let assistantRange=null;
let liveConnection=null,liveKey='',liveState='off',liveBaseline=null,liveFrame=0,lastPoll=0;
const fastCrypto=()=>selected.market==='CRYPTO'&&['BTC','ETH'].includes(selected.symbol);
function stopLive() {
  liveConnection?.close();liveConnection=null;liveKey='';liveState='off';liveBaseline=null;clearTimeout(liveFrame);liveFrame=0;
}
function startLive() {
  if(preview||mode!=='native'||!fastCrypto()||!data?.liveProvider||data.stale||document.hidden)return;
  const key=`${itemKey(selected)}:${interval}:${data.liveProvider}`;
  if(liveConnection&&liveKey===key)return;
  stopLive();liveKey=key;liveBaseline=data.liveBaseline||null;
  liveConnection=openCandleStream({symbol:selected.symbol,interval,provider:data.liveProvider,
    onState(state){if(liveKey!==key)return;liveState=state;if(state==='fallback')status('实时连接暂不可用 · 自动重连 · 约5秒轮询备用行情');},
    onBar(bar){
      if(liveKey!==key||!chart||!data||mode!=='native'||!el?.isConnected)return false;
      const next=mergeLiveBar(data.bars,bar,interval,liveBaseline);
      if(!next)return false;
      liveBaseline=bar;data.bars=next;barByTime.set(next.at(-1).time,next.at(-1));
      if(liveFrame)return true;
      liveFrame=setTimeout(()=>{liveFrame=0;if(liveKey!==key||!candle||!data)return;
        const range=chart.timeScale().getVisibleLogicalRange(),b=data.bars.at(-1);
        candle.update(line?{time:b.time,value:b.close}:b);syncLiveIndicators();headerValues(b);
        if(autoScale)fitChartToScreen(chart,true);else if(range)chart.timeScale().setVisibleLogicalRange(range);
        status(`实时推送 · ${data.source} · ${data.currency} · 更新 ${new Date().toLocaleTimeString('zh-CN')}`);
      },250);
      return true;
    }});
}
function pollMarket(){if(!el?.isConnected||document.hidden||navigator.onLine===false)return;const delay=fastCrypto()?5000:30000;if(liveState==='live'&&fastCrypto())return;if(Date.now()-lastPoll>=delay){lastPoll=Date.now();load();}}
function resumeMarket(){if(document.hidden||navigator.onLine===false){stopLive();return;}stopLive();lastPoll=0;load();}
let assetPrefs = {};
const viewKey = () => `${itemKey(selected)}:${interval}`;
export function orderedWatchlist(items, keys) {
  const ranks = new Map(keys.map((key, i) => [key, i]));
  return [...items].sort((a, b) => (ranks.get(itemKey(a)) ?? keys.length) - (ranks.get(itemKey(b)) ?? keys.length));
}
export function validWatchItem(x) {
  return x && ['INDEX', 'CRYPTO', 'US_STOCK', 'CN_STOCK', 'HK_STOCK', 'CN_FUND'].includes(x.market)
    && !(x.market==='CRYPTO'&&x.symbol==='ETHS')
    && /^[A-Z0-9.^=-]{1,20}$/.test(x.symbol) && (x.tv == null || /^[A-Z0-9_:.-]+$/.test(x.tv));
}
const itemKey = x => `${x.market}:${x.symbol}`;
export const normalizeWatchItem = x => x?.market==='CRYPTO'&&['BTC','ETH'].includes(x.symbol)&&x.tv===`COINBASE:${x.symbol}USD`?{...x,tv:`BINANCE:${x.symbol}USDT`}:x;
try {
  custom = JSON.parse(localStorage.getItem('market-watchlist') || '[]').filter(validWatchItem).map(normalizeWatchItem).slice(0, 30);
  hidden = new Set(JSON.parse(localStorage.getItem('market-hidden') || '[]').filter(x => typeof x === 'string').slice(0, 100));
  const prefs = JSON.parse(localStorage.getItem('market-preferences') || '{}');
  if (periods.some(([p]) => p === prefs.interval)) interval = prefs.interval;
  if (Array.isArray(prefs.emas)) emas = prefs.emas.filter(p => [20, 50, 100, 200].includes(p));
  if (typeof prefs.showVolume === 'boolean') showVolume = prefs.showVolume;
  if (typeof prefs.line === 'boolean') line = prefs.line;
  if (typeof prefs.log === 'boolean') log = prefs.log;
  if (validWatchItem(prefs.selected)) selected = normalizeWatchItem(prefs.selected);
  if (typeof prefs.autoScale === 'boolean') autoScale = prefs.autoScale;
  if (prefs.mode === 'tv' && selected.tv) mode = 'tv';
  expanded = prefs.expanded === true;
  if (Array.isArray(prefs.order)) order = [...new Set(prefs.order.filter(x => typeof x === 'string'))].slice(0, 100);
  if (prefs.views && typeof prefs.views === 'object' && !Array.isArray(prefs.views)) views = Object.fromEntries(Object.entries(prefs.views).slice(-80));
  let storedAssets={};try{storedAssets=JSON.parse(localStorage.getItem('market-asset-preferences') || '{}');}catch{}
  assetPrefs = readInstrumentPrefs(storedAssets, prefs, views);
  delete assetPrefs['CRYPTO:ETHS'];
  views=Object.fromEntries(Object.entries(views).filter(([key])=>!key.startsWith('CRYPTO:ETHS:')));
  order=order.filter(key=>key!=='CRYPTO:ETHS');hidden.delete('CRYPTO:ETHS');
} catch {}
restoreInstrument();
function currentPrefs() { return {interval,emas:[...emas],showVolume,line,log,autoScale,mode,lines:assetPrefs[itemKey(selected)]?.lines||[]}; }
function restoreInstrument() {
  const p = instrumentPrefs(assetPrefs[itemKey(selected)], selected.market);
  interval=p.interval;emas=p.emas;showVolume=p.showVolume;line=p.line;log=p.log;autoScale=p.autoScale;
  mode=p.mode==='tv'&&selected.tv&&!preview?'tv':'native';drawing=false;
}
function chooseInstrument(item, period) {
  if (!item) return;
  saveView();clearTimeout(persistTimer);save();
  selected=normalizeWatchItem(item);restoreInstrument();
  if(period)interval=period;
  restart();
}
function mapHolding(p) {
  const name = p.name || p.symbol;
  if (p.market === 'INDEX') return defaults.find(x => x.symbol === p.symbol) || { ...p, name };
  if (p.market === 'CN_FUND') {
    if (/纳斯达克|纳指/.test(name)) return defaults[0];
    if (/标普.*500/.test(name)) return defaults[1];
    return { market: p.market, symbol: p.symbol, name, tv: null };
  }
  const tv = p.market === 'CRYPTO' ? ['BTC','ETH'].includes(p.symbol)?`BINANCE:${p.symbol}USDT`:`COINBASE:${p.symbol}USD` : p.market === 'HK_STOCK' ? `HKEX:${Number(p.symbol)}` : p.market === 'CN_STOCK' ? `${/^[69]/.test(p.symbol) ? 'SSE' : 'SZSE'}:${p.symbol}` : p.symbol;
  return { market: p.market, symbol: p.symbol, name, tv };
}
function list() { return orderedWatchlist([...new Map([...holdings.map(mapHolding), ...defaults, ...custom].map(normalizeWatchItem).map(x => [itemKey(x), x])).values()].filter(x => validWatchItem(x)&&!hidden.has(itemKey(x))), order); }
export function ema(bars, period) {
  if (bars.length < period) return [];
  let v = bars.slice(0, period).reduce((s, b) => s + b.close, 0) / period;
  const out = [{ time: bars[period - 1].time, value: v }], a = 2 / (period + 1);
  for (let i = period; i < bars.length; i++) { v = bars[i].close * a + v * (1 - a); out.push({ time: bars[i].time, value: v }); }
  return out;
}
export function lastEmaPoint(bars,period,state) {
  const b=bars.at(-1);if(!b||bars.length<period)return null;
  let previous=state?.previous,value;
  if(state&&bars.length===state.count&&b.time===state.time&&Number.isFinite(previous))value=b.close*2/(period+1)+previous*(1-2/(period+1));
  else if(state&&bars.length===state.count+1&&b.time>state.time){previous=state.value;value=b.close*2/(period+1)+previous*(1-2/(period+1));}
  else {const points=ema(bars,period);value=points.at(-1).value;previous=points.at(-2)?.value??null;}
  return {time:b.time,value,previous,count:bars.length};
}
function syncLiveIndicators(){
  for(const item of emaSeries){const state=lastEmaPoint(data.bars,item.period,item.state);if(state){item.state=state;item.series.update({time:state.time,value:state.value});}}
  const b=data.bars.at(-1);if(volume&&showVolume&&b.volume!=null)volume.update({time:b.time,value:b.volume,color:b.close>=b.open?'#e5484d66':'#16a34a66'});
}
function save() {
  try {
    assetPrefs[itemKey(selected)] = currentPrefs();
    localStorage.setItem('market-asset-preferences', JSON.stringify(assetPrefs));
    localStorage.setItem('market-watchlist', JSON.stringify(custom));
    localStorage.setItem('market-hidden', JSON.stringify([...hidden]));
    localStorage.setItem('market-preferences', JSON.stringify({ selected, interval, emas, showVolume, line, log, autoScale, mode, expanded, order, views }));
  } catch { status('浏览器存储不可用，本次设置无法在刷新后保留'); }
}
function saveView() {
  if (!chart || !data || !chartKey) return;
  const range = chart.timeScale().getVisibleLogicalRange();
  views[chartKey] = { range, count: data.bars.length, lines: priceLines.map(p => p.options().price).filter(Number.isFinite).slice(-30) };
  const key=chartKey.slice(0,chartKey.lastIndexOf(':'));
  assetPrefs[key]={...(assetPrefs[key]||instrumentPrefs({},key.split(':')[0])),lines:views[chartKey].lines};
  views = Object.fromEntries(Object.entries(views).slice(-80));
  clearTimeout(persistTimer); persistTimer = setTimeout(save, 250);
}
function setExpanded(value, persist = true) {
  if (value !== expanded) panelsOpen = false;
  expanded = value; el?.classList.toggle('market-expanded', value);
  paintPanels();
  document.body.classList.toggle('market-expanded-open', value && !!el?.isConnected);
  const button = el?.querySelector('[data-fullscreen]');
  if (button) { button.textContent = value ? '退出网页全屏' : '网页全屏'; button.setAttribute('aria-pressed', String(value)); }
  requestAnimationFrame(resize); if (persist) save();
}
function paintPanels() {
  if (!el) return;
  el.classList.toggle('market-focus', expanded && !panelsOpen);
  const toggle = el.querySelector('[data-panels]');
  if (toggle) { toggle.title = panelsOpen ? '收起面板' : '展开面板'; toggle.setAttribute('aria-label', toggle.title); toggle.setAttribute('aria-expanded', String(panelsOpen)); }
}
function onEscape(event) { if (event.key === 'Escape' && expanded) setExpanded(false); }
function paintWatchlist() {
  const visible = list(), filtered = visible.filter(x => `${x.name} ${x.symbol}`.toLowerCase().includes(search.toLowerCase()));
  el.querySelector('.market-watch-count').textContent = `${visible.length} 个`;
  const html = filtered.map(x => `<div class="market-watch-row"><button data-symbol="${escape(x.symbol)}" data-market="${x.market}" class="${itemKey(x) === itemKey(selected) ? 'on' : ''}" aria-pressed="${itemKey(x) === itemKey(selected)}"><span>${escape(x.name)}</span><small>${escape(x.symbol)}${x.market === 'CN_FUND' ? ' · 净值' : ''}</small></button><div class="market-order"><button data-move="${escape(itemKey(x))}" data-direction="-1" aria-label="上移${escape(x.name)}" title="上移" ${visible.indexOf(x) === 0 ? 'disabled' : ''}>↑</button><button data-move="${escape(itemKey(x))}" data-direction="1" aria-label="下移${escape(x.name)}" title="下移" ${visible.indexOf(x) === visible.length - 1 ? 'disabled' : ''}>↓</button></div><button class="market-remove" data-remove="${escape(x.symbol)}" data-market="${x.market}" aria-label="移除${escape(x.name)}" title="从看盘列表移除，不影响实际持仓">×</button></div>`).join('') || `<div class="market-watch-empty">${search ? '没有匹配的自选' : '自选列表为空，点击「添加自选」'}</div>`;
  const host = el.querySelector('.market-watchlist');
  if (host.innerHTML !== html) host.innerHTML = html;
  el.querySelector('[data-restore]').hidden = hidden.size === 0;
}
function disposeChart() { if (chart) chart.remove(); chart = null; chartKey = ''; candle = null; volume = null; emaSeries = []; priceLines = []; }
function status(text) { if (el) el.querySelector('.market-status').textContent = text; }
function headerValues(b) {
  if (!b || !el) return;
  const precision = undefined;
  el.querySelector('.market-ohlc').innerHTML = `<span>开 <b>${fmt(b.open, precision)}</b></span><span>高 <b>${fmt(b.high, precision)}</b></span><span>低 <b>${fmt(b.low, precision)}</b></span><span>收 <b>${fmt(b.close, precision)}</b></span><span>量 <b>${b.volume == null ? '—' : fmt(b.volume)}</b></span>`;
}
function paintControls() {
  el.querySelector('.market-title').textContent = selected.name;
  el.querySelector('.market-code').textContent = `${selected.symbol} · ${mode === 'tv' ? 'TradingView' : data?.currency || (selected.market === 'CN_FUND' ? 'CNY' : 'USD')}`;
  el.querySelector('.market-periods').innerHTML = periods.map(([key, label]) => `<button class="${interval === key ? 'on' : ''}" data-period="${key}" ${selected.market === 'CN_FUND' && ['15m', '1h', '4h'].includes(key) ? 'disabled title="场外基金只有每日净值"' : ''}>${label}</button>`).join('');
  el.querySelector('.market-indicators').innerHTML = [20, 50, 100, 200].map((p, i) => `<button data-ema="${p}" class="${emas.includes(p) ? 'on' : ''}" style="--ema:${colors[i]}">EMA ${p}</button>`).join('') + `<button data-volume class="${showVolume ? 'on' : ''}">成交量</button>`;
  el.querySelector('[data-mode]').textContent = mode === 'tv' ? '返回轻量看盘' : 'TradingView 高级模式';
  el.querySelector('[data-mode]').disabled = preview || !selected.tv;
  el.querySelector('[data-mode]').title = preview ? '隔离预览仅使用虚构K线，不连接外部行情服务' : '打开 TradingView 外部高级图表';
  el.querySelector('[data-log]').classList.toggle('on', log);
  el.querySelector('[data-line]').classList.toggle('on', line);
  el.querySelector('[data-draw]').classList.toggle('on', drawing);
  el.querySelector('[data-auto]').classList.toggle('on', autoScale);
  el.querySelector('[data-auto]').setAttribute('aria-pressed', String(autoScale));
  el.querySelector('[data-auto]').textContent = '自动';
  el.querySelector('[data-auto]').title = '自动调整价格高度与时间范围，让全部已加载数据适合屏幕；拖动或缩放后转为自由查看';
  el.querySelector('.market-canvas').classList.toggle('market-free-drag', !autoScale && mode === 'native');
  el.querySelector('.market-native-tools').hidden = mode === 'tv';
  el.querySelector('.market-indicators').hidden = mode === 'tv';
  el.querySelector('.market-range').hidden = mode === 'tv';
  paintWatchlist();
}
function syncIndicators() {
  if (!chart || !data) return;
  for (const item of [...emaSeries]) if (!emas.includes(item.period)) { chart.removeSeries(item.series); emaSeries = emaSeries.filter(x => x !== item); }
  for (const p of emas) {
    const points = ema(data.bars, p); if (!points.length) continue;
    let item = emaSeries.find(x => x.period === p);
    if (!item) { item = { period: p, series: chart.addLineSeries({ color: colors[[20, 50, 100, 200].indexOf(p)], lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, title: `EMA${p}` }) }; emaSeries.push(item); }
    item.series.setData(points);
    item.state={time:points.at(-1).time,value:points.at(-1).value,previous:points.at(-2)?.value??null,count:data.bars.length};
  }
  if (!showVolume || data.kind === 'nav') { if (volume) chart.removeSeries(volume); volume = null; }
  else {
    if (!volume) { volume = chart.addHistogramSeries({ priceFormat: { type: 'volume' }, priceScaleId: 'volume', priceLineVisible: false, lastValueVisible: false }); volume.priceScale().applyOptions({ scaleMargins: { top: .8, bottom: 0 }, visible: false }); }
    volume.setData(data.bars.filter(b => b.volume != null).map(b => ({ time: b.time, value: b.volume, color: b.close >= b.open ? '#e5484d66' : '#16a34a66' })));
  }
  chart.priceScale('right').applyOptions({ scaleMargins: { top: .1, bottom: showVolume && data.kind !== 'nav' ? .25 : .1 } });
}
function resize() { const host = el?.querySelector('.market-canvas'); if (chart && host) chart.resize(host.clientWidth, host.clientHeight); }
const observer = new ResizeObserver(resize);
function draw() {
  saveView();
  disposeChart();
  const host = el.querySelector('.market-canvas'); host.replaceChildren();
  if (!data?.bars?.length || !window.LightweightCharts) return;
  const LC = window.LightweightCharts, dark = theme === 'dark';
  chart = LC.createChart(host, {
    width: host.clientWidth, height: host.clientHeight,
    layout: { background: { color: dark ? '#101419' : '#ffffff' }, textColor: dark ? '#bbc6d1' : '#586174', fontSize: 12 },
    grid: { vertLines: { color: dark ? '#202832' : '#f0f2f5' }, horzLines: { color: dark ? '#202832' : '#f0f2f5' } },
    crosshair: { mode: LC.CrosshairMode.Normal },
    handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true },
    handleScale: { axisPressedMouseMove: { time: true, price: true }, axisDoubleClickReset: { time: true, price: true }, mouseWheel: true, pinch: true },
    rightPriceScale: { mode: log ? LC.PriceScaleMode.Logarithmic : LC.PriceScaleMode.Normal, borderColor: dark ? '#303845' : '#e4e7ec', scaleMargins: { top: .1, bottom: showVolume && data.kind !== 'nav' ? .25 : .1 } },
    timeScale: { timeVisible: ['15m', '1h', '4h'].includes(interval), secondsVisible: false, borderColor: dark ? '#303845' : '#e4e7ec' },
    localization: { locale: 'zh-CN', timeFormatter: t => new Date(t * 1000).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) },
  });
  const precision = data.bars.at(-1).close < 10 ? 4 : 2;
  const opts = { priceFormat: { type: 'price', precision, minMove: 10 ** -precision } };
  candle = line || data.kind === 'nav' ? chart.addLineSeries({ ...opts, color: '#4285f4', lineWidth: 2 }) : chart.addCandlestickSeries({ ...opts, upColor: '#e5484d', downColor: '#16a34a', wickUpColor: '#e5484d', wickDownColor: '#16a34a', borderVisible: false });
  candle.setData(line || data.kind === 'nav' ? data.bars.map(b => ({ time: b.time, value: b.close })) : data.bars);
  syncIndicators();
  chart.subscribeCrosshairMove(p => { headerValues(barByTime.get(p.time) || data.bars.at(-1)); });
  chartKey = viewKey();
  const stored = views[chartKey], savedRange = stored?.range;
  for (const price of instrumentPrefs(assetPrefs[itemKey(selected)]).lines) priceLines.push(candle.createPriceLine({ price, color: '#4285f4', lineWidth: 1, lineStyle: LC.LineStyle.Dashed, axisLabelVisible: true, title: '观察价' }));
  chart.subscribeClick(p => { if (!drawing || !p.point) return; const price = candle.coordinateToPrice(p.point.y); if (price == null) return; priceLines.push(candle.createPriceLine({ price, color: '#4285f4', lineWidth: 1, lineStyle: LC.LineStyle.Dashed, axisLabelVisible: true, title: '观察价' })); if (priceLines.length > 30) candle.removePriceLine(priceLines.shift()); drawing = false; saveView(); paintControls(); });
  const shift = Number.isFinite(stored?.count) ? data.bars.length - stored.count : 0;
  const restored = savedRange && Number.isFinite(savedRange.from) && Number.isFinite(savedRange.to) && savedRange.to > savedRange.from && savedRange.to + shift >= 0 && savedRange.from + shift < data.bars.length;
  chart.timeScale().setVisibleLogicalRange(restored ? { from: savedRange.from + shift, to: savedRange.to + shift } : { from: Math.max(0, data.bars.length - 120), to: data.bars.length + 5 });
  chart.timeScale().subscribeVisibleLogicalRangeChange(saveView);
  // Fit once before releasing the price axis for free vertical dragging.
  const instance = chart;
  requestAnimationFrame(() => { if (chart === instance) fitChartToScreen(chart, autoScale); });
  headerValues(data.bars.at(-1));
  if(assistantRange){const range=assistantRange;assistantRange=null;el.querySelector(`[data-range="${range}"]`)?.click();}
}
function renderTv() {
  stopLive();
  persistPage();
  disposeChart(); abort?.abort(); ++generation;
  const host = el.querySelector('.market-canvas'); host.replaceChildren();
  const container = document.createElement('div'); container.className = 'tradingview-widget-container'; container.style.height = '100%';
  const widget = document.createElement('div'); widget.className = 'tradingview-widget-container__widget'; widget.style.height = 'calc(100% - 28px)'; container.append(widget);
  const attribution = document.createElement('a'); attribution.href = 'https://www.tradingview.com/'; attribution.target = '_blank'; attribution.rel = 'noopener noreferrer'; attribution.textContent = 'Charts by TradingView'; attribution.className = 'market-attribution'; container.append(attribution);
  const script = document.createElement('script'); script.src = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js'; script.async = true;
  // The hosted widget is not the licensed Charting Library: its candle overrides
  // are not supported. Do not pass objects to studies_overrides (expects JSON text).
  script.textContent = JSON.stringify({ autosize: true, symbol: selected.tv, interval: { '15m': '15', '1h': '60', '4h': '240', '1d': 'D', '1wk': 'W', '1mo': 'M' }[interval], timezone: 'Asia/Shanghai', theme, style: '1', locale: 'zh_CN', allow_symbol_change: true, hide_top_toolbar: false, hide_side_toolbar: false, calendar: false, support_host: 'https://www.tradingview.com', studies: ['STD;EMA'], withdateranges: true, details: false });
  script.onerror = () => { if (container.isConnected) status('TradingView 连接失败，请返回轻量看盘或重试'); };
  container.append(script); host.append(container);
  status('TradingView 外部图表 · 供应商独立配色 · 行情延迟以图表标注为准');
  el.querySelector('.market-ohlc').textContent = '站内轻量看盘为红涨绿跌；本站配色设置不适用于外部图表';
}
async function load() {
  if (!el?.isConnected || busy || document.hidden || mode !== 'native') return;
  lastPoll=Date.now();
  busy = true; error = ''; const seq = ++generation;
  abort?.abort(); abort = new AbortController();
  const controller = abort, timeout = setTimeout(() => controller.abort(), 30000);
  status(data ? '正在更新行情…' : '正在加载真实K线…');
  try {
    const result = await api(`/api/market/chart?market=${encodeURIComponent(selected.market)}&symbol=${encodeURIComponent(selected.symbol)}&interval=${interval}`, { signal: abort.signal });
    if (seq !== generation || !el.isConnected) return;
    if(liveState==='live'&&data?.liveProvider===result.liveProvider&&data?.currency===result.currency){
      const current=data.bars.at(-1);
      if(current&&current.time>=result.bars.at(-1)?.time)result.bars=[...result.bars.filter(b=>b.time<current.time),current];
    }
    const range = chart?.timeScale().getVisibleLogicalRange();
    data = result; barByTime = new Map(data.bars.map(b => [b.time, b])); paintControls();
    if (chart && candle) {
      candle.setData(line || data.kind === 'nav' ? data.bars.map(b => ({ time: b.time, value: b.close })) : data.bars);
      syncIndicators(); headerValues(data.bars.at(-1));
    } else draw();
    if (autoScale && chart) fitChartToScreen(chart, true);
    else if (range && chart) chart.timeScale().setVisibleLogicalRange(range);
    const date = new Date(result.bars.at(-1).time * 1000);
    const lastTime = ['15m', '1h', '4h'].includes(interval) ? date.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : date.toLocaleDateString('zh-CN', { timeZone: 'UTC' });
    status(`${result.stale ? '缓存行情 · 更新失败' : result.delayed ? '参考行情 · 可能延迟' : result.kind === 'nav' ? '每日净值 · 无盘中K线/成交量' : '自动更新 · 30秒'} · ${result.source} · 最新数据 ${lastTime} · 获取 ${new Date(result.updatedAt).toLocaleTimeString('zh-CN')}${result.asOf ? ` · 链上快照 ${new Date(result.asOf * 1000).toLocaleString('zh-CN')}` : ''}${result.warning ? ` · ${result.warning}` : ''}${result.bars.length < 200 ? ' · 历史不足200根，部分EMA暂不显示' : ''}`);
    if(fastCrypto()&&!preview){if(result.stale)stopLive();else startLive();if(liveState!=='live')status(`正在连接实时推送 · ${result.source} · ${result.currency} · 约5秒轮询备用`);}
  } catch (e) {
    if (seq !== generation) return;
    error = e.message; status(data ? `更新失败，保留上次行情 · ${error}` : error);
    if (!data) el.querySelector('.market-canvas').innerHTML = `<div class="market-empty"><strong>暂时无法读取行情</strong><p>${escape(error)}</p><button class="btn" data-retry>重新加载</button>${selected.tv ? '<button class="btn primary" data-mode>使用 TradingView 高级模式</button>' : ''}</div>`;
  } finally { clearTimeout(timeout); if (seq === generation) busy = false; }
}
function restart() {stopLive();lastPoll=0; saveView();clearTimeout(persistTimer);save(); abort?.abort(); generation++; busy = false; data = null; barByTime.clear(); disposeChart(); signature = `${selected.market}:${selected.symbol}:${interval}:${theme}:${mode}`; paintControls(); el.querySelector('.market-canvas').replaceChildren(); el.querySelector('.market-ohlc').textContent = ''; if (mode === 'tv') renderTv(); else load(); }
export function attach(host, opts) {
  preview = !!opts.preview;
  if (preview) mode = 'native';
  api = opts.api; library = opts.library; holdings = opts.positions.filter(p => p.hasPosition); theme = document.documentElement.dataset.theme || 'light';
  if (!el) {
    el = document.createElement('section'); el.className = 'market-workspace';
    el.innerHTML = `<div class="market-top"><div><span class="market-eyebrow">MARKET TERMINAL / 行情看盘</span><h2 class="market-title"></h2><span class="market-code"></span></div><div class="market-actions"><button class="btn sm primary" data-open-add>＋ 添加自选</button><button class="btn sm" data-mode></button><button class="btn sm" data-retry>刷新</button><button class="btn sm" data-fullscreen>全屏</button></div></div><div class="market-body"><main class="market-main"><div class="market-toolbar"><div class="market-periods"></div><div class="market-native-tools"><button data-auto title="自动适配价格范围；拖动图表时切换为自由视角">自动适配</button><button data-line title="切换K线/价格线">价格线</button><button data-log>对数</button><button data-draw title="点击后在图表上点选观察价格">水平线</button><button data-clear>清除线</button><button data-reset>复位</button></div></div><div class="market-indicators"></div><div class="market-ohlc"></div><div class="market-canvas"></div><div class="market-bottom"><div class="market-range">${[['1m','1个月'],['3m','3个月'],['1y','1年'],['5y','5年'],['all','全部历史']].map(([k,v]) => `<button data-range="${k}">${v}</button>`).join('')}</div><p class="market-status" role="status" aria-live="polite"></p></div></main><aside class="market-sidebar"><div class="market-side-title"><strong>持仓与自选</strong><span class="market-watch-count"></span></div><input class="market-watch-search" type="search" placeholder="搜索名称 / 代码" aria-label="搜索自选"><button class="market-restore" data-restore hidden>恢复默认与持仓标的</button><div class="market-watchlist"></div><details class="market-add"><summary>＋ 添加自选</summary><form><label>市场<select name="market"><option value="CRYPTO">加密货币</option><option value="INDEX">指数（^NDX / ^GSPC）</option><option value="US_STOCK">美股</option><option value="CN_STOCK">A股</option><option value="HK_STOCK">港股</option><option value="CN_FUND">场外基金</option></select></label><label>代码<input name="symbol" maxlength="20" placeholder="如 BTC / AAPL / 600519" required autocomplete="off"></label><label>显示名称<input name="name" maxlength="40" placeholder="选填"></label><button class="btn primary" type="submit">加入自选</button><p>自选与指标设置保存在本设备；移除不影响实际持仓。场外基金查看每日净值。</p></form></details><div class="market-help">图内拖动可上下移动价格、左右查看历史；拖右侧价格轴纵向缩放，双击价格轴复位。<br>滚轮 / 双指缩放，手机长按查看十字光标。<br>纳指、标普基金使用基准指数看盘，与基金净值不同。<br>USDT 报价与美元报价分别标明。历史范围受行情源实际覆盖限制。</div></aside></div>`;
    el.addEventListener('click', async event => {
      const b = event.target.closest('button'); if (!b) return;
      if (b.dataset.symbol) { chooseInstrument(list().find(x => x.market === b.dataset.market && x.symbol === b.dataset.symbol)); }
      else if (b.dataset.period) { interval = b.dataset.period; restart(); }
      else if (b.hasAttribute('data-mode')) { mode = mode === 'tv' ? 'native' : 'tv'; restart(); }
      else if (b.hasAttribute('data-retry')) { if (mode === 'tv') renderTv(); else load(); }
      else if (b.hasAttribute('data-open-add')) { const panel = el.querySelector('.market-add'); panel.open = true; panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); panel.querySelector('[name=symbol]').focus({ preventScroll: true }); }
      else if (b.hasAttribute('data-restore')) { hidden.clear(); save(); paintWatchlist(); status('已恢复默认指数和持仓标的'); }
      else if (b.hasAttribute('data-auto')) { autoScale = !autoScale; fitChartToScreen(chart, autoScale); saveView(); save(); paintControls(); }
      else if (b.hasAttribute('data-fullscreen')) setExpanded(!expanded);
      else if (b.hasAttribute('data-panels')) { panelsOpen = !panelsOpen; paintPanels(); requestAnimationFrame(resize); }
      else if (b.dataset.move) {
        const keys = list().map(itemKey), i = keys.indexOf(b.dataset.move), target = i + Number(b.dataset.direction);
        if (i >= 0 && target >= 0 && target < keys.length) {
          [keys[i], keys[target]] = [keys[target], keys[i]]; order = [...keys, ...order.filter(key => !keys.includes(key))].slice(0, 100); save(); paintWatchlist();
          el.querySelectorAll('[data-move]').forEach(button => { if (button.dataset.move === b.dataset.move && button.dataset.direction === b.dataset.direction) button.focus({ preventScroll: true }); });
        }
      }
      else if (b.dataset.ema || b.hasAttribute('data-volume') || b.hasAttribute('data-line') || b.hasAttribute('data-log')) {
        if (b.dataset.ema) { const n = +b.dataset.ema; emas = emas.includes(n) ? emas.filter(x => x !== n) : [...emas, n]; }
        if (b.hasAttribute('data-volume')) showVolume = !showVolume;
        if (b.hasAttribute('data-line')) line = !line;
        if (b.hasAttribute('data-log')) log = !log;
        if (b.hasAttribute('data-line') && chart && data) {
          const old = candle, lines = priceLines.map(p => p.options()), precision = data.bars.at(-1).close < 10 ? 4 : 2;
          const options = { priceFormat: { type: 'price', precision, minMove: 10 ** -precision } };
          candle = line || data.kind === 'nav' ? chart.addLineSeries({ ...options, color: '#4285f4', lineWidth: 2 }) : chart.addCandlestickSeries({ ...options, upColor: '#e5484d', downColor: '#16a34a', wickUpColor: '#e5484d', wickDownColor: '#16a34a', borderVisible: false });
          candle.setData(line || data.kind === 'nav' ? data.bars.map(b => ({ time: b.time, value: b.close })) : data.bars);
          priceLines = lines.map(p => candle.createPriceLine(p)); chart.removeSeries(old);
        }
        if (b.hasAttribute('data-log')) chart?.priceScale('right').applyOptions({ mode: log ? window.LightweightCharts.PriceScaleMode.Logarithmic : window.LightweightCharts.PriceScaleMode.Normal });
        syncIndicators(); save(); paintControls();
      } else if (b.hasAttribute('data-draw')) { drawing = !drawing; paintControls(); }
      else if (b.hasAttribute('data-clear')) { priceLines.forEach(p => candle?.removePriceLine(p)); priceLines = []; saveView(); }
      else if (b.hasAttribute('data-reset') && chart && data) { autoScale = true;fitChartToScreen(chart,true);saveView();save();paintControls(); }
      else if (b.dataset.range && chart) {
        autoScale=false;chart.priceScale('right').applyOptions({autoScale:false});save();paintControls();
        if (b.dataset.range === 'all') chart.timeScale().fitContent();
        else { const end = data.bars.at(-1).time, duration = { '1m': 30, '3m': 90, '1y': 365, '5y': 1826 }[b.dataset.range] * 86400; chart.timeScale().setVisibleRange({ from: Math.max(data.bars[0].time, end - duration), to: end }); }
      } else if (b.dataset.remove) { const key = `${b.dataset.market}:${b.dataset.remove}`; custom = custom.filter(x => itemKey(x) !== key); hidden.add(key); save(); paintWatchlist(); status('已从自选移除，实际持仓不受影响；当前图表仍可继续查看'); }
    });
    el.querySelector('form').addEventListener('submit', event => {
      event.preventDefault(); const form = new FormData(event.target), market = form.get('market'), symbol = String(form.get('symbol')).trim().toUpperCase();
      if (!/^[A-Z0-9.^=-]{1,20}$/.test(symbol) || (['CN_FUND','CN_STOCK'].includes(market) && !/^\d{6}$/.test(symbol)) || (market === 'HK_STOCK' && !/^\d{1,5}$/.test(symbol))) { status('请输入正确的标的代码'); return; }
      const item = mapHolding({ market, symbol, name: form.get('name') || symbol });
      if (market === 'INDEX' && !defaults.some(x => x.market === market && x.symbol === symbol)) { status('请从环球指数或名称搜索选择指数'); return; }
      const exists = [...holdings.map(mapHolding), ...defaults, ...custom].some(x => itemKey(x) === itemKey(item));
      if (!exists && custom.length >= 30) { status('自选最多30个，请先移除一个'); return; }
      if (!exists) custom.push(item);
      hidden.delete(itemKey(item)); search = ''; el.querySelector('.market-watch-search').value = '';
      chooseInstrument(item);
      event.target.reset(); el.querySelector('.market-add').open = false;
    });
    const addForm=el.querySelector('.market-add form');
    addSearch=attachInstrumentSearch(addForm.elements.symbol,{api:preview?null:api,market:()=>addForm.elements.market.value,local:()=>list(),onPick:item=>{addForm.elements.market.value=item.market;addForm.elements.symbol.value=item.symbol;addForm.elements.name.value=item.name;}});
    addForm.elements.symbol.maxLength=80;addForm.elements.symbol.placeholder='名称、简称或代码';addForm.elements.market.addEventListener('change',()=>addSearch.refresh());
    el.querySelector('.market-watch-search').addEventListener('input', event => { search = event.target.value.trim(); paintWatchlist(); });
    let dragStart=null;
    const stopAuto=()=>{if(chart&&mode==='native'&&autoScale&&!drawing){autoScale=false;fitChartToScreen(chart,false);save();paintControls();}};
    el.querySelector('.market-canvas').addEventListener('pointerdown',event=>{dragStart={x:event.clientX,y:event.clientY};},{capture:true});
    el.querySelector('.market-canvas').addEventListener('pointermove',event=>{if(dragStart&&Math.hypot(event.clientX-dragStart.x,event.clientY-dragStart.y)>4)stopAuto();},{capture:true});
    for(const name of ['pointerup','pointercancel','pointerleave'])el.querySelector('.market-canvas').addEventListener(name,()=>{dragStart=null;});
    el.querySelector('.market-canvas').addEventListener('wheel',stopAuto,{passive:true,capture:true});
    document.addEventListener('keydown', onEscape);
    document.addEventListener('visibilitychange',resumeMarket);
    window.addEventListener('online',resumeMarket);window.addEventListener('offline',resumeMarket);
    const focusControls = document.createElement('div'); focusControls.className = 'market-focus-controls';
    focusControls.innerHTML = '<button data-panels aria-label="展开面板" title="展开面板" aria-expanded="false">☰</button><button data-fullscreen aria-label="退出网页全屏" title="退出网页全屏">×</button>';
    el.append(focusControls);
    window.addEventListener('pagehide', persistPage);
    el.querySelector('.market-canvas').addEventListener('pointerup', () => { saveView();clearTimeout(persistTimer);save(); });
    el.querySelector('.market-canvas').addEventListener('dblclick', () => {
      requestAnimationFrame(() => { if (chart) { autoScale = chart.priceScale('right').options().autoScale;fitChartToScreen(chart,autoScale);save(); paintControls(); } });
    });
  }
  if (host.firstElementChild !== el) host.replaceChildren(el);
  setExpanded(expanded, false);
  paintControls(); observer.observe(el.querySelector('.market-canvas'));
  const sig = `${selected.market}:${selected.symbol}:${interval}:${theme}:${mode}`;
  if (signature !== sig || (!chart && mode === 'native')) { signature = sig; library().then(() => { if (el?.isConnected) { if (mode === 'tv') renderTv(); else if (data) draw(); else load(); } }).catch(e => status(e.message)); }
  if (!timer) timer = setInterval(pollMarket, 5000);
}
function persistPage() {saveView();clearTimeout(persistTimer);save();}
export function detach() {addSearch?.destroy();addSearch=null;stopLive();assistantRange=null; persistPage(); document.removeEventListener('keydown', onEscape);document.removeEventListener('visibilitychange',resumeMarket);window.removeEventListener('online',resumeMarket);window.removeEventListener('offline',resumeMarket); window.removeEventListener('pagehide', persistPage); document.body.classList.remove('market-expanded-open'); clearInterval(timer); timer = null; abort?.abort(); generation++; busy = false; observer.disconnect(); disposeChart(); el = null; signature = null; }

// Assistant bridge: only explicitly allowlisted local chart operations.
export function command(c) {
  if(!el?.isConnected)throw new Error('请等待看盘组件加载后重试。');
  if(c.action==='fullscreen'){setExpanded(c.enabled===true);return;}
  if(c.action==='restore'){hidden.clear();save();paintWatchlist();return;}
  if(c.action==='mode'){
    if(!['native','tv'].includes(c.value))throw new Error('不支持的看盘模式。');
    if(c.value==='tv'&&(preview||!selected.tv))throw new Error(preview?'隔离预览禁用外部图表；正式站可用。':'该标的不支持外部TradingView图表。');
    if(mode!==c.value){mode=c.value;restart();}return;
  }
  if(['ema','volume','range','tool'].includes(c.action)){
    if(mode==='tv')throw new Error('外部TradingView内部设置请在图内操作，或先切换到本地看盘。');
    if(c.action==='tool'){
      if(!['log','line','auto','reset','clear'].includes(c.value))throw new Error('不支持的图表工具。');
      if(['reset','clear'].includes(c.value)||({log,line,auto:autoScale})[c.value]!==c.enabled)el.querySelector(`[data-${c.value}]`)?.click();return;
    }
    if(c.action==='ema'){
      if(![20,50,100,200].includes(c.period))throw new Error('不支持的均线。');
      if(emas.includes(c.period)!==c.enabled)el.querySelector(`[data-ema="${c.period}"]`)?.click();return;
    }
    if(c.action==='volume'){if(showVolume!==c.enabled)el.querySelector('[data-volume]')?.click();return;}
    if(!['1m','3m','1y','5y','all'].includes(c.value))throw new Error('不支持的历史范围。');
    if(!chart||!data){assistantRange=c.value;status('行情加载后应用所选历史范围');return;}
    el.querySelector(`[data-range="${c.value}"]`)?.click();return;
  }
  if(!c.symbol&&c.action==='select'){
    if(c.interval){
      if(!periods.some(([p])=>p===c.interval))throw new Error('不支持的周期。');
      if(selected.market==='CN_FUND'&&['15m','1h','4h'].includes(c.interval))throw new Error('场外基金只支持每日净值。');
      interval=c.interval;restart();
    }return;
  }
  if(!['select','add','remove','move'].includes(c.action))throw new Error('不支持的看盘操作。');
  const raw={market:c.market,symbol:c.symbol};
  if(!validWatchItem(raw)||(['CN_FUND','CN_STOCK'].includes(raw.market)&&!/^\d{6}$/.test(raw.symbol))||(raw.market==='HK_STOCK'&&!/^\d{1,5}$/.test(raw.symbol)))throw new Error('请核对市场与代码。');
  if(raw.market==='INDEX'&&!defaults.some(x=>x.symbol===raw.symbol))throw new Error('请选择支持的环球指数。');
  const mapped=[...holdings.map(mapHolding),...defaults,...custom].find(x=>itemKey(x)===itemKey(raw))||mapHolding({...raw,name:raw.symbol}),key=itemKey(mapped);
  if(c.action==='remove'){
    if(!list().some(x=>itemKey(x)===key))throw new Error('该标的不在当前自选中。');
    custom=custom.filter(x=>itemKey(x)!==key);hidden.add(key);save();paintWatchlist();status('已移除本设备自选，实际持仓不变');return;
  }
  if(c.action==='move'){
    const keys=list().map(itemKey),i=keys.indexOf(key);
    if(i<0)throw new Error('该标的不在当前自选中。');
    const j=c.direction==='top'?0:Math.max(0,Math.min(keys.length-1,i+(c.direction===-1?-1:1)));
    keys.splice(i,1);keys.splice(j,0,key);order=[...keys,...order.filter(k=>!keys.includes(k))].slice(0,100);save();paintWatchlist();return;
  }
  if(c.action==='add'){
    const exists=[...holdings.map(mapHolding),...defaults,...custom].some(x=>itemKey(x)===key);
    if(!exists&&custom.length>=30)throw new Error('自选最多30个，请先移除一个。');
    if(!exists)custom.push(mapped);hidden.delete(key);
  }
  if(c.interval&&!periods.some(([p])=>p===c.interval))throw new Error('不支持的K线周期。');
  if(mapped.market==='CN_FUND'&&['15m','1h','4h'].includes(c.interval))throw new Error('场外基金只有每日净值，不能显示分钟或小时K线。');
  search='';el.querySelector('.market-watch-search').value='';chooseInstrument(mapped,c.interval);
}
