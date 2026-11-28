// Published exchange calendars only. Unknown years deliberately fail closed.
// CN_FUND uses the mainland exchange business-day calendar; fund-specific
// subscription suspensions / overseas underlying calendars still take precedence.
const sources = {
  CN: {
    2025: 'https://www.sse.com.cn/disclosure/dealinstruc/closed/c/c_20241223_10767110.shtml',
    2026: 'https://www.sse.com.cn/disclosure/announcement/general/c/c_20251222_10802507.shtml',
  },
  US: 'https://www.nyse.com/trade/hours-calendars',
  HK: {
    2026: 'https://www.hkex.com.hk/-/media/HKEX-Market/Services/Circulars-and-Notices/Participant-and-Members-Circulars/SEHK/2025/ce_SEHK_CT_075_2025.pdf',
    2027: 'https://www.hkex.com.hk/-/media/HKEX-Market/Services/Circulars-and-Notices/Participant-and-Members-Circulars/SEHK/2026/ce_SEHK_CT_077_2026.pdf',
  },
};

const cnRanges = {
  2025: [['01-01','01-01'],['01-28','02-04'],['04-04','04-06'],['05-01','05-05'],['05-31','06-02'],['10-01','10-08']],
  2026: [['01-01','01-03'],['02-15','02-23'],['04-04','04-06'],['05-01','05-05'],['06-19','06-21'],['09-25','09-27'],['10-01','10-07']],
};
// Government holidays are useful for planning before the exchange confirms them.
const cnPlanning = {
  year:2027,
  url:'https://www.gov.cn/zhengce/content/202611/content_7085101.htm',
  ranges:[['01-01','01-03'],['02-05','02-13'],['04-03','04-05'],['05-01','05-05'],['06-09','06-09'],['09-15','09-15'],['10-01','10-07']],
};
const usHolidays = {
  2026: ['01-01','01-19','02-16','04-03','05-25','06-19','07-03','09-07','11-26','12-25'],
  2027: ['01-01','01-18','02-15','03-26','05-31','06-18','07-05','09-06','11-25','12-24'],
  // NYSE explicitly does not observe New Year's Day when Jan 1, 2028 is Saturday.
  2028: ['01-17','02-21','04-14','05-29','06-19','07-04','09-04','11-23','12-25'],
};
const usEarly = { 2026: ['11-27','12-24'], 2027: ['11-26'], 2028: ['07-03','11-24'] };
const hkHolidays = {
  2026: ['01-01','02-17','02-18','02-19','04-03','04-06','04-07','05-01','05-25','06-19','07-01','10-01','10-19','12-25'],
  2027: ['01-01','02-08','02-09','03-26','03-29','04-05','05-13','06-09','07-01','09-16','10-01','10-08','12-27'],
};
const hkEarly = { 2026: ['02-16','12-24','12-31'], 2027: ['02-05','12-24','12-31'] };

function canonicalMarket(market) {
  if (market === 'CN_FUND' || market === 'CN_STOCK' || market === 'CN') return 'CN';
  if (market === 'US_STOCK') return 'US';
  if (market === 'HK_STOCK') return 'HK';
  return market;
}

function validDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const timestamp = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date;
}

/** date must be a real YYYY-MM-DD exchange-local calendar date. */
export function calendarStatus(date, market = 'CN_FUND') {
  if (!validDate(date)) return { known: false, open: false, reason: 'invalid' };
  const key = canonicalMarket(market);
  if (key === 'CRYPTO') return { known: true, open: true, reason: 'open' };
  const year = Number(date.slice(0, 4)), md = date.slice(5);
  const supported = key === 'CN' ? !!cnRanges[year] : key === 'US' ? !!usHolidays[year] : key === 'HK' && !!hkHolidays[year];
  if (!supported) return { known: false, open: false, reason: 'unknown' };
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (weekday === 0 || weekday === 6) return { known: true, open: false, reason: 'weekend' };
  const holiday = key === 'CN' ? cnRanges[year].some(([start, end]) => md >= start && md <= end)
    : key === 'US' ? usHolidays[year].includes(md) : hkHolidays[year].includes(md);
  if (holiday) return { known: true, open: false, reason: 'holiday' };
  const early = key === 'US' ? usEarly[year].includes(md) : key === 'HK' && hkEarly[year].includes(md);
  return { known: true, open: true, reason: early ? 'early_close' : 'open' };
}

