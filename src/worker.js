import {cloudCutoverActive,handleCloudCutover} from './cloud-cutover.js';
import {isCloudQuotaError,cloudQuotaResponse} from './cloud-quota.js';
import schemaSql from './schema.sql';
import pkg from '../package.json';
import changelog from '../CHANGELOG.md';
import { createCloudDbAdapter } from './db-cloud.js';
import { planSettleDateFix, SETTLE_FIX_SQL } from './settle-fix.js';
import { HOLIDAY_CALENDAR_VERSION,configureBinanceRelay } from './util.js';
import { retireThirdQq, retireThirdQqNotifications } from './retire-third-qq.js';
import {AUTH_OPEN,sameOriginRequest,readBoundedWebBody} from './http-policy.js';
import {initializeCloudStore,validBootstrapToken} from './cloud-bootstrap.js';
import {migrateCloudColumns} from './db-migrations.js';
import {reconcileFundCashAmounts} from './fund-cash-reconcile.js';
import {openMarketStream} from './market-stream.js';

const PRIMARY_OBJECT = 'asset-tracker-primary';
let quotaBackoffUntil=0;

function headersObject(headers) {
  const out = {};
  for (const [key, value] of headers) out[key.toLowerCase()] = value;
  return out;
}

class NodeRequestAdapter {
  constructor(request) {
    this.webRequest = request;
    this.method = request.method;
    this.url = new URL(request.url).pathname + new URL(request.url).search;
    this.headers = headersObject(request.headers);
    this.socket = { remoteAddress:request.headers.get('CF-Connecting-IP') || '' };
  }
}

class NodeResponseAdapter {
  constructor() {
    this.status = 200;
    this.headers = new Headers();
    this.body = null;
  }
  setHeader(name, value) { this.headers.set(name, String(value)); }
  writeHead(status, headers = {}) {
    this.status = Number(status) || 200;
    for (const [key, value] of Object.entries(headers)) this.headers.set(key, String(value));
    return this;
  }
  end(body = null) { this.body = body; return this; }
  response() { return new Response(this.body, { status:this.status, headers:this.headers }); }
}

