import {upcomingMarketEvents} from './market-calendar.js';
// ============================================================
//  指数速览 + 7×24 要闻 · 只读聚合
// ============================================================
//  独立于持仓行情链路：refreshQuotes / marketChart / searchInstruments
//  都不经过这里，行情测试的 fetch stub 也不会被触发。
//
//  纪律（与 api.js 的静态 import 环境约定一致）：
//  · 模块加载期零网络、零定时器，只有常量与函数定义；
//  · 所有上游调用发生在导出的 handler 内，带超时 + retry:0；
//  · 内存 TTL 缓存 + 并发去重（shared promise），前端轮询不会放大上游压力；
//  · 上游短暂失败时回吐最近一次成功快照（stale 标记），完全无数据才抛错。
// ============================================================

import { fetchText, fetchJson, normalizeTencentTime } from './util.js';
import {MARKET_INDEXES} from '../public/market-indexes.js';

const TENCENT = 'https://qt.gtimg.cn/q=';
const SINA_NEWS = 'https://zhibo.sina.com.cn/api/zhibo/feed?page=1&page_size=100&zhibo_id=152&tag_id=0&dire=f&dpc=1';
const SINA_HEADERS = { Referer: 'https://finance.sina.com.cn/' };

const RADAR_INDEXES = MARKET_INDEXES;
const NEWS_LIMIT = 8;

const RADAR_TTL = 20000;
const NEWS_TTL = 180000;
const STALE_MAX = 30 * 60000; // 上游持续失败时，最多回吐 30 分钟内的旧快照

let radarCache = null; // { at, payload }
let radarTask = null;
let newsCache = null;
let newsTask = null;

/** 腾讯行情响应行：v_code="a~b~c…"，回显代码统一小写 */
function parseTencentLines(text) {
  const out = new Map();
  const re = /v_([^=]+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(text))) out.set(m[1].toLowerCase(), m[2].split('~'));
  return out;
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

async function fetchTencentRadar(defs, out) {
  const codes = defs.map((d) => d.key);
  const text = await fetchText(TENCENT + codes.join(','), { encoding: 'gbk', timeout: 6500, retry: 0 });
  const parsed = parseTencentLines(text);
  for (const def of defs) {
    const f = parsed.get(def.key.toLowerCase());
    if (!f) continue;
    const price = num(f[3]);
    const prevClose = num(f[4]);
    if (!(price > 0) && !(prevClose > 0)) continue; // 上游对未知代码返回 none_match 空行
    const changePct = Number.isFinite(num(f[32])) ? num(f[32])
      : prevClose > 0 && price > 0 ? (price - prevClose) / prevClose * 100 : 0;
    out.set(def.key, {
      key: def.key,
      name: def.name,
      region: def.region,
      currency: def.currency,
      price: price > 0 ? price : prevClose,
      prevClose: prevClose > 0 ? prevClose : price,
      changeAmt: num(f[31]),
      changePct,
      high: num(f[33]),
      low: num(f[34]),
      time: normalizeTencentTime(f[30], def.tzMarket || '') || '',
      terminal: def.terminal || null,
    });
  }
}

const yahooSnapshots=new Map(),yahooTasks=new Map();
async function yahooMarketData(def,ttl=60000) {
  const hit=yahooSnapshots.get(def.key);
  if(hit&&Date.now()-hit.at<ttl)return hit;
  if(yahooTasks.has(def.key))return yahooTasks.get(def.key);
  const task=(async()=>{
    for(const host of ['query1.finance.yahoo.com','query2.finance.yahoo.com']) {
      try {
        const data=await fetchJson(`https://${host}/v8/finance/chart/${encodeURIComponent(def.terminal.symbol)}?interval=1d&range=1mo`,{timeout:3000,retry:0});
        const result=data?.chart?.result?.[0],meta=result?.meta,closes=result?.indicators?.quote?.[0]?.close||[];
        const points=(result?.timestamp||[]).map((time,i)=>({time,price:closes[i]})).filter(x=>Number.isFinite(x.time)&&Number.isFinite(x.price)&&x.price>0).sort((a,b)=>a.time-b.time).slice(-40);
        const price=num(meta?.regularMarketPrice),previous=num(meta?.previousClose??points.at(-2)?.price??meta?.chartPreviousClose);
        if(!(price>0)||!(previous>0))continue;
        const value={at:Date.now(),price,previous,points,time:Number.isFinite(meta.regularMarketTime)?new Date(meta.regularMarketTime*1000).toISOString():''};
        yahooSnapshots.set(def.key,value);return value;
      }catch{}
    }
    if(hit&&Date.now()-hit.at<STALE_MAX)return {...hit,stale:true};
    throw Error('历史行情暂不可用');
  })().finally(()=>yahooTasks.delete(def.key));
  yahooTasks.set(def.key,task);return task;
}
const cnHistory=new Map();
async function marketSparkData(def) {
  if(def.region!=='CN') { const d=await yahooMarketData(def,900000);return {points:d.points,range:'1mo',interval:'1d',stale:!!d.stale}; }
  const hit=cnHistory.get(def.key);
  if(hit&&Date.now()-hit.at<900000)return hit.data;
  try {
    const raw=await fetchJson(`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${def.key},day,,,32,qfq`,{timeout:3000,retry:0});
    const node=raw.data?.[def.key];
    const all=(node?.qfqday||node?.day||[]).map(row=>({time:Date.parse(row[0]+'T00:00:00+08:00')/1000,price:Number(row[2])})).filter(p=>Number.isFinite(p.time)&&Number.isFinite(p.price)&&p.price>0).sort((a,b)=>a.time-b.time);
    if(all.length<2)throw Error('日线不足');
    const points=all.filter(p=>p.time>=all.at(-1).time-30*86400),data={points,range:'1mo',interval:'1d'};
    cnHistory.set(def.key,{at:Date.now(),data});return data;
  }catch{
    if(hit&&Date.now()-hit.at<STALE_MAX)return {...hit.data,stale:true};
    const d=await yahooMarketData(def,900000);return {points:d.points,range:'1mo',interval:'1d',stale:!!d.stale};
  }
}
async function fetchYahooRadar(def,out) {
  const data=await yahooMarketData(def);
  out.set(def.key,{...def,price:data.price,prevClose:data.previous,changeAmt:data.price-data.previous,changePct:(data.price/data.previous-1)*100,time:data.time,quoteSource:'Yahoo Finance',delayed:true,fetchedAt:data.at,stale:!!data.stale,sparkline:{points:data.points,range:'1mo',interval:'1d',stale:!!data.stale}});
}
/**
 * 指数速览快照。命中 TTL 直接返回缓存；过期则合并并发去重地重拉。
 * 全部上游失败时回吐 STALE_MAX 内的旧快照（stale: true），否则向上抛错。
 */
