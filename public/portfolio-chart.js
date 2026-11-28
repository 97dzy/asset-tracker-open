// Portfolio history only: no market requests, synthetic interpolation or accounting changes.
const DAY = 86400000;
const KEY = 'tracker-overview-chart-v1';
let chartSequence=0;
export function portfolioAxisLayout(height,longRange=false) {
  const bottom=height-(longRange?78:64);
  return {bottom,badgeTop:bottom+8,badgeText:bottom+24,dateBaseline:height-(longRange?22:8)};
}
export const RANGES = [[30,'1月'],[90,'3月'],[180,'6月'],[365,'1年'],[730,'2年'],[1095,'3年'],[1825,'5年'],[3650,'10年'],[0,'全部']];
export function dateTickLabel(date, longRange = false) {
  return longRange ? date.replaceAll('-','/') : date.slice(5).replace('-','/');
}
// Search actual observations only; sparse history must not invent a daily value.
export function dateIndex(points, date) {
  let low=0,high=points.length;
  while(low<high) {const mid=(low+high)>>>1;if(points[mid].date<date)low=mid+1;else high=mid;}
  return points[low]?.date===date?low:-1;
}
export function nearestPointIndex(points,time){
  if(!points.length)return -1;
  let low=0,high=points.length-1;
  while(low<high){const mid=(low+high)>>>1;if(points[mid].time<time)low=mid+1;else high=mid;}
  return low>0&&time-points[low-1].time<=points[low].time-time?low-1:low;
}
export function dateAxisIndexes(points, count) {
  if(points.length<2)return points.length?[0]:[];
  const first=points[0].time,last=points.at(-1).time,indexes=[0];
  for(let i=1;i<count-1;i++) {
    const target=first+(last-first)*i/(count-1);
    let low=0,high=points.length-1;
    while(low<high){const mid=(low+high)>>>1;if(points[mid].time<target)low=mid+1;else high=mid;}
    const index=low>0&&target-points[low-1].time<points[low].time-target?low-1:low;
    if(index>indexes.at(-1)&&index<points.length-1)indexes.push(index);
  }
  return [...indexes,points.length-1];
}
const series = [['value','持仓市值','value'],['cost','净投入','cost'],['pnl','走势收益','pnl']];
const fmt = n => n.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
export function normalizePoints(rows) {
  const unique = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.date || '') || row.value == null || row.cost == null) continue;
    if ([row.value,row.cost].some(v=> !['number','string'].includes(typeof v) || typeof v === 'string' && !v.trim())) continue;
    const time = Date.parse(row.date + 'T00:00:00Z'), value = Number(row.value), cost = Number(row.cost);
    if (!Number.isFinite(time) || !Number.isFinite(value) || !Number.isFinite(cost) || new Date(time).toISOString().slice(0,10) !== row.date) continue;
    unique.set(row.date,{date:row.date,time,value,cost,pnl:value-cost});
  }
  return [...unique.values()].sort((a,b)=>a.time-b.time);
}
export function selectWindow(points, days, offset = 0) {
  if (!points.length) return [];
  const end = Math.max(0,points.length-1-Math.max(0,Math.floor(offset)));
  const cutoff = days > 0 ? points[end].time - days * DAY : -Infinity;
  let start = end;
  while (start > 0 && points[start-1].time >= cutoff) start--;
  if (start === end && start > 0) start--;
  return points.slice(start,end+1);
}
export function scaleBounds(points, visible) {
  let low = 0, high = 0;
  for (const p of points) for (const key of visible) { low=Math.min(low,p[key]); high=Math.max(high,p[key]); }
  const span = high-low || 1;
  const power = 10 ** Math.floor(Math.log10(span/5));
  const step = [1,2,5,10].map(n=>n*power).find(n=>n>=span/5);
  low -= span*.04; high += span*.06;
  if (low === high) high = low+step;
  return {low,high,step};
}
let prefs = {days:90,hidden:[],offset:0,selectedDate:null,followLatest:true,mode:'split'};
try {
  const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
  if (RANGES.some(([days])=>days===saved.days)) prefs.days = saved.days;
  if (['split','overlay'].includes(saved.mode)) prefs.mode=saved.mode;
  if (Array.isArray(saved.hidden)) prefs.hidden = saved.hidden.filter(k=>series.some(s=>s[0]===k)).slice(0,2);
  if (saved.followLatest===false && /^\d{4}-\d{2}-\d{2}$/.test(saved.selectedDate||'')) {
    prefs.selectedDate=saved.selectedDate;prefs.followLatest=false;
  }
} catch {}
function save() { try {localStorage.setItem(KEY,JSON.stringify({days:prefs.days,hidden:prefs.hidden,mode:prefs.mode,selectedDate:prefs.selectedDate,followLatest:prefs.followLatest}));} catch {} }
const short = (n,step=1) => Math.abs(n)>=1e8 ? `${+(n/1e8).toFixed(2)}亿` : Math.abs(n)>=10000 ? `${+(n/10000).toFixed(2)}万` : n.toLocaleString('zh-CN',{maximumFractionDigits:Math.min(8,Math.max(0,-Math.floor(Math.log10(step)))+(Number.isInteger(step)?0:1))});
export function endpointAmount(value,key,currency='¥') {
  const sign=value<0?'−':key==='pnl'&&value>0?'+':'',absolute=Math.abs(value);
  const full=sign+currency+fmt(absolute);
  return full.length<=13?full:sign+currency+short(absolute);
}
export function endLabelPositions(values, top, bottom, gap = 18) {
  const sorted=values.map(v=>({...v})).sort((a,b)=>a.y-b.y);
  for(let i=0;i<sorted.length;i++) sorted[i].labelY=Math.max(sorted[i].y,i?sorted[i-1].labelY+gap:top);
  if(sorted.at(-1)?.labelY>bottom) {
    sorted.at(-1).labelY=bottom;
    for(let i=sorted.length-2;i>=0;i--) sorted[i].labelY=Math.min(sorted[i].labelY,sorted[i+1].labelY-gap);
  }
  return sorted;
}
// Place plain amounts near their own dots, without covering another amount or dot.
export function pointLabelPositions(values, {left,right,top,bottom}) {
  const placed=[],height=16;
  const overlaps=(a,b,pad=3)=>a.x<b.x+b.width+pad&&a.x+a.width+pad>b.x&&a.y<b.y+b.height+pad&&a.y+a.height+pad>b.y;
  for(const value of [...values].sort((a,b)=>a.y-b.y)) {
    const width=Math.min(value.width,right-left),x=Math.max(left,Math.min(right-width,value.x-width/2));
    const candidates=[-18,18,-38,38,-58,58,-78,78].map(offset=>({x,y:Math.max(top,Math.min(bottom-height,value.y+offset-height/2)),width,height}));
    const box=candidates.find(candidate=>placed.every(p=>!overlaps(candidate,p))&&values.every(dot=>!overlaps(candidate,{x:dot.x-4,y:dot.y-4,width:8,height:8},2)))
      ||candidates.find(candidate=>placed.every(p=>!overlaps(candidate,p)))||candidates[0];
    placed.push({...value,...box,labelY:box.y+12});
  }
  return placed;
}


