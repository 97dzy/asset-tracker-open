const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const format=new Intl.NumberFormat('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const money=value=>value==null?'—':(value<0?'−':'')+'¥'+format.format(Math.abs(value));
const tone=value=>value>0?'up':value<0?'down':'';
const metric=(label,value)=>`<div><span>${escape(label)}</span><strong class="${tone(value)}">${money(value)}</strong></div>`;
const metricGroup=items=>`<div class="fin-metrics">${items.map(([label,value])=>metric(label,value)).join('')}</div>`;
const className={today:'今日收益',total:'累计收益',trend:'走势收益'};
const modeName={statement:'导入账单与对账',forecast:'未来 30 天资金安排',net:'个人净资产'};

function summaryBalance(data){
  return metricGroup([['截止日账本余额',data.balance],['账单实际余额',data.statementBalance],['差额（实际 − 账本）',data.difference]]);
}
function statement(p){
  const preview=p.preview,data=p.input||{},wallet=p.wallet;
  const accounts=(wallet?.accounts?.list||[]).filter(a=>a.initialized&&!a.credit);
  if(!accounts.length)return '<p class="empty">请先在资金账户设置起始余额。</p>';
  const fields=`<form method="post" data-form="finance-statement-preview" class="fin-form">
    <label>账户<select name="accountId" required>${accounts.map(a=>`<option value="${escape(a.id)}" ${data.accountId===a.id?'selected':''}>${escape(a.name)}</option>`).join('')}</select></label>
    <label>账单 CSV<input type="file" name="file" accept=".csv,text/csv" ${p.fileName?'':'required'}>${p.fileName?`<small>已读取 ${escape(p.fileName)}</small>`:''}</label>
    <label>账单截止日<input type="date" name="endDate" value="${escape(data.endDate)}"></label>
    <label>期末实际余额（选填）<input name="statementBalance" type="number" inputmode="decimal" min="0" step="0.01" value="${escape(data.statementBalance)}"></label>
    ${preview?.methods?.length?`<label>实际支付方式<select name="method" ${preview.methodRequired?'required':''}><option value="">${preview.methodRequired?'请选择':'全部'}</option>${preview.methods.map(method=>`<option value="${escape(method)}" ${data.method===method?'selected':''}>${escape(method)}</option>`).join('')}</select></label>`:''}
    <div class="fin-actions"><button class="btn" type="button" data-act="finance-statement-template">下载模板</button><button class="btn primary" type="submit">预览账单</button></div>
    <p class="fin-error" data-fin-error role="alert"></p>
  </form>`;
  const result=p.result?`<p class="banner info" role="status">已处理 ${p.result.matched} 笔匹配、${p.result.created} 笔新增${p.result.already?`、${p.result.already} 笔已入账`:''}。截止 ${escape(p.result.end)}。</p>${summaryBalance(p.result)}`:'';
  if(!preview||preview.methodRequired||p.result){
    return '<p class="sub">支持支付宝、微信及通用 CSV。选择实际付款账户；混用多张卡的账单需按支付方式筛选。每次最多 500 笔。</p>'+fields+result+
      (preview?.methodRequired?'<p class="banner info">此文件包含多种支付方式，选择当前账户对应方式后再次预览。</p>':'');
  }
  const rows=preview.rows.map(row=>{
    const options=row.matches.map(x=>`<option value="match:${x.type}:${x.id}">匹配 · ${escape(x.label)}${x.mode==='existing'?'（已关联）':'（待关联）'}</option>`).join('');
    const label=row.duplicate?'已处理':row.blocked?'未完成交易':!row.kind?'方向待确认':row.special&&!options?'请从对应业务核对':row.matches.length?`${row.matches.length} 个匹配选项`:'未找到匹配';
    return `<article class="fin-statement-row" data-statement-line="${row.line}">
      <div><strong>${escape(row.label)}</strong><small>${escape(row.date)} · ${escape(label)}</small></div>
      <b class="${row.kind==='INCOME'?'up':'down'}">${row.kind==='EXPENSE'?'−':row.kind==='INCOME'?'+':''}${money(row.amount)}</b>
      ${options||row.canCreate?`<div class="fin-statement-choice"><select name="decision" aria-label="第 ${row.line} 行处理方式"><option value="">暂不处理</option>${options}${row.canCreate?'<option value="create">新增账单</option>':''}</select>
        ${row.canCreate||row.matches.some(item=>item.mode!=='existing')?`<label class="fin-check"><input type="checkbox" name="included" ${row.requiresIncluded?'checked':''}>实际余额已含本笔</label>`:''}</div>`:''}
    </article>`;
  }).join('');
  const category=kind=>`<select name="${kind}">${(wallet.categories[kind]||[]).map(([key,label])=>`<option value="${escape(key)}" ${key==='other'?'selected':''}>${escape(label)}</option>`).join('')}</select>`;
  return fields+`<div class="fin-section"><h3>${escape(preview.account.name)} · ${escape(preview.end)}</h3>${summaryBalance(preview)}
    <p class="sub">按日期和金额推荐匹配，提交前请核对摘要。已关联的流水会保留原金额。勾选「实际余额已含本笔」只关联或补记，不增减余额。</p>
    <form method="post" data-form="finance-statement-commit">
      <div class="fin-form fin-defaults"><label>新增支出分类${category('expense')}</label><label>新增收入分类${category('income')}</label></div>
      <div class="fin-actions"><button class="btn sm" type="button" data-act="finance-statement-bulk" data-selection="matches">选中摘要相符的唯一匹配</button><button class="btn sm" type="button" data-act="finance-statement-bulk" data-selection="new">选中无匹配的新增项</button></div>
      <div class="fin-statement-list">${rows}</div>
      <p class="fin-error" data-fin-error role="alert"></p>
      <div class="fin-actions"><button class="btn primary" type="submit">确认处理所选账单</button></div>
    </form>
  </div>`;
}

function forecast(d){
  const days=new Map();
  for(const row of d.outflows){
    if(!days.has(row.date))days.set(row.date,[]);
    days.get(row.date).push(row);
  }
  return `<p class="sub">${escape(d.today)} 至 ${escape(d.end)} · 含仍待处理的逾期账单。账户预测按当前余额减已知支出，未包含未来收入。</p>
    ${metricGroup([['已知预计支出',d.total],['付款账户待核对',d.unassigned]])}
    ${d.accounts.length?`<div class="fin-list">${d.accounts.map(a=>`<div><span><strong>${escape(a.name)}</strong><small>当前 ${money(a.balance)} · 预计扣款 ${money(a.total)}${a.shortfallDate?' · '+escape(a.shortfallDate)+' 起预计不足':''}</small></span><b class="${tone(a.projected)}">${money(a.projected)}</b></div>`).join('')}</div>`:''}
    ${days.size?[...days].map(([date,rows],i)=>`<details class="fin-details" ${i===0?'open':''}>
      <summary><span>${escape(date)} · ${rows.length} 笔</span><strong>${money(rows.reduce((sum,row)=>sum+(row.optional?0:row.amount||0),0))}</strong></summary>
      <div class="fin-list">${rows.map(row=>`<div><span><strong>${escape(row.name)}</strong><small>${escape(row.type)} · ${escape(row.accountName||'账户待核对')}${row.inferred?'（按最近一次付款推测）':''}${row.optional?' · 待决定是否续费':''}${row.overdue?' · 已逾期':''}${row.estimated?' · 按当前汇率估算':''}</small></span><b>${row.amount===null?`${escape(row.nativeAmount)} ${escape(row.currency)} · 汇率缺失`:money(row.amount)}</b></div>`).join('')}</div>
    </details>`).join(''):'<p class="empty">暂无到期安排</p>'}
    ${d.warnings.length?`<details class="fin-details"><summary>${d.warnings.length} 条排期待核验</summary><ul>${d.warnings.map(w=>`<li>${escape(w)}</li>`).join('')}</ul></details>`:''}`;
}

function netChart(rows){
  const known=rows.filter(r=>!r.missingQuotes&&!r.unknownFees&&Number.isFinite(r.value));
  if(known.length<2)return '<p class="fin-placeholder sub">保留实际记录日，积累两个有效快照后显示走势图。</p>';
  const hour=86400000,start=Date.parse(rows[0].date),end=Date.parse(rows.at(-1).date);
  const low=Math.min(...known.map(r=>r.value)),high=Math.max(...known.map(r=>r.value));
  const band=high-low||Math.max(1,Math.abs(high)*.03);
  let prior=0,path='';
  const dots=[];
  for(const row of known){
    const t=Date.parse(row.date),x=10+740*(t-start)/(end-start||1),y=116-104*(row.value-low+band*.1)/(band*1.2);
    const connected=prior&&t-prior<=hour;
    path+=(connected?'L':'M')+x.toFixed(2)+','+y.toFixed(2);
    if(!connected||row===known.at(-1))dots.push(`<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="2.4" fill="currentColor"><title>${escape(row.date)} · ${money(row.value)}</title></circle>`);
    prior=t;
  }
  return `<svg class="fin-net-chart" viewBox="0 0 760 128" role="img" aria-label="个人净资产历史；缺少记录的日期留空"><path d="${path}" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke"/>${dots.join('')}</svg>
    <div class="fin-chart-dates"><span>${escape(rows[0].date)}</span><span>${escape(rows.at(-1).date)}</span></div>`;
}

function net(d,p){
  const c=d.current;
  const gaps=[c.missingQuotes&&`${c.missingQuotes} 个持仓缺价`,c.unknownFees&&`${c.unknownFees} 笔在途申购费用待核对`,
    c.staleQuotes&&`${c.staleQuotes} 个持仓使用旧报价`,c.estimatedQuotes&&`${c.estimatedQuotes} 个持仓使用估值`,
    c.unreviewed&&`${c.unreviewed} 笔收支付款账户待核对`,c.unlinkedBuys&&`${c.unlinkedBuys} 笔买入未关联资金账户，需核对现金是否已扣`].filter(Boolean);
  return `<p class="sub">现金 + 投资（含已扣在途）+ 已核对长期账户 + 待收本金 − 借款及花呗待还。未校准的账户余额留空。</p>
    ${metricGroup([['已记录净资产',c.value],['现金',c.cash],['投资',c.investment],['长期账户',c.longTerm],['待收本金',c.receivable],['负债',-c.liabilities]])}
    ${gaps.length?`<p class="banner info">${gaps.join(' · ')}</p>`:''}
    <div class="fin-section"><div class="fin-section-head"><h3>净资产历史</h3><div class="fin-actions" role="group" aria-label="历史范围">${[[30,'30天'],[90,'90天'],[365,'1年'],[0,'全部']].map(([days,label])=>`<button class="btn sm" data-act="finance-range" data-days="${days}" aria-pressed="${(p.days??90)===days}">${label}</button>`).join('')}</div></div>
      ${netChart(d.history)}<div class="fin-list">${d.history.slice(-7).reverse().map(row=>`<div><span>${escape(row.date)}${row.date===c.date?' · 当前':''}${row.missingQuotes||row.unknownFees?' · 数据未齐':row.estimatedQuotes?' · 含估值':''}</span><b>${money(row.missingQuotes||row.unknownFees?null:row.value)}</b></div>`).join('')}</div>
    </div>
    <details class="fin-details"><summary>余额与核对日期</summary><div class="fin-list">${[...c.cashAccounts,...c.benefitAccounts].map(a=>`<div><span><strong>${escape(a.name)}</strong><small>${a.verifiedAt?'核对于 '+escape(a.verifiedAt):'尚未核对'}</small></span><b>${money(a.verifiedAt?a.balance:null)}</b></div>`).join('')}</div></details>`;
}

function explanation(d,p){
  const metric=p.metric;
  const dateForm=metric==='trend'&&p.latest?`<form class="fin-actions" method="post" data-form="finance-return-date"><label>记录日 <input type="date" name="date" value="${escape(p.date||d?.asOf||p.latest)}" min="${escape(p.first)}" max="${escape(p.latest)}" required></label><button class="btn sm" type="submit">查询</button></form>`:'';
  if(!d)return dateForm;
  if(d.empty)return dateForm+'<p class="empty">暂无走势记录</p>';
  const metrics=metric==='today'?[['今日收益',d.amount],['收益率计算基数',d.denominator]]:metric==='total'?
    [['累计收益',d.amount],['浮动盈亏',d.unrealized],['已实现盈亏',d.realized],['累计净投入',d.invested],['手续费（已计入）',d.fees],['分红（已计入）',d.dividends]]:
    [['走势收益',d.amount],['历史持仓市值',d.marketValue],['累计净投入',d.invested]];
  const notes=metric==='today'?'只合计计入当日口径的资产贡献。休市或旧报价的涨跌在其原交易日核算。':
    metric==='total'?`累计收益 = 浮动盈亏 + 已实现盈亏。待确认手续费 ${money(d.unconfirmedFees)} 已进入计算；其中等净值费用 ${money(d.awaitingFees)} 在汇总层扣除。`:
    '走势收益 = 当天已确认持仓市值 − 累计净投入。价格取自账本日线或净值记录，外币按账本当前汇率折算。';
  const rows=d.sources.map(row=>{
    const amount=metric==='today'?row.contributedToday?row.today:null:metric==='total'?row.amount:row.value===null?null:Math.round((row.value-row.cost)*100)/100;
    const quote=[row.quoteDate||'缺报价日期',row.price==null?'':String(row.price)+' '+(row.currency||''),row.source||(metric==='trend'?'账本历史记录':''),row.estimated?'估值':'',row.stale?'旧报价':''].filter(Boolean).join(' · ');
    const detail=metric==='today'&&!row.contributedToday?'未计入今日收益':metric==='total'?`浮动 ${money(row.unrealized)} · 已实现 ${money(row.realized)}`:metric==='trend'?`份额 ${row.quantity} · 净投入 ${money(row.cost)}`:'';
    return `<div><span><strong>${escape(row.name)} <small>${escape(row.symbol)}</small></strong><small>${escape(quote)}${detail?' · '+escape(detail):''}</small></span><b class="${tone(amount)}">${money(amount)}</b></div>`;
  }).join('');
  return dateForm+`<p class="sub">${escape(d.asOf)} · ${escape(d.base||'CNY')} ${d.pct==null?'':' · '+Number(d.pct).toFixed(2)+'%'}</p>${metricGroup(metrics)}
    <p class="sub">${notes}</p>${d.missingSymbols?.length?`<p class="banner info">待补报价 ${escape(d.missingSymbols.join('、'))}</p>`:''}
    <div class="fin-list">${rows||'<p class="empty">暂无标的明细</p>'}</div>`;
}

export function renderFinanceTools(p){
  const title=p.mode==='return'?className[p.metric]+'明细':modeName[p.mode];
  let content='<p class="sub" role="status">正在读取…</p>';
  if(p.mode==='statement')content=statement(p);
  else if(p.data)content=p.mode==='forecast'?forecast(p.data):p.mode==='net'?net(p.data,p):explanation(p.data,p);
  if(p.error)content+=`<p class="fin-error" role="alert">${escape(p.error)}</p><button class="btn sm" data-act="finance-retry">重试</button>`;
  return `<header class="modal-head"><h3>${escape(title)}</h3><button class="x-btn" data-act="close-modal" aria-label="关闭">×</button></header><div class="fin-body">${content}</div>`;
}
