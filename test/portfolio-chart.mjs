import assert from 'node:assert/strict';
import {normalizePoints,selectWindow,scaleBounds,endLabelPositions,pointLabelPositions,RANGES,dateTickLabel,dateIndex,dateAxisIndexes,portfolioAxisLayout,nearestPointIndex,paneBounds,chartLayout,paneTicks,endpointAmount} from '../public/portfolio-chart.js';
assert.equal(nearestPointIndex([],0),-1);assert.equal(nearestPointIndex([{time:1},{time:10},{time:20}],15),1);assert.equal(nearestPointIndex([{time:1},{time:10},{time:20}],16),2);assert.equal(nearestPointIndex([{time:1},{time:10}],-5),0);assert.equal(nearestPointIndex([{time:1},{time:10}],30),1);
for(const height of [210,240,250])for(const longRange of [false,true]){
  const a=portfolioAxisLayout(height,longRange);
  assert.ok(a.badgeTop>a.bottom+5,'selected-date badge must be outside the curve clipping region');
  assert.ok(a.badgeTop+24<a.dateBaseline-12,'badge and date-axis text must occupy separate rows');
  assert.ok(a.dateBaseline+(longRange?15:0)<height,'last date row remains inside the chart');
}
const points=normalizePoints([
 {date:'2026-02-30',value:2,cost:1}, {date:'2026-09-01',value:null,cost:1},
 {date:'2026-08-01',value:100,cost:110}, {date:'2026-09-30',value:140,cost:120},
 {date:'2026-08-01',value:105,cost:110}, {date:'2026-09-15',value:Infinity,cost:1},
 {date:'2026-09-20',value:0,cost:0},
]);
assert.deepEqual(points.map(p=>p.date),['2026-08-01','2026-09-20','2026-09-30']);
assert.equal(points[0].pnl,-5); assert.equal(points[1].value,0); assert.equal(points.at(-1).pnl,20);
assert.deepEqual(selectWindow(points,30).map(p=>p.date),['2026-09-20','2026-09-30']);
assert.equal(selectWindow(points,90,999).length,1); assert.deepEqual(selectWindow([],30),[]);
for(const keys of [['value','cost','pnl'],['pnl'],['cost']]) {
 const b=scaleBounds(points,keys); assert.ok(b.high>b.low);
 assert.ok(points.every(p=>keys.every(k=>p[k]>=b.low&&p[k]<=b.high)));
}
assert.ok(scaleBounds([{value:0,cost:0,pnl:0}],['pnl']).high>0);
assert.deepEqual(normalizePoints([null,false,{}, {date:'2026-09-01',value:'',cost:0}]),[]);
const labels=endLabelPositions([{key:'value',y:10},{key:'cost',y:11},{key:'pnl',y:12}],8,180);
assert.ok(labels.every((p,i)=>p.labelY>=8&&p.labelY<=180&&(!i||p.labelY-labels[i-1].labelY>=18)));
const bottomLabels=endLabelPositions([{key:'value',y:180},{key:'cost',y:181},{key:'pnl',y:182}],8,180);
assert.ok(bottomLabels.every((p,i)=>p.labelY<=180&&(!i||p.labelY-bottomLabels[i-1].labelY>=18)));
console.log('Portfolio curve: data, gaps, periods and honest shared scales passed');
const longPoints=normalizePoints(Array.from({length:4018},(_,i)=>({date:new Date(Date.UTC(2015,0,1)+i*86400000).toISOString().slice(0,10),value:100+i,cost:80+i/2})));
assert.deepEqual(RANGES.map(r=>r[0]),[30,90,180,365,730,1095,1825,3650,0]);
for(const days of [365,730,1095,1825,3650]) {
  const window=selectWindow(longPoints,days);
  assert.equal(window.length,days+1);
  assert.equal(window.at(-1).date,longPoints.at(-1).date);
}
assert.equal(selectWindow(longPoints,0).length,longPoints.length);
assert.equal(selectWindow(longPoints,0,500).length,longPoints.length-500);
assert.deepEqual(selectWindow(points,1825),points,'Short available history is not padded');
assert.equal(dateTickLabel('2020-04-15',true),'2020/04/15');
assert.equal(dateTickLabel('2020-04-15',false),'04/15');
assert.equal(dateIndex(longPoints,'2020-04-15'),1931);
assert.equal(dateIndex(points,'2026-08-01'),0);
assert.equal(dateIndex(points,'2026-09-30'),2);
assert.equal(dateIndex(points,'2026-09-21'),-1);
assert.equal(dateIndex([],'2020-04-15'),-1);
assert.deepEqual(dateAxisIndexes([],5),[]);
assert.deepEqual(dateAxisIndexes(points.slice(0,1),5),[0]);
assert.deepEqual(dateAxisIndexes(longPoints,3),[0,2009,4017]);
const sparse=normalizePoints(['2015-01-01','2015-01-02','2015-01-03','2025-01-01'].map(date=>({date,value:2,cost:1})));
assert.deepEqual(dateAxisIndexes(sparse,5),[0,2,3],'Sparse ticks are deduplicated and time-based');
assert.ok(scaleBounds(Array.from({length:100000},()=>({value:2,cost:1,pnl:1})),['value','cost','pnl']).high>2);
console.log('Long portfolio history: 2/3/5/10 years, all, short history, year labels and large scales passed');

