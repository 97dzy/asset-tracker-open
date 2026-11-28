// ============================================================
//  资产追踪站 · 服务入口
//    Node 内置 http + node:sqlite，零第三方依赖
//    启动：npm start   （或 node --experimental-sqlite server.js）
// ============================================================

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, extname, normalize, resolve, dirname, sep } from 'node:path';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import {AUTH_OPEN,sameOriginRequest} from './src/http-policy.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = resolve(__dirname, 'public');
const PORT = Number(process.env.PORT || 8787);
// 默认仅本机；需要局域网访问时显式设置 HOST，并启用密码保护。
const HOST = process.env.HOST || '127.0.0.1';
const isLoopback = HOST === '127.0.0.1' || HOST === 'localhost' || HOST === '::1';

// ---- 前置检查：node:sqlite 需要启动参数 ----
let sqliteReady = true;
try {
  await import('node:sqlite');
} catch {
  sqliteReady = false;
}

if (!sqliteReady) {
  console.error('\n  启动失败：当前 Node 需要 --experimental-sqlite 参数才能使用内置数据库。');
  console.error('  请用以下任一方式启动：');
  console.error('    npm start');
  console.error('    node --experimental-sqlite --no-warnings server.js\n');
  process.exit(1);
}

const { handleApi, sendError, sendJson } = await import('./src/api.js');
const { refreshQuotes, refreshFx, backfillAllHistory } = await import('./src/quotes.js');
const { runDuePlans,pruneNonTradingExecutions } = await import('./src/dca.js');
pruneNonTradingExecutions();
const { recordSnapshot } = await import('./src/accounting.js');
const { recordPersonalSnapshot } = await import('./src/personal-finance.js');
const { getSettings } = await import('./src/db.js');
const { isAuthenticated, apiTokenAuth } = await import('./src/auth.js');
const { positionTemplate, dcaTemplate, positionsCsv } = await import('./src/transfer.js');
const { notifyQuoteFailures, maybeDailyDigest, notifyMarketMoves, maybeNasdaqQuotaDigest } = await import('./src/notify.js');

const CSV_ENDPOINTS = new Map([
  ['/api/import/positions/template', () => ['持仓导入模板.csv', positionTemplate()]],
  ['/api/import/dca/template', () => ['定投计划导入模板.csv', dcaTemplate()]],
  ['/api/export/positions.csv', () => ['持仓列表.csv', positionsCsv()]],
]);

async function handleCsvDownload(req, res, url) {
  const maker = CSV_ENDPOINTS.get(url.pathname);
  if (!maker) return false;
  const [filename, csv] = maker();
  const body = Buffer.from(csv, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Length': body.length,
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    'Cache-Control': 'no-store',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}

// ------------------------------------------------------------
//  静态文件
// ------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.csv': 'text/csv; charset=utf-8',
};

