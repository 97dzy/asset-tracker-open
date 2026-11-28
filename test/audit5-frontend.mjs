import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {createFrameMeter} from '../public/frame-meter.js';
import {createForceRefreshGate} from '../src/quote-refresh-policy.js';
function meterFixture(){
 const pending=new Map(),samples=[];let seq=0;
 const meter=createFrameMeter({requestFrame:cb=>{pending.set(++seq,cb);return seq;},cancelFrame:id=>pending.delete(id),onSample:v=>samples.push(v),now:()=>0});
 return {meter,samples,pending,frame(t){const [id,cb]=pending.entries().next().value;pending.delete(id);cb(t);}};
}
for(const fps of [10,30,60,120,144]){
 const f=meterFixture();assert.equal(f.pending.size,0,'Idle has no measuring loop');f.meter.start(1500,0);f.meter.start(1500,0);assert.equal(f.pending.size,1);
 for(let i=1;i<=fps+1;i++)f.frame(i*1000/fps);
 assert(Math.abs(f.samples[0].fps-fps)<=1,`${fps} interaction fps measurement`);
 f.meter.stop();assert.equal(f.pending.size,0);assert.equal(f.samples.at(-1),null);
 f.meter.start(300,100000);f.frame(100016);assert.equal(f.samples.at(-1),null,'Resume does not count hidden time');f.meter.stop();
}
const slow=meterFixture();slow.meter.start(1000,0);slow.frame(16);slow.frame(1000);
assert.equal(slow.samples[0].fps,2,'A main-thread stall lowers real cadence, no fake 60 cap');assert.equal(slow.samples[0].stalls,1);assert.equal(slow.pending.size,0,'Sampling ends after interaction');slow.meter.stop();
const gate=createForceRefreshGate();
assert(gate(true,0));assert(!gate(true,1));assert(!gate(false,10000));assert(gate(true,10000));
const src=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const c=vm.createContext({crypto:webcrypto,TextEncoder,Uint8Array});
vm.runInContext(src.slice(src.indexOf('async function positionImportBatchKey('),src.indexOf('function wbIcon('))+';globalThis.key=positionImportBatchKey',c);
const first=await c.key('same batch','merge');
assert.equal(first,await c.key('same batch','merge'));assert.notEqual(first,await c.key('new batch','merge'));assert.notEqual(first,await c.key('same batch','replace'));
assert(/^[A-Za-z0-9_-]{1,128}$/.test(first));
c.crypto=null;assert.equal(await c.key('old browser','merge'),await c.key('old browser','merge'));
assert(src.includes('data-terminal-fps'));assert(src.includes("document.addEventListener('visibilitychange',syncTerminalFrameMeter)"));
assert(src.includes("body:{confirm:'CLEAR_ALL_DATA'}"));
const api=readFileSync(new URL('../src/api.js',import.meta.url),'utf8');
assert(!api.slice(api.indexOf("GET('/api/quotes',"),api.indexOf("GET('/api/advice',")).includes('processFundOrders('),'Quote reads cannot confirm holdings');
console.log('Audit5 frontend: measured FPS including stalls/resume, bounded force, batch identity and read-only quotes passed');
