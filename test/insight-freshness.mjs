import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
let now=100000, requests=0, value={enabled:false}, fail=false;
const S={sessionEpoch:0,apiTokenState:null};
const nodes=new Map();
nodes.set('[data-token-state]',{innerHTML:''});
const context=vm.createContext({S,Map,Promise,Date:{now:()=>now},root:{querySelector:s=>nodes.get(s)},
  document:{activeElement:null,createElement:()=>({content:{firstElementChild:{}}})},
  tokenStateInner:() => '<span></span>',
  api:async path=>{requests++;if(fail)throw Error('offline');return value;}});
vm.runInContext('let pendingRender=false;\n'+source.slice(source.indexOf('const asyncPanelCache ='),source.indexOf('function modalAllocation()')),context);
await Promise.all([context.mountAsyncPanels(),context.mountAsyncPanels()]);
assert.equal(requests,1,'Concurrent mounts share one request per panel');
assert.equal(S.apiTokenState.enabled,false);
value={enabled:true};await context.mountAsyncPanels();assert.equal(requests,1,'Passive refresh within TTL is cached');
context.invalidateAsyncPanels();await context.mountAsyncPanels();
assert.equal(S.apiTokenState.enabled,true,'Write/manual invalidation fetches new token state');
now+=60001;value={enabled:false};await context.mountAsyncPanels();
assert.equal(S.apiTokenState.enabled,false);
context.invalidateAsyncPanels();fail=true;await context.mountAsyncPanels();
assert.equal(S.apiTokenState,null,'Failures reset to null for a bounded retry');
const afterFailure=requests;await context.mountAsyncPanels();assert.equal(requests,afterFailure,'Failures do not create a retry storm');
now+=60001;fail=false;value={enabled:false};await context.mountAsyncPanels();assert.equal(S.apiTokenState.enabled,false,'Failure recovers after bounded retry');
let finishOld,applied='';
const old=context.loadAsyncPanel('race',()=>new Promise(resolve=>finishOld=resolve),v=>applied=v);
S.sessionEpoch++;context.invalidateAsyncPanels({clear:true});
finishOld('private-old');await old;assert.equal(applied,'','Previous session cannot populate the new session');
assert.equal(S.apiTokenState,null);
let finishStale;
const stale=context.loadAsyncPanel('token',()=>new Promise(resolve=>finishStale=resolve),v=>applied=v);
context.invalidateAsyncPanels();await context.loadAsyncPanel('token',async()=>'new',v=>applied=v);
finishStale('old');await stale;assert.equal(applied,'new','A late pre-write response cannot overwrite the refreshed data');
// Actual API success paths invalidate; previews remain read-only.
const apiSource=source.slice(source.indexOf('async function api('),source.indexOf('function toast('));
let invalidations=0;
const apiState={sessionEpoch:0,curve:{},review:{request:0},budget:{request:0}};
const apiContext=vm.createContext({S:apiState,Date,AbortSignal,invalidateAsyncPanels:()=>invalidations++,fetch:async()=>({ok:true,status:200,text:async()=>'{}'})});
vm.runInContext(apiSource,apiContext);
for(const path of ['/api/transactions','/api/fund-orders/1/confirm','/api/dca/1','/api/settings','/api/assistant/plan-actions'])await apiContext.api(path,{method:'POST'});
assert.equal(invalidations,5);
await apiContext.api('/api/transactions/preview',{method:'POST'});assert.equal(invalidations,5);
console.log('Insight freshness: TTL, coalescing, mutations, stale responses, session isolation and retry passed');

// 年化基准与组合体检已按需求整体移除：总览不得残留任何面板、徽章或数据引用。
assert(!source.includes('performancePanel('));
assert(!source.includes('xrayPanel('));
assert(!source.includes('/api/xray'));
assert(!source.includes('000300.SS&interval=1d'));
assert(!source.includes('data-annualized'));
assert(!source.includes('tl-annualized'));
assert(!source.includes('annualizedReadout'));
assert(!source.includes('/api/performance'));