async function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const target = resolve(join(PUBLIC_DIR, normalize(rel).replace(/^(\.\.[/\\])+/, '')));

  // startsWith(PUBLIC_DIR) 会放过同级目录（publicX），必须连分隔符一起比；
  // 根目录本身（rel = '/'）是个例外，它后面会落到 index 兜底。
  if (target !== PUBLIC_DIR && !target.startsWith(PUBLIC_DIR + sep)) {
    res.writeHead(403).end('Forbidden');
    return true;
  }
  if (!existsSync(target)) return false;

  const info = await stat(target);
  if (info.isDirectory()) return false;

  const ext = extname(target).toLowerCase();
  const isShell = ext === '.html' || rel === '/sw.js';
  const etag = `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': ext === '.html' ? 'no-store' : isShell ? 'no-cache' : 'public, max-age=60',
  };
  if (ext === '.csv') headers['Content-Disposition'] = 'attachment';
  const cacheable = req.method === 'GET' || req.method === 'HEAD';
  if (cacheable && ext !== '.html') {
    headers.ETag = etag;
    const tags = String(req.headers['if-none-match'] || '').split(',').map(tag => tag.trim());
    if (tags.includes('*') || tags.some(tag => tag.replace(/^W\//, '') === etag.slice(2))) {
      res.writeHead(304, headers).end();
      return true;
    }
  }
  const body = req.method === 'HEAD' ? undefined : await readFile(target);
  headers['Content-Length'] = body?.length ?? info.size;
  res.writeHead(200, headers);
  res.end(body);
  return true;
}

// ------------------------------------------------------------
//  服务
// ------------------------------------------------------------
export const server = createServer(async (req, res) => {
  // URL 解析必须在 try 里：畸形请求行 / 恶意 Host 头会让 new URL 直接抛 TypeError，
  // 这个 rejection 没人接住的话整个进程都会退出 —— 局域网里一条报文就能打死服务。
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {'Cache-Control':'no-store'});
      res.end();
      return;
    }

    if (url.pathname.startsWith('/api/')) {
      if(!sameOriginRequest(req.headers.origin,process.env.PUBLIC_ORIGIN||url.href)){sendJson(res,403,{error:'不允许跨站访问；HTTPS 反向代理请配置 PUBLIC_ORIGIN'});return;}
      // 登录闸门：开启密码保护后，除登录相关接口外一律要求已认证。
      // 放在这里而不是 handleApi 里，是为了把 CSV 下载端点也一并挡住
      // —— 那些端点绕过路由表直接返回文件流，漏掉就等于持仓数据裸奔。
      // 放行的三个是登录流程本身；health / version 只有版本号与计数，用于探活。
      // API 令牌通道：Cookie 未通过时才看 Bearer；令牌只放行 GET
      const viaToken = !isAuthenticated(req) && apiTokenAuth(req);
      if (!AUTH_OPEN.has(url.pathname) && !isAuthenticated(req) && !viaToken) {
        sendJson(res, 401, { error: '请先登录', code: 'UNAUTHENTICATED' });
        return;
      }
      if (viaToken && req.method !== 'GET') {
        sendJson(res, 403, { error: 'API 令牌仅支持只读 GET 访问，写操作请登录后进行', code: 'TOKEN_READ_ONLY' });
        return;
      }

      // CSV 下载型接口：直接返回文件流
      if (req.method === 'GET' && CSV_ENDPOINTS.has(url.pathname)) {
        const handled = await handleCsvDownload(req, res, url);
        if (handled) return;
      }
      const handled = await handleApi(req, res, url);
      if (!handled) sendJson(res, 404, { error: `接口不存在：${url.pathname}` });
      return;
    }

    if (await serveStatic(req, res, url.pathname)) return;

    // 前端路由兜底
    const index = join(PUBLIC_DIR, 'index.html');
    if (existsSync(index)) {
      const body = await readFile(index);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(body);
      return;
    }
    sendJson(res, 404, { error: '页面不存在' });
  } catch (e) {
    sendError(res, e);
  }
});

// ------------------------------------------------------------
//  后台调度
// ------------------------------------------------------------
let quoteBusy = false;
let dcaBusy = false;

async function tickQuotes() {
  if (quoteBusy) return;
  quoteBusy = true;
  try {
    await refreshFx(false);
    const r = await refreshQuotes({});
    const failed = r.failed || [];
    if (failed.length) {
      console.warn('[行情] 部分市场刷新失败：', failed.map((f) => `${f.market}(${f.error})`).join(' '));
      // 通知中心：行情源异常推送（类型未启用 / 30 分钟静默期内不会真发）
      await notifyQuoteFailures(failed).catch(() => {});
    }
    await notifyMarketMoves().catch(() => {});
  } catch (e) {
    console.warn('[行情] 刷新异常：', e.message);
  } finally {
    quoteBusy = false;
  }
}

async function tickDca() {
  if (dcaBusy) return;
  dcaBusy = true;
  try {
    await import('./src/wallet-finance.js').then(m=>m.processWalletBenefits()).catch(error=>console.warn('[钱包缴费]',error.message));
    const results = await runDuePlans();
    await (await import('./src/fund-order-auto.js')).processFundOrders();
    for (const r of results) {
      if (r.status === 'FAILED') console.warn(`[定投] 计划 #${r.planId} 执行失败：${r.message}`);
      else console.log(`[定投] 计划 #${r.planId} → ${r.status}：${r.message}`);
    }
  } catch (e) {
    console.warn('[定投] 调度异常：', e.message);
  } finally {
    dcaBusy = false;
  }
}

let historyBusy = false;
async function tickHistory() {
  if (historyBusy) return;
  historyBusy = true;
  try {
    const r = await backfillAllHistory();
    console.log(`[历史] 价格回补完成：${r.results.length} 个标的，共 ${r.totalPoints} 个价格点`);
  } catch (e) {
    console.warn('[历史] 回补异常：', e.message);
  } finally {
    historyBusy = false;
  }
}

