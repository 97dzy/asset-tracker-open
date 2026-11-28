import assert from 'node:assert/strict';
import {marketStreamConfig,openMarketStream} from '../src/market-stream.js';
import {boundedRefresh} from '../src/quote-refresh-policy.js';
assert.equal(marketStreamConfig('okx','BTC','1d').url,'https://ws.okx.com/ws/v5/business');
assert.equal(marketStreamConfig('okx','BTC','1d').subscribe.args[0].channel,'candle1Dutc');
assert.throws(()=>marketStreamConfig('bad','BTC','1d'));
assert.throws(()=>marketStreamConfig('okx','BTC/../../','1d'));
assert.throws(()=>marketStreamConfig('okx','ETHS','1d'));
assert.throws(()=>marketStreamConfig('okx','BTC','1s'));
class Socket {
 constructor(){this.listeners={};this.sent=[];this.closed=false;}
 accept(){this.accepted=true;}
 addEventListener(name,fn){(this.listeners[name]??=[]).push(fn);}
 emit(name,data={}){for(const fn of this.listeners[name]||[])fn(data);}
 send(data){this.sent.push(data);}
 close(){if(this.closed)return;this.closed=true;this.emit('close');}
}
let server;class Pair{constructor(){this[0]=new Socket();this[1]=server=new Socket();}}
const upstream=new Socket();let requested,upstreamSignal,handshakeCleared=false;
const nativeSetTimeout=globalThis.setTimeout,nativeClearTimeout=globalThis.clearTimeout;
const handshakeTimers=new Set();
globalThis.setTimeout=(fn,ms,...args)=>{const id=nativeSetTimeout(fn,ms,...args);if(ms===10000)handshakeTimers.add(id);return id;};
globalThis.clearTimeout=id=>{if(handshakeTimers.has(id))handshakeCleared=true;return nativeClearTimeout(id);};
const request=new Request('https://test/api/market/stream?provider=okx&symbol=BTC&interval=15m',{headers:{Upgrade:'websocket'}});
const response=await openMarketStream(request,{Pair,fetcher:async (url,options)=>{requested=url;upstreamSignal=options.signal;return {status:101,webSocket:upstream};},respond:client=>({client,status:101})});
globalThis.setTimeout=nativeSetTimeout;globalThis.clearTimeout=nativeClearTimeout;
assert(handshakeCleared,'Handshake deadline is disarmed after successful upgrade');assert(!upstreamSignal.aborted,'Established socket must not inherit a timed abort');
assert.equal(response.status,101);assert.ok(upstream.accepted&&server.accepted);assert.ok(!requested.includes(':8443'));
assert.equal(JSON.parse(upstream.sent[0]).args[0].instId,'BTC-USDT');
upstream.emit('message',{data:'{"data":[1]}'});assert.equal(server.sent[0],'{"data":[1]}');
const count=upstream.sent.length;server.emit('message',{data:'{"op":"login","secret":"ignored"}'});assert.equal(upstream.sent.length,count,'Client cannot inject commands');
upstream.emit('message',{data:'x'.repeat(131073)});assert.ok(server.closed&&upstream.closed);
assert.equal((await openMarketStream(new Request(request.url))).status,426);
assert.equal((await openMarketStream(request,{fetcher:async()=>{throw Error('offline');}})).status,502);
let finish,registered;const task=new Promise(resolve=>finish=resolve);
const result=await boundedRefresh(task,{budgetMs:10,waitUntil:promise=>registered=promise});assert.equal(result.pending,true);finish({refreshed:['CRYPTO']});await registered;
assert.deepEqual(await boundedRefresh(Promise.resolve({ok:true}),{budgetMs:10}),{ok:true});
console.log('Market stream: validated fixed subscription, 443 endpoint, message/close cleanup, command isolation and bounded background refresh passed');
