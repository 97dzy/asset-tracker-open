import assert from 'node:assert/strict';
import {openCandleStream} from '../public/market-live.js';
class Clock{
 time=0;id=0;jobs=new Map();
 setTimeout=(fn,ms)=>{const id=++this.id;this.jobs.set(id,{fn,at:this.time+ms});return id;};
 clearTimeout=id=>this.jobs.delete(id);
 tick(ms){const end=this.time+ms;for(;;){const next=[...this.jobs].sort((a,b)=>a[1].at-b[1].at)[0];if(!next||next[1].at>end)break;this.time=next[1].at;this.jobs.delete(next[0]);next[1].fn();}this.time=end;}
}
class Socket{
 static all=[];readyState=0;handlers={};sent=[];
 constructor(url){this.url=url;Socket.all.push(this);}
 addEventListener(name,fn){(this.handlers[name]??=[]).push(fn);}
 emit(name,event={}){for(const fn of this.handlers[name]||[])fn(event);}
 open(){this.readyState=1;this.emit('open');}
 send(s){this.sent.push(s);}
 close(code=1000){this.readyState=3;this.emit('close',{code});}
 message(msg){this.emit('message',{data:typeof msg==='string'?msg:JSON.stringify(msg)});}
}
const candle={arg:{channel:'candle15m',instId:'BTC-USDT'},data:[[1800000000000,'100','110','90','105','5']]};
const setup=extra=>{const clock=new Clock(),states=[],failures=[],recoveries=[];const stream=openCandleStream({symbol:'BTC',interval:'15m',provider:'okx',relayOrigin:'https://ledger.test',WebSocketClass:Socket,timers:clock,now:()=>clock.time,random:()=>.5,onState:s=>states.push(s),onUnavailable:s=>failures.push(s),onRecovered:s=>recoveries.push(s),...extra});return {clock,states,failures,recoveries,stream};};
{
 const t=setup(),s=Socket.all.at(-1);t.clock.tick(14000);assert.equal(s.readyState,0,'Slow handshake is not killed at four seconds');s.open();s.message(candle);
 for(let i=0;i<3;i++){t.clock.tick(10000);s.message({type:'market-heartbeat'});}
 assert.equal(s.readyState,1,'Quiet candle stream survives transport heartbeats');assert.equal(t.states.at(-1),'live');
 t.clock.tick(21000);assert.equal(t.states.at(-1),'fallback','Heartbeat does not pretend candle freshness');
 t.stream.close();assert.equal(t.clock.jobs.size,0,'Close clears watchdog and retries');
}
{
 const t=setup();let s=Socket.all.at(-1);s.open();s.message(candle);s.close();t.clock.tick(1000);s=Socket.all.at(-1);s.open();s.message(candle);
 assert.equal(t.recoveries.length,1,'Reconnect asks consumer for history repair');s.message(candle);assert.equal(t.recoveries.length,1,'Only one repair per recovery');
 s.close();assert.deepEqual(t.failures,['okx'],'Rapid flapping triggers source failover even with a brief valid candle');
 t.stream.close();assert.equal(t.clock.jobs.size,0);
}
{
 const t=setup();let s=Socket.all.at(-1);s.open();s.message(candle);s.close(1012);t.clock.tick(100);s=Socket.all.at(-1);s.open();s.message(candle);
 assert.equal(t.failures.length,0,'Planned session renewal is not a source failure');assert.equal(t.recoveries.length,1);
 const old=s;t.stream.close();old.message(candle);t.clock.tick(120000);assert.equal(t.clock.jobs.size,0);
}
{
 const t=setup(),s=Socket.all.at(-1);s.open();
 for(let i=0;i<10;i++){s.message({type:'market-heartbeat'});t.clock.tick(10000);}
 assert.equal(s.readyState,3,'Fresh transport with no data still recovers after freshness deadline');t.stream.close();
}
console.log('Market recovery: slow connect, quiet heartbeat, stale data, flapping failover, reconnect repair, planned renewal and teardown passed');
