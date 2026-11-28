import assert from 'node:assert/strict';
import { openCandleStream, mergeLiveBar } from '../public/market-live.js';

class MockSocket {
  static instances = [];
  constructor(url) { this.url = url; this.handlers = {}; this.readyState = 0; this.sent = []; MockSocket.instances.push(this); }
  addEventListener(name, fn) { (this.handlers[name] ||= []).push(fn); }
  emit(name, data = {}) { for (const fn of this.handlers[name] || []) fn(data); }
  send(value) { this.sent.push(value); }
  close() { this.readyState = 3; this.emit('close'); }
  open() { this.readyState = 1; this.emit('open'); }
  message(value) { this.emit('message', { data: JSON.stringify(value) }); }
}
const bar = (time, open = 100, high = 110, low = 90, close = 105, volume = 5) => ({ time, open, high, low, close, volume });

assert.throws(() => openCandleStream({ symbol: 'ETHS', interval: '1h', provider: 'binance', WebSocketClass: MockSocket }));
const solEvents=[],sol=openCandleStream({symbol:'SOL',interval:'1h',provider:'binance',WebSocketClass:MockSocket,onBar:b=>solEvents.push(b)});
const solSocket=MockSocket.instances.at(-1);assert.equal(solSocket.url,'wss://data-stream.binance.vision/ws/solusdt@kline_1h');solSocket.open();
solSocket.message({e:'kline',s:'SOLUSDT',k:{s:'SOLUSDT',i:'1h',t:1800000000000,o:'100',h:'110',l:'90',c:'105',v:'5'}});
assert.equal(solEvents.length,1);sol.close();
assert.throws(() => openCandleStream({ symbol: 'BTC', interval: '1s', provider: 'kraken', WebSocketClass: MockSocket }));

const bEvents = [], bStates = [];
const binance = openCandleStream({ symbol: 'BTC', interval: '1h', provider: 'binance', WebSocketClass: MockSocket, onBar: x => bEvents.push(x), onState: x => bStates.push(x) });
const bSocket = MockSocket.instances.at(-1);
assert.equal(bSocket.url, 'wss://data-stream.binance.vision/ws/btcusdt@kline_1h');
assert.deepEqual(bStates, ['connecting']);
bSocket.open();
assert.deepEqual(bStates, ['connecting']);
const kline = { e: 'kline', s: 'BTCUSDT', k: { s: 'BTCUSDT', i: '1h', t: 1_800_000_000_000, o: '100', h: '110', l: '90', c: '105', v: '5' } };
bSocket.message({ ...kline, s: 'ETHUSDT', k: { ...kline.k, s: 'ETHUSDT' } });
bSocket.message({ ...kline, k: { ...kline.k, i: '4h' } });
bSocket.message({ ...kline, k: { ...kline.k, h: '99' } });
bSocket.message(kline);
assert.deepEqual(bEvents, [bar(1_800_000_000, 100, 110, 90, 105, 5)]);
assert.ok(bStates.includes('live'));
binance.close();
assert.equal(bSocket.readyState, 3);
bSocket.message(kline);
assert.equal(bEvents.length, 1);

const kEvents = [], kStates = [];
const kraken = openCandleStream({ symbol: 'ETH', interval: '1mo', provider: 'kraken', WebSocketClass: MockSocket, onBar: x => kEvents.push(x), onState: x => kStates.push(x) });
const kSocket = MockSocket.instances.at(-1);
assert.equal(kSocket.url, 'wss://ws.kraken.com/v2');
kSocket.open();
assert.deepEqual(JSON.parse(kSocket.sent[0]), { method: 'subscribe', params: { channel: 'ohlc', symbol: ['ETH/USD'], interval: 1440, snapshot: true } });
kSocket.message({ channel: 'ohlc', data: [
  { symbol: 'BTC/USD', interval: 1440, interval_begin: '2026-10-01T00:00:00Z', open: '100', high: '110', low: '90', close: '105', volume: '5' },
  { symbol: 'ETH/USD', interval: 60, interval_begin: '2026-10-01T00:00:00Z', open: '100', high: '110', low: '90', close: '105', volume: '5' },
  { symbol: 'ETH/USD', interval: 1440, interval_begin: '2026-10-01T00:00:00Z', open: '100', high: '110', low: '90', close: '105', volume: '5' },
  { symbol: 'ETH/USD', interval: 1440, interval_begin: '2026-10-02T00:00:00Z', open: '105', high: '120', low: '95', close: '115', volume: '3' },
] });
assert.equal(kEvents.length, 2);
assert.equal(kEvents[0].time, Date.parse('2026-10-01T00:00:00Z') / 1000);
assert.ok(kStates.includes('live'));
kSocket.message({ method: 'subscribe', success: false });
assert.ok(kStates.includes('fallback'));
kraken.close();

