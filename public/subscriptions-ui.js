const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const cycles={monthly:'每月',yearly:'每年',once:'单次'};
const daysBetween=(a,b)=>Math.round((Date.parse(b)-Date.parse(a))/86400000);


const horizons = [
  {id:'week',label:'7 天内',end:7},
  {id:'month',label:'8–30 天',end:30},
  {id:'quarter',label:'31–90 天',end:90},
  {id:'later',label:'91 天以上',end:Infinity},
];

function remaining(item,today) {
  const days=daysBetween(today,item.due);
  if(item.cycle==='unknown'||!Number.isFinite(days))return {label:'待设置到期日',order:2};
  if(!item.active)return {label:'已停用',order:3};
  if(days<0)return {label:`已过期 ${-days} 天`,order:1};
  return {days,label:days===0?'今天到期':`剩余 ${days} 天`,order:0,horizon:horizons.find(range=>days<=range.end).id};
}

export function renderSubscriptions(items,today,selected='all') {
  const rows=items.map(item=>({item,...remaining(item,today)}))
    .sort((a,b)=>a.order-b.order||String(a.item.due).localeCompare(String(b.item.due)));
  const counts=new Map(horizons.map(range=>[range.id,0]));
  for(const row of rows)if(row.horizon)counts.set(row.horizon,counts.get(row.horizon)+1);
  const upcoming=[...counts.values()].reduce((sum,count)=>sum+count,0);
  const tallest=Math.max(1,...counts.values());
  const visible=selected==='all'?rows:rows.filter(row=>row.horizon===selected);
  const longest=Math.max(0,...visible.map(row=>row.days??0));
  const scale=[7,30,90,180,365].find(limit=>longest<=limit)??Math.ceil(longest/365)*365;

  return `<div class="sub-dashboard">
    <div class="wl-section-heading sub-toolbar"><span>${rows.length} 项订阅</span><button class="btn primary" data-act="sub-edit">新增订阅</button></div>
    ${rows.length?`<section class="wl-panel sub-overview">
      <header><h2>到期分布</h2><span>${upcoming?upcoming+' 项待到期':'暂无待到期的订阅'}</span></header>
      <div class="sub-histogram" role="group" aria-label="按到期天数筛选">
        ${horizons.map(({id,label})=>{
          const count=counts.get(id);
          return `<button type="button" class="sub-bucket sub-tone-${id}" data-act="sub-filter" data-range="${id}" aria-pressed="${id===selected}" aria-label="${label}，${count} 项订阅" ${count?'':'disabled'}>
            <span class="sub-column" aria-hidden="true"><span class="sub-column-fill" style="--bar-size:${count/tallest*100}%"><b>${count}</b></span></span>
            <span>${label}</span>
          </button>`;
        }).join('')}
      </div>
    </section>`:''}
    <section class="wl-panel sub-timeline"><header><h2>剩余时间</h2>
      ${selected!=='all'?'<button class="btn sm ghost" data-act="sub-filter" data-range="all">显示全部</button>':''}</header>
      ${visible.some(row=>row.days!==undefined)?`<div class="sub-axis" aria-hidden="true"><div><span>今天</span><span>${scale} 天</span></div></div>`:''}
      ${visible.length?visible.map(({item,label,days,horizon})=>{
        const id=Number(item.id);
        const tone=horizon?'sub-tone-'+horizon:'sub-no-date';
        return `<article class="sub-row ${tone}" data-subscription-id="${id}">
          <strong class="sub-name">${escapeHtml(item.name)}</strong>
          <div class="sub-countdown">
            ${days!==undefined?`<span class="sub-track" aria-hidden="true"><i style="--bar-size:${days/scale*100}%"></i></span>`:''}
            <span class="sub-remaining" ${item.due?`title="${escapeHtml(item.due)}"`:''}>${label}</span>
          </div>
          <div class="sub-actions"><button class="btn sm ghost" data-act="sub-edit" data-id="${id}" aria-label="编辑 ${escapeHtml(item.name)}">编辑</button>${item.active&&!item.auto&&['monthly','yearly'].includes(item.cycle)?`<button class="btn sm ghost" data-act="sub-renew" data-id="${id}" aria-label="确认 ${escapeHtml(item.name)} 已续费">已续费</button>`:''}</div>
        </article>`;
      }).join(''):`<p class="wl-empty">${rows.length?'这个时间段暂无到期的订阅。':'还没有订阅。添加后可以查看到期分布和剩余时间。'}</p>`}
    </section>
  </div>`;
}

export function renderSubscriptionForm(items,id,today,accounts=[]) {
  const item=items.find(i=>i.id===id);
  return `<div class="modal-head"><h2>${item?'编辑订阅':'新增订阅'}</h2><button type="button" class="btn ghost" data-act="close-modal">关闭</button></div>
    <form class="wl-dialog" data-form="sub-save" data-id="${id||''}"><div class="wl-dialog-grid">
      <label class="field">服务名称<input name="name" required maxlength="80" value="${escapeHtml(item?.name)}" placeholder="例如 ChatGPT"></label>
      <label class="field">每期金额（元）<input name="price" type="number" min="0" step="0.01" required value="${item?.price??''}"></label>
      <label class="field">续费周期<select name="cycle">${Object.entries(cycles).map(([k,v])=>`<option value="${k}" ${item?.cycle===k?'selected':''}>${v}</option>`).join('')}</select></label>
      <label class="field">下次到期 / 扣费日期<input name="due" type="date" required value="${item?item.due:today}"></label>
      <label class="field">提前提醒（天）<input name="lead" type="number" min="0" max="30" required value="${item?.lead??3}"></label>
      <label class="field">备注<input name="note" maxlength="300" value="${escapeHtml(item?.note)}"></label>
      ${!item?`<label class="field">付款账户<select name="accountId">
        <option value="pending">账户待核对</option>
        ${accounts.map(account=>`<option value="${escapeHtml(account.id)}">${escapeHtml(account.name)}</option>`).join('')}
        <option value="unlinked">仅记账，不改账户余额</option>
        <option value="not-paid">尚未支付，仅登记订阅</option>
      </select></label>
      <label class="field">付款日期<input name="paidDate" type="date" max="${today}" value="${today}"></label>`:''}
    </div><label class="chk"><input name="auto" type="checkbox" ${item?.auto?'checked':''}>服务已开启自动续费</label>
    <label class="chk"><input name="active" type="checkbox" ${!item||item.active||item.cycle==='unknown'?'checked':''}>启用订阅追踪</label>
    ${!item?'<p class="wl-form-note">已付款的金额会同步到「我的资产」。选「账户待核对」时，账单先记支出，核对后再更新账户余额。</p>':''}
    <p class="wl-form-note">自动续费按周期推算下期，在到期前提醒预计扣费。实际扣费由订阅服务处理，支付结果以服务账单为准。</p>
    <p class="wl-form-error" data-wallet-error role="alert"></p><div class="modal-actions">${item?`<button type="button" class="btn danger" data-act="sub-delete" data-id="${id}">删除登记</button>`:''}<button type="submit" class="btn primary">保存订阅</button></div></form>`;
}
