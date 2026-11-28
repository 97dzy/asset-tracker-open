const number=v=>Number.isFinite(Number(v))?Math.max(0,Number(v)):0;
const money=v=>'¥'+v.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
export function cashflowRatio(income,expense,{showValues=true}={}){
 const a=number(income),b=number(expense),total=a+b,share=total?a/total*100:0;
 if(!total)return '<span class="cf-ratio cf-empty">暂无收支记录</span>';
 const values=showValues?'<span class="cf-values"><span class="up">收入 '+money(a)+'</span><span class="down">支出 '+money(b)+'</span></span>':'';
 return '<span class="cf-ratio" role="img" aria-label="收入占'+share.toFixed(1)+'%，支出占'+(100-share).toFixed(1)+'%；按收入加支出计算"><span class="cf-heading">收入 / 支出金额占比</span><span class="cf-percent"><b class="up">'+share.toFixed(1)+'%</b><i>/</i><b class="down">'+(100-share).toFixed(1)+'%</b></span><span class="cf-track"><i style="width:'+share+'%;background:var(--up)"></i><i style="width:'+(100-share)+'%;background:var(--down)"></i></span>'+values+'</span>';
}