export class LedgerStore {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    this.runtimePromise = null;
    ctx.blockConcurrencyWhile(async () => {
      migrateCloudColumns(this.sql);
      this.sql.exec(schemaSql).toArray();
      await retireThirdQq(ctx.storage, () => ctx.storage.transactionSync(() => retireThirdQqNotifications(this.sql)));
      if(!this.sql.exec("SELECT value FROM meta WHERE key='audit_session_rotation_20261101'").toArray().length&&typeof ctx.storage.getCurrentBookmark==='function'){
        const key='audit-recovery-bookmark-20261101';
        if(!await ctx.storage.get(key))await ctx.storage.put(key,await ctx.storage.getCurrentBookmark());
      }
      initializeCloudStore(ctx.storage);
      ctx.storage.transactionSync(() => reconcileFundCashAmounts({
        get:(sql,...args)=>this.sql.exec(sql,...args).toArray()[0],
        run:(sql,...args)=>this.sql.exec(sql,...args).toArray(),
      }));
      // 一次性修正历史确认日（旧算法只跳周末，假期前后会把确认日算早一天）。
      // 标记值跟休市日历版本（已收录的最大年份）绑定：日历扩年后重跑一次
      //（修正本身幂等，已正确的行不会被改）；播种放在它前面，保证种子数据也被检查到。
      try {
        const want = `v${HOLIDAY_CALENDAR_VERSION}`;
        const done = this.sql.exec("SELECT value FROM meta WHERE key = 'settle_holiday_fix'").toArray()[0];
        if (!done || done.value !== want) {
          const fixes = planSettleDateFix(this.sql.exec(SETTLE_FIX_SQL).toArray());
          for (const f of fixes) this.sql.exec('UPDATE transactions SET settle_date = ? WHERE id = ?', f.to, f.id);
          this.sql.exec("INSERT OR REPLACE INTO meta (key, value) VALUES ('settle_holiday_fix', ?)", want);
        }
      } catch { /* 表结构还没就绪时忽略，下次冷启动再试 */ }
    });
  }

  async runtime() {
    configureBinanceRelay(this.env.CLOUD_MARKET_RELAY,this.env.MARKET_RELAY_TOKEN);
    globalThis.__ASSET_TRACKER_DB_STORAGE__ = this.ctx.storage;
    if (!this.runtimePromise) {
      globalThis.__ASSET_TRACKER_DB_ADAPTER__ = createCloudDbAdapter();
      globalThis.__ASSET_TRACKER_BUILD_META__ = { package:pkg, changelog };
      this.runtimePromise = Promise.all([
        import('./api.js'), import('./auth.js'), import('./transfer.js'),
        import('./quotes.js'), import('./dca.js'), import('./accounting.js'),
      ]).then(([api, auth, transfer, quotes, dca, accounting]) => {
        const corrected = dca.pruneNonTradingExecutions();
        if (corrected) console.info('Holiday DCA pending reconciliation', {corrected});
        return { api, auth, transfer, quotes, dca, accounting };
      });
    }
    return this.runtimePromise;
  }

  async maintenance(task) {
    const { quotes, dca, accounting } = await this.runtime();
    if (task === 'history') return quotes.backfillAllHistory();
    const notify = await import('./notify.js');
    const failures = [];
    const step = async (name, run) => {
      try { return {ok:true, result:await run()}; }
      catch (error) {
        if (isCloudQuotaError(error)) throw error;
        failures.push(name);
        console.warn('Maintenance step failed', {step:name, type:error?.name || 'Error'});
        return {ok:false};
      }
    };

    // Keep reminders on the five-minute schedule while throttling idle quotes.
    const now = Date.now();
    const market = await step('market-inputs', async () => {
      await quotes.refreshFx(false);
      const lastBackground = Number(await this.ctx.storage.get('idle-quote-refresh-at-v1')) || 0;
      const foreground = Number.isFinite(this.lastForegroundAt) && now - this.lastForegroundAt < 120000;
      if (!foreground && now - lastBackground < 30 * 60000) return {skipped:true, reason:'idle', failed:[]};
      const result = await quotes.refreshQuotes({});
      await this.ctx.storage.put('idle-quote-refresh-at-v1', now);
      return result;
    });
    const quoteResult = market.result;
    const manualFund = market.ok ? await step('fund-orders', async () => (await import('./fund-order-auto.js')).processFundOrders()) : null;
    const walletBenefit = await step('wallet-benefits', async () => (await import('./wallet-finance.js')).processWalletBenefits());
    const plans = manualFund?.ok ? await step('dca', () => dca.runDuePlans()) : null;
    if (plans?.ok) await step('snapshot', () => accounting.recordSnapshot());
    if (plans?.ok && walletBenefit.ok) await step('personal-snapshot', async () => (await import('./personal-finance.js')).recordPersonalSnapshot());

    if (quoteResult?.failed?.length) await step('quote-failures', () => notify.notifyQuoteFailures(quoteResult.failed));
    if (market.ok) await step('market-moves', () => notify.notifyMarketMoves());
    await step('daily-digest', () => notify.maybeDailyDigest());
    await step('wallet-spending', () => notify.maybeWalletSpending());
    await step('subscription-reminder', () => notify.maybeSubscriptionReminder());
    await step('qdii-digest', () => notify.maybeNasdaqQuotaDigest());
    const advice = await step('advice', async () => (await import('./advice.js')).maybeScheduledAdvice());
    const adviceNotifications = await step('advice-notifications', async () => (await import('./advice-notify.js')).notifyAdviceSignals());
    return { quoteResult, dcaResult:plans?.result, manualFundResult:manualFund?.result,
      adviceResult:advice.result, adviceNotifications:adviceNotifications.result,
      walletBenefitResult:walletBenefit.result, failures };
  }

  async fetch(request) {
    const url = new URL(request.url);
    // Retired third-bot credentials no longer grant any access, including drafts.
    if (url.pathname === '/api/assistant/qq' || url.pathname === '/api/notify/qq/relay' ||
        url.pathname.startsWith('/api/assistant/qq/') || url.pathname.startsWith('/api/notify/qq/')) {
      return new Response('Not found', { status:404, headers:{ 'Cache-Control':'no-store' } });
    }
    if(url.pathname.startsWith('/api/_cloud-cutover/'))return handleCloudCutover(request,this.ctx.storage,this.env);
    if(!cloudCutoverActive(this.sql,this.env)&&(!['GET','HEAD','OPTIONS'].includes(request.method)||url.pathname==='/__maintenance'||url.pathname==='/api/quotes'))return Response.json({error:'云端切换核对中',code:'CLOUD_MIGRATING'},{status:503});
    if(url.pathname==='/api/auth/disable')return Response.json({error:'公开云端站点必须保留登录保护'},{status:403});
    if (url.pathname === '/__maintenance') {
      if (request.headers.get('X-Asset-Tracker-Internal') !== 'scheduler') return new Response('Not found', { status:404 });
      const task = url.searchParams.get('task') || 'regular';
      try {
        const result = task === 'regular'
          ? await (this.regularMaintenance ??= this.maintenance(task).finally(() => { this.regularMaintenance = null; }))
          : await this.maintenance(task);
        const ok = !result?.failures?.length;
        return Response.json({ok, result}, {status:ok ? 200 : 500});
      } catch (error) {
        if (isCloudQuotaError(error)) return cloudQuotaResponse(pkg.version);
        console.error('Maintenance failed', {task, type:error?.name || 'Error'});
        return Response.json({ok:false}, {status:500});
      }
    }

    const req = new NodeRequestAdapter(request);
    req.waitUntil=promise=>this.ctx.waitUntil(promise);
    const res = new NodeResponseAdapter();
    const { api, auth, transfer } = await this.runtime();
    const rejectRequest=async(status,data)=>{
      // Finish small rejected bodies before responding: workerd can otherwise
      // poison the following request. The same bounded reader caps discard work.
      if(request.body&&!request.bodyUsed)await readBoundedWebBody(request).catch(()=>{});
      api.sendJson(res,status,data);return res.response();
    };
    try {
      if (request.method === 'OPTIONS') {
        res.writeHead(204, {'Cache-Control':'no-store'}).end();
        return res.response();
      }
      if(!sameOriginRequest(request.headers.get('Origin'),request.url)){
        return await rejectRequest(403,{error:'不允许跨站访问'});
      }
      if (!url.pathname.startsWith('/api/')) {
        api.sendJson(res, 404, { error:'页面不存在' });
        return res.response();
      }
      if(!auth.authState().enabled&&!['/api/health','/api/auth/status','/api/version','/api/version/latest'].includes(url.pathname)){
        const setup=request.method==='POST'&&url.pathname==='/api/auth/password'&&validBootstrapToken(request,this.env.BOOTSTRAP_TOKEN);
        if(!setup)return await rejectRequest(503,{error:'云端登录保护未配置，请由所有者使用部署密钥完成安全初始化',code:'CLOUD_SETUP_REQUIRED'});
      }
      if(url.pathname==='/api/auth/disable'){
        return await rejectRequest(403,{error:'公开云端站点不能关闭登录保护'});
      }
      // API 令牌通道：与 Node 版同规则 —— 只放行 GET
      const viaToken = !auth.isAuthenticated(req) && auth.apiTokenAuth(req);
      if (!AUTH_OPEN.has(url.pathname) && !auth.isAuthenticated(req) && !viaToken) {
        return await rejectRequest(401, { error:'请先登录', code:'UNAUTHENTICATED' });
      }
      if (viaToken && request.method !== 'GET') {
        return await rejectRequest(403, { error:'API 令牌仅支持只读 GET 访问', code:'TOKEN_READ_ONLY' });
      }
      if (!AUTH_OPEN.has(url.pathname) && request.headers.get('X-Ledger-Visibility') === 'visible') this.lastForegroundAt = Date.now();
      if(url.pathname==='/api/market/stream')return openMarketStream(request);
      if (request.method === 'GET') {
        const csv = {
          '/api/import/positions/template':['持仓导入模板.csv', transfer.positionTemplate],
          '/api/import/dca/template':['定投计划导入模板.csv', transfer.dcaTemplate],
          '/api/export/positions.csv':['持仓列表.csv', transfer.positionsCsv],
        }[url.pathname];
        if (csv) {
          const body = csv[1]();
          res.writeHead(200, {
            'Content-Type':'text/csv; charset=utf-8',
            'Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(csv[0])}`,
            'Cache-Control':'no-store',
          }).end(body);
          return res.response();
        }
      }
      const handled = await api.handleApi(req, res, url);
      if (!handled) api.sendJson(res, 404, { error:`接口不存在：${url.pathname}` });
    } catch (error) {
      api.sendError(res, error);
    }
    return res.response();
  }
}

