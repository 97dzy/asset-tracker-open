// Synthetic UI preview. Never opens an existing database, starts the scheduler,
// sends notifications. Local edits affect only the freshly created synthetic DB.
// Static exports are read-only. Run from any working directory:
// node --experimental-sqlite --no-warnings tools/ui-preview.mjs
// node --experimental-sqlite --no-warnings tools/ui-preview.mjs --seed-only
// node --experimental-sqlite --no-warnings tools/ui-preview.mjs --export-static
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, cpSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve, join, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import {previewMarketRadar,previewMarketEvents} from './preview-market-fixtures.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workspace = mkdtempSync(join(tmpdir(), 'asset-ui-preview-'));
// Deliberately ignore any inherited TRACKER_DB: there is no path override and no
// overwrite mode, so neither production data nor a previous fixture is opened.
process.env.TRACKER_DB = join(workspace, 'synthetic-ledger.db');
process.env.HOST = '127.0.0.1';
process.env.TELEGRAM_API_BASE = 'http://127.0.0.1:1';
globalThis.fetch = async () => { throw new Error('UI preview: outbound network requests are disabled'); };

const { all, run, tx, setSettings, db } = await import('../src/db.js');
const { toBeijingDateStr } = await import('../src/util.js');
const now = new Date().toISOString();
const today = toBeijingDateStr();
function day(offset) {
  return new Date(Date.parse(`${today}T12:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
}
// Synthetic wallet fixture, isolated from any existing personal ledger.
const walletSeed=await import('../src/wallet.js');
const financeSeed=await import('../src/wallet-finance.js');
financeSeed.setAccountBalance('alipay',{balance:2000,date:today.slice(0,7)+'-01',expectedBalance:null});
financeSeed.setAccountBalance('abc',{balance:10000,date:today.slice(0,7)+'-01',expectedBalance:null});
for(const [type,employee,employer] of [['medical',180,360],['pension',500,1000],['housing',700,700],['annuity',200,400]])financeSeed.addBenefitPlan({type,employee,employer,startDate:today,mode:'PAYROLL'});
financeSeed.processWalletBenefits();
for(let i=0;i<134;i++)walletSeed.addWalletEntry({accountId:'unlinked',kind:i%17===0?'INCOME':'EXPENSE',category:i%17===0?'side':['dining','transport','shopping','housing','fun','medical'][i%6],amount:i%17===0?240:12.5+i%60,date:today.slice(0,7)+'-'+String(1+i%Math.max(1,Number(today.slice(8)))).padStart(2,'0'),note:i===0?'虚构演示流水':'日常演示 '+(i+1)});
walletSeed.addWalletEntry({accountId:'unlinked',kind:'INCOME',category:'salary',amount:12800,date:today.slice(0,7)+'-01',note:'工资 · 虚构演示'});
const demoOwed=walletSeed.addWalletDebt({accountId:'unlinked',name:'信用卡 · 虚构演示',direction:'OWED',principal:4500,startDate:day(-40),dueDate:day(8),installments:6,firstDueDate:today,installmentFee:12});
walletSeed.repayWalletDebt(demoOwed.id,{accountId:'unlinked',amount:1500,date:day(-2)});
walletSeed.addWalletDebt({accountId:'unlinked',name:'旅行垫付 · 虚构演示',direction:'LENT',principal:800,startDate:day(-20),dueDate:day(-2),note:'仅为界面测试'});
const demoClosed=walletSeed.addWalletDebt({accountId:'unlinked',name:'已结清样本',direction:'OWED',principal:100,startDate:day(-30)});walletSeed.repayWalletDebt(demoClosed.id,{accountId:'unlinked',amount:100,date:day(-10)});
for(let i=1;i<12;i++){const d=new Date(today+'T00:00:00Z');d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()-i);const date=d.toISOString().slice(0,10);walletSeed.addWalletEntry({accountId:'unlinked',kind:'INCOME',category:'salary',amount:11000+i*90,date});walletSeed.addWalletEntry({accountId:'unlinked',kind:'EXPENSE',category:'housing',amount:3300+i*160,date});}


const markets = [
  ['CN_FUND', 'CNY', 10, '演示基金'], ['CN_STOCK', 'CNY', 8, '演示A股'],
  ['HK_STOCK', 'HKD', 4, '演示港股'], ['US_STOCK', 'USD', 6, 'Demo Equity'],
  ['CRYPTO', 'USD', 2, '演示数字资产'],
];
const assets = [];
setSettings({
    auth_enabled: '0', dca_auto_execute: '0', quote_refresh_ms: '3600000',
    demo_data: '0', ui_preview: '1',
    notify_config: JSON.stringify({
      channels: { telegram: { enabled: false, botToken: '', chatId: '' } },
      types: Object.fromEntries(['dca_result', 'dca_confirm', 'settle_done', 'daily_digest', 'position_move', 'portfolio_move',
        'nasdaq_quota', 'quote_error', 'auth_alert'].map(k => [k, { enabled: false, channels: { telegram: false } }])),
    }),
});
tx(() => {
  for (const [market, currency, count, label] of markets) {
    for (let i = 0; i < count; i++) {
      const id = assets.length + 1;
      const symbol = market === 'US_STOCK' ? `DEMO${i + 1}` : market === 'CRYPTO' ? `DEMOCOIN${i + 1}`
        : market === 'HK_STOCK' ? `${99000 + i}` : `${990000 + id}`;
      const category = market === 'CN_FUND' ? ['NASDAQ100', 'NASDAQ100', 'NASDAQ100', 'DIVIDEND', 'DIVIDEND', 'TECH', 'SP500', 'BOND', 'GOLD', 'MEDICAL'][i]
        : market === 'CN_STOCK' ? ['CN_BROAD', 'DIVIDEND', 'TECH', 'TECH', 'MEDICAL', 'FINANCE', 'CONSUMER', 'DIVIDEND'][i]
        : market === 'HK_STOCK' ? 'HK' : market === 'US_STOCK' ? (i < 3 ? 'NASDAQ100' : 'SP500') : i === 0 ? 'BTC' : 'ETH';
      const categoryName = category === 'NASDAQ100' ? '纳斯达克100' : category === 'DIVIDEND' ? '红利低波' : '全球配置';
      const name = i === 0 ? `${label}${categoryName}与先进制造产业长期配置指数增强策略（人民币份额）·仅供界面预览`
        : `${label}${categoryName} ${i + 1} · 虚构样本`;
      const price = market === 'CN_FUND' ? 1 + i * 0.125 : market === 'CRYPTO' ? 65000 + i * 1500 : 80 + i * 12;
      const costPrice = price * (id % 2 ? 0.87 : 1.18);
      const quantity = market === 'CRYPTO' ? 0.08 : market === 'CN_FUND' ? 1000 + i * 180 : 25 + i * 5;
      run('INSERT INTO assets (id, market, symbol, name, currency, note, category, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        id, market, symbol, name, currency, '完全虚构；无真实账户或凭据', category, now);
      run(`INSERT INTO transactions (asset_id,type,trade_date,settle_date,quantity,price,amount,note,source,created_at)
        VALUES (?,'BUY',?,?,?,?,?,'虚构初始持仓','IMPORT',?)`, id, day(-90 + Math.floor((id - 1) * 2.6)), day(-90 + Math.floor((id - 1) * 2.6)), quantity, costPrice, quantity * costPrice, now);
      // Stagger synthetic purchases so the preview exercises real capital steps,
      // rather than replacing the rendered curve with an invented attractive path.
      // Asset 10 has no quote; asset 9 has an explicitly stale quote.
      if (id !== 10) run(`INSERT INTO quotes_cache
        (market,symbol,name,price,prev_close,change_amt,change_pct,currency,quote_time,is_stale,source,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, market, symbol, name, price, price / (id % 2 ? 1.018 : 0.987),
        price - price / (id % 2 ? 1.018 : 0.987), id % 2 ? 1.8 : -1.3, currency,
        id === 9 ? `${day(-5)} 15:00:00` : `${today} 15:00:00`, id === 9 ? 1 : 0, 'SYNTHETIC_UI_PREVIEW', now);
      for (let n = -120; n <= 0; n++) {
        if (id === 10 || ((id === 1 || id === 2) && n === 0)) continue;
        const p = price * (0.92 + (n + 120) / 1500 + Math.sin((n + id) / 8) * 0.024);
        run(`INSERT INTO price_history (market,symbol,date,price,open,high,low,volume,is_estimate)
          VALUES (?,?,?,?,?,?,?,?,0)`, market, symbol, day(n), p, p * 0.997, p * 1.012, p * 0.985, 100000 + id * 300);
      }
      assets.push({ id, market, symbol, name, currency, price, quantity });
    }
  }
  for (const [quote, rate] of [['CNY', 1], ['USD', 7.12], ['HKD', 0.915]]) {
    run('INSERT INTO fx_rates (base,quote,rate,updated_at) VALUES (?,?,?,?)', quote, 'CNY', rate, now);
  }
  for (let id = 1; id <= 6; id++) {
    const a = assets[id - 1];
    const amount = [300, 500, 1200, 2000, 800, 600][id - 1];
    const paused = id === 5 || id === 6;
    const frequency = id <= 2 ? 'DAILY' : id <= 4 ? 'WEEKLY' : 'MONTHLY';
    run(`INSERT INTO dca_plans
      (id,asset_id,name,amount,fee_rate,frequency,weekday,day_of_month,start_date,status,mode,next_run_at,paused_at,executed_count,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, id,
      id === 1 ? '全球科技长名称定投计划·用于查看折行与紧凑布局·仅演示' : `虚构${frequency === 'DAILY' ? '每日' : frequency === 'WEEKLY' ? '每周' : '每月'}计划 ${id}`,
      amount, 0.15, frequency, 3, 15, day(-60), paused ? 'PAUSED' : 'ACTIVE',
      id === 3 ? 'REMIND' : 'AUTO_RECORD', paused ? null : day(1), paused ? day(-7) : null, 1, now, now);
    const q = amount / a.price;
    const result = run(`INSERT INTO transactions
      (asset_id,type,trade_date,settle_date,quantity,price,amount,note,source,dca_plan_id,created_at)
      VALUES (?,'BUY',?,?,?,?,?,'虚构定投已确认','DCA',?,?)`, id, day(-30), day(-28), q, a.price, amount, id, now);
    run(`INSERT INTO dca_executions (plan_id,planned_date,executed_at,amount,price,quantity,fee,transaction_id,status,message)
      VALUES (?,?,?,?,?,?,0,?,'SUCCESS','演示：已确认记账')`, id, day(-30), now, amount, a.price, q, Number(result.lastInsertRowid));
  }
  for (const id of [1, 2]) run(`INSERT INTO dca_executions (plan_id,planned_date,amount,status,message)
    VALUES (?,?,?,'AWAITING_NAV','演示：净值尚未公布，份额待确认')`, id, today, id === 1 ? 300 : 500);
  run(`INSERT INTO dca_executions (plan_id,planned_date,amount,price,quantity,status,message)
    VALUES (3,?,1200,1.25,960,'PENDING','演示：提醒模式，待手动确认')`, today);
  run(`INSERT INTO dca_executions (plan_id,planned_date,amount,status,message)
    VALUES (4,?,2000,'FAILED','演示：报价暂缺，可稍后重试')`, day(-7));
  for (const id of [3, 4]) run(`INSERT INTO transactions
    (asset_id,type,trade_date,settle_date,quantity,price,amount,note,source,created_at)
    VALUES (?,'BUY',?,?,?,?,?,'演示：申购在途，份额尚未到账','MANUAL',?)`,
    id, today, day(9), 250, assets[id - 1].price, 250 * assets[id - 1].price, now);
  run('INSERT INTO dca_amount_changes (plan_id,effective_from,amount,note,created_at) VALUES (1,?,300,?,?)', day(-15), '演示调额历史', now);
});

const { handleApi, sendJson, sendError } = await import('../src/api.js');
const { marketMiniSeries } = await import('../src/market-chart.js');
const { getAdvice } = await import('../src/advice.js');
const { getQuotesMap, getFxTable, localHistory } = await import('../src/quotes.js');
const counts = Object.fromEntries(['assets', 'transactions', 'dca_plans', 'dca_executions', 'quotes_cache', 'price_history']
  .map(table => [table, all(`SELECT COUNT(*) AS n FROM ${table}`)[0].n]));
console.log(JSON.stringify({ preview: true, database: process.env.TRACKER_DB, today, counts }, null, 2));

// The same deterministic generator serves local and static previews, including
// watchlist indices and arbitrary synthetic symbols. Every period is self-contained.
function syntheticChart(market, symbol, interval = '1d', anchor = Date.now()) {
  const step = { '1s':1,'5s':5,'15s':15,'30s':30,'1m':60,'2m':120,'3m':180,'5m':300,'10m':600,'15m':900,'30m':1800,'45m':2700,'1h':3600,'2h':7200,'4h':14400,'6h':21600,'8h':28800,'12h':43200,'1d':86400,'3d':259200,'1wk':604800,'1mo':2592000,'3mo':7776000 }[interval];
  if (!step || !['INDEX', 'CRYPTO', 'US_STOCK', 'HK_STOCK', 'CN_STOCK', 'CN_FUND'].includes(market)
    || !/^[A-Z0-9.^-]{1,20}$/.test(symbol)) throw new Error('演示中不支持此标的或周期');
  if((interval.endsWith('s')&&market!=='CRYPTO')||(market==='CN_FUND'&&!['1d','3d','1wk','1mo','3mo'].includes(interval)))throw new Error('该市场不提供此周期');
  const seed = [...symbol].reduce((n, c) => n + c.charCodeAt(0), 0);
  const base = market === 'CN_FUND' ? 1 + seed % 200 / 100 : symbol === 'BTC' ? 65000 : symbol === 'ETH' ? 3200
    : market === 'INDEX' ? (symbol === '^NDX' ? 21500 : 5700) : 80 + seed % 220;
  const anchorDate=new Date(anchor), months=interval==='3mo'?3:1;
  const end = interval.endsWith('mo')?Date.UTC(anchorDate.getUTCFullYear(),Math.floor(anchorDate.getUTCMonth()/months)*months,1)/1000:interval==='1wk'?Math.floor((anchor/1000-345600)/step)*step+345600:Math.floor(anchor / 1000 / step) * step;
  const bars = Array.from({ length: 320 }, (_, i) => {
    const center = base * (0.88 + i * 0.00035 + Math.sin((i + seed) / 13) * 0.035);
    const open = center * (1 + Math.sin(i * 1.2) * 0.003);
    const close = center * (1 + Math.cos(i * 0.9) * 0.004);
    const monthDate=new Date(end*1000);
    const time=interval.endsWith('mo')?Date.UTC(monthDate.getUTCFullYear(),monthDate.getUTCMonth()-(319-i)*months,1)/1000:end-(319-i)*step;
    return { time, open, close,
      high: Math.max(open, close) * 1.007, low: Math.min(open, close) * 0.993,
      volume: market === 'CN_FUND' ? null : 100000 + seed * 80 + i % 29 * 3000 };
  });
  return { market, symbol, interval, bars, source: '虚构演示行情 · 不代表市场报价',
    currency: ['CN_FUND', 'CN_STOCK'].includes(market) ? 'CNY' : market === 'HK_STOCK' ? 'HKD' : 'USD',
    kind: market === 'CN_FUND' ? 'nav' : 'candles', preview: true, stale: false, updatedAt: new Date(anchor).toISOString() };
}

async function api(req, res, url) {
  // Allow ordinary form tests against this synthetic DB; never send notifications,
  // configure credentials, restore a backup, or invoke live automated jobs.
  const editable = url.pathname.startsWith('/api/wallet/') || /^\/api\/subscriptions(?:\/\d+(?:\/renew)?)?$/.test(url.pathname) || url.pathname==='/api/assistant/plan-actions' || url.pathname==='/api/transactions/preview' || url.pathname==='/api/settings' || /^\/api\/(transactions(?:\/\d+)?|assets(?:\/\d+)?|dca(?:\/\d+(?:\/(?:pause|resume|amounts)(?:\/\d+)?)?)?)$/.test(url.pathname);
  if (req.method !== 'GET' && req.method !== 'HEAD' && !editable) {
    sendJson(res, 405, { error: '界面预览：推送、凭据和后台任务已停用', preview: true });
    return;
  }
  if (url.pathname === '/api/market/radar') { sendJson(res,200,previewMarketRadar()); return; }
  if (url.pathname === '/api/market/news') { sendJson(res,200,previewMarketEvents()); return; }
  if (url.pathname === '/api/quotes') {
    const data = { quotes: [...getQuotesMap().values()], fx: getFxTable(), refresh: { preview: true, failed: [] } };
    if (url.searchParams.get('dashboard') === '1') data.dashboard = await capture('/api/dashboard');
    sendJson(res, 200, data);
    return;
  }
  if (url.pathname === '/api/quotes/history') {
    const market = url.searchParams.get('market'); const symbol = url.searchParams.get('symbol');
    sendJson(res, 200, { market, symbol, points: localHistory(market, symbol) });
    return;
  }
  if (url.pathname === '/api/advice') {
    const loader=async(target)=>{
      const chart=syntheticChart(target.market,target.symbol,'1d');
      const older=syntheticChart(target.market,target.symbol,'1d',Date.now()-320*86400000);
      const hourly=target.market==='CRYPTO' ? syntheticChart(target.market,target.symbol,'1h') : null;
      return {...chart,bars:[...older.bars,...chart.bars],adjusted:true,source:'虚构演示收益序列 · 非投资建议',
        hourlyBars:hourly?.bars,hourlySource:hourly?.source,hourlyUpdatedAt:hourly?.updatedAt};
    };
    sendJson(res,200,await getAdvice({assetId:url.searchParams.has('asset') ? Number(url.searchParams.get('asset')) : null,
      refresh:url.searchParams.get('refresh')==='1',loader}));
    return;
  }
  if (url.pathname === '/api/search') { sendJson(res, 200, { items: [] }); return; }
  if (['/api/market/chart', '/api/market/candles'].includes(url.pathname)) {
    try {
      const chart=syntheticChart(url.searchParams.get('market'),url.searchParams.get('symbol'),url.searchParams.get('interval')||'1d');
      sendJson(res,200,url.searchParams.get('view')==='mini'?marketMiniSeries(chart):chart);
    }
    catch (error) { sendJson(res, 400, { error: error.message }); }
    return;
  }
  try { if (!await handleApi(req, res, url)) sendJson(res, 404, { error: '预览中没有此接口' }); }
  catch (error) { sendError(res, error); }
}
async function capture(path) {
  let body; let status;
  const res = { writeHead(code) { status = code; return this; }, end(chunk) { body = String(chunk || '{}'); }, setHeader() {} };
  await api({ method: 'GET', headers: {}, url: path }, res, new URL(path, 'http://preview.invalid'));
  if (status !== 200) throw new Error(`Cannot capture ${path}: ${body}`);
  return JSON.parse(body);
}
const safetyMeta = `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'none'; object-src 'none'; base-uri 'self'">`;
function previewHtml(html, staticBundle = false) {
  return html.replace('</head>', `${staticBundle ? safetyMeta + '<script src="./preview-fixtures.js"></script><script src="./preview-adapter.js"></script>' : '<script>globalThis.__UI_PREVIEW_LOCAL__=true;</script>'}</head>`);
}

if (process.argv.includes('--export-static')) {
  const output = join(workspace, 'static-preview');
  cpSync(join(root, 'public'), output, { recursive: true,
    filter: path => !['.wrangler', 'wrangler.jsonc'].includes(path.split(/[\\/]/).at(-1)) });
  const endpoints = ['/api/auth/status', '/api/meta', '/api/health', '/api/dashboard', '/api/dashboard?init=1',
    '/api/overview', '/api/today', '/api/pending', '/api/positions', '/api/assets', '/api/dca', '/api/dca/summary',
    '/api/market/radar', '/api/market/news', '/api/wallet/brief', '/api/ai/config', '/api/agent/grants',
    '/api/transactions', '/api/notify/config', '/api/notify/log', '/api/settings', '/api/version', '/api/version/latest',
    '/api/portfolio/curve?days=365', '/api/portfolio/curve?days=0', '/api/quotes?dashboard=1', '/api/quotes', '/api/search', '/api/calendar'];
  const fixtures = {};
  for (const path of endpoints) fixtures[path] = await capture(path);
  for (const a of assets) {
    for (const path of [`/api/positions/${a.id}`, `/api/assets/${a.id}`,
      `/api/quotes/history?market=${a.market}&symbol=${a.symbol}`]) fixtures[path] = await capture(path);
  }
  for (let id = 1; id <= 6; id++) {
    for (const suffix of ['', '/history', '/amounts']) fixtures[`/api/dca/${id}${suffix}`] = await capture(`/api/dca/${id}${suffix}`);
  }
  for (let offset = -12; offset <= 1; offset++) {
    const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + offset);
    const month = d.toISOString().slice(0, 7);
    fixtures[`/api/calendar?month=${month}`] = await capture(`/api/calendar?month=${month}`);
  }
  const manifest = {};
  mkdirSync(join(output, 'preview-data'));
  let fixtureIndex = 0;
  for (const [path, value] of Object.entries(fixtures)) {
    const filename = `${fixtureIndex++}.json`;
    manifest[path] = `/preview-data/${filename}`;
    writeFileSync(join(output, 'preview-data', filename), JSON.stringify(value));
  }
  writeFileSync(join(output, 'preview-fixtures.js'), `globalThis.__UI_PREVIEW_FIXTURES__=${JSON.stringify(manifest)};`);
  writeFileSync(join(output, 'preview-adapter.js'), `(() => {
    globalThis.__UI_PREVIEW_READONLY__ = true;
    const fixtures = globalThis.__UI_PREVIEW_FIXTURES__;
    const nativeFetch = globalThis.fetch.bind(globalThis);
    const pending = new Map();
    const syntheticChart = ${syntheticChart.toString()};
    const marketMiniSeries = ${marketMiniSeries.toString()};
    const canonical = (url) => { const params = new URLSearchParams(url.search); params.delete('force');
      params.delete('limit'); params.sort(); return url.pathname + (params.size ? '?' + params : ''); };
    const data = new Map(Object.entries(fixtures).map(([path, value]) => [canonical(new URL(path, location.origin)), value]));
    globalThis.fetch = async (input, init = {}) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href);
      const method = String(init.method || input.method || 'GET').toUpperCase();
      let status = 200, body;
      if (url.origin !== location.origin) { status = 403; body = {error:'预览禁止外部请求'}; }
      else if (!['GET','HEAD'].includes(method)) { status = 405; body = {error:'只读界面预览：此操作已停用'}; }
      else if (['/api/market/chart','/api/market/candles'].includes(url.pathname)) {
        try {
          const chart=syntheticChart(url.searchParams.get('market'),url.searchParams.get('symbol'),url.searchParams.get('interval')||'1d');
          body=url.searchParams.get('view')==='mini'?marketMiniSeries(chart):chart;
        }
        catch (error) { status = 400; body = {error:error.message}; }
      }
      else {
        const assetPath = data.get(canonical(url));
        if (assetPath === undefined) { status = 404; body = {error:'此预览不包含该数据'}; }
        else if (!/^\\/preview-data\\/\\d+\\.json$/.test(assetPath)) {
          status = 403; body = {error:'非法预览数据路径'};
        } else {
          try {
            if (!pending.has(assetPath)) pending.set(assetPath, nativeFetch(new URL(assetPath, location.origin),
              {method:'GET', credentials:'omit', redirect:'error', cache:'force-cache'})
              .then(response => { if (!response.ok) throw new Error('Missing fixture'); return response.json(); })
              .catch(error => { pending.delete(assetPath); throw error; }));
            body = await pending.get(assetPath);
          } catch (error) { status = 503; body = {error:'演示数据加载失败，请重试'}; }
        }
      }
      return new Response(JSON.stringify(body), {status, headers:{'Content-Type':'application/json'}});
    };
    // No service worker, XHR, WebSocket or beacon can bypass the fixture adapter.
    try { navigator.serviceWorker.register = () => Promise.reject(new Error('Preview disabled')); } catch {}
    navigator.sendBeacon = () => false;
    globalThis.XMLHttpRequest = class { open() { throw new Error('Preview network disabled'); } };
    globalThis.WebSocket = class { constructor() { throw new Error('Preview network disabled'); } };
    globalThis.EventSource = globalThis.WebSocket;
  })();`);
  for (const name of readdirSync(output).filter(name => name.endsWith('.html'))) {
    writeFileSync(join(output, name), previewHtml(readFileSync(join(output, name), 'utf8'), true));
  }
  writeFileSync(join(output, '_headers'), `/*\n  Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'none'; object-src 'none'; base-uri 'self'\n  Cache-Control: no-store\n`);
  writeFileSync(join(output, '.assetsignore'), 'wrangler.jsonc\n.wrangler\n');
  console.log(`STATIC_PREVIEW=${output}\nStatic files only. Use a separate hosting project with no functions, service bindings, or production domain.`);
  db.close();
} else if (process.argv.includes('--seed-only')) {
  console.log(`TRACKER_DB=${process.env.TRACKER_DB}\nUse this preview runner to serve the fixture; server.js starts live background jobs.`);
  db.close();
} else {
  const port = Number(process.env.PORT || 8894);
  const publicDir = join(root, 'public');
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405).end(); return; }
      const path = resolve(publicDir, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
      if (!path.startsWith(publicDir + sep) || !existsSync(path)) { res.writeHead(404).end(); return; }
      let body = readFileSync(path);
      if (extname(path) === '.html') body = Buffer.from(previewHtml(body.toString()));
      res.writeHead(200, { 'Content-Type': mime[extname(path)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch (error) { sendError(res, error); }
  });
  server.listen(port, '127.0.0.1', () => console.log(`UI_PREVIEW_URL=http://127.0.0.1:${port}\nScheduler disabled. Synthetic ledger edits allowed; notifications, credentials and outbound fetches blocked.`));
  const stop = () => server.close(() => { db.close(); process.exit(0); });
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