export async function indexRadarSnapshot() {
  const now = Date.now();
  if (radarCache && now - radarCache.at < RADAR_TTL) return radarCache.payload;
  if (!radarTask) {
    radarTask = (async () => {
      const out = new Map();
      const tencent = RADAR_INDEXES.filter((d) => d.source === 'tencent');
      const yahoo = RADAR_INDEXES.filter((d) => d.source === 'yahoo');
      const sparks=new Map();
      const results = await Promise.allSettled([
        tencent.length ? fetchTencentRadar(tencent, out) : Promise.resolve(),
        ...yahoo.map(def=>fetchYahooRadar(def,out)),
        ...tencent.map(async def=>{sparks.set(def.key,await marketSparkData(def));}),
      ]);
      if (out.size === 0) {
        const reason = results.find((r) => r.status === 'rejected')?.reason;
        throw reason instanceof Error ? reason : new Error('上游指数源无数据');
      }
      // 固定顺序；报价缺失保留入口，历史缺失不伪造走势。
      const items = RADAR_INDEXES.map(d=>{
        const fresh=out.get(d.key);
        if(fresh)return {...fresh,available:true,fetchedAt:fresh.fetchedAt??Date.now(),sparkline:fresh.sparkline||sparks.get(d.key)||{points:[],range:'1mo',interval:'1d'}};
        const old=radarCache&&Date.now()-radarCache.at<STALE_MAX?radarCache.payload.items.find(x=>x.key===d.key&&x.available&&Date.now()-(x.fetchedAt??radarCache.at)<STALE_MAX):null;
        return old?{...old,stale:true}:{...d,price:null,changePct:null,available:false};
      });
      return { items, updatedAt: new Date().toISOString(), stale: false, total: RADAR_INDEXES.length };
    })().then((payload) => {
      radarCache = { at: Date.now(), payload };
      return payload;
    }).finally(() => { radarTask = null; });
  }
  try {
    return await radarTask;
  } catch (error) {
    if (radarCache && Date.now() - radarCache.at < STALE_MAX) return { ...radarCache.payload, stale: true };
    throw error;
  }
}

