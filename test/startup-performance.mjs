
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const app=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const start=app.indexOf('function loadVersionIfMissing()'),end=app.indexOf('// ------------------------------------------------------------',app.indexOf('async function boot() {'));
assert.ok(start>0&&end>start);
const source=app.slice(start,end);
for(const mode of ['locked','fallback','embedded']){
  let releaseVersion,releaseDashboard,ledgerLoaded=false,polling=false,curveStarted=false;
  const version=new Promise(resolve=>{releaseVersion=resolve;});
  const dashboard=new Promise(resolve=>{releaseDashboard=resolve;});
  const embedded=mode==='embedded',authorized=mode!=='locked';
  const requests=[],progress=[],renders=[];
  const ctx={
    S:{tab:'overview',version:null,auth:{enabled:true,authenticated:authorized},settings:{}},
    AbortSignal,location:{hash:''},
    api:path=>{requests.push(path);return version;},
    loadAuth:async()=>{if(embedded){ctx.S.version={version:'embedded'};return {};}},
    render:()=>renders.push(ctx.S.booted),
    loadCore:async()=>{ledgerLoaded=true;await dashboard;},
    loadCurve:()=>{curveStarted=true;},
    applyMotionPref(){},setStartupProgress:p=>progress.push(p),startQuotePolling(){polling=true;},
    setTimeout(){},refreshQuotes(){},
  };
  vm.createContext(ctx);vm.runInContext(source,ctx);
  const boot=ctx.boot();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(curveStarted,authorized,'Read curve only after authentication and before fallback resolves');
  assert.equal(ledgerLoaded,mode==='fallback');
  if(mode==='fallback'){assert.notEqual(ctx.S.booted,true);releaseDashboard();}
  await Promise.race([boot,new Promise((_,reject)=>setTimeout(()=>reject(Error('Metadata or idle work blocked startup')),100))]);
  assert.equal(ctx.S.booted,true);
  assert.deepEqual(renders,[true],'Render the shell once after auth instead of behind the startup overlay');
  assert.equal(polling,authorized);
  assert.deepEqual(progress,embedded?[25,88]:authorized?[25,55]:[25]);
  assert.deepEqual(requests,embedded?[]:['/api/version/latest']);
  releaseVersion({version:'late'});await version;await Promise.resolve();
  assert.equal(ctx.S.version.version,embedded?'embedded':'late');
}
console.log('Startup: authentication, honest progress, parallel curve/fallback, embedded metadata reuse and non-blocking idle work passed');
