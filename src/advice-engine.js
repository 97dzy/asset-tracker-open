// Daily, conditional decision support. Thresholds are transparent heuristics,
// NOT a fitted strategy, backtest, probability of profit, or trade instruction.
import { calendarStatus, exchangeDate } from './trading-calendar.js';

const DAY = 86400000;
export const MODEL_VERSION = 'balanced-hourly-2';
export const PROFILES = {
  NASDAQ100: { label:'纳指 · 趋势回调', dip:6, discount:3, rsi:52, vol:3.5, floor:.88, slope:-1.5 },
  SP500: { label:'标普 · 宽基回调', dip:5, discount:2.5, rsi:52, vol:3, floor:.90, slope:-1.2 },
  CRYPTO: { label:'加密资产 · 大幅回调后企稳', dip:18, discount:8, rsi:50, vol:7, floor:.80, slope:-4 },
  DIVIDEND: { label:'红利低波 · 温和回撤', dip:4, discount:2, rsi:50, vol:2.5, floor:.92, slope:-1 },
  GOLD: { label:'黄金 · 趋势与波动', dip:6, discount:3, rsi:52, vol:3, floor:.90, slope:-1.5 },
  CN_BROAD: { label:'A股宽基 · 回撤与修复', dip:7, discount:4, rsi:52, vol:3.5, floor:.88, slope:-2 },
  SECTOR: { label:'行业基金 · 深回调与修复', dip:10, discount:5, rsi:50, vol:4, floor:.85, slope:-2 },
  STOCK: { label:'个股 · 技术筛选（缺基本面）', dip:12, discount:6, rsi:50, vol:5, floor:.85, slope:-2 },
  BOND: { label:'债券 · 需利率、久期与信用分析', manual:true },
};

export function adviceTarget(p) {
  // Only index-linked FUNDS are represented by their index. A stock merely
  // categorized as "Nasdaq" must not silently become an index holding.
  if (p.market === 'CN_FUND' && ['NASDAQ100','SP500'].includes(p.category)) {
    return { key:`INDEX:${p.category}`, market:'INDEX', symbol:p.category === 'NASDAQ100' ? '^NDX' : '^GSPC',
      name:p.category === 'NASDAQ100' ? '纳斯达克100' : '标普500', profile:p.category, session:'US_STOCK', proxy:true };
  }
  const profile = p.market === 'CRYPTO' ? 'CRYPTO' : p.category === 'BOND' ? 'BOND'
    : p.market !== 'CN_FUND' ? 'STOCK' : ['DIVIDEND','GOLD','CN_BROAD'].includes(p.category) ? p.category : 'SECTOR';
  return { key:`${p.market}:${p.symbol}`, market:p.market, symbol:p.symbol, name:p.name, profile,
    session:p.market, proxy:false };
}

export function ema(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  let current = values.slice(0, period).reduce((a,b)=>a+b,0) / period;
  out[period-1] = current;
  const alpha = 2/(period+1);
  for (let i=period; i<values.length; i++) { current += alpha*(values[i]-current); out[i]=current; }
  return out;
}
export function rsi(values, period=14) {
  const out = new Array(values.length).fill(null);
  if (values.length <= period) return out;
  let gain=0, loss=0;
  for (let i=1; i<=period; i++) { const d=values[i]-values[i-1]; gain+=Math.max(0,d)/period; loss+=Math.max(0,-d)/period; }
  const value = () => gain===0 && loss===0 ? 50 : loss===0 ? 100 : 100-100/(1+gain/loss);
  out[period]=value();
  for (let i=period+1; i<values.length; i++) {
    const d=values[i]-values[i-1]; gain=(gain*(period-1)+Math.max(0,d))/period; loss=(loss*(period-1)+Math.max(0,-d))/period;
    out[i]=value();
  }
  return out;
}
function deviation(values) {
  const mean=values.reduce((a,b)=>a+b,0)/values.length;
  return Math.sqrt(values.reduce((a,b)=>a+(b-mean)**2,0)/values.length);
}
export function atr(bars,period=14) {
  if(bars.length<=period || bars.some(b=>![b.open,b.high,b.low,b.close].every(Number.isFinite) || b.low<=0 || b.high<b.low)) return null;
  const tr=bars.slice(1).map((b,i)=>Math.max(b.high-b.low,Math.abs(b.high-bars[i].close),Math.abs(b.low-bars[i].close)));
  let value=tr.slice(0,period).reduce((s,v)=>s+v,0)/period;
  for(let i=period;i<tr.length;i++) value=(value*(period-1)+tr[i])/period;
  return value;
}
const shift = (date,n) => new Date(Date.parse(`${date}T00:00:00Z`)+n*DAY).toISOString().slice(0,10);

