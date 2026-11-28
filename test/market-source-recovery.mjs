import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {reconcileLiveHistory,barUpdatePlan,refreshDelay,toBar} from '../public/market-terminal-state.js';
const source=readFileSync(new URL('../public/market-terminal.js',import.meta.url),'utf8');
let subscription;const tasks=[];
const context=vm.createContext({Map,Date,performance,AbortController,setTimeout,clearTimeout,encodeURIComponent,document:{hidden:false},reconcileLiveHistory,barUpdatePlan,refreshDelay,toBar,queueMicrotask:fn=>tasks.push(fn),openCandleStream:options=>{subscription=options;return {close(){}};}});
const loadMethods=source.slice(source.indexOf('  async load('),source.indexOf('  createChart('));
const liveMethods=source.slice(source.indexOf('  stopLive('),source.indexOf('  choose('));
vm.runInContext(`class Subject {${loadMethods}${liveMethods} };globalThis.Subject=Subject`,context);
const bars=[{time:1800000000,open:100,high:110,low:90,close:105,volume:10},{time:1800000900,open:105,high:112,low:100,close:108,volume:12}];
const data=provider=>({bars:structuredClone(bars),liveProvider:provider,source:provider,currency:provider==='kraken'?'USD':'USDT'});
const make=()=>{const s=new context.Subject();Object.assign(s,{K:true,selected:{market:'CRYPTO',symbol:'BTC'},interval:'15m',seq:0,data:data('okx'),loadedAt:0,liveFrame:{cancel(){}},chart:{resetData(){s.resets=(s.resets||0)+1;}},el:{querySelector:()=>({})},embedded:true,saveView(){},restoreView(){},paint(){},paintQuote(){},paintBar(){},status(){},liveState:'off'});return s;};
{
 const s=make();let path;s.api=async url=>{path=url;return data('okx');};await s.load(true);assert.match(path,/provider=okx/,'Healthy venue stays pinned across REST repair');
 s.stopLive();s.failedSources=new Map([['okx',Date.now()+120000]]);s.api=async url=>{path=url;return data('binance');};await s.load(true);
 assert.match(path,/avoid=okx/);assert.doesNotMatch(path,/provider=okx/);assert.equal(s.data.source,'binance');assert.equal(s.resets,1,'Changing venue replaces full history even if close prices match');
 s.stopLive();
}
{
 const s=make();s.startLive();subscription.onUnavailable('okx');assert(s.failedSources.get('okx')>Date.now());assert.equal(s.live,null);assert(s.repairPending);assert.equal(tasks.length,1);tasks.length=0;
 s.startLive();assert.equal(s.live,null,'Cooling source cannot immediately reconnect through stale REST callback');
}
{
 const s=make();s.startLive();s.liveState='live';const current=s.data,stream=s.live;s.api=async()=>({...data('okx'),stale:true});await s.load(true);
 assert.equal(s.data,current);assert.equal(s.live,stream,'HTTP backfill failure does not interrupt healthy WS');s.stopLive();
}
console.log('Market source recovery: venue pinning, cooldown, full replacement, stale race guard and healthy-stream preservation passed');
{
 const s=make();s.sourceMode='binance';s.data=data('binance');s.startLive();const stream=s.live;subscription.onUnavailable('binance');
 assert.equal(s.live,stream,'Fixed Binance keeps reconnecting instead of silently changing exchange');assert(!s.failedSources?.size);s.stopLive();
}