const first = bar(Date.parse('2026-10-01T00:00:00Z') / 1000, 10, 12, 9, 11, 4);
const sameDayUpdate = { ...first, high: 13, close: 12, volume: 6 };
const monthly = mergeLiveBar([], first, '1mo');
assert.equal(monthly[0].time, Date.parse('2026-10-01T00:00:00Z') / 1000);
assert.deepEqual(mergeLiveBar(monthly, sameDayUpdate, '1mo', first)[0], { ...monthly[0], high: 13, close: 12, volume: 6 });
const nextDay = bar(Date.parse('2026-10-02T00:00:00Z') / 1000, 12, 14, 11, 13, 3);
assert.deepEqual(mergeLiveBar(monthly, nextDay, '1mo', sameDayUpdate)[0], { ...monthly[0], high: 14, low: 9, close: 13, volume: 7 });
const history = [bar(10), bar(20)];
assert.deepEqual(mergeLiveBar(history, bar(20, 101), '1h'), [history[0], bar(20, 101)]);
assert.equal(mergeLiveBar(history, bar(9), '1h'), null);
assert.deepEqual(mergeLiveBar(history, bar(30), '1h'), [...history, bar(30)]);
assert.equal(mergeLiveBar(history, { ...bar(30), volume: -1 }, '1h'), null);
const binanceMonth = { ...first, time: Date.parse('2026-10-01T00:00:00Z') / 1000, volume: 20 };
assert.deepEqual(mergeLiveBar([monthly[0]], binanceMonth, '1mo')[0], binanceMonth);
console.log('market-live: ok');

const oBars=[],oStates=[];
const okx=openCandleStream({symbol:'BTC',interval:'1d',provider:'okx',relayOrigin:'https://ledger.test',WebSocketClass:MockSocket,onBar:b=>oBars.push(b),onState:s=>oStates.push(s)});
const oSocket=MockSocket.instances.at(-1);assert.equal(oSocket.url,'wss://ledger.test/api/market/stream?provider=okx&symbol=BTC&interval=1d');
oSocket.open();assert.equal(oSocket.sent.length,0,'Relay owns subscription; client cannot double-subscribe');
oSocket.message({arg:{channel:'candle1Dutc',instId:'ETH-USDT'},data:[[1800000000000,'100','110','90','105','8']]});assert.equal(oBars.length,0);
oSocket.message({arg:{channel:'candle1Dutc',instId:'BTC-USDT'},data:[[1800000000000,'100','110','90','105','8']]});
assert.equal(oBars[0].close,105);assert.equal(oBars[0].volume,8);assert.ok(oStates.includes('live'));okx.close();assert.equal(oSocket.readyState,3);
const t=Date.parse('2026-10-01T00:00:00Z')/1000;
const base=bar(t,100,110,90,105,10), source=bar(t+60,100,110,90,105,4);
assert.equal(mergeLiveBar([base],source,'2m',null,'binance'),null,'history requires source baseline');
const updated=mergeLiveBar([base],{...source,volume:6},'2m',source,'binance');
assert.equal(updated[0].volume,12,'cumulative source volume adds only delta');
assert.equal(updated[0].open,base.open);
assert.equal(mergeLiveBar(updated,{...source,volume:6},'2m',{...source,volume:6},'binance')[0].volume,12);
assert.equal(mergeLiveBar([base],{...source,sourceInterval:'5m'},'2m',source,'binance'),null);
assert.deepEqual(mergeLiveBar([binanceMonth],{...binanceMonth,volume:21},'1mo',null,'binance')[0],{...binanceMonth,volume:21});
const seconds=openCandleStream({symbol:'BTC',interval:'15s',provider:'binance',WebSocketClass:MockSocket});
assert.ok(MockSocket.instances.at(-1).url.endsWith('@kline_1s'));seconds.close();
