// ============================================================
//  通用工具：时间、数字、HTTP 抓取（含 GBK 解码）
// ============================================================

const GBK = new TextDecoder('gbk');
const UTF8 = new TextDecoder('utf-8');
import { calendarStatus } from './trading-calendar.js';

export function nowIso() {
  return new Date().toISOString();
}

const pad = (n) => String(n).padStart(2, '0');

/** 本地日期 YYYY-MM-DD */
export function toDateStr(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 北京时间的日期 YYYY-MM-DD —— 专门用来比对「报价是不是今天的」。
 *
 * 为什么不直接用 toDateStr：它取的是**运行时本地时区**的日期，
 * 而 Cloudflare Workers 跑在 UTC、报价时间戳又是 UTC 的 ISO 串。
 * 拿 `"2026-09-22T18:00Z".slice(0,10)`（= 09-22）去比北京时间的 09-23，
 * 会在北京时间每天 00:00–08:00 整段误判成「不是今天的」。
 * 这里统一按 +8 小时折算，跟运行环境时区无关。
 */
export function toBeijingDateStr(d = new Date()) {
  const t = d instanceof Date ? d.getTime() : new Date(d).getTime();
  if (!Number.isFinite(t)) return '';
  return new Date(t + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

/**
 * 报价的「北京日期」YYYY-MM-DD —— 用来判断「这条报价是不是今天的」。
 *
 * 各市场的 quote_time 格式并不统一（实测）：
 *   · 加密货币 / 实时价 → 带 Z 的 UTC ISO 串                → 必须 +8 折算
 *   · A股 / 场内基金    → 'YYYYMMDDHHMMSS'（腾讯紧凑 14 位）
 *   · 港股              → 'YYYY/MM/DD HH:mm:ss'（斜杠分隔）
 *   · 美股              → 'YYYY-MM-DD HH:mm:ss'（横杠分隔）
 *   · 场外基金净值      → 'YYYY-MM-DD'（本来就是北京日期）
 *   · 基金盘中估值      → 'YYYY-MM-DD HH:mm:ss'（本地钟点，不带时区）
 * 后几种若丢给 new Date() 解析，会被当成**运行时本地时间**：装机在北京时区看不出问题，
 * 但云端 Worker 跑在 UTC，就会再 +8 到第二天，把「今天」判成「昨天」。
 * 所以只对明确带时区偏移的串做折算，其余先归一化、再按「已经是北京时间」取日期部分。
 */
export function quoteBeijingDate(q) {
  const s = String(q || '').trim();
  if (!s) return '';
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(s)) return toBeijingDateStr(s);
  // 腾讯 A股/场内基金：'20260929093353' → '2026-09-29'
  if (/^\d{14}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  // 腾讯港股：'2026/09/29 09:33:52' → '2026-09-29'
  if (/^\d{4}\/\d{1,2}\/\d{1,2}/.test(s)) {
    const [y, m, d] = s.slice(0, 10).split('/');
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  return s.slice(0, 10);
}

/**
 * 把腾讯行情的时间字段（f[30]）归一化成 'YYYY-MM-DD HH:mm:ss' 再入库。
 * 三种市场格式不一（紧凑 14 位 / 斜杠 / 横杠），入库前统一，见 quoteBeijingDate。
 */
export function normalizeTencentTime(s, market = '') {
  const v = String(s || '').trim();
  if (!v) return '';
  if (/^\d{14}$/.test(v)) {
    return normalizeTencentTime(`${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)} ${v.slice(8, 10)}:${v.slice(10, 12)}:${v.slice(12, 14)}`, market);
  }
  if (/^\d{4}\/\d{1,2}\/\d{1,2}/.test(v)) {
    const [date, time = ''] = v.split(' ');
    const [y, m, d] = date.split('/');
    const t = time.split(':').map((x) => x.padStart(2, '0'));
    return normalizeTencentTime(`${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')} ${t.join(':')}`.trim(), market);
  }
  if (market === 'US_STOCK' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v)) {
    const wallTime = Date.parse(v.replace(' ', 'T') + 'Z');
    if (!Number.isFinite(wallTime)) return '';
    const formatter = new Intl.DateTimeFormat('en-US', {timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
    let utc = wallTime;
    // Resolve the exchange's wall clock using its IANA zone (includes DST).
    for (let i=0; i<2; i++) {
      const p = Object.fromEntries(formatter.formatToParts(utc).map(x=>[x.type,x.value]));
      const observed = Date.UTC(+p.year,+p.month-1,+p.day,+p.hour,+p.minute,+p.second);
      utc = wallTime - (observed - utc);
    }
    return new Date(utc).toISOString();
  }
  return v;
}

export function toTimeStr(d = new Date()) {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 'YYYY-MM-DD' -> 本地时间 Date（避免 UTC 偏移坑） */
export function parseDate(s) {
  if (s instanceof Date) return new Date(s.getFullYear(), s.getMonth(), s.getDate());
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
  if (!m) return new Date(NaN);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function addDays(dateStr, n) {
  const d = parseDate(dateStr);
  d.setDate(d.getDate() + n);
  return toDateStr(d);
}

export function daysBetween(a, b) {
  return Math.round((parseDate(b) - parseDate(a)) / 86400000);
}

/** 是否周末（周六 / 周日） */
export function isWeekend(dateStr) {
  const d = parseDate(dateStr).getDay();
  return d === 0 || d === 6;
}

/**
 * 沪深北交易所的**法定休市日**（只列落在工作日的那些 —— 周末本来就不交易）。
 *
 * 为什么要写死一份：确认日、定投扣款日都必须按「交易日」顺延，而 A 股遇到法定假日
 * 会整段休市。只跳周末会让假期前后的确认日提前一天（9月24日 申购、T+1 算出 9月25日
 * 确认，但 9月25日 是中秋休市，实际要顺延到 9月28日）——那几天里这笔钱会提前从
 * 「待确认」变成「持仓」，跟券商 / 支付宝显示的对不上。
 *
 * **风险控制**：交易所休市安排每年由国务院 / 交易所另行发布，所以这里按年维护；
 * 已公布日历集中在 trading-calendar.js。历史展示允许兼容旧记录；自动执行必须
 * 检查 calendarStatus.known，未公布年份不能据此产生扣款或确认记录。
 */

/** 是否交易所法定休市日 */
export function isExchangeHoliday(dateStr) {
  return calendarStatus(dateStr).reason === 'holiday';
}

/** 是否交易日（非周末、且非法定休市日） */
export function isTradingDay(dateStr, market = 'CN_FUND') {
  if (!isValidDateStr(dateStr)) return false;
  const status = calendarStatus(dateStr, market);
  // Legacy historical recurrence remains inspectable; this fallback is NOT execution authority.
  return status.known ? status.open : !isWeekend(dateStr);
}

/** Legacy settlement migration marker, intentionally stable: adding calendars must not replay financial migrations. */
export const HOLIDAY_CALENDAR_VERSION = 2026;

/**
 * 顺延 n 个「交易日」——跳过周末**和**法定休市日（见 EXCHANGE_HOLIDAYS）。
 * n = 0 直接返回原日期；n 为负则向前回溯。
 *
 * requireKnown=true 用于自动确认日期：日历未核验时明确拒绝，不猜日期。
 * 默认兼容旧的历史展示；调用方不得将未知日历的预测当成已确认记录。
 */
export function addBusinessDays(dateStr, n = 0, market = 'CN_FUND', { requireKnown = false } = {}) {
  if (!isValidDateStr(dateStr) || !Number.isFinite(n)) throw new Error('交易日期或顺延天数无效');
  if (requireKnown && !calendarStatus(dateStr, market).known) throw new Error(`${dateStr.slice(0,4)} 年交易日历尚未核验，不能自动计算确认日`);
  const step = n >= 0 ? 1 : -1;
  let left = Math.abs(Math.trunc(n));
  let cur = dateStr;
  while (left > 0) {
    cur = addDays(cur, step);
    if (requireKnown && !calendarStatus(cur, market).known) throw new Error(`${cur.slice(0,4)} 年交易日历尚未核验，不能自动计算确认日`);
    if (isTradingDay(cur, market)) left -= 1;
  }
  return cur;
}

/** Completed exchange days after from through to; never count holidays as delay. */
export function elapsedTradingDays(from, to, market = 'CN_FUND') {
  if (!isValidDateStr(from) || !isValidDateStr(to)) throw new Error('等待日期无效');
  let count=0;
  for(let date=addDays(from,1);date<=to;date=addDays(date,1)) {
    const status=calendarStatus(date,market);
    if(!status.known)throw new Error('交易日历待核验，不能判断逾期');
    if(status.open)count++;
  }
  return count;
}

/**
 * 校验「YYYY-MM-DD」且**日期真实存在**。
 *
 * 只测格式是不够的：JS 的 Date 会把不存在的日期静默进位
 *（`new Date(2026, 1, 30)` → 3 月 2 日，而不是 Invalid Date），
 * 于是 2026-02-30 / 2026-13-45 这种也能混进来，还会被写进 settle_date。
 * 所以最后要「回车校验」一遍：解析出来的年月日必须跟输入完全一致。
 */
export function isValidDateStr(s) {
  const str = String(s || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
  const d = parseDate(str);
  if (Number.isNaN(d.getTime())) return false;
  return d.getFullYear() === Number(str.slice(0, 4))
    && d.getMonth() + 1 === Number(str.slice(5, 7))
    && d.getDate() === Number(str.slice(8, 10));
}

/** 数字安全转换 */
export function num(v, fallback = 0) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function round(n, digits = 4) {
  const f = 10 ** digits;
  const v = num(n) * f;
  // 修正浮点误差：先放大再取整
  return Math.round(v + (v >= 0 ? 1e-9 : -1e-9)) / f;
}

export function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

/** 清洗用户输入的代码 */
export function cleanSymbol(s) {
  return String(s || '').trim().replace(/\s+/g, '').toUpperCase();
}

// ------------------------------------------------------------
//  HTTP 抓取
// ------------------------------------------------------------

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

let binanceRelay=null;
export function configureBinanceRelay(binding,token) {
  if(!binding||typeof token!=='string'||token.length<32)return;
  binanceRelay={binding,token};
}

function fetchPublicSource(url,options){
  if(binanceRelay&&/^https:\/\/(?:api-gcp\.binance\.com|data-api\.binance\.vision|api\.binance\.com)\/api\/v3\/(?:klines|ticker\/(?:price|tradingDay|24hr))\?/.test(url)){
    const target=new URL('https://relay.internal/api/_nas-upstream');
    target.searchParams.set('url',url);
    return binanceRelay.binding.fetch(new Request(target,{headers:{Authorization:'Bearer '+binanceRelay.token},signal:options.signal}));
  }
  return fetch(url,options);
}

/**
 * 抓取文本，支持 GBK 解码与超时重试
 * @param {string} url
 * @param {{headers?:object, timeout?:number, encoding?:'gbk'|'utf8', retry?:number}} opts
 */
export async function fetchText(url, opts = {}) {
  const { headers = {}, timeout = 10000, encoding = 'utf8', retry = 1, cache } = opts;
  let lastErr;
  for (let attempt = 0; attempt <= retry; attempt += 1) {
    try {
      const res = await fetchPublicSource(url, {
        headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9', ...headers },
        signal: AbortSignal.timeout(timeout),
        ...(cache ? {cache} : {}),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      return (encoding === 'gbk' ? GBK : UTF8).decode(buf);
    } catch (e) {
      lastErr = e;
      if (attempt < retry) await sleep(300 * (attempt + 1));
    }
  }
  throw lastErr;
}

export async function fetchJson(url, opts = {}) {
  const text = await fetchText(url, opts);
  return JSON.parse(text);
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** 按大小切块并发（防止一次请求太多标的） */
export function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/** 容错执行：返回 [result, null] 或 [null, error] */
export async function attempt(fn) {
  try {
    return [await fn(), null];
  } catch (e) {
    return [null, e];
  }
}
