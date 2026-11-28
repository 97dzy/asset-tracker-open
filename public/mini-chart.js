// Small native chart; no TradingView iframe or extra desktop privileges.
const $ = id => document.getElementById(id);
import { openCandleStream, mergeLiveBar } from './market-live.js?v=recovery-1';
const defaults = [{market:'INDEX',symbol:'^NDX',name:'纳斯达克100'}, {market:'INDEX',symbol:'^GSPC',name:'标普500'}, {market:'CRYPTO',symbol:'BTC',name:'比特币'}, {market:'CRYPTO',symbol:'ETH',name:'以太坊'}];
const key = x => `${x.market}:${x.symbol}`;
export function miniSource(item) {
  if(item?.market!=='CRYPTO')return null;
  try { const state=JSON.parse(localStorage.getItem('market-terminal-v1')||'{}');const source=state?.[key(item)]?.sourceMode;
    if(['auto','binance','okx','kraken','coinbase'].includes(source))return source==='auto'?null:source;
  } catch {}
  return ['BTC','ETH'].includes(item.symbol)?'binance':null;
}
export function miniSymbols(positions = []) {
  const mapped = positions.filter(p => p.hasPosition).map(p => {
    if (p.market === 'CN_FUND' && /纳斯达克|纳指/.test(p.name)) return defaults[0];
    if (p.market === 'CN_FUND' && /标普.*500/.test(p.name)) return defaults[1];
    return {market:p.market,symbol:p.symbol,name:p.name || p.symbol};
  });
  return [...new Map([...mapped.filter(x=>!(x.market==='CRYPTO'&&x.symbol==='ETHS')), ...defaults].map(x => [key(x), x])).values()];
}
export function initMiniChart(desk) {
  let prefs = {}; try { prefs = JSON.parse(localStorage.getItem('mini-chart-prefs') || '{}') || {}; } catch {}
  let opened = typeof prefs.open === 'boolean' ? prefs.open : innerHeight >= 250;
  let selected = typeof prefs.selected === 'string' ? prefs.selected : 'INDEX:^NDX';
  let period = ['15m','1h','4h','1d','1wk','1mo'].includes(prefs.period) ? prefs.period : '1d';
  let items = defaults, chart, series, last, abort, seq = 0, loading = false, engine, lastPositions = 0;
  let stream, streamKey='', liveBaseline=null, liveFrame=0, streamState='off', chartItemKey='', lastRefreshAt=0, pollTimer, resizeObserver, closed=false,repairPending=false;
  const theme = matchMedia('(prefers-color-scheme: dark)');
  const status = text => { $('chart-status').textContent = text; $('chart-status').title = text; };
  const save = () => { try { localStorage.setItem('mini-chart-prefs', JSON.stringify({open:opened,selected,period})); } catch {} };
  function controls() {
    if (!items.some(x => key(x) === selected)) selected = key(items[0]);
    const options = items.map(x => { const option = document.createElement('option'); option.value = key(x); const provider=miniSource(x),currency=key(x)===chartItemKey&&last?.currency?last.currency:['binance','okx'].includes(provider)?'USDT':'';option.textContent = x.market==='CRYPTO'?x.symbol+currency:x.name; return option; });
    $('chart-symbol').replaceChildren(...options); $('chart-symbol').value = selected;
    const fund = items.find(x => key(x) === selected)?.market === 'CN_FUND';
    if (fund && ['15m','1h','4h'].includes(period)) period = '1d';
    for (const option of $('chart-period').options) option.disabled = fund && ['15m','1h','4h'].includes(option.value);
    $('chart-period').value = period;
  }
  async function json(url, signal) {
    const r = await fetch(url, {cache:'no-store', signal});
    if (r.status === 401) throw new Error('请在主窗口登录');
    if (!r.ok) throw new Error(`行情请求失败 (${r.status})`);
    return r.json();
  }
  function getEngine() {
    if (window.LightweightCharts) return Promise.resolve();
    if (!engine) engine = new Promise((resolve, reject) => {
      const script = document.createElement('script'); script.src = './vendor/lightweight-charts.standalone.production.js';
      script.onload = resolve; script.onerror = () => { script.remove(); engine = null; reject(new Error('图表引擎加载失败')); }; document.head.append(script);
    });
    return engine;
  }
  function paint(result) {
    const LC = window.LightweightCharts, bars = result.bars, nav = result.kind === 'nav', item = items.find(x => key(x) === selected);
    if (!bars?.length) throw new Error('暂时没有K线数据');
    if (!chart) {
      chart = LC.createChart($('mini-bars'), {width:$('mini-bars').clientWidth,height:$('mini-bars').clientHeight,
        layout:{background:{color:theme.matches?'#090909':'#ffffff'},textColor:theme.matches?'#b3b3ac':'#626262',fontSize:10},
        grid:{vertLines:{visible:false},horzLines:{visible:false}},rightPriceScale:{borderVisible:false,scaleMargins:{top:.12,bottom:.12}},
        timeScale:{borderVisible:false,timeVisible:['15m','1h','4h'].includes(period),secondsVisible:false},
        handleScroll:{mouseWheel:false,pressedMouseMove:true,horzTouchDrag:true,vertTouchDrag:false},handleScale:{mouseWheel:false,pinch:true},localization:{locale:'zh-CN'}});
      const precision = bars.at(-1).close < 10 ? 4 : 2;
      const options={priceFormat:{type:'price',precision,minMove:10 ** -precision},priceLineVisible:false};
      const up=theme.matches?'#ff202f':'#e60023',down=theme.matches?'#00ff00':'#008000';
      series=nav?chart.addLineSeries({...options,color:theme.matches?'#ffad21':'#a85a00',lineWidth:2}):chart.addCandlestickSeries({...options,upColor:up,downColor:down,wickUpColor:up,wickDownColor:down,borderVisible:false});
    }
    const range=last?chart.timeScale().getVisibleLogicalRange():null;
    series.setData(nav?bars.map(b=>({time:b.time,value:b.close})):bars);
    if(range)chart.timeScale().setVisibleLogicalRange(range);else chart.timeScale().setVisibleLogicalRange({from:Math.max(0,bars.length-45),to:bars.length+2});
    const b=bars.at(-1), previous=bars.at(-2)?.close, change=previous?(b.close/previous-1)*100:null;
    if(item?.market==='CRYPTO')for(const option of $('chart-symbol').options)if(option.value===selected)option.textContent=item.symbol+(result.currency||'');
    const precision = b.close<10?4:2;
    $('chart-price').textContent=`${b.close.toLocaleString('zh-CN',{maximumFractionDigits:precision})} ${result.currency || ''}`;
    $('chart-change').textContent=change==null?'—':`${change>0?'+':''}${change.toFixed(2)}%`;
    $('chart-change').className=change>0?'up':change<0?'down':'flat';
    const stamp=new Date(b.time*1000).toLocaleString('zh-CN',{timeZone:['15m','1h','4h'].includes(period)?'Asia/Shanghai':'UTC'});
    status(`${result.stale?'缓存 · 更新失败':nav?'基金净值':result.delayed?'参考行情 · 可能延迟':streamState==='live'?'实时推送':'行情轮询'} · ${stamp} · ${result.source} · 涨跌为相邻K线收盘比较`); last=result;
  }
  function stopStream(){stream?.close();stream=null;streamKey='';streamState='off';liveBaseline=null;clearTimeout(liveFrame);liveFrame=0;repairPending=false;}
  function startStream(result,item){
    const currencyMatches=['binance','okx'].includes(result.liveProvider)?result.currency==='USDT':result.liveProvider==='kraken'&&result.currency==='USD';
    if(!['BTC','ETH'].includes(item?.symbol)||item.market!=='CRYPTO'||result.stale||document.hidden||!opened
      ||!currencyMatches) {stopStream();return;}
    const streamId=`${key(item)}:${period}:${result.liveProvider}:${result.currency}`;
    if(stream&&streamKey===streamId)return;
    stopStream();streamKey=streamId;liveBaseline=result.liveBaseline||null;
    stream=openCandleStream({symbol:item.symbol,interval:period,provider:result.liveProvider,
      onRecovered(){if(streamKey===streamId)repairPending=true;},
      onState(state){if(streamKey!==streamId)return;streamState=state;if(state==='fallback')status('实时连接暂不可用 · 自动重连 · 5秒轮询备用行情');},
      onBar(bar){
        if(streamKey!==streamId||!chart||!last||document.hidden||!opened)return false;
        const next=mergeLiveBar(last.bars,bar,period,liveBaseline,result.liveProvider);if(!next)return false;
        liveBaseline=bar;last.bars=next;
        if(liveFrame)return true;
        liveFrame=setTimeout(()=>{liveFrame=0;if(streamKey!==streamId||!series||!last)return;
          const current=last.bars.at(-1),range=chart.timeScale().getVisibleLogicalRange();
          series.update(last.kind==='nav'?{time:current.time,value:current.close}:current);
          if(range)chart.timeScale().setVisibleLogicalRange(range);
          const previous=last.bars.at(-2)?.close,change=previous?(current.close/previous-1)*100:null,precision=current.close<10?4:2;
          $('chart-price').textContent=`${current.close.toLocaleString('zh-CN',{maximumFractionDigits:precision})} ${last.currency||''}`;
          $('chart-change').textContent=change==null?'—':`${change>0?'+':''}${change.toFixed(2)}%`;
          $('chart-change').className=change>0?'up':change<0?'down':'flat';
          status(`实时推送 · ${last.source} · ${new Date().toLocaleTimeString('zh-CN')}`);
        },250);return true;
      }});
  }
  async function refresh() {
    if (closed || !opened || document.hidden || loading) return;
    loading=true;lastRefreshAt=Date.now(); const token=++seq, controller=new AbortController(); abort=controller;
    const timeout=setTimeout(()=>controller.abort(),20000);
    try {
      await getEngine();
      if(Date.now()-lastPositions>300000){const prior=selected,positions=await json('/api/positions',controller.signal);if(token!==seq)return;items=miniSymbols(positions.positions || []);controls();lastPositions=Date.now();if(prior!==selected){stopStream();chart?.remove();chart=null;series=null;last=null;chartItemKey='';}}
      const item=items.find(x=>key(x)===selected);
      status(last?'更新中…':'加载K线…');
      const provider=miniSource(item);
      const result=await json(`/api/market/chart?market=${encodeURIComponent(item.market)}&symbol=${encodeURIComponent(item.symbol)}&interval=${period}${provider?'&provider='+provider:''}`,controller.signal);
      if(token!==seq || !opened || document.hidden)return;
      if(chartItemKey!==key(item)){chart?.remove();chart=null;series=null;last=null;chartItemKey=key(item);}
      repairPending=false;paint(result);startStream(result,item);save();
    } catch(e) { if(token===seq)status(`${last?'保留上次行情 · ':''}${e.name==='AbortError'?'连接超时，请刷新':e.message}`); }
    finally {clearTimeout(timeout);if(token===seq){loading=false;abort=null;}}
  }
  function reset(){if(closed)return;stopStream();abort?.abort();abort=null;seq++;loading=false;chart?.remove();chart=null;series=null;last=null;chartItemKey='';$('chart-price').textContent='—';$('chart-change').textContent='—';controls();save();refresh();}
  function toggle(resize=true){$('mini-chart').hidden=!opened;document.querySelector('.card').classList.toggle('chart-open',opened);$('b-chart').classList.toggle('on',opened);$('b-chart').setAttribute('aria-expanded',String(opened));$('b-chart').setAttribute('aria-label',opened?'收起 mini K线':'展开 mini K线');save();if(resize)desk?.setMiniChartExpanded?.(opened);if(opened)refresh();else{stopStream();abort?.abort();abort=null;seq++;loading=false;} }
  $('b-chart').addEventListener('click',()=>{opened=!opened;toggle();});
  $('chart-symbol').addEventListener('change',()=>{selected=$('chart-symbol').value;reset();});
  $('chart-period').addEventListener('change',()=>{period=$('chart-period').value;reset();});
  resizeObserver=new ResizeObserver(()=>{if(chart && opened)chart.resize($('mini-bars').clientWidth,$('mini-bars').clientHeight);});resizeObserver.observe($('mini-bars'));
  theme.addEventListener('change',reset);
  document.addEventListener('visibilitychange',()=>{if(document.hidden){stopStream();abort?.abort();abort=null;seq++;loading=false;}else{lastPositions=0;refresh();}});
  window.addEventListener('pagehide',()=>{stopStream();abort?.abort();abort=null;seq++;save();});
  controls();toggle();pollTimer=setInterval(()=>{if(closed||!opened||document.hidden||loading)return;const item=items.find(x=>key(x)===selected),fast=item?.market==='CRYPTO'&&['BTC','ETH'].includes(item.symbol);const intervalMs=repairPending?0:fast&&streamState==='live'?60000:fast?5000:30000;if(Date.now()-lastRefreshAt>=intervalMs)refresh();},1000);return{refresh,close(){if(closed)return;closed=true;stopStream();abort?.abort();abort=null;seq++;loading=false;clearInterval(pollTimer);resizeObserver.disconnect();chart?.remove();chart=null;series=null;}};
}
