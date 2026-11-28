// Wallet charts: fixed logical coordinates, responsive SVG; no chart dependencies.
const safe=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const value=v=>Math.max(0,Number(v)||0);
const compact=n=>n>=10000?(n/1000).toFixed(0)+'K':n.toLocaleString('zh-CN',{maximumFractionDigits:0});
export function walletDailyChart(daily,width=600,height=170){
  if(!daily.some(d=>value(d.expense)>0))return '<div class="wl-empty">本月暂无支出记录</div>';
  const left=8,right=8,bottom=height-26,plot=height-48,step=(width-left-right)/daily.length,max=Math.max(...daily.map(d=>value(d.expense)),1),bw=Math.min(28,step*.62);
  const bars=daily.map((d,i)=>{const amount=value(d.expense),h=amount/max*plot,x=left+i*step+(step-bw)/2;return '<g data-wallet-day data-date="'+safe(d.date)+'" data-amount="'+amount.toFixed(2)+'" tabindex="0" role="button" aria-label="查看 '+safe(d.date)+' 的支出 ¥'+amount.toFixed(2)+'"><rect data-wallet-bar x="'+x.toFixed(2)+'" y="'+(bottom-h).toFixed(2)+'" width="'+bw.toFixed(2)+'" height="'+h.toFixed(2)+'" rx="1" fill="var(--accent)"/><rect x="'+(left+i*step).toFixed(2)+'" y="18" width="'+step.toFixed(2)+'" height="'+(bottom-18)+'" fill="transparent" pointer-events="all"/><title>'+safe(d.date)+' · ¥'+amount.toFixed(2)+'</title></g>';}).join('');
  const indices=[...new Set([0,Math.floor((daily.length-1)/2),daily.length-1])];
  const labels=indices.map(i=>'<text x="'+(left+i*step+step/2).toFixed(2)+'" y="'+(height-7)+'" text-anchor="middle">'+safe(daily[i].date.slice(8))+'日</text>').join('');
  return '<svg class="wallet-chart" viewBox="0 0 '+width+' '+height+'" role="group" aria-label="本月每日支出"><text x="8" y="12">峰值 ¥'+compact(max)+'</text><text x="'+(width-8)+'" y="12" text-anchor="end" data-wallet-day-readout>点击柱形查看明细</text>'+bars+labels+'</svg>';
}
export function walletTrendChart(monthly,width=600,height=170){
  if(!monthly.some(m=>value(m.expense)+value(m.income)>0))return '<div class="wl-empty">近12个月暂无收支记录</div>';
  const bottom=height-26,plot=height-48,step=width/Math.max(1,monthly.length),bw=Math.min(16,step*.3),max=Math.max(...monthly.flatMap(m=>[value(m.expense),value(m.income)]),1);
  const bars=monthly.map((m,i)=>{const cx=step*(i+.5);return '<g data-wallet-month-bar data-month="'+safe(m.month)+'" data-income="'+value(m.income).toFixed(2)+'" data-expense="'+value(m.expense).toFixed(2)+'" tabindex="0" role="img" aria-label="'+safe(m.month)+' 收入 '+value(m.income).toFixed(2)+' 支出 '+value(m.expense).toFixed(2)+'">'+[['income','var(--up)',cx-bw-1],['expense','var(--down)',cx+1]].map(([key,color,x])=>{const n=value(m[key]),h=n/max*plot;return '<rect x="'+x.toFixed(2)+'" y="'+(bottom-h).toFixed(2)+'" width="'+bw.toFixed(2)+'" height="'+h.toFixed(2)+'" rx="1" fill="'+color+'"><title>'+safe(m.month)+' '+(key==='income'?'收入':'支出')+' ¥'+n.toFixed(2)+'</title></rect>';}).join('')+'<rect x="'+(i*step).toFixed(2)+'" y="18" width="'+step.toFixed(2)+'" height="'+(bottom-18)+'" fill="transparent" pointer-events="all"/></g><text x="'+cx.toFixed(2)+'" y="'+(height-7)+'" text-anchor="middle">'+safe(m.month.slice(5))+'</text>';}).join('');
  return '<svg class="wallet-chart-trend" viewBox="0 0 '+width+' '+height+'" role="img" aria-label="近12个月收入与支出"><text x="8" y="12">收入 / 支出 · 元</text>'+bars+'</svg><div class="wallet-month-readout" data-wallet-month-readout role="status">移至柱形查看收入、支出和结余</div>';
}

export function walletCashflowChart(daily,width=600,height=170){
  if(!daily.some(d=>value(d.expense)+value(d.income)>0))return '<div class="wl-empty">本月暂无收支记录</div>';
  let income=0,expense=0;const points=daily.map(d=>({date:d.date,income:income+=value(d.income),expense:expense+=value(d.expense)}));
  const max=Math.max(income,expense,1),x=i=>8+i/Math.max(1,points.length-1)*(width-16),y=n=>height-26-n/max*(height-48);
  const paths=['income','expense'].map(key=>'<path d="'+points.map((p,i)=>(i?'L':'M')+x(i).toFixed(2)+','+y(p[key]).toFixed(2)).join(' ')+'" fill="none" stroke="var(--'+(key==='income'?'up':'down')+')" stroke-width="1.6" vector-effect="non-scaling-stroke"/>').join('');
  return '<svg class="wallet-chart" viewBox="0 0 '+width+' '+height+'" role="img" aria-label="月内累计收入与支出"><text x="8" y="12">收入 ¥'+compact(income)+' · 支出 ¥'+compact(expense)+'</text>'+paths+'<text x="8" y="'+(height-6)+'">'+safe(points[0].date.slice(8))+'日</text><text x="'+(width-8)+'" y="'+(height-6)+'" text-anchor="end">'+safe(points.at(-1).date.slice(8))+'日</text></svg>';
}

const chartHosts=new WeakSet();
export function bindWalletCharts(host){
 if(chartHosts.has(host))return;chartHosts.add(host);
 const money=n=>'¥'+Number(n).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
 const activate=event=>{const g=event.target.closest?.('[data-wallet-day],[data-wallet-month-bar]');if(!g||!host.contains(g))return;const svg=g.closest('svg');svg.querySelectorAll('[data-active]').forEach(n=>n.removeAttribute('data-active'));g.setAttribute('data-active','');
 if(g.hasAttribute('data-wallet-day')){const readout=svg.querySelector('[data-wallet-day-readout]');if(readout)readout.textContent=g.dataset.date.slice(5)+' · '+money(g.dataset.amount);}
 else{const out=svg.parentElement.querySelector('[data-wallet-month-readout]');if(out)out.textContent=g.dataset.month+' · 收入 '+money(g.dataset.income)+' / 支出 '+money(g.dataset.expense)+' / 结余 '+money(Number(g.dataset.income)-Number(g.dataset.expense));}};
 const select=event=>{const g=event.target.closest?.('[data-wallet-day]');if(g&&host.contains(g))g.dispatchEvent(new CustomEvent('wallet-day-select',{bubbles:true,detail:{date:g.dataset.date}}));};
 host.addEventListener('pointerover',activate);host.addEventListener('pointerdown',activate);host.addEventListener('focusin',activate);host.addEventListener('click',select);host.addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&e.target.matches('[data-wallet-day]')){e.preventDefault();select(e);}});
}