export function completedDate(now, market) {
  if (market === 'CRYPTO') return new Date(now.getTime()-DAY).toISOString().slice(0,10); // upstream UTC candles
  const date=exchangeDate(now,market);
  if (!date) return null;
  const zone=market==='US_STOCK' ? 'America/New_York' : market==='HK_STOCK' ? 'Asia/Hong_Kong' : 'Asia/Shanghai';
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now).map(x=>[x.type,x.value]));
  const status=calendarStatus(date,market);
  const close=market==='US_STOCK' ? (status.reason==='early_close' ? 780 : 960)
    : market==='HK_STOCK' ? (status.reason==='early_close' ? 720 : 960) : 900;
  const start=status.open && Number(parts.hour)*60+Number(parts.minute)>=close ? date : shift(date,-1);
  for (let i=0;i<370;i++) {
    const d=shift(start,-i), s=calendarStatus(d,market);
    if (!s.known) return null;
    if (s.open) return d;
  }
  return null;
}

export function closedBars(data, target, now) {
  const expected=completedDate(now,target.session);
  // Yahoo's timestamp is session open; Tencent / NAV timestamps are date labels
  // at UTC midnight. Both belong to the UTC calendar date of their daily bar.
  const unique=new Map();
  for (const b of data?.bars || []) {
    if (!Number.isFinite(b.time) || !Number.isFinite(b.close) || b.close<=0) continue;
    const date=new Date(b.time*1000).toISOString().slice(0,10);
    if (!expected || date>expected) continue;
    if (target.session!=='CRYPTO') {
      const s=calendarStatus(date,target.session), weekday=new Date(`${date}T00:00:00Z`).getUTCDay();
      // Historical observations outside the future-schedule coverage are data,
      // not a guessed future session. Still reject weekend / known holiday bars.
      if ((s.known && !s.open) || weekday===0 || weekday===6) continue;
    }
    unique.set(date,{...b,date});
  }
  return { expected, bars:[...unique.values()].sort((a,b)=>a.date.localeCompare(b.date)) };
}

export function closedHours(rows,now=new Date()) {
  const cutoff=Math.floor(now.getTime()/3600000)*3600;
  const unique=new Map();
  for(const b of rows || []) {
    if(Number.isFinite(b.time) && b.time%3600===0 && b.time+3600<=cutoff && Number.isFinite(b.close) && b.close>0) unique.set(b.time,b);
  }
  return [...unique.values()].sort((a,b)=>a.time-b.time);
}

