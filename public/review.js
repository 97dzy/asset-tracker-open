// Low-frequency views: loaded only when visiting plans / review, no libraries.
export function viewBudget(state, h) {
  const { esc, money } = h, b = state.data;
  const header = '<div class="card-head"><div><h2>定投预算</h2><span class="sub">按实际扣款规划，不自动调整计划</span></div></div>';
  if (!b) return `<section class="review-budget card">${header}<p class="sub">${state.err ? esc(state.err) : '正在计算本月排期…'}</p>${state.err ? '<button class="btn" data-act="budget-retry">重试</button>' : ''}</section>`;
  const excess = b.enabled && b.excess > 0;
  return `<section class="review-budget card">${header}
    ${state.err ? `<p class="banner warn" role="alert">更新失败，以下是上次结果：${esc(state.err)}</p>` : ''}
    <form data-form="budget-save" class="review-budget-form"><label for="budget-limit">每月预算 · CNY</label><input id="budget-limit" name="limit" type="number" inputmode="decimal" min="0" max="1000000000" step="0.01" value="${esc(state.draft ?? b.limit ?? 0)}" aria-describedby="budget-hint"><button class="btn" type="submit" ${state.saving?'disabled':''}>${state.saving?'保存中…':'保存预算'}</button></form>
    <p id="budget-hint" class="sub">填 0 关闭预警；预算设置跨设备同步，不限制或自动增加任何定投金额。</p>
    <div class="review-budget-stats"><div><span>已记账扣款</span><strong>${money(b.spent)}</strong></div><div><span>已扣待确认</span><strong>${money(b.awaiting)}</strong></div><div><span>剩余排期</span><strong>${money(b.remaining)}</strong></div><div><span>本月预计扣款</span><strong>${money(b.forecast)}</strong></div></div>
    <div class="review-budget-status ${excess?'warn':''}" role="status">${!b.enabled ? '预算预警未启用' : excess ? `预计超预算 ${money(b.excess)}，可手动调整计划` : `预计预算结余 ${money(Math.max(0,b.limit-b.forecast))}`}</div>
    ${b.uncertainty?.length ? `<p class="sub">${b.uncertainty.map(esc).join('；')}</p>` : ''}
    <details class="review-detail"><summary>查看 ${b.schedule?.length || 0} 期剩余排期</summary><div class="review-schedule">${(b.schedule||[]).map(s=>`<div><time>${esc(s.tradeDate || s.effectiveDate || s.date || s.plannedDate)}</time><span>${esc(s.name || s.planName || s.assetName || '')}</span><b>${money(s.amountBase ?? s.amount)}</b>${s.manual ? '<small>需手动确认</small>' : ''}</div>`).join('') || '<p class="sub">本月没有剩余排期。</p>'}</div></details>
  </section>`;
}

export function viewReview(state, budgetState, h) {
  const { esc, money, signed, clsOf } = h;
  const r = state.data, m = r?.monthly;
  const count = (r?.data?.issueCount || 0) + (r?.data?.accounting?.issueCount || 0) + (r?.data?.calendarWarnings?.length || 0);
  const toolbar = `<div class="review-toolbar"><div class="seg" role="group" aria-label="复盘与检查"><button data-act="review-mode" data-mode="monthly" aria-pressed="${state.mode==='monthly'}" class="${state.mode==='monthly'?'active':''}">月度复盘</button><button data-act="review-mode" data-mode="data" aria-pressed="${state.mode==='data'}" class="${state.mode==='data'?'active':''}">数据检查${count?` · ${count}`:''}</button></div><button class="btn" data-act="review-retry" ${state.loading?'disabled':''}>${state.loading?'更新中…':'更新检查'}</button></div>`;
  if (!r) return `<div class="review-page">${toolbar}<div class="card"><p>${state.err ? esc(state.err) : '正在读取账本与历史价格…'}</p></div></div>`;
  const error = state.err ? `<div class="banner warn" role="alert">更新失败，保留上次结果：${esc(state.err)}</div>` : '';
  if (state.mode==='data') return `<div class="review-page">${toolbar}${error}${viewData(r.data,h)}</div>`;
  return `<div class="review-page">${toolbar}${error}
    <section class="card"><div class="review-month-head"><div><h2>${esc(m.month)} 月度复盘</h2><p class="sub">${m.partialMonth?`本月进行中 · 截至 ${esc(m.cutoff)}`:'已结束月份'} · 全部金额按 CNY 折算</p></div><form data-form="review-month"><label for="review-month" class="sr-only">复盘月份</label><input type="month" id="review-month" name="month" value="${esc(state.month || m.month)}" min="${esc(m.range.min)}" max="${esc(m.range.max)}"><button class="btn" type="submit">查看</button></form></div>
    <div class="review-summary"><div><span>月度盈亏${m.summary.estimated?' · 含估值':''}</span><strong class="${clsOf(m.summary.pnl)}">${signed(m.summary.pnl)}</strong><small>${m.summary.missing?`${m.summary.missing} 个标的待完整核算`:'已扣手续费 · 含分红'}</small></div><div><span>新买入扣款</span><strong>${money(m.summary.buy)}</strong><small>资金投入，不是收益</small></div><div><span>卖出到账</span><strong>${money(m.summary.sell)}</strong><small>已扣卖出手续费</small></div><div><span>手续费${m.summary.feesEstimated?' · 含暂估':''}</span><strong>${money(m.summary.fees)}</strong><small>已计入盈亏，不再重复扣减</small></div></div>
    <div class="review-meta"><span>交易 ${m.summary.transactions} 笔</span><span>分红 ${money(m.summary.dividend)}</span><span>定投已入账 ${m.summary.dcaCount} 期 / ${money(m.summary.dcaAmount)}</span>${m.summary.awaitingCount?`<span>定投等净值 ${m.summary.awaitingCount} 期 / ${money(m.summary.awaitingAmount)}</span>`:''}<span>净扣款 ${money(m.summary.netCash)}</span></div>
    ${m.summary.missing?`<p class="banner warn">缺失历史价格或含持仓校正，不冒充完整收益。可核算部分：<strong class="${clsOf(m.summary.knownPnl)}">${signed(m.summary.knownPnl)}</strong></p>`:''}
    </section>
    <section class="card"><div class="card-head"><h2>每个标的的贡献</h2><span class="sub">盈亏绝对值排序 · 点击查看持仓</span></div><div class="review-contributions">${m.items.map(i=>`<button class="review-contribution" data-act="detail" data-id="${i.assetId}"><div><strong>${esc(i.name)}</strong><small>${esc(i.symbol)} · 原币 ${esc(i.currency)}${i.estimate?' · 含估值':''}</small><small>${i.reasons.length?i.reasons.map(esc).join('；'):`期初报价 ${esc(i.startQuoteDate || '期初无持仓')} → 期末 ${esc(i.endQuoteDate || '期末无持仓')}`}</small></div><div><strong class="${clsOf(i.pnl)}">${i.pnl===null?'待核算':signed(i.pnl)}</strong><small>买入 ${money(i.buy)}</small><small>费用 ${money(i.fees)}${i.feesEstimated?' · 暂估':''}</small></div></button>`).join('') || '<p class="empty">这个月还没有可复盘的持仓或交易。</p>'}</div><p class="review-method sub">${esc(m.methodology)}</p></section>
    ${m.month===r.budget.month ? viewBudget({...budgetState,data:r.budget},h) : ''}
  </div>`;
}