export function paneBounds(points, keys, includeZero = false) {
  let low = includeZero ? 0 : Infinity, high = includeZero ? 0 : -Infinity;
  for (const p of points) for (const key of keys) if (Number.isFinite(p[key])) {
    low = Math.min(low,p[key]); high = Math.max(high,p[key]);
  }
  if (!Number.isFinite(low) || !Number.isFinite(high)) return {low:0,high:1,step:1};
  if(low===0&&high===0)return includeZero?{low:-1,high:1,step:1}:{low:0,high:1,step:.5};
  const nonnegative=low>=0,nonpositive=high<=0;
  const span = high-low || Math.max(Math.abs(high)*.1,1);
  low -= span*.1; high += span*.1;
  const rough = (high-low)/3, power = 10 ** Math.floor(Math.log10(rough));
  const step = [1,2,2.5,5,10].map(n=>n*power).find(n=>n>=rough) || power*10;
  return {low:nonnegative?Math.max(0,Math.floor(low/step)*step):Math.floor(low/step)*step,high:nonpositive?Math.min(0,Math.ceil(high/step)*step):Math.ceil(high/step)*step,step};
}
export function chartLayout(width,height,mode='split',endGutter=0) {
  const left=8,right=Math.max(width<500?44:50,endGutter),top=20,bottom=height-28;
  const mainBottom=mode==='split'?Math.round(height*.57):bottom;
  return {left,right,top,bottom,mainBottom,profitTop:mainBottom+40};
}
export function paneTicks(bounds,height) {
  const values=[];
  for(let n=bounds.low,i=0;n<=bounds.high+bounds.step/100&&i<12;n+=bounds.step,i++)values.push(n);
  const zero=values.find(n=>Math.abs(n)<bounds.step/100),selected=[];
  for(const n of [...new Set([zero,values[0],values.at(-1),...values])]) {
    if(n===undefined)continue;
    if(selected.every(v=>Math.abs(v-n)/(bounds.high-bounds.low)*height>=24))selected.push(n);
  }
  return selected.sort((a,b)=>a-b);
}
const arrow = direction => '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="'+(direction<0?'M12 5l-5 5 5 5':'M8 5l5 5-5 5')+'"/></svg>';
const settingsIcon='<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5h14M3 10h14M3 15h14M7 3v4M13 8v4M8 13v4"/></svg>';
const latestIcon='<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M16 6V2m0 4h-4M16 6a7 7 0 1 0 1 7"/></svg>';