for(const rows of [points,longPoints,[{value:0,cost:0,pnl:0}],[{value:100,cost:99,pnl:1}],[{value:.013,cost:.011,pnl:.002}],[{value:1e12,cost:1.01e12,pnl:-1e10}]]) {
  for(const [keys,zero] of [[['value','cost'],false],[['pnl'],true],[['value','cost','pnl'],true]]){
    const bounds=paneBounds(rows,keys,zero);
    assert.ok(Number.isFinite(bounds.low)&&Number.isFinite(bounds.high)&&bounds.high>bounds.low&&bounds.step>0);
    assert.ok(rows.every(p=>keys.every(k=>p[k]>=bounds.low&&p[k]<=bounds.high)));
  }
}
assert.equal(paneBounds([{value:0},{value:400000}],['value']).low,0,'Nonnegative assets do not waste a negative axis band');
assert.equal(paneBounds([{pnl:0},{pnl:-19000}],['pnl'],true).high,0,'Loss-only histories do not reserve a positive band');
const tight=paneBounds([{value:100,cost:101},{value:103,cost:104}],['value','cost']);
assert.ok(tight.low>0&&tight.high<110,'Main pane focuses on actual change; no forced zero from the profit pane');
assert.deepEqual(paneBounds([],['value']),{low:0,high:1,step:1});
for(const width of [280,360,390,430,768,1440])for(const height of [320,360]){
  const split=chartLayout(width,height,'split'),overlay=chartLayout(width,height,'overlay');
  assert.ok(split.left<width-split.right&&split.top<split.mainBottom&&split.mainBottom+30<split.profitTop&&split.profitTop<split.bottom);
  assert.equal(overlay.mainBottom,overlay.bottom);
  assert.ok(split.bottom+12<height,'Date labels have a lane outside both curves');
}
console.log('Linked panes: isolated honest scales, zero handling, small/large values and shared date-axis layout passed');
for(const height of [40,56,80,144,250])for(const bounds of [{low:-30000,high:10000,step:10000},{low:0,high:400000,step:100000},{low:-1,high:1,step:.5}]){
 const ticks=paneTicks(bounds,height);
 assert.ok(ticks.includes(0),'Zero is retained when thinning compact pane ticks');
 assert.ok(ticks.every((n,i)=>!i||(n-ticks[i-1])/(bounds.high-bounds.low)*height>=24),'Tick labels retain a 24px lane even in compact profit panes');
}
console.log('Compact tick lanes: no crowded profit-axis labels; actual scale and zero retained');
assert.equal(endpointAmount(344537.71,'value'),'¥344,537.71');
assert.equal(endpointAmount(-18927.03,'pnl'),'−¥18,927.03');
assert.equal(endpointAmount(0,'pnl'),'¥0.00');
assert.equal(endpointAmount(25,'pnl'),' +¥25.00'.trim());
assert.ok(endpointAmount(1e12,'value').includes('亿'));
for(const height of [264,288])for(const width of [280,324,354,408,860]){
 const l=chartLayout(width,height,'split',width<500?108:118);
 assert.ok(width-l.right-l.left>=160,'Endpoint lane retains usable plot space');
 const close=endLabelPositions([{key:'value',y:25},{key:'cost',y:26},{key:'pnl',y:27}],l.top+11,l.mainBottom-11,24);
 assert.ok(close.every((p,i)=>p.labelY>=l.top+11&&p.labelY<=l.mainBottom-11&&(!i||p.labelY-close[i-1].labelY>=24)));
}
console.log('Endpoint values: precise money/signs, compact large values and collision-free label lanes passed');
for(const x of [10,120,238])for(const y of [20,80,164]){
  const bounds={left:10,right:240,top:20,bottom:180};
  const labels=pointLabelPositions([{key:'value',x,y,width:84},{key:'cost',x,y:y+1,width:90},{key:'pnl',x,y:y+2,width:80}],bounds);
  assert.ok(labels.every(l=>l.x>=bounds.left&&l.x+l.width<=bounds.right&&l.y>=bounds.top&&l.y+l.height<=bounds.bottom),'Point values stay inside their pane at both edges');
  assert.ok(labels.every((a,i)=>labels.slice(i+1).every(b=>a.x+a.width<=b.x||b.x+b.width<=a.x||a.y+a.height<=b.y||b.y+b.height<=a.y)),'Three coincident values occupy separate rows');
}
console.log('Point labels: plain values avoid collisions and stay inside the actual plot pane');
