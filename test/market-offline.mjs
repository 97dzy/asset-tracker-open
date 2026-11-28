import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../public/market-terminal.js',import.meta.url),'utf8');
let opened=0,closed=0;
const navigator={onLine:true};
const context=vm.createContext({document:{hidden:false},navigator,Date,
  openCandleStream:()=>{opened++;return {close(){closed++;}};}});
const methods=source.slice(source.indexOf('  stopLive('),source.indexOf('  choose('));
vm.runInContext(`class Subject {${methods}};globalThis.Subject=Subject`,context);
const subject=new context.Subject();
Object.assign(subject,{selected:{market:'CRYPTO',symbol:'BTC'},interval:'1d',
  data:{liveProvider:'okx',source:'okx',currency:'USDT'},liveFrame:{cancel(){}},status(){}});

subject.startLive();
assert.equal(opened,1,'Online chart opens its stream');
navigator.onLine=false;
subject.stopLive();
assert.equal(closed,1,'Offline transition closes the current stream');
// A chart request begun online may resolve after the offline handler closes it.
subject.startLive();
assert.equal(opened,1,'Late chart response must not reopen a stream while offline');
assert.equal(subject.live,null);
navigator.onLine=true;
subject.startLive();
assert.equal(opened,2,'Returning online can open a new stream');
subject.startLive();
assert.equal(opened,2,'Repeated online callbacks retain one stream');
subject.stopLive();
assert.equal(closed,2);
console.log('Market offline: late chart response stays disconnected, online resume and stream deduplication passed');
