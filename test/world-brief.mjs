import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
process.env.TRACKER_DB=join(mkdtempSync(join(tmpdir(),'world-brief-')),'test.db');
const {MARKET_INDEXES,CHART_INDEX_SYMBOLS}=await import('../public/market-indexes.js');
let clock=Date.now(),news=[],broken=false,calls=0;
const NativeDate=Date;
globalThis.Date=class extends NativeDate {constructor(...args){super(...(args.length?args:[clock]));}static now(){return clock;}};
globalThis.fetch=async(url)=>{
  calls++;const u=String(url);
  if(u.startsWith('https://qt.gtimg.cn/q=')){
    return new Response(MARKET_INDEXES.filter(x=>x.source==='tencent').filter(x=>!broken||x.key==='sh000001').map(x=>{
      const f=Array(35).fill('');f[3]='100';f[4]='101';f[30]='20261113150000';f[31]='-1';f[32]='-0.99';
      return `v_${x.key}="${f.join('~')}";`;
    }).join('\n'));
  }
  if(u.startsWith('https://web.ifzq.gtimg.cn/')) {const key=u.includes('sh000001')?'sh000001':'sh000300';return Response.json({data:{[key]:{day:[['2026-11-11','100','101'],['2026-11-12','101','102'],['2026-11-13','102','103']]}}});}
  if(u.startsWith('https://zhibo.sina.com.cn/'))return Response.json({result:{data:{feed:{list:news}}}});
  if(/^https:\/\/query[12]\.finance\.yahoo\.com\/v8\/finance\/chart\//.test(u)){
    if(broken&&u.includes('DX-Y.NYB'))throw Error('Synthetic provider failure');
    return Response.json({chart:{result:[{meta:{currency:'USD',regularMarketPrice:103,previousClose:102,regularMarketTime:1794607199},timestamp:[1794000000,1794086400,1794172800],indicators:{quote:[{open:[100,101,102],high:[102,103,104],low:[99,100,101],close:[101,102,103],volume:[1,2,3]}]}}]}});
  }
  throw Error('Unexpected network destination: '+u);
};
const {indexRadarSnapshot,marketNewsSnapshot,normalizeImportantNews}=await import('../src/index-radar.js');
assert.deepEqual(MARKET_INDEXES.map(x=>x.name),['上证指数','沪深300','美元指数','纳斯达克100','标普500','美债ETF','黄金','原油','韩国KOSPI','日经225']);
let radar=await indexRadarSnapshot();
assert.equal(radar.items.length,10);assert(radar.items.every(x=>x.available&&x.terminal));
assert(radar.items.every(x=>x.sparkline?.points.length===3),'Every mini chart has actual dated history');
assert.equal(radar.items.find(x=>x.key==='govt').terminal.symbol,'GOVT');
assert.match(radar.items.find(x=>x.key==='govt').description,/不是国债收益率/);
const count=calls;
await Promise.all([indexRadarSnapshot(),indexRadarSnapshot()]);assert.equal(calls,count,'Shared TTL prevents extra upstream requests');
clock+=61000;broken=true;radar=await indexRadarSnapshot();
assert.equal(radar.items.length,10,'Partial source failures cannot remove chart links');
assert.equal(radar.items.find(x=>x.key==='dxy').stale,true,'An old DXY quote is explicitly marked stale');
assert.equal(radar.items.find(x=>x.key==='sh000001').stale,undefined,'A fresh quote is not mislabeled');
broken=false;
const base={id:'1',create_time:'2026-11-15 08:00:00',is_focus:1,tag:[{name:'焦点'}],ext:JSON.stringify({docurl:'https://finance.sina.com.cn/7x24/test.shtml'})};
const policy={...base,rich_text:'【美联储利率决议】美联储宣布降息25个基点，基准利率降至4.00%。'};
const release={...base,id:'2',rich_text:'美国10月CPI同比录得2.4%，预期2.5%，前值2.6%。'};
assert.equal(normalizeImportantNews(policy).rating,5);
assert.equal(normalizeImportantNews(release).ratingBasis,'major-market-event');
assert.equal(normalizeImportantNews({...base,rich_text:'机构预计美联储可能在下月决定降息。'}),null,'Speculation is not a major confirmed event');
assert.equal(normalizeImportantNews({...base,is_focus:0,tag:[],rich_text:release.rich_text})?.rating,5,'Confirmed core economic data is important without a provider priority tag');
assert.equal(normalizeImportantNews({...base,is_focus:0,tag:[{name:'宏观'}],rich_text:'某研究员谈经济前景。'}),null,'Generic macro commentary stays excluded');
assert.equal(normalizeImportantNews({...base,rich_text:'美国与伊朗正式签署停火协议。'})?.rating,5,'Major geopolitical developments are included');
assert.equal(normalizeImportantNews({...base,rich_text:'电影正式发布战争题材海报。'}),null);
assert.equal(normalizeImportantNews({...base,rich_text:'某公司公布净利润同比增长50%。'}),null,'Single-company earnings are excluded');
assert.equal(normalizeImportantNews({...base,ext:'{"docurl":"javascript:alert(1)"}',rich_text:policy.rich_text}),null,'Untrusted links are excluded');
assert(normalizeImportantNews({...policy,rich_text:policy.rich_text.repeat(8)}).text.length<=90,'Summary stays concise');
news=[policy,release,{...base,id:'3',rich_text:'财经节目将在明天讨论经济。'}];
let result=await marketNewsSnapshot();assert.equal(result.items.length,2);assert(result.items.every(x=>x.rating===5));
clock+=180001;news=[];result=await marketNewsSnapshot();assert.deepEqual(result.items,[],'No important news is a valid empty state');
const {marketChart}=await import('../src/market-chart.js');
for(const item of MARKET_INDEXES){const chart=await marketChart(item.terminal.market,item.terminal.symbol,'1d');assert.equal(chart.symbol,item.terminal.symbol);assert.equal(chart.bars.length,3);}
assert(CHART_INDEX_SYMBOLS.includes('DX-Y.NYB'));
const app=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
assert(app.includes('data-market-brief-host'));assert(!app.includes('<h2>交易与定投</h2>'));
assert(app.includes("marketModule?.command({action:'select',...item,interval:'1d'})"));
assert(readFileSync(new URL('../public/quote-dom.js',import.meta.url),'utf8').includes('[data-market-brief-host]'),'Live quote refresh preserves the market brief DOM');
console.log('World brief: ten identities/chart paths, cache, partial failure, strict/empty news, concise summaries and home isolation passed');

const {marketSparkline}=await import('../public/index-radar.js');
assert(marketSparkline({name:'黄金',sparkline:{points:[{time:3,price:3},{time:1,price:1},{time:2,price:2}]}}).includes('<svg'));
assert(!/NaN|Infinity/.test(marketSparkline({name:'平价',sparkline:{points:[{time:1,price:1},{time:2,price:1}]}})));
assert.equal(marketSparkline({name:'缺价',sparkline:{points:[]}}),'<span class="gb-chart-empty">暂无走势</span>');
assert(!readFileSync(new URL('../public/market-terminal.js',import.meta.url),'utf8').includes('mountRadar'));
assert(!readFileSync(new URL('../public/index-radar.js',import.meta.url),'utf8').includes('export function mountRadar'));

assert.equal(normalizeImportantNews({...base,rich_text:'美国特使明确表示，持久和平需要安全保障，以降低再次爆发战争的风险。'}),null,'Ordinary diplomatic comments do not become major events');

assert.equal(normalizeImportantNews({...base,rich_text:'【多方谴责空袭】联合国呼吁各方尽快签署停火协议，以色列表示将继续行动。'}),null,'Background references to an agreement are not a newly signed agreement');