export function attach(host, rows, unit = 'CNY') {
  const points=normalizePoints(rows),controller=new AbortController();
  const on=(el,event,fn)=>el.addEventListener(event,fn,{signal:controller.signal});
  if(points.length<2) {
    host.innerHTML='<div class="pc-empty">有效历史记录不足，至少需要两个记录日。已有账本数据不会受影响。</div>';
    return {destroy(){controller.abort();}};
  }
  if(!prefs.followLatest&&dateIndex(points,prefs.selectedDate)<0) {
    prefs.followLatest=true;prefs.offset=0;
  }
  const currency=({CNY:'¥',USD:'$',HKD:'HK$',EUR:'€',JPY:'¥',GBP:'£'})[unit] || '';
  const unitName=unit==='CNY'?'人民币':'本位币';
  const amount=(p,key)=> (p[key]<0?'−':key==='pnl'&&p[key]>0?'+':'')+currency+fmt(Math.abs(p[key]));
  host.innerHTML=
    '<div class="pc-readouts" aria-label="选中日期的资产读数">'+series.map(([key,label,tone])=>'<div class="pc-readout pc-'+tone+'"><span><i aria-hidden="true"></i>'+label+'</span><strong data-number="'+key+'"></strong></div>').join('')+'</div>'+
    '<div class="pc-record-state"><span data-selection-state></span><span data-period></span></div>'+
    '<div class="pc-plot"><svg tabindex="0" role="group" aria-label="资产历史图。移动鼠标查看圆点金额，点击或拖动锁定日期。左右方向键查看记录日，Home 和 End 查看区间首末日。不移动时间范围。" preserveAspectRatio="none"></svg></div>'+
    '<div class="pc-controls"><div class="pc-range-tools"><div class="pc-ranges" role="group" aria-label="走势时间范围">'+
      [[30,'1月'],[90,'3月'],[365,'1年'],[0,'全部']].map(([days,label])=>'<button type="button" data-days="'+days+'" aria-pressed="false">'+label+'</button>').join('')+
      '</div><label class="pc-range-more"><span class="sr-only">全部时间范围</span><select data-range aria-label="全部时间范围"><option value="" disabled>更多</option>'+
      RANGES.map(([days,label])=>'<option value="'+days+'">'+label+'</option>').join('')+
      '</select></label></div><details class="pc-options"><summary aria-label="图表设置">'+settingsIcon+'<span>设置</span></summary><div class="pc-options-panel"><div class="pc-modes" role="group" aria-label="图表显示方式"><button type="button" data-mode="split" aria-pressed="false">主副图</button><button type="button" data-mode="overlay" aria-pressed="false">三线同图</button></div>'+
    '<div class="pc-series" role="group" aria-label="显示曲线">'+series.map(([key,label,tone])=>'<label class="pc-series-key pc-'+tone+'"><input type="checkbox" data-series="'+key+'" checked><i aria-hidden="true"></i><span>'+label+'</span></label>').join('')+'</div>'+
    '<p class="pc-foot"><span data-scale-note></span></p></div></details></div>'+
    '<div class="pc-timeline"><div class="pc-date-controls"><button type="button" data-day-step="-1" aria-label="上一个记录日">'+arrow(-1)+'</button><input id="pc-date-input" type="date" data-date aria-label="查看日期" aria-describedby="pc-date-note" min="'+points[0].date+'" max="'+points.at(-1).date+'"><button type="button" data-day-step="1" aria-label="下一个记录日">'+arrow(1)+'</button></div>'+
    '<div class="pc-scrubber"><label for="pc-history-scrub" class="sr-only">拖动查看日期</label><input id="pc-history-scrub" type="range" data-scrub min="0" max="1" step="1" aria-label="按记录日查看资产走势"><div class="sr-only"><span data-first-date></span><span data-last-date></span></div></div>'+
    '<button type="button" class="pc-latest" data-latest aria-label="回到最新" title="回到最新">'+latestIcon+'</button></div>'+
    '<p id="pc-date-note" class="pc-date-note" role="status" hidden></p>';
  const svg=host.querySelector('.pc-plot svg'),plot=host.querySelector('.pc-plot');
  const input=host.querySelector('[data-date]'),note=host.querySelector('.pc-date-note'),scrub=host.querySelector('[data-scrub]');
  const instanceId=++chartSequence;
  let width=700,height=360,windowPoints=[],selected=-1,drag=null,drawFrame=0,readFrame=0,dead=false;
  let x=()=>0,yFor=()=>0,placePointLabels=()=>{};
  function read(index,explicit=false,preview=false) {
    selected=Math.max(0,Math.min(windowPoints.length-1,index));
    const p=windowPoints[selected];if(!p||dead)return;
    if(!preview){prefs.selectedDate=p.date;if(explicit)prefs.followLatest=false;}
    input.value=p.date;
    host.querySelector('[data-day-step="-1"]').disabled=p.date===points[0].date;
    host.querySelector('[data-day-step="1"]').disabled=p.date===points.at(-1).date;
    const latest=prefs.offset===0&&p.date===points.at(-1).date;
    host.dataset.following=latest&&prefs.followLatest&&!preview?'true':'false';
    host.dataset.inspecting=preview||!latest||!prefs.followLatest?'true':'false';
    host.dataset.preview=preview?'true':'false';
    host.querySelector('[data-latest]').disabled=latest&&prefs.followLatest;
    host.querySelector('[data-selection-state]').textContent=(preview?'鼠标查看 · '+p.date:latest&&prefs.followLatest?'跟随最新':'已锁定查看')+' · '+(selected+1)+' / '+windowPoints.length+' 个记录日';
    for(const [key]of series) {
      const el=host.querySelector('[data-number="'+key+'"]');
      el.textContent=amount(p,key);el.classList.toggle('up',key==='pnl'&&p.pnl>0);el.classList.toggle('down',key==='pnl'&&p.pnl<0);
      const dot=svg.querySelector('[data-dot="'+key+'"]');
      if(dot){dot.setAttribute('cx',x(p.time));dot.setAttribute('cy',yFor(key,p[key]));}
    }
    const cross=svg.querySelector('[data-cross]');if(cross)cross.setAttribute('transform','translate('+x(p.time)+',0)');
    scrub.value=selected;scrub.setAttribute('aria-valuetext',p.date+'，市值'+amount(p,'value')+'，走势收益'+amount(p,'pnl'));
    host.style.setProperty('--pc-pnl',p.pnl<0?'var(--down)':p.pnl>0?'var(--up)':'var(--ink-2)');
    placePointLabels(p);
  }
  function draw() {
    if(dead)return;
    width=Math.max(280,plot.clientWidth||700);height=plot.clientHeight||360;
    windowPoints=selectWindow(points,prefs.days,prefs.offset);
    if(!prefs.followLatest&&prefs.selectedDate&&dateIndex(points,prefs.selectedDate)>=0&&dateIndex(windowPoints,prefs.selectedDate)<0) {
      prefs.offset=points.length-1-dateIndex(points,prefs.selectedDate);
      windowPoints=selectWindow(points,prefs.days,prefs.offset);
    }
    const visible=series.map(s=>s[0]).filter(k=>!prefs.hidden.includes(k));
    const split=prefs.mode==='split'&&visible.includes('pnl')&&visible.some(k=>k!=='pnl'),layout=chartLayout(width,height,split?'split':'overlay',width<500?108:118);
    const {left,right,top,bottom,mainBottom,profitTop}=layout,first=windowPoints[0],last=windowPoints.at(-1);
    const mainKeys=split?visible.filter(k=>k!=='pnl'):visible;
    const mainBounds=paneBounds(windowPoints,mainKeys.length?mainKeys:['value','cost'],!split&&visible.includes('pnl'));
    const profitBounds=paneBounds(windowPoints,['pnl'],true);
    x=t=>left+(t-first.time)/Math.max(DAY,last.time-first.time)*(width-left-right);
    const mainY=v=>mainBottom-(v-mainBounds.low)/(mainBounds.high-mainBounds.low)*(mainBottom-top);
    const profitY=v=>bottom-(v-profitBounds.low)/(profitBounds.high-profitBounds.low)*(bottom-profitTop);
    yFor=(key,v)=>split&&key==='pnl'?profitY(v):mainY(v);
    const endpoint=prefs.offset===0&&last.date===points.at(-1).date?'最新记录':'区间末日';
    const positionKeys=(keys,upper,lower)=>endLabelPositions(keys.map(key=>({key,y:yFor(key,last[key])})),upper+11,lower-11,24);
    const mainLabels=positionKeys(mainKeys,top,mainBottom),profitLabels=split?positionKeys(['pnl'],profitTop,bottom):[];
    placePointLabels=p=>{
      const labels=visible.map(key=>{
        const group=svg.querySelector('[data-point-series="'+key+'"]'),text=group.querySelector('text');
        text.textContent=endpointAmount(p[key],key,currency);
        group.dataset.pointDate=p.date;
        group.querySelector('title').textContent=series.find(s=>s[0]===key)[1]+' · '+p.date+' · '+amount(p,key);
        group.classList.toggle('up',key==='pnl'&&p.pnl>0);group.classList.toggle('down',key==='pnl'&&p.pnl<0);
        return {key,x:x(p.time),y:yFor(key,p[key]),text};
      });
      // Batch text writes, measurements and coordinates; never rebuild paths on hover.
      for(const label of labels)label.width=label.text.getComputedTextLength();
      const place=(items,upper,lower)=>pointLabelPositions(items,{left:left+2,right:width-right-2,top:upper,bottom:lower});
      const positions=split?[...place(labels.filter(v=>v.key!=='pnl'),top,mainBottom),...place(labels.filter(v=>v.key==='pnl'),profitTop,bottom)]:place(labels,top,bottom);
      for(const label of positions){label.text.setAttribute('x',label.x);label.text.setAttribute('y',label.labelY);}
    };
    const endpointLabels=[...mainLabels,...profitLabels].map(({key,labelY})=>{
      const label=series.find(s=>s[0]===key)[1],tone=key==='pnl'?(last.pnl<0?' down':last.pnl>0?' up':''):'';
      const title=label+' · '+last.date+' · '+endpoint+' · '+amount(last,key);
      return '<g class="pc-end-label pc-'+key+tone+'" data-end-series="'+key+'" data-end-date="'+last.date+'" aria-label="'+title+'"><title>'+title+'</title>'+
        '<text x="'+(x(last.time)+8)+'" y="'+(labelY+4)+'" text-anchor="start">'+endpointAmount(last[key],key,currency)+'</text></g>';
    }).join('');
    const grid=(bounds,scale,upper,lower,labels)=> {
      const parts=[];
      for(const n of paneTicks(bounds,lower-upper)) {
        const py=scale(n);if(py<upper-1||py>lower+1)continue;
        parts.push('<line class="pc-grid '+(Math.abs(n)<bounds.step/100?'pc-zero':'')+'" x1="'+left+'" x2="'+(width-right)+'" y1="'+py+'" y2="'+py+'"/>'+
          (labels.every(p=>Math.abs(p.labelY-py)>=17)?'<text class="pc-axis-amount" x="'+(width-2)+'" y="'+(py+4)+'" text-anchor="end">'+short(n,bounds.step)+'</text>':''));
      }
      return parts.join('');
    };
    let axes=grid(mainBounds,mainY,top,mainBottom,mainLabels);
    if(split)axes+=grid(profitBounds,profitY,profitTop,bottom,profitLabels);
    const longRange=first.date.slice(0,4)!==last.date.slice(0,4);
    const indexes=dateAxisIndexes(windowPoints,longRange&&width-left-right<260?2:width<600?3:5);
    axes+=indexes.map((index,i)=> {
      const p=windowPoints[index],anchor=i===0?'start':i===indexes.length-1?'end':'middle';
      return '<text class="pc-axis-date" x="'+x(p.time)+'" y="'+(height-7)+'" text-anchor="'+anchor+'">'+dateTickLabel(p.date,longRange)+'</text>';
    }).join('');
    const lines=series.filter(([key])=>visible.includes(key)).map(([key,,tone])=>{
      const pathClass='pc-line pc-'+tone,clip='pc-clip-'+instanceId+'-'+(split&&key==='pnl'?'profit':'main');
      if(key!=='pnl') {
        const d=windowPoints.map((p,i)=>i===0?'M'+x(p.time)+','+yFor(key,p[key]):key==='cost'?'H'+x(p.time)+'V'+yFor(key,p[key]):'L'+x(p.time)+','+yFor(key,p[key])).join('');
        const area=key==='value'?'<path class="pc-area" clip-path="url(#'+clip+')" d="'+d+'L'+x(last.time)+','+mainBottom+'L'+x(first.time)+','+mainBottom+'Z"/>':'';
        return area+'<path class="'+pathClass+'" clip-path="url(#'+clip+')" d="'+d+'"/><circle class="pc-dot pc-'+tone+'" data-dot="'+key+'" r="3.5"/>';
      }
      const parts=[];
      const segment=(a,b)=>{
        const tone=(a.pnl+b.pnl)<0?'pc-negative':'pc-positive',end='L'+x(b.time)+','+yFor('pnl',b.pnl);
        if(parts.at(-1)?.tone===tone)parts.at(-1).d+=end;
        else parts.push({tone,d:'M'+x(a.time)+','+yFor('pnl',a.pnl)+end});
      };
      for(let i=1;i<windowPoints.length;i++){
        const a=windowPoints[i-1],b=windowPoints[i];
        if(a.pnl*b.pnl<0){const f=-a.pnl/(b.pnl-a.pnl),mid={time:a.time+f*(b.time-a.time),pnl:0};segment(a,mid);segment(mid,b);}else segment(a,b);
      }
      return '<g class="pc-line pc-pnl" clip-path="url(#'+clip+')">'+parts.map(p=>'<path class="pc-profit-part '+p.tone+'" d="'+p.d+'"/>').join('')+'</g><circle class="pc-dot pc-pnl" data-dot="pnl" r="4"/>';
    }).join('');
    const rect=(name,y,h)=>'<clipPath id="pc-clip-'+instanceId+'-'+name+'"><rect x="'+(left-1)+'" y="'+(y-2)+'" width="'+(width-left-right+2)+'" height="'+(h+4)+'"/></clipPath>';
    const mainTitle=split?'市值 / 净投入 · '+unitName:visible.length===1?series.find(s=>s[0]===visible[0])[1]+' · '+unitName:visible.includes('pnl')?'同图共用金额轴 · '+unitName:'市值 / 净投入 · '+unitName;
    const titles='<text class="pc-pane-label" x="'+left+'" y="13">'+mainTitle+'</text>'+
      (split?'<text class="pc-pane-label" x="'+left+'" y="'+(profitTop-12)+'">走势收益</text>':'');
    const cross='<g data-cross><line class="pc-cross" x1="0" x2="0" y1="'+top+'" y2="'+mainBottom+'"/>'+
      (split?'<line class="pc-cross" x1="0" x2="0" y1="'+profitTop+'" y2="'+bottom+'"/>':'')+'</g>';
    svg.setAttribute('viewBox','0 0 '+width+' '+height);
    const pointLabels=visible.map(key=>'<g class="pc-point-label pc-'+key+'" data-point-series="'+key+'" aria-hidden="true"><title></title><text></text></g>').join('');
    svg.innerHTML='<defs>'+rect('main',top,mainBottom-top)+(split?rect('profit',profitTop,bottom-profitTop):'')+'</defs>'+axes+titles+cross+lines+endpointLabels+pointLabels;
    host.dataset.mode=prefs.mode;
    host.querySelectorAll('[data-days]').forEach(el=>el.setAttribute('aria-pressed',Number(el.dataset.days)===prefs.days));
    host.querySelector('[data-range]').value=[30,90,365,0].includes(prefs.days)?'':prefs.days;
    host.querySelectorAll('[data-mode]').forEach(el=>el.setAttribute('aria-pressed',el.dataset.mode===prefs.mode));
    host.querySelectorAll('[data-series]').forEach(el=>{el.checked=visible.includes(el.dataset.series);});
    host.querySelector('[data-period]').textContent=first.date+' 至 '+last.date;
    host.querySelector('[data-first-date]').textContent=first.date;host.querySelector('[data-last-date]').textContent=last.date;
    host.querySelector('[data-scale-note]').textContent=split?'主副图共用时间轴，各自金额轴自适应。':visible.length===1?'当前曲线按金额轴自适应。':'曲线共用同一金额轴。';
    scrub.max=windowPoints.length-1;scrub.disabled=windowPoints.length<2;
    read(prefs.followLatest?windowPoints.length-1:Math.max(0,dateIndex(windowPoints,prefs.selectedDate)));
  }
  function selectDate(date) {
    const index=dateIndex(points,date);
    if(index<0){note.textContent='该日没有历史记录，未用其他日期的数据代替。';note.hidden=false;input.value=prefs.selectedDate;return;}
    note.hidden=true;prefs.followLatest=false;prefs.selectedDate=date;
    const local=dateIndex(windowPoints,date);
    if(local<0){prefs.offset=points.length-1-index;draw();}else read(local,true);
    save();
  }
  function stepDay(delta) {
    const index=dateIndex(points,prefs.selectedDate);
    selectDate(points[Math.max(0,Math.min(points.length-1,index+delta))].date);
  }
  function inspect(clientX,preview=false) {
    const bounds=svg.getBoundingClientRect(),px=(clientX-bounds.left)*width/Math.max(1,bounds.width);
    const first=windowPoints[0],last=windowPoints.at(-1);
    const time=first.time+(px-x(first.time))/Math.max(1,x(last.time)-x(first.time))*(last.time-first.time);
    const index=nearestPointIndex(windowPoints,time);
    if(preview&&index===selected&&host.dataset.preview==='true')return;
    note.hidden=true;read(index,!preview,preview);
  }
  function setRange(days) {
    if(!RANGES.some(([d])=>d===days))return;
    cancelAnimationFrame(readFrame);drag=null;
    prefs.days=days;prefs.offset=0;prefs.followLatest=true;note.hidden=true;draw();save();
  }
  on(host,'click',e=>{
    const range=e.target.closest('[data-days]'),mode=e.target.closest('button[data-mode]'),step=e.target.closest('[data-day-step]');
    if(range)setRange(Number(range.dataset.days));
    if(mode){prefs.mode=mode.dataset.mode;save();draw();}
    if(step)stepDay(Number(step.dataset.dayStep));
    if(e.target.closest('[data-latest]')){prefs.offset=0;prefs.followLatest=true;note.hidden=true;draw();save();}
  });
  on(host.querySelector('[data-range]'),'change',e=>setRange(Number(e.target.value)));
  on(input,'change',()=>selectDate(input.value));
  on(scrub,'input',()=>{note.hidden=true;read(Number(scrub.value),true);});
  on(scrub,'change',save);
  on(host,'change',e=>{
    const key=e.target.dataset.series;if(!key)return;
    if(e.target.checked)prefs.hidden=prefs.hidden.filter(k=>k!==key);
    else if(prefs.hidden.length<2)prefs.hidden.push(key);
    else {e.target.checked=true;note.textContent='至少保留一条曲线。';note.hidden=false;return;}
    save();draw();
  });
  on(svg,'pointerdown',e=>{
    if(e.button!==0||drag)return;
    cancelAnimationFrame(readFrame);
    drag={id:e.pointerId,date:prefs.selectedDate,follow:prefs.followLatest,offset:prefs.offset};
    try{svg.setPointerCapture(e.pointerId);}catch{}
    inspect(e.clientX);
  });
  on(svg,'pointermove',e=>{
    const dragging=drag?.id===e.pointerId;
    if(!dragging&&(drag||e.pointerType!=='mouse'||e.buttons!==0))return;
    cancelAnimationFrame(readFrame);readFrame=requestAnimationFrame(()=>inspect(e.clientX,!dragging));
  });
  on(svg,'pointerleave',e=>{
    if(e.pointerType!=='mouse'||drag)return;
    cancelAnimationFrame(readFrame);
    read(prefs.followLatest?windowPoints.length-1:Math.max(0,dateIndex(windowPoints,prefs.selectedDate)));
  });
  const cancelDrag=()=>{
    cancelAnimationFrame(readFrame);
    if(!drag)return;
    prefs.selectedDate=drag.date;prefs.followLatest=drag.follow;prefs.offset=drag.offset;drag=null;draw();
  };
  on(svg,'pointerup',e=>{
    if(drag?.id!==e.pointerId)return;
    cancelAnimationFrame(readFrame);inspect(e.clientX);drag=null;save();
  });
  on(svg,'pointercancel',cancelDrag);on(svg,'lostpointercapture',cancelDrag);
  on(svg,'keydown',e=>{
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();
    if(e.key==='Home'||e.key==='End')selectDate(windowPoints[e.key==='Home'?0:windowPoints.length-1].date);
    else stepDay(e.key==='ArrowLeft'?-1:1);
  });
  const options=host.querySelector('.pc-options');
  on(document,'click',e=>{if(options.open&&!options.contains(e.target))options.open=false;});
  on(host,'keydown',e=>{if(e.key==='Escape'&&options.open){options.open=false;options.querySelector('summary').focus();}});
  const observer=new ResizeObserver(()=>{cancelAnimationFrame(drawFrame);drawFrame=requestAnimationFrame(draw);});
  observer.observe(plot);draw();
  return {destroy(){dead=true;controller.abort();observer.disconnect();cancelAnimationFrame(drawFrame);cancelAnimationFrame(readFrame);}};
}
