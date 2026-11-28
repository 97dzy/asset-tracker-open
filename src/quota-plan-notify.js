// Read-only strategy checks. Never edits plans, amount history or transactions.
import { all, get, run } from './db.js';
import { fetchFundQuota } from './fund-quota.js';
import { notify, getNotifyConfig, targetsFor } from './notify.js';
import { calendarStatus } from './trading-calendar.js';
import { addDays } from './util.js';
import { noticeCard } from './notification-layout.js';

const KEY = 'quota-strategy-notify-v1';
const money = n => Number(n).toLocaleString('zh-CN', { maximumFractionDigits:2 });
let busy = false;

export function quotaStrategySignal(plans, quota, previousQuota = '') {
  if (!quota || quota.stale || !['limited','paused','open'].includes(quota.status)) return null;
  const value = quota.value;
  if (quota.status === 'limited' && (typeof value !== 'number' || !Number.isFinite(value) || value < 0)) return null;
  const active = plans.filter(p => p.status === 'ACTIVE' && p.currency === 'CNY' && p.market === 'CN_FUND'
    && Number.isFinite(p.amount) && p.amount > 0 && p.nextDate).sort((a,b)=>a.id-b.id);
  if (!active.length) return null;
  const totals = new Map();
  for (const p of active) totals.set(p.nextDate, (totals.get(p.nextDate) || 0) + p.amount);
  const cap = quota.status === 'paused' ? 0 : quota.status === 'open' ? null : value;
  const quoteKey = `${quota.status}:${cap ?? ''}`;
  let kind;
  if (cap === 0) kind = 'pause';
  else if (cap != null && [...totals.values()].some(n => n > cap + 0.000001)) kind = 'reduce';
  else if (cap != null && [...totals.values()].some(n => Math.abs(n - cap) > 0.000001)) kind = 'room';
  else if (cap == null && previousQuota && previousQuota !== quoteKey) kind = 'open';
  else return { matched:true, quoteKey };
  return { kind, cap, quoteKey, plans:active, totals:[...totals], shared:active.length > 1,
    fingerprint:JSON.stringify([quoteKey,kind,active.map(p=>[p.id,p.frequency,p.amount])]) };
}

async function readPlans(now) {
  const { nextOccurrence, effectiveTradeDate, amountForDate } = await import('./dca.js');
  const bj = new Date(now.getTime()+8*3600000).toISOString();
  const today = bj.slice(0,10), from = bj.slice(11,16) >= '15:00' ? addDays(today,1) : today;
  if (!calendarStatus(from,'CN_FUND').known) return null;
  const plans = all(`SELECT p.*,a.symbol,a.name AS asset_name,a.currency,a.market
    FROM dca_plans p JOIN assets a ON a.id=p.asset_id
    WHERE p.status='ACTIVE' AND a.market='CN_FUND' AND a.currency='CNY'`);
  return plans.flatMap(p=>{
    if (p.end_date && p.end_date < from) return [];
    const start = String(p.next_run_at || '').slice(0,10);
    const planned = nextOccurrence(p, start > from ? start : from);
    if (!planned) return [];
    const nextDate = effectiveTradeDate(p,planned);
    if (!calendarStatus(nextDate,'CN_FUND').known || p.end_date && planned > p.end_date) return [];
    return [{...p,nextDate,amount:amountForDate(p,planned)}];
  });
}