export default {
  async fetch(request, env) {
    // 定时维护入口只允许 scheduled() 在服务内部直接调用 Durable Object；
    // 即使外部伪造同名请求头，也不能从 workers.dev 或 Pages 访问。
    if (!new URL(request.url).pathname.startsWith('/api/')) {
      return new Response('Not found', { status:404 });
    }
    if(Date.now()<quotaBackoffUntil)return cloudQuotaResponse(pkg.version);
    const id = env.LEDGER.idFromName(PRIMARY_OBJECT);
    try{
      const ledger=env.LEDGER.get(id),url=new URL(request.url);
      if(url.pathname==='/api/market/stream'){
        if(!sameOriginRequest(request.headers.get('Origin'),request.url))return new Response('Forbidden',{status:403});
        const headers=new Headers(request.headers);
        for(const key of ['Origin','Upgrade','Connection'])headers.delete(key);
        const status=await ledger.fetch(new Request(new URL('/api/auth/status',url),{headers}));
        if(!status.ok)return Response.json({error:'暂时无法验证登录'},{status:503});
        const auth=await status.json();
        if(!auth.enabled||!auth.authenticated)return Response.json({error:'请先登录'},{status:401});
        return openMarketStream(request);
      }
      const response=await ledger.fetch(request),out=new Response(response.body,response);
      out.headers.set('X-Ledger-Backend','cloudflare');
      return out;
    }catch(error){if(!isCloudQuotaError(error))throw error;quotaBackoffUntil=Date.now()+60000;return cloudQuotaResponse(pkg.version);}
  },
  scheduled(event, env, ctx) {
    const id = env.LEDGER.idFromName(PRIMARY_OBJECT);
    const task = event.cron === '15 2 * * *' ? 'history' : 'regular';
    const request = new Request(`https://internal/__maintenance?task=${task}`, { headers:{ 'X-Asset-Tracker-Internal':'scheduler' } });
    ctx.waitUntil(env.LEDGER.get(id).fetch(request).then(response => {
      if (response.status === 503 && response.headers.has('Retry-After')) quotaBackoffUntil=Date.now()+60000;
      if (!response.ok) throw new Error(`Scheduled ${task} maintenance returned ${response.status}`);
    }).catch(error => {
      if (!isCloudQuotaError(error)) throw error;
      quotaBackoffUntil=Date.now()+60000;
    }));
  },
};
