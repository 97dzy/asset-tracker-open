// Shared by the page and server notifications: one plain-language decision.
export function adviceDecision(item) {
  if(item.needsUpdate || item.tier==='unavailable') return {kind:'unknown',headline:'暂时不能判断',short:'数据待更新',
    reason:item.reasons?.[0] || '有效行情尚未完整，系统会自动更新。',action:'先不据此加仓，等待完整数据。'};
  if(item.tier==='ready') return {kind:'buy',headline:'可以考虑分批加仓',short:'可以分批',
    reason:'回调位置、企稳和风险筛选已同时通过。',action:'先用一小笔闲置资金分批，不一次性重仓。'};
  if(item.tier==='trial') return {kind:'trial',headline:'只考虑小额试探',short:'小额试探',
    reason:'技术条件改善，但个股基本面还需要核对。',action:'先查财报和公告；确认后也只考虑小额。'};
  if(item.tier==='avoid') return {kind:'stop',headline:'现在暂缓加仓',short:'暂缓加仓',
    reason:item.risks?.find(r=>/创新低|急跌|长期趋势/.test(r)) || item.reasons?.[0] || '下跌风险尚未缓和。',action:'先等跌势缓和，别为了降低成本追跌。'};
  if(item.tier==='manual') return {kind:'unknown',headline:'需要专项评估',short:'专项评估',
    reason:item.reasons?.[0] || '这个标的不适合用股票抄底指标。',action:'先核对利率、久期和信用风险，再决定。'};
  const failed=item.checks?.filter(c=>!c.pass).map(c=>c.name) || [];
  return {kind:'wait',headline:'现在先不加仓',short:'继续等',
    reason:failed.length ? `还差：${failed.join('、')}。` : item.reasons?.[0] || '还没有同时满足分批条件。',
    action:failed.includes('回调位置') ? '等更合适的回调，不追涨。' : '等企稳和风险条件补齐，再考虑分批。'};
}
