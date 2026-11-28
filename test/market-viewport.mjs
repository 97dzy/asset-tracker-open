import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../public/market-terminal.js',import.meta.url),'utf8');
let timers=0;
const Terminal=vm.runInNewContext(source.slice(source.indexOf('class Terminal'))+';Terminal',{
 clearTimeout(){},setTimeout(){timers++;},keyOf:item=>item.market+':'+item.symbol,
});
const calls=[];
const chart={setBarSpace:v=>calls.push(['space',v]),setOffsetRightDistance:v=>calls.push(['offset',v]),scrollToTimestamp:v=>calls.push(['time',v]),scrollToRealTime:()=>calls.push(['latest']),getVisibleRange:()=>({to:1}),getDataList:()=>[{timestamp:123}],getBarSpace:()=>({bar:17}),getOffsetRightDistance:()=>88};
const terminal=Object.create(Terminal.prototype);
Object.assign(terminal,{chart,interval:'1d',selected:{market:'CRYPTO',symbol:'BTC'},saved:{'CRYPTO:BTC':{views:{'1d':{space:50,end:1,offset:900}},drawings:[{name:'line'}]}},assetPrefs:{},embedded:true,storageKey:'test',el:{querySelector:()=>({textContent:''})}});
terminal.restoreView();
assert.deepEqual(calls,[['space',7],['offset',36],['latest']],'Old persistent view must not restore');
terminal.saveView();assert.equal(timers,0,'Dragging does not schedule local-storage writes');
calls.length=0;terminal.restoreView();assert.deepEqual(calls,[['space',17],['offset',88],['time',123]],'A data repair in the current chart preserves the current drag');
terminal.sessionView=null;calls.length=0;terminal.restoreView();assert.deepEqual(calls,[['space',7],['offset',36],['latest']],'Re-entering starts at latest');
terminal.persist();assert(!('views' in terminal.saved['CRYPTO:BTC']),'Legacy viewport removed on next settings save');
assert.match(source,/this\.sessionView=null;this\.selected=item/,'Switching asset or period clears transient viewport');
assert.match(source,/drawings:this\.drawings/,'Drawing persistence retained');
assert.match(source,/interval:this\.interval,emas:this\.emas/,'Indicator/period persistence retained');
for(const file of ['terminal-theme.css','mini.html']){
 const css=readFileSync(new URL('../public/'+file,import.meta.url),'utf8');assert.match(css,/--down:#00ff00/);assert(!css.includes('--down:#00e65c'));
}
assert.match(source,/DOWN='#00ff00'/);

let resumed,polls=0,live=0,stops=0,aborted=0,disconnected=0,cancelled=0;
const fakeDoc={body:{classList:{remove(){}}}};
const Life=vm.runInNewContext(source.slice(source.indexOf('class Terminal'))+';Terminal',{
 document:fakeDoc,clearInterval(){},cancelAnimationFrame(){cancelled++;},requestAnimationFrame:fn=>{resumed=fn;},
});
const held=Object.assign(Object.create(Life.prototype),{
 chart,children:[],addDialog:{open:false},el:{classList:{remove(){}},querySelector:()=>({setAttribute(){}})},
 wheelZoom:{cancel(){}},cancelDrawing(){},snapshot(){this.sessionView={space:17,offset:88,end:123};},
 abort:{abort(){aborted++;}},stopLive(){stops++;},quoteFrame:{cancel(){}},resizeFrame:{cancel(){}},
 observer:{disconnect(){disconnected++;}},themeObserver:{disconnect(){disconnected++;}},
 startActivity(){polls++;},applyStyles(){},startLive(){live++;},load(){},
});
held.pause();
assert.equal(held.chart,chart,'Leaving keeps the existing chart instance');
assert.equal(held.sessionView,null,'Leaving clears the temporary pan/zoom');
assert.deepEqual([held.paused,aborted,stops,disconnected,cancelled],[true,1,1,2,2]);
held.pause();assert.equal(stops,1,'Pausing twice does not repeat work');
calls.length=0;held.resume();resumed();
assert.deepEqual([held.paused,polls,live],[false,1,1]);
assert.deepEqual(calls,[['space',7],['offset',36],['latest']],'Returning resets an altered viewport');

console.log('Viewport regression: old saved range ignored; re-entry latest; current repair preserved; settings and drawings retained; pure-green loss tokens passed');