/** Called only with a scheduled daily report. Missing/failed quotes never become zero. */
export async function notifyQuotaStrategies({ now = new Date(), rows, read = readPlans, fetchQuota = fetchFundQuota, send = notify } = {}) {
  if (!Array.isArray(rows) || !rows.length) return { skipped:true };
  const cfg = getNotifyConfig();
  if (!targetsFor(cfg,'quota_strategy').length) return { skipped:true };
  if (busy) return { skipped:true };
  busy = true;
  try {
    let state;
    try { state = JSON.parse(get('SELECT value FROM meta WHERE key=?',KEY)?.value || '{}'); } catch { state = {}; }
    if (!state || typeof state !== 'object' || Array.isArray(state)) state = {};
    if (!state.funds || typeof state.funds !== 'object' || Array.isArray(state.funds)) state.funds = {};
    const plans = await read(now);
    if (!Array.isArray(plans)) return { skipped:true, reason:'交易日历待核验，保留原通知去重记录' };
    const codes = [...new Set(plans.map(p=>p.symbol).filter(c=>/^\d{6}$/.test(c)))];
    const quotes = new Map();
    for (const row of rows) quotes.set(row.code,row);
    // Reuse the daily report; only fetch held funds outside its fixed fund list.
    const missing = codes.filter(code=>!quotes.has(code));
    if (missing.length) {
      let cursor = 0;
      await Promise.all(Array.from({length:Math.min(4,missing.length)},async()=>{
        while (cursor < missing.length) {
          const code = missing[cursor++];
          try { quotes.set(code,{...await fetchQuota(code),code}); } catch { /* Unknown is not paused. */ }
        }
      }));
    }
    let sent = 0;
    for (const code of codes) {
      const quota = quotes.get(code), old = state.funds[code] || {};
      const signal = quotaStrategySignal(plans.filter(p=>p.symbol===code),quota,old.quoteKey);
      if (!signal) continue; // Preserve baseline through upstream failures.
      if (signal.matched) { state.funds[code] = {quoteKey:signal.quoteKey}; continue; }
      if (old.fingerprint === signal.fingerprint) continue;
      const details = signal.plans.slice(0,10).map(p=>`${String(p.name || p.asset_name || code).slice(0,64)}：${money(p.amount)} 元/${({DAILY:'交易日',WEEKLY:'周',MONTHLY:'月'})[p.frequency] || '期'}（下期 ${p.nextDate}）`);
      const advice = signal.kind === 'pause' ? '建议：核对销售平台后暂停后续定投。额度为 0 才建议暂停。'
        : signal.kind === 'reduce' ? `建议：核对后将同一基金同日合计金额控制在 ${money(signal.cap)} 元以内；额度大于 0，可降低金额继续投，不必暂停。`
        : '提示：额度有余量，原金额可以继续；是否增加由你决定，不自动提高金额。';
      const first = signal.plans[0], single = signal.plans.length === 1;
      const unit = ({DAILY:'交易日',WEEKLY:'周',MONTHLY:'月'})[first.frequency] || '期';
      const decision = signal.kind==='pause' ? '⏸ 建议暂停定投' : signal.kind==='reduce' ? '⬇️ 建议降低定投金额' : '✅ 原定投可继续，不必加大';
      const latest = signal.cap===0 ? '0 元/日 · 暂停申购' : signal.cap==null ? '开放申购（未提供数额）' : `${money(signal.cap)} 元/日`;
      const metrics = [
        ['当前计划',single ? `${money(first.amount)} 元/${unit}` : `${signal.plans.length} 个计划 · 下方查看同日合计`],
        ['最新额度',latest],
        ['建议操作',signal.kind==='pause' ? '核对后在销售平台及账本暂停' : signal.kind==='reduce'
          ? single ? `${money(first.amount)} → ${money(signal.cap)} 元/期（每日上限）` : `同日合计降至 ${money(signal.cap)} 元以内`
          : '保持原金额；提高额度由你决定'],
        ['下期日期',single ? first.nextDate : [...new Set(signal.plans.map(p=>p.nextDate))].slice(0,5).join('、')],
      ];
      const telegramHtml = noticeCard({
        title:decision,lead:`${String(quota.name || first.asset_name || code).slice(0,64)} · ${code}`,
        metrics,
        body:[...(signal.shared ? signal.totals.slice(0,5).map(([date,amount])=>`${date} 同日计划合计：${money(amount)} 元`) : []),
          signal.shared ? '⚠️ 多计划可能共享日额度，请合并核对。' : '',
          '仅提醒，网站未修改策略。请核对实际销售平台后操作。',
          '最新状态仅供参考，不代表明日额度已确认。'],
        details:[{title:'计划明细与数据来源',lines:[...details,
          ...(signal.plans.length>10 ? [`另有 ${signal.plans.length-10} 个计划，请在定投页查看全部`] : []),
          `来源：${String(quota.source || '基金申购状态接口').slice(0,120)}`]}],
        footer:`${new Date(now.getTime()+8*3600000).toISOString().slice(0,16).replace('T',' ')} 北京时间 · 定投页 / 一句话助手调整`,
      });
      const result = await send('quota_strategy', {
        telegramHtml,
        title:signal.kind === 'pause' || signal.kind === 'reduce' ? '定投策略需要核对：申购额度不匹配' : '申购额度有余量：原计划可继续',
        lines:[`${String(quota.name || signal.plans[0].asset_name || code).slice(0,64)}（${code}）`,
          `最新状态：${quota.label || (signal.cap===0?'暂停申购':signal.cap==null?'开放申购':`${money(signal.cap)}元/日`)}`,
          ...details, ...(signal.plans.length>10 ? [`另有 ${signal.plans.length-10} 个计划，请在定投页查看全部`] : []),
          ...(signal.shared ? signal.totals.slice(0,5).map(([date,amount])=>`下期 ${date} 同日合计：${money(amount)} 元`) : []), advice,
          ...(signal.shared ? ['同一基金有多个计划，日额度可能共享，请合并核对，不要给每个计划重复分配全额。'] : [])],
        footer:`获取时间：${new Date(now.getTime()+8*3600000).toISOString().slice(0,16).replace('T',' ')}（北京时间）\n来源：${quota.source || '基金申购状态接口'}；销售平台额度可能不同，不代表明日已确认额度。\n网站仅提醒，未修改策略或历史记录。进入定投页或一句话助手核对调整。`,
      });
      if (result.sent?.length) { state.funds[code] = {quoteKey:signal.quoteKey,fingerprint:signal.fingerprint}; sent++; }
    }
    for (const code of Object.keys(state.funds)) if (!codes.includes(code)) delete state.funds[code];
    run('INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)',KEY,JSON.stringify(state));
    return { sent, checked:quotes.size };
  } finally { busy = false; }
}