function viewData(d, h) {
  const {esc} = h;
  const diagnostics = (d.accounting?.items || []).map(i => `<article class="review-data-row"><div><button class="btn ghost review-asset-link" data-act="detail" data-id="${esc(i.assetId)}">${esc(i.name)}</button><small>${esc(i.symbol)} · 流水 #${esc(i.transactionId)}</small></div><div><span class="tag warn">${esc(i.statusText)}</span><p>${esc(i.reason)}</p></div><div class="review-source"><span>成交日 <b>${esc(i.tradeDate)}</b></span><span>卖出 ${esc(i.requestedQuantity)} / 可用 ${esc(i.availableQuantity)}</span><small>超出 ${esc(i.excessQuantity)} 份；原流水未改动</small></div></article>`).join('');
  const checks = `<section class="card"><div class="card-head"><h2>流水核验</h2><span class="tag ${diagnostics?'warn':'mint'}">${diagnostics?`${d.accounting.issueCount} 项需核对`:'未发现卖出超量'}</span></div><div class="review-data-list">${diagnostics || '<p class="sub">已按成交日期与确认日期检查可用份额，不自动修正历史流水。</p>'}</div>${(d.calendarWarnings || []).map(i=>`<p class="banner warn" role="status">${esc(i.message)}</p>`).join('')}</section>`;
  return checks + viewQuotes(d, h);
}

function viewQuotes(d, h) {
  const {esc} = h;
  return `<section class="card"><div class="card-head"><div><h2>行情与账本检查</h2><p class="sub">${esc(localStamp(d.checkedAt))} 北京时间 · 检查只读，不改数据</p></div><span class="tag ${d.issueCount?'warn':'mint'}">${d.issueCount?`${d.issueCount} 项需留意`:'未发现异常'}</span></div><p class="sub">休市、净值尚未公布、估值和获取失败分别标记；缓存更新时间不等于行情所属日期。</p><div class="review-data-list">${(d.items||[]).map(i=>`<article class="review-data-row"><div><button class="btn ghost review-asset-link" data-act="detail" data-id="${i.assetId}">${esc(i.name)}</button><small>${esc(i.symbol)} · ${esc(i.market)}</small></div><div><span class="tag ${i.severity==='error' || i.severity==='warning' || i.severity==='warn'?'warn':'gray'}">${esc(i.statusText || i.state)}</span><p>${esc(i.reason)}</p></div><div class="review-source"><span>行情日期 <b>${esc(i.quoteDate || '无报价')}</b></span><span>来源 <b>${esc(i.source || '未获取')}</b></span><small>缓存更新 ${esc(localStamp(i.updatedAt))}</small></div></article>`).join('') || '<p class="empty">尚无持仓或待确认标的。</p>'}</div>${d.issues?.length?`<div class="review-method sub">${d.issues.map(i=>esc(typeof i==='string'?i:i.reason || i.message)).join('；')}</div>`:''}</section>`;
}

function localStamp(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}) : '—';
}
