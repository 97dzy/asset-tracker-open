// QDII 场外基金申购额度日报（纳斯达克100及关注的其他美股基金）。
// 东方财富移动端基金资料接口返回基金公司当前申购状态；这里只把它作为
// 通知数据源，定投执行仍以计划自身的额度规则为准，避免一个源故障影响记账。

import { all, get, run } from './db.js';
import { nowIso, toBeijingDateStr } from './util.js';
import { calendarStatus } from './trading-calendar.js';

// Use the planned time, not a delayed scheduler's actual execution time.
// After the fund cutoff, current upstream status is only a next-day reference:
// the endpoint does not expose a future effective date.
export function quotaReportContext(today, plannedTime) {
  const nextDay = plannedTime >= '15:00';
  const targetDate = nextDay
    ? new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10)
    : today;
  const session = calendarStatus(targetDate, 'CN_FUND');
  const calendarNote = !session.known ? '目标日期交易日历尚未确认，请核对销售平台。'
    : !session.open ? '目标日期为境内非交易日；可提交的申请通常顺延，具体以基金与销售平台安排为准。'
    : '境内交易日不代表每只 QDII 均开放申购，仍以基金与销售平台为准。';
  return { nextDay, targetDate, calendarNote };
}

export const NASDAQ_QUOTA_FUNDS = [
  '016452', '000834', '019172', '019547', '539001', '019736',
  '019441', '040046', '019524', '270042', '018043', '017091',
  '160213', '016532', '161130', '018966', '016055', '015299',
];

// Keep the legacy Nasdaq-only list intact for index-specific consumers.
export const QDII_QUOTA_FUNDS = [...NASDAQ_QUOTA_FUNDS, '017641', '000043'];

const API = 'https://fundmobapi.eastmoney.com/FundMApi/FundBaseTypeInformation.ashx';

function amountFromStatus(status) {
  const m = String(status || '').replace(/[,，]/g, '').match(/(?:单日(?:累计)?(?:购买|投资)?上限|每日(?:累计)?(?:购买|投资)?上限|上限|限额)\s*([\d.]+)\s*(万|亿)?元/i);
  if (!m) return null;
  const unit = m[2] === '亿' ? 1e8 : m[2] === '万' ? 1e4 : 1;
  const value = Number(m[1]) * unit;
  return Number.isFinite(value) ? value : null;
}

export function classifyPurchaseStatus(rawStatus, canBuy) {
  const text = String(rawStatus || '').trim();
  const amount = amountFromStatus(text);
  const paused = !canBuy || /暂停申购|停止申购|封闭/.test(text);
  if (paused) return { status:'paused', label:'暂停申购', value:0, announcedLimit:amount };
  if (amount != null) return { status:'limited', label:`${amount}元/日`, value:amount, announcedLimit:amount };
  if (/开放申购|正常申购/.test(text) || canBuy) return { status:'open', label:'开放申购', value:null, announcedLimit:null };
  return { status:'unknown', label:text || '状态未知', value:null, announcedLimit:amount };
}

export async function fetchFundQuota(code) {
  const params = new URLSearchParams({ FCODE:code, deviceid:'investment-ledger', plat:'Wap', product:'EFund', version:'6.3.8' });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const res = await fetch(`${API}?${params}`, { headers:{ 'User-Agent':'Mozilla/5.0 AssetTracker/1.0' }, signal:ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const row = (await res.json())?.Datas;
    if (!row) throw new Error('返回内容为空');
    const buyFlag=String(row.BUY).toLowerCase();
    if (!['true','false'].includes(buyFlag)) throw new Error('申购状态缺失，不把未知状态当成暂停申购');
    const canBuy = buyFlag === 'true';
    const state = classifyPurchaseStatus(row.SGZT, canBuy);
    return {
      code,
      name:String(row.SHORTNAME || code),
      ...state,
      rawInfo:String(row.SGZT || ''),
      source:'东方财富基金实时交易状态',
    };
  } finally {
    clearTimeout(timer);
  }
}

async function mapLimited(items, limit, fn) {
  const out = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const i = cursor++;
      try { out[i] = { ok:true, value:await fn(items[i]) }; }
      catch (error) { out[i] = { ok:false, code:items[i], error:error?.message || String(error) }; }
    }
  }
  await Promise.all(Array.from({ length:Math.min(limit, items.length) }, worker));
  return out;
}

export async function refreshNasdaqQuotaSnapshot(date = toBeijingDateStr()) {
  const fetchedAt = nowIso();
  const results = await mapLimited(QDII_QUOTA_FUNDS, 4, fetchFundQuota);
  const rows = [];
  const failed = [];
  for (const item of results) {
    if (!item.ok) { failed.push({ code:item.code, error:item.error }); continue; }
    const q = item.value;
    run(`INSERT OR REPLACE INTO fund_quota_history
      (quota_date, code, name, limit_label, limit_value, announced_limit, status, raw_info, source, fetched_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`,
    date, q.code, q.name, q.label, q.value, q.announcedLimit, q.status, q.rawInfo, q.source, fetchedAt);
    rows.push(q);
  }
  return { date, rows, failed };
}

export function quotaSnapshot(date) {
  return all('SELECT * FROM fund_quota_history WHERE quota_date = ? ORDER BY code', date);
}

export function previousQuotaSnapshot(date) {
  const previousDate = get('SELECT MAX(quota_date) AS d FROM fund_quota_history WHERE quota_date < ?', date)?.d || '';
  return { date:previousDate, rows:previousDate ? quotaSnapshot(previousDate) : [] };
}
