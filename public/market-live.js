import { PERIODS, barBucket, providerInterval, providerPeriod } from './market-periods.js?v=20261101-okx';
const providers = {
  binance: {
    url: symbol => `wss://data-stream.binance.vision/ws/${symbol.toLowerCase()}@kline_`,
  },
  kraken: {},
  okx: {},
};
const periods = PERIODS.map(([key])=>key);
const validBar = b => b && ['time', 'open', 'high', 'low', 'close', 'volume'].every(k => Number.isFinite(b[k]))
  && b.time > 0 && b.open > 0 && b.high > 0 && b.low > 0 && b.close > 0 && b.volume >= 0
  && b.high >= Math.max(b.open, b.close, b.low) && b.low <= Math.min(b.open, b.close, b.high);
const timestamp = value => {
  const n = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(n) ? Math.floor(n / (typeof value==='number'&&n<1e11?1:1000)) : NaN;
};

function normalizeSymbol(value) {
  if (value === 'BTC' || value === 'BTC/USD' || value === 'BTCUSDT') return { asset: 'BTC', binance: 'BTCUSDT', kraken: 'BTC/USD' };
  if (value === 'ETH' || value === 'ETH/USD' || value === 'ETHUSDT') return { asset: 'ETH', binance: 'ETHUSDT', kraken: 'ETH/USD' };
  if(typeof value==='string'&&/^[A-Z0-9]{2,20}$/.test(value)&&value!=='ETHS')return {asset:value,binance:`${value}USDT`,kraken:`${value}/USD`};
  return null;
}

function binanceBar(message) {
  const k = message?.k;
  if (!k || typeof k !== 'object') return null;
  const bar = { time: timestamp(k.t), open: Number(k.o), high: Number(k.h), low: Number(k.l), close: Number(k.c), volume: Number(k.v) };
  return validBar(bar) ? bar : null;
}

function krakenBar(row) {
  const bar = { time: timestamp(row?.interval_begin), open: Number(row?.open), high: Number(row?.high), low: Number(row?.low), close: Number(row?.close), volume: Number(row?.volume) };
  return validBar(bar) ? bar : null;
}

function listen(socket, event, fn) {
  if (typeof socket.addEventListener === 'function') socket.addEventListener(event, fn);
  else socket[`on${event}`] = fn;
}

export function openCandleStream({ symbol, interval, provider, onBar, onState, onUnavailable, onRecovered, WebSocketClass = globalThis.WebSocket, relayOrigin=globalThis.location?.protocol==='https:'?globalThis.location.origin:null, timers=globalThis, now=Date.now, random=Math.random } = {}) {
  const instrument = normalizeSymbol(symbol), source = String(provider || '').toLowerCase();
  const sourceInterval=providerInterval(source,interval);
  if (!instrument || !periods.includes(interval) || !providers[source] || sourceInterval==null) throw new TypeError('Unsupported live candle stream');
  if (typeof WebSocketClass !== 'function') throw new TypeError('WebSocket is unavailable');
  let closed = false, socket, retryTimer, heartbeatTimer, retry = 0, generation = 0, failures=0, lastTraffic=0,lastData=0,connectedAt=0,recovering=false,hadData=false,notified=false;
  const emitState = state => { if (!closed) onState?.(state); };
  const clearHeartbeat = () => { timers.clearTimeout(heartbeatTimer); heartbeatTimer = null; };
  const cleanupSocket = ws => {
    clearHeartbeat();
    if (ws && ws.readyState < 2) { try { ws.close(); } catch {} }
  };
  const reconnect = (state = 'fallback', planned=false) => {
    if (closed) return;
    emitState(state);
    const oldSocket = socket; socket = null; generation++;
    cleanupSocket(oldSocket);
    timers.clearTimeout(retryTimer);
    if(!planned&&++failures>=2&&!notified){notified=true;onUnavailable?.(source);}
    const delay = planned?100:Math.round(Math.min(15000,1000*2**Math.min(retry++,4))*(.8+random()*.4));
    if(!closed)retryTimer = timers.setTimeout(connect, delay);
  };
  const armHeartbeat = (ws,timeout=5000) => {
    clearHeartbeat();
    heartbeatTimer = timers.setTimeout(() => {
      if(closed||socket!==ws)return;
      const age=now()-lastData;
      if(ws.readyState!==1||now()-lastTraffic>45000||age>90000){reconnect('fallback');return;}
      if(age>45000)emitState('fallback'); // connected is not the same as fresh
      try{if(relayOrigin)ws.send(JSON.stringify({type:'market-ping'}));else if(source==='okx')ws.send('ping');}catch{reconnect();return;}
      armHeartbeat(ws);
    }, timeout);
  };
  const accepted=(ws,bar)=>{
    if(!validBar(bar))return;
    // Valid subscription traffic proves data freshness even if the consumer
    // rejects an older snapshot or is waiting for a resampling baseline.
    lastData=now();
    if(onBar?.(bar)===false)return;
    hadData=true;if(now()-connectedAt>=30000){failures=0;retry=0;notified=false;}
    emitState('live');if(recovering){recovering=false;onRecovered?.(source);}
  };
  function connect() {
    if (closed) return;
    const id = ++generation;
    emitState('connecting');
    let ws;
    try {
      const direct = source === 'binance'
        ? providers.binance.url(instrument.binance) + sourceInterval
        : source==='okx'?'wss://ws.okx.com/ws/v5/business':'wss://ws.kraken.com/v2';
      const url=relayOrigin?relayOrigin.replace(/^https:/,'wss:')+`/api/market/stream?provider=${source}&symbol=${instrument.asset}&interval=${interval}`:direct;
      ws = new WebSocketClass(url); socket = ws;
      heartbeatTimer=timers.setTimeout(()=>{if(!closed&&socket===ws&&ws.readyState!==1)reconnect();},15000);
    } catch { reconnect('fallback'); return; }
    const current = () => !closed && socket === ws && generation === id;
    listen(ws, 'open', () => {
      if (!current()) return;
      recovering=hadData||failures>0;connectedAt=lastTraffic=lastData=now();armHeartbeat(ws);
      try{
        if(!relayOrigin&&source==='kraken')ws.send(JSON.stringify({method:'subscribe',params:{channel:'ohlc',symbol:[instrument.kraken],interval:sourceInterval,snapshot:true}}));
        if(!relayOrigin&&source==='okx')ws.send(JSON.stringify({op:'subscribe',args:[{channel:'candle'+sourceInterval,instId:instrument.asset+'-USDT'}]}));
      }catch{reconnect();}
    });
    listen(ws, 'message', event => {
      if (!current()) return;
      lastTraffic=now();
      let msg;
      try { msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data)); } catch { return; }
      if (source === 'binance') {
        if (msg?.e !== 'kline' || msg?.s !== instrument.binance || msg?.k?.s !== instrument.binance || msg?.k?.i !== sourceInterval) return;
        const bar = binanceBar(msg); if (!bar) return;
        accepted(ws,bar);
      } else if(source==='okx'){
        if(msg?.event==='error'){reconnect('fallback');return;}
        if(msg?.arg?.channel!=='candle'+sourceInterval||msg?.arg?.instId!==instrument.asset+'-USDT'||!Array.isArray(msg.data))return;
        for(const row of msg.data){const bar={time:timestamp(Number(row[0])),open:Number(row[1]),high:Number(row[2]),low:Number(row[3]),close:Number(row[4]),volume:Number(row[5])};
          accepted(ws,bar);
        }
      } else {
        if (msg?.method === 'subscribe' && msg?.success === false) { reconnect('fallback'); return; }
        if (msg?.channel !== 'ohlc' || !Array.isArray(msg?.data)) return;
        const expected = sourceInterval;
        const rows = msg.data.filter(row => row?.symbol === instrument.kraken && Number(row?.interval) === expected);
        for (const row of rows) { const bar = krakenBar(row); if(bar)accepted(ws,bar); }
      }
    });
    listen(ws, 'error', () => { if (current()) reconnect('fallback'); });
    listen(ws, 'close', event => { if (current()) reconnect('fallback',event?.code===1012); });
  }
  connect();
  return { close() { if (closed) return; closed = true; generation++; timers.clearTimeout(retryTimer); clearHeartbeat(); cleanupSocket(socket); socket = null; } };
}