/** Serializable metadata, including closure and half-day dates for schedule UI. */
export function calendarMetadata(market = 'CN_FUND') {
  const key = canonicalMarket(market);
  const years = key === 'CN' ? [2025, 2026] : key === 'US' ? [2026, 2027, 2028] : key === 'HK' ? [2026, 2027] : [];
  const holidays = [], earlyCloses = [];
  for (const year of years) {
    if (key === 'CN') {
      for (const [start, end] of cnRanges[year]) {
        for (let t = Date.parse(`${year}-${start}T00:00:00Z`); t <= Date.parse(`${year}-${end}T00:00:00Z`); t += 86400000) holidays.push(new Date(t).toISOString().slice(0, 10));
      }
    } else {
      holidays.push(...(key === 'US' ? usHolidays[year] : hkHolidays[year]).map(md => `${year}-${md}`));
      earlyCloses.push(...(key === 'US' ? usEarly[year] : hkEarly[year]).map(md => earlyCloseDetails(`${year}-${md}`, key)));
    }
  }
  return { market, years, holidays, earlyCloses, timeZone: key === 'US' ? 'America/New_York' : key === 'HK' ? 'Asia/Hong_Kong' : 'Asia/Shanghai',
    sources: years.map(year => ({ year, url: key === 'US' ? sources.US : sources[key][year] })),
    verifiedAt: '2026-11-25', provisional: key === 'CN' ? cnPlanning : null, alwaysOpen: key === 'CRYPTO', sessionScope: 'continuous_trading',
    note: key === 'CN' ? '2027年内地放假日期已列为参考，正式开市与休市待沪深交易所公告。基金暂停申购和定投以基金公告为准。' : '仅含已公布的常规交易日及持续交易时段，不含临时停市、盘前盘后或收市竞价。' };
}

const zoneFormatters = new Map();
function exchangeParts(now, market) {
  const instant = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(instant.getTime())) return null;
  const key = canonicalMarket(market);
  const timeZone = key === 'US' ? 'America/New_York' : key === 'HK' ? 'Asia/Hong_Kong' : ['CN','CRYPTO'].includes(key) ? 'Asia/Shanghai' : null;
  if (!timeZone) return null;
  if (!zoneFormatters.has(timeZone)) zoneFormatters.set(timeZone, new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }));
  return Object.fromEntries(zoneFormatters.get(timeZone).formatToParts(instant).map(part => [part.type, part.value]));
}

function earlyCloseDetails(date, market) {
  if(market==='HK')return {date,close:'12:00',beijingDate:date,beijingClose:'12:00'};
  // Anchor on the same US weekday, then move to 13:00 New York time.
  const time=new Date(date+'T13:00:00Z');
  const local=exchangeParts(time,'US');
  time.setUTCHours(time.getUTCHours()+13-Number(local.hour));
  const beijing=exchangeParts(time,'CN');
  return {date,close:'13:00',beijingDate:beijing.year+'-'+beijing.month+'-'+beijing.day,beijingClose:beijing.hour+':'+beijing.minute};
}

/** Exchange-local YYYY-MM-DD; crypto uses ledger's Beijing midnight. Invalid input returns ''. */
export function exchangeDate(now = new Date(), market = 'CN_FUND') {
  const parts = exchangeParts(now, market);
  return parts ? `${parts.year}-${parts.month}-${parts.day}` : '';
}

/** Uses IANA zones so US DST changes are handled by Intl, not month heuristics. */
export function isSessionActive(market, now = new Date()) {
  const instant = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(instant.getTime())) return false;
  const key = canonicalMarket(market);
  if (key === 'CRYPTO') return true;
  if (!['CN','HK','US'].includes(key)) return false;
  const parts = exchangeParts(instant, market);
  const status = calendarStatus(`${parts.year}-${parts.month}-${parts.day}`, market);
  if (!status.open) return false;
  const minute = Number(parts.hour) * 60 + Number(parts.minute);
  if (key === 'US') return minute >= 570 && minute < (status.reason === 'early_close' ? 780 : 960);
  if (key === 'HK') return (minute >= 570 && minute < 720) || (status.reason !== 'early_close' && minute >= 780 && minute < 960);
  return (minute >= 570 && minute < 690) || (minute >= 780 && minute < 900);
}

/** Inclusive search. Stops as soon as it reaches an unverified date. */
export function nextOpenDate(date, market = 'CN_FUND', maxDays = 370) {
  if (!validDate(date)) return null;
  const limit = Number.isFinite(maxDays) ? Math.max(0, Math.min(370, Math.floor(maxDays))) : 370;
  const start = Date.parse(`${date}T00:00:00Z`);
  for (let offset = 0; offset < limit; offset++) {
    const candidate = new Date(start + offset * 86400000).toISOString().slice(0, 10);
    const status = calendarStatus(candidate, market);
    if (!status.known) return null;
    if (status.open) return candidate;
  }
  return null;
}

/** Next session date, not an already finished exchange day after the local close. */
export function nextSessionDate(now = new Date(), market = 'CN_FUND') {
  const parts = exchangeParts(now,market);
  if (!parts) return null;
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const status = calendarStatus(date,market);
  if (!status.known) return null;
  if (canonicalMarket(market) === 'CRYPTO') return date;
  const close = canonicalMarket(market) === 'CN' ? 900 : status.reason === 'early_close' ? canonicalMarket(market) === 'US' ? 780 : 720 : 960;
  if (status.open && Number(parts.hour)*60+Number(parts.minute) < close) return date;
  return nextOpenDate(new Date(Date.parse(`${date}T00:00:00Z`)+86400000).toISOString().slice(0,10),market);
}