export function analyzeSeries(data, target, now=new Date()) {
  const cfg=PROFILES[target.profile];
  const {expected,bars}=closedBars(data,target,now);
  const last=bars.at(-1);
  const base={ model:MODEL_VERSION, analyzedAt:now.toISOString(), expectedDate:expected, dataDate:last?.date || null,
    source:data?.source || '', currency:data?.currency || '', kind:data?.kind || '', profile:cfg.label,
    tier:'watch', label:'继续观察', reasons:[], risks:[], checks:[], metrics:null, zone:null, bars:bars.length };
  if (cfg.manual) return {...base,tier:'manual',label:'需专项评估',reasons:['债券不按股票超卖逻辑加仓。'],risks:['未接入到期收益率、久期和信用利差，无法判断利率或信用风险。']};
  if (!expected || !last || last.date<expected || data?.stale) {
    base.risks.push(!expected ? '交易日历范围未知，暂不发出加仓信号。' : `等待${expected}的完整日线；旧行情不作为今日买点。`);
    base.reasons=[base.risks[0]];
    base.tier='unavailable'; base.label='等待有效数据';
  }
  if (bars.length<230) {
    base.risks.push(`有效已收盘日线仅${bars.length}条，至少需要230条计算EMA200及其趋势。`);
    return {...base,tier:'unavailable',label:expected ? '历史数据不足' : '交易日历待核验',reasons:expected ? [base.risks.at(-1)] : base.reasons};
  }
  const prices=bars.map(b=>b.close);
  const hourly=target.profile==='CRYPTO' ? closedHours(data.hourlyBars,now) : [];
  const hourLast=hourly.at(-1);
  const hourBoundary=Math.floor(now.getTime()/3600000)*3600000;
  const hourlyFresh=!!hourLast && hourLast.time*1000+3600000===hourBoundary && !data.hourlyStale && hourly.length>=50
    && hourly.slice(-50).every((b,i,rows)=>i===0 || b.time-rows[i-1].time===3600)
    && (!data.hourlyUpdatedAt || Date.parse(data.hourlyUpdatedAt)>=hourBoundary);
  const price=target.profile==='CRYPTO' && hourlyFresh ? hourLast.close : prices.at(-1);
  if(target.profile==='CRYPTO' && !hourlyFresh) {
    base.tier='unavailable'; base.label='小时行情待更新';
    base.reasons=['需要最新已收盘小时线，旧价格不用于加仓提醒。'];
    base.risks.push('小时历史不足50条、过期或读取失败，暂停加仓信号。');
  }
  const e20=ema(prices,20), e50=ema(prices,50), e100=ema(prices,100), e200=ema(prices,200), rs=rsi(prices);
  const ret=prices.slice(1).map((v,i)=>(v/prices[i]-1)*100);
  const high=Math.max(...prices.slice(-252)), drawdown=(price/high-1)*100;
  const discount=(price/e50.at(-1)-1)*100, slope=(e200.at(-1)/e200.at(-21)-1)*100;
  const rv20=deviation(ret.slice(-20)), rv120=deviation(ret.slice(-120));
  const atr14=data.kind==='candles' ? atr(bars.slice(-120)) : null;
  const volumeBars=target.profile==='CRYPTO' ? hourly : bars;
  const volumes=volumeBars.slice(-21,-1).map(b=>b.volume);
  const meanVolume=volumes.length===20 && volumes.every(v=>Number.isFinite(v) && v>0) ? volumes.reduce((s,v)=>s+v,0)/20 : null;
  const volumeRatio=meanVolume && Number.isFinite(volumeBars.at(-1)?.volume) ? volumeBars.at(-1).volume/meanVolume : null;
  const volumeOk=target.profile!=='CRYPTO' || (volumeRatio!=null && volumeRatio>=.7);
  const min5=Math.min(...prices.slice(-6,-1)), min20=Math.min(...prices.slice(-21,-1));
  const hPrices=hourly.map(b=>b.close), hRsi=rsi(hPrices), hEma20=ema(hPrices,20);
  const hourMomentum=hourlyFresh && rs.at(-1)<=55 && hRsi.at(-1)>=35 && hRsi.at(-1)<=65
    && hRsi.at(-1)>hRsi.at(-4) && price>=hEma20.at(-1) && price>=hPrices.at(-2);
  const dayMomentum=rs.at(-1)>=30 && rs.at(-1)<=cfg.rsi && rs.at(-1)>rs.at(-4)
    && price>min5*1.005 && price>=prices.at(-2) && Math.min(...rs.slice(-10))<=45;
  const momentum=target.profile==='CRYPTO' ? hourMomentum : dayMomentum;
  const location=(drawdown<=-cfg.dip || (discount<=-cfg.discount && drawdown<=-cfg.dip/2)) && price<=e50.at(-1)*1.02;
  const trend=price>=e200.at(-1)*cfg.floor && slope>=cfg.slope;
  const hourPanic=hourlyFresh && (price<Math.min(...hPrices.slice(-21,-1))*.995 || (price/hPrices.at(-2)-1)*100<-3);
  const panic=price<=min20*.995 || ret.at(-1)<-cfg.vol*1.5 || (price/prices.at(-4)-1)*100<-cfg.vol*3 || hourPanic;
  const volatility=rv20<=cfg.vol && (rv120===0 || rv20<=rv120*1.6);
  // An unadjusted split / fund dividend must never masquerade as a cheap dip.
  const discontinuity=ret.slice(-21).some(v=>Math.abs(v)>(target.profile==='CRYPTO' ? 45 : 25));
  const needsAdjusted=(target.market==='CN_FUND' || target.market.endsWith('_STOCK')) && !data.adjusted;
  base.metrics={price,ema20:e20.at(-1),ema50:e50.at(-1),ema100:e100.at(-1),ema200:e200.at(-1),rsi14:rs.at(-1),
    rsiChange:rs.at(-1)-rs.at(-4),drawdown,discount50:discount,slope200:slope,vol20:rv20,vol120:rv120,
    change1:ret.at(-1),change5:(price/prices.at(-6)-1)*100,change20:(price/prices.at(-21)-1)*100,
    atrPct:atr14==null ? null : atr14/prices.at(-1)*100,volumeRatio,
    hourlyRsi14:hourlyFresh ? hRsi.at(-1) : null,hourlyEma20:hourlyFresh ? hEma20.at(-1) : null,
    hourChange:hourlyFresh ? (price/hPrices.at(-2)-1)*100 : null};
  base.priceAsOf=hourlyFresh ? new Date((hourLast.time+3600)*1000).toISOString() : null;
  base.hourlySource=data.hourlySource || null;
  const upper=Math.min(e50.at(-1)*(1-cfg.discount/100),high*(1-cfg.dip/100));
  const lower=Math.max(e200.at(-1)*cfg.floor,upper*(1-cfg.dip/100));
  if (lower<upper) base.zone={lower,upper};
  base.checks=[
    {name:'回调位置',pass:location,detail:`近252日收盘高点回撤≥${cfg.dip}%，或EMA50折价≥${cfg.discount}%且回撤≥${cfg.dip/2}%；不超过EMA50的102%。`},
    {name:target.profile==='CRYPTO' ? '小时企稳' : '动量修复',pass:momentum,detail:target.profile==='CRYPTO'
      ? '日RSI14≤55；小时RSI14在35–65且较3小时前回升，已收盘小时价≥小时EMA20及前一小时收盘价。日线与小时线分别计算，不混合周期。'
      : `RSI14在30–${cfg.rsi}且较3日前回升，近10日曾≤45；较前5日最低收盘回升>0.5%，当天不再下跌。`},
    {name:'长期风险',pass:trend && !panic,detail:`价格≥EMA200的${cfg.floor*100}%，EMA200近20日降幅不超过${-cfg.slope}%；不创20日新低、不出现急跌。`},
    {name:'波动约束',pass:volatility,detail:`20日日收益标准差≤${cfg.vol}%，且不超过120日基准的1.6倍。不是年化波动率。`},
  ];
  if(target.profile==='CRYPTO') base.checks.push({name:'量价辅助确认',pass:volumeOk,
    detail:volumeRatio==null ? '小时成交量缺失，不能确认流动性和反弹质量。' : '最新已收盘小时成交量至少为前20小时均量的70%，避免明显缩量反弹；只是辅助，不计为额外趋势票。'});
  if(target.profile==='CRYPTO' && !volumeOk) base.risks.push('反弹成交量偏低，暂不确认加仓条件。');
  if(target.profile==='CRYPTO' && volumeRatio==null) base.risks.push('成交量缺失，未做量价确认，需手动核对流动性。');
  if (!trend) base.risks.push('长期趋势仍在恶化或偏离过大，不因超卖逆势加仓。');
  if (panic) base.risks.push('仍在创新低或急跌阶段，先等止跌。');
  if (!volatility) base.risks.push('波动放大，当前价格优势可能不足以补偿风险。');
  if (discontinuity) base.risks.push('近期价格存在异常跳变，需核对复权、分红或重大事件。');
  if (needsAdjusted) base.risks.push('未取得可靠的复权收益序列，分红或拆股可能影响指标；只展示观察。');
  if (target.proxy) base.risks.push('分析的是指数，不是基金成交净值；汇率、跟踪误差、申购额度和确认时差仍需核对。');
  if (target.profile==='DIVIDEND') base.risks.push('未接入股息率、盈利与估值，低价格不等于低估值。');
  if (target.profile==='STOCK') base.risks.push('未覆盖财报、盈利质量、负债和临时公告；个股技术信号最高仅作小额试探。');
  if (target.profile==='CRYPTO') base.risks.push('日线按上游UTC零点收盘，与账本北京时间收益口径不同；USDT报价不等于美元。');
  if (base.tier==='unavailable') return {...base,zone:null};
  if (discontinuity || needsAdjusted) return {...base,zone:null,reasons:[needsAdjusted ? '复权收益序列未核验，避免把除息或拆股当成低价机会。' : '近期价格跳变，先核对重大事件和行情质量。']};
  if (!trend || panic) return {...base,tier:'avoid',label:'暂缓加仓',zone:null,reasons:['价格下跌，但风险条件尚未过关。']};
  if (location && momentum && volatility && volumeOk) return {...base,tier:target.profile==='STOCK' ? 'trial' : 'ready',
    label:target.profile==='STOCK' ? '可小额试探' : '分批条件较好',reasons:['回调幅度、动量修复、长期风险与波动约束同时通过。','先分批，后续失去企稳条件就暂停，不追加追跌。']};
  if (location && momentum) return {...base,tier:'watch',label:'位置改善 · 等风险确认',reasons:['已有回调和修复，但波动或量价条件尚未满足。']};
  if (location) return {...base,reasons:['已进入回调观察区域，但动量修复尚未确认；价格更低不是充分买入理由。']};
  return {...base,reasons:['回调幅度不足或已经反弹过远，当前不追涨。']};
}

export function applyExposure(analysis,target,members,positions) {
  const total=positions.reduce((s,p)=>s+Math.max(0,p.marketValueBase||0)+Math.max(0,p.pendingAmountBase||0),0);
  const amount=members.reduce((s,p)=>s+Math.max(0,p.marketValueBase||0)+Math.max(0,p.pendingAmountBase||0),0);
  const weight=total>0 ? amount/total*100 : null;
  // Portfolio size is descriptive only. It must never veto the instrument's
  // technical signal, including when unrelated holdings lack a quote.
  return {...analysis,reasons:[...analysis.reasons],risks:[...analysis.risks],weight};
}