export function mergeLiveBar(bars, incoming, interval, previousSourceBar, provider) {
  if (!Array.isArray(bars) || !validBar(incoming) || !periods.includes(interval)) return null;
  if(provider) {
    const sourcePeriod=providerPeriod(provider,interval);
    if(!sourcePeriod || (incoming.sourceInterval!=null && incoming.sourceInterval!==providerInterval(provider,interval)))return null;
    if(sourcePeriod!==interval) {
      const next=bars.slice(),last=next.at(-1),bucket=barBucket(incoming.time,interval);
      if(last && last.time>bucket)return null;
      if(previousSourceBar && (!validBar(previousSourceBar)||previousSourceBar.time>incoming.time))return null;
      if(!last||last.time<bucket)return [...next,{...incoming,time:bucket}];
      // History already contains the source candle; add only its volume change.
      // A source baseline is mandatory to avoid double-counting on connection.
      if(!previousSourceBar)return null;
      const sameSource=barBucket(previousSourceBar.time,sourcePeriod)===barBucket(incoming.time,sourcePeriod);
      const delta=sameSource?incoming.volume-previousSourceBar.volume:incoming.volume;
      next[next.length-1]={time:bucket,open:last.open,high:Math.max(last.high,incoming.high),low:Math.min(last.low,incoming.low),close:incoming.close,volume:Math.max(0,last.volume+delta)};
      return next;
    }
  }
  const next = bars.slice(), last = next.at(-1);
  if (interval !== '1mo' || provider) {
    if (!last) return [...next, { ...incoming }];
    if (incoming.time < last.time) return null;
    if (incoming.time === last.time) next[next.length - 1] = { ...incoming };
    else next.push({ ...incoming });
    return next;
  }
  const date = new Date(incoming.time * 1000), monthStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 1000;
  if (last && last.time > monthStart) return null;
  if (!previousSourceBar && incoming.time === monthStart) {
    if (!last || last.time < monthStart) return [...next, { ...incoming }];
    if (incoming.time < last.time) return null;
    next[next.length - 1] = { ...incoming }; return next;
  }
  if (previousSourceBar && incoming.time < previousSourceBar.time) return null;
  const sourceSameDay = previousSourceBar && Math.floor(previousSourceBar.time / 86400) === Math.floor(incoming.time / 86400);
  const volumeDelta = sourceSameDay ? incoming.volume - previousSourceBar.volume : incoming.volume;
  if (!last || last.time < monthStart) return [...next, { ...incoming, time: monthStart }];
  if (incoming.time < last.time && !sourceSameDay) return null;
  next[next.length - 1] = { time: last.time, open: last.open, high: Math.max(last.high, incoming.high), low: Math.min(last.low, incoming.low), close: incoming.close, volume: Math.max(0, last.volume + volumeDelta) };
  return next;
}