export function normalizeImportantNews(raw) {
  const rich=String(raw.rich_text||'').replace(/<[^>]*>/g,' ').replace(/&(nbsp|amp|lt|gt|quot|#39);/g,(_,k)=>({nbsp:' ',amp:'&',lt:'<',gt:'>',quot:'"', '#39':"'"}[k])).replace(/\s+/g,' ').trim();
  const headline=rich.match(/^【([^】]+)】/)?.[1]||rich.split(/[。！？]/)[0];
  const tags=(Array.isArray(raw.tag)?raw.tag:[]).map(t=>String(t?.name||''));
  const sourcePriority=Number(raw.is_focus)>0||Number(raw.top_value)>0||tags.some(t=>['焦点','头条'].includes(t));
  const speculation=/(预计|预测|或将|可能|前瞻|预告|传闻|尚未|并未|否认)/.test(rich.slice(0,75));
  const policy=/(美联储|欧洲央行|日本央行|英国央行|中国央行|人民银行|FOMC)/.test(rich)&&/(宣布|决定|决议|加息|降息|降准|利率.{0,8}(维持|不变|上调|下调))/.test(rich)&&!/(预计|预测|或将|可能|据悉)/.test(rich.slice(0,75));
  const release=/(美国|中国|欧元区|日本|英国|加拿大|澳大利亚|韩国|国家统计局)/.test(rich)&&/(CPI|PCE|非农|GDP|失业率|消费者物价|通胀率)/i.test(rich)&&/\d/.test(rich)&&/(公布|录得|增速|同比|环比|新增|初值|终值)/.test(rich)&&!/(预测|预计|预告|前瞻)/.test(rich.slice(0,75));
  const emergency=/(宣布|生效|实施|爆发)/.test(rich)&&/(全面关税|全球关税|紧急降息|资本管制|金融危机|全国进入紧急状态|全面战争|交易所暂停交易)/.test(rich);
  const geopolitical=!/(呼吁|谴责|重申|提议|敦促|希望)/.test(headline)&&!/(电影|电视剧|游戏|演习|模拟|防止.{0,8}战争|战争的风险|爆发战争的风险)/.test(headline)&&/(美国|中国|俄罗斯|乌克兰|伊朗|以色列|联合国|欧盟|全球|大型银行)/.test(headline)&&/(宣布.{0,15}(开战|全面军事行动|战争状态|封锁)|(?:战争|冲突).{0,6}(爆发|升级)|签署.{0,10}停火协议|(?:霍尔木兹海峡|海峡航道).{0,8}(关闭|封锁)|(?:国家|主权).{0,8}债务违约|(?:大型|系统性).{0,8}银行.{0,8}(倒闭|破产))/.test(headline);
  const energy=/(OPEC|欧佩克)/i.test(rich)&&/(决定|宣布|正式)/.test(rich)&&/(减产|增产)/.test(rich)&&/(百万桶|[1-9]\d{2,}万桶)/.test(rich);
  const shock=/(标普500|纳斯达克100|上证指数|沪深300|KOSPI|日经225)/i.test(rich)&&(/熔断/.test(rich)||(/(暴跌|暴涨)/.test(rich)&&[...rich.matchAll(/(\d+(?:\.\d+)?)%/g)].some(m=>Number(m[1])>=5)));
  if(!rich||speculation||!(policy||release||emergency||geopolitical||energy||shock))return null;
  let ext={};try{ext=JSON.parse(raw.ext||'{}')||{};}catch{}
  const url=String(ext.docurl||'');
  if(!/^https:\/\/(finance\.sina\.com\.cn|zhibo\.sina\.com\.cn)\//.test(url))return null;
  const summary=rich.length<=90?rich:rich.slice(0,89)+'…';
  return {id:String(raw.id??''),time:String(raw.create_time||'').slice(0,16),text:summary,tags:[],important:true,rating:5,ratingBasis:'major-market-event',eventType:policy?'policy':release?'economic-data':energy?'energy':shock?'market-shock':'global-event',sourcePriority,url,source:'新浪财经'};
}

/**
 * 7×24 要闻快照。只读转发新浪财经直播流，做本地裁剪：
 * · 只保留文本、时间、标签、原文链接，不透传任何回传字段；
 * · 按事实与全局市场影响筛选，不要求来源额外标记重点，空结果合法；
 * · 上游失败时回吐旧快照，避免前端抽屉整个空白。
 */
export async function marketNewsSnapshot() {
  const now = Date.now();
  if (newsCache && now - newsCache.at < NEWS_TTL) return newsCache.payload;
  if (!newsTask) {
    newsTask = (async () => {
      const [feed,schedule] = await Promise.allSettled([fetchText(SINA_NEWS, { timeout: 6500, retry: 0, headers: { ...SINA_HEADERS, Accept: 'application/json' } }),upcomingMarketEvents()]);
      const calendar=schedule.status==='fulfilled'?schedule.value:{events:[],available:false};
      let data=null;
      try{if(feed.status==='fulfilled')data=JSON.parse(feed.value);}catch{}
      const list=Array.isArray(data?.result?.data?.feed?.list)?data.result.data.feed.list:[];
      const items = [];
      for (const raw of list) {
        const item=normalizeImportantNews(raw);
        if(!item||items.some(x=>x.id===item.id||x.text===item.text))continue;
        items.push(item);
        if (items.length >= NEWS_LIMIT) break;
      }
      const newsAvailable=Array.isArray(data?.result?.data?.feed?.list);
      if(!newsAvailable&&newsCache&&Date.now()-newsCache.at<STALE_MAX)items.push(...newsCache.payload.items);
      return { items, upcoming:calendar.events, released:calendar.released||[], releasedAvailable:calendar.releasedAvailable??false, calendarAvailable:calendar.available, newsAvailable, updatedAt: new Date().toISOString(), stale: false, ratingBasis:'本站严格筛选：按已发生的重大政策、核心经济数据、全球风险及市场冲击筛选，非源站星级' };
    })().then((payload) => {
      newsCache = { at: Date.now(), payload };
      return payload;
    }).finally(() => { newsTask = null; });
  }
  try {
    return await newsTask;
  } catch (error) {
    if (newsCache && Date.now() - newsCache.at < STALE_MAX) return { ...newsCache.payload, stale: true };
    throw error;
  }
}