function lanIps() {
  const out = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const ni of list || []) {
      if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address);
    }
  }
  return out;
}

export function startScheduler() {
  let stopped = false;
  let quoteTimer = null;
  // 刷新间隔每次触发时重读设置 —— 「设置 → 刷新间隔」保存后无需重启即可生效
  const scheduleQuotes = () => {
    if (stopped) return;
    const settings = getSettings();
    const interval = Math.max(10000, Number(settings.quote_refresh_ms) || 30000);
    quoteTimer = setTimeout(async () => {
      await tickQuotes();
      scheduleQuotes();
    }, interval);
  };

  tickQuotes();
  scheduleQuotes();
  const di = setInterval(tickDca, 60 * 1000);
  const si = setInterval(() => { try { recordSnapshot(); recordPersonalSnapshot(); } catch { /* ignore */ } }, 5 * 60 * 1000);
  // 每日持仓汇总：每分钟检查一次「到点没」——到点且今天没发过才真正发（错过时点会补发）
  const ni = setInterval(() => {
    maybeDailyDigest().catch(() => {});
    import('./src/notify.js').then(m=>m.maybeLifeReminder()).catch(()=>{});
    import('./src/notify.js').then(m=>m.maybeWalletSpending()).catch(()=>{});
    maybeNasdaqQuotaDigest().catch(() => {});
    import('./src/notify.js').then(m=>m.maybeSubscriptionReminder()).catch(e=>console.warn('[订阅提醒]',e.name));
  }, 60 * 1000);
  // 历史价格：启动后 15 秒回补一次，之后每天回补一次（增量补齐最新净值/日线）
  const h0 = setTimeout(() => { try { tickHistory(); } catch { /* ignore */ } }, 15 * 1000);
  const hi = setInterval(tickHistory, 24 * 60 * 60 * 1000);
  const adviceTick=async()=>{
    try {
      await (await import('./src/advice.js')).maybeScheduledAdvice();
      await (await import('./src/advice-notify.js')).notifyAdviceSignals();
    } catch(e) { console.warn('[加仓建议]',e.message); }
  };
  const ai=setInterval(adviceTick,5*60*1000);
  const a0=setTimeout(adviceTick,20000);

  const s0 = setTimeout(() => { try { recordSnapshot(); } catch { /* ignore */ } }, 8000);

  return () => {
    stopped = true;
    clearTimeout(quoteTimer);
    clearInterval(di); clearInterval(si); clearInterval(ni); clearInterval(hi);
    clearTimeout(h0); clearTimeout(s0);
    clearInterval(ai); clearTimeout(a0);
  };
}

export function start(port = PORT) {
  // 非本机监听 + 未设登录密码 = 同一网络（或隧道）里任何人都能读写你的全部资产数据，给个显眼提醒
  if (!isLoopback && String(getSettings().auth_enabled) !== '1') {
    console.warn('  ⚠ 正在监听 ' + HOST + ' 且未设置登录密码 —— 同一局域网内的设备可直接访问。');
    console.warn('    如需公开访问，请先在「设置 → 登录保护」里设密码；只想本机用可设 HOST=127.0.0.1。');
  }
  server.listen(port, HOST, () => {
    const ips = lanIps();
    console.log('');
    console.log('  ┌──────────────────────────────────────────────┐');
    console.log('  │   资产追踪站  已启动                          │');
    console.log('  └──────────────────────────────────────────────┘');
    console.log(`   本机访问   http://localhost:${port}`);
    if (HOST === '0.0.0.0' || HOST === '::') for (const ip of ips) console.log(`   手机访问   http://${ip}:${port}   （需同一 WiFi）`);
    console.log('');
    const stop = startScheduler();
    const shutdown = () => {
      console.log('\n  正在关闭…');
      stop();
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 1500);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  });
  return server;
}

// 兜底：任何漏网的异步异常只记日志，不带走整个服务
process.on('unhandledRejection', (e) => {
  console.warn('[异常] 未处理的 Promise rejection：', e && e.stack ? e.stack : e);
});
process.on('uncaughtException', (e) => {
  console.error('[异常] 未捕获异常：', e && e.stack ? e.stack : e);
});

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) start();
