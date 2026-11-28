// ============================================================
//  端到端接口实测（临时库 + 真实外部行情）
//  node --experimental-sqlite --no-warnings test/smoke.mjs
// ============================================================

import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { rmSync, readFileSync } from 'node:fs';

const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const TMP_DB = join(tmpdir(), `tracker-smoke-${Date.now()}.db`);
process.env.TRACKER_DB = TMP_DB;
process.env.PORT = '8899';

const { start, server } = await import('../server.js');
start(8899);
await new Promise((r) => setTimeout(r, 400));

const B = 'http://127.0.0.1:8899';
let pass = 0; let fail = 0;

// 会话 Cookie 罐：服务端只发一个 at_sess，收到就自动带上，模拟浏览器行为
let COOKIE_JAR = '';

/**
 * @param {object} [opts]
 *   cookie      显式指定要带的 Cookie；传 '' 表示「这是一台干净的新设备」
 *   keepCookie  false = 把响应里的 Set-Cookie 塞进罐子
 */
async function hit(method, path, body, opts = {}) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  const cookie = opts.cookie !== undefined ? opts.cookie : COOKIE_JAR;
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(B + path, {
    method,
    headers: Object.keys(headers).length ? headers : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  // Node 22 的 undici 提供 getSetCookie()；没有就退回单值读法
  const raw = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
  const setCookie = raw[0] || '';
  const pair = setCookie.split(';')[0];
  if (opts.keepCookie !== false && pair) COOKIE_JAR = pair;
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, setCookie, raw };
}

function check(name, cond, detail = '') {
  if (cond) { pass += 1; console.log(`  \u2713 ${name}`); }
  else { fail += 1; console.log(`  \u2717 ${name}  ${detail}`); }
}

console.log('\n【静态资源】');
{
  const r = await fetch(`${B}/`);
  const html = await r.text();
  check('首页 200', r.status === 200, `status=${r.status}`);
  check('返回 HTML', html.includes('资产追踪站'));
  const css = await fetch(`${B}/styles.css`);
  check('样式表 200', css.status === 200);
  const js = await fetch(`${B}/app.js`);
  check('脚本 200', js.status === 200);
  const etag = js.headers.get('etag');
  const [unchanged, head, worker] = await Promise.all([
    fetch(`${B}/app.js`, {headers: {'If-None-Match': etag}}),
    fetch(`${B}/app.js`, {method: 'HEAD'}),
    fetch(`${B}/sw.js`),
  ]);
  check('静态资源条件请求返回 304', !!etag && unchanged.status === 304 && await unchanged.text() === '');
  check('HEAD 使用正确的大小和缓存标识', head.status === 200 && head.headers.get('etag') === etag
    && head.headers.get('content-length') === js.headers.get('content-length') && await head.text() === '');
  check('Service Worker 检查更新时重新验证', worker.headers.get('cache-control') === 'no-cache');
}

console.log('\n【健康检查与元信息】');
{
  const h = await hit('GET', '/api/health');
  check('/api/health ok', h.data.ok === true);
  check('/api/health 带版本号', h.data.version === PKG.version, `api=${h.data.version} pkg=${PKG.version}`);
  const m = await hit('GET', '/api/meta');
  check('市场元信息含 5 个市场', (m.data.markets || []).length === 5, JSON.stringify(m.data.markets));
  check('/api/meta 带版本号', m.data.version === PKG.version, `${m.data.version}`);

  const ver = await hit('GET', '/api/version');
  const rel = ver.data.changelog || [];
  check('/api/version 可用', ver.status === 200, JSON.stringify(ver.data).slice(0, 160));
  check('版本号与 package.json 一致', ver.data.version === PKG.version, `api=${ver.data.version} pkg=${PKG.version}`);
  check('解析出多个版本条目', rel.length >= 2, `${rel.length} 条`);
  check('最新条目标记 latest', ver.data.latest?.latest === true && rel[0]?.latest === true);
  check('最新条目带日期与标签', !!ver.data.latest?.date && !!ver.data.latest?.label,
    JSON.stringify({ date: ver.data.latest?.date, label: ver.data.latest?.label }));
  check('版本条目含变更分组', (ver.data.latest?.groups || []).length > 0);
  check('分组带 key / label / tone', (ver.data.latest?.groups || []).every((g) => g.key && g.label && g.tone),
    JSON.stringify((ver.data.latest?.groups || []).map((g) => `${g.key}/${g.tone}`)));
  check('分组均有变更条目', (ver.data.latest?.groups || []).every((g) => g.items.length > 0));
  check('累计变更数已统计', ver.data.changeCount > 0, `${ver.data.changeCount}`);
  check('版本条目不含未解析占位', !rel.some((r) => r.version.includes('[') || r.label.includes('[')),
    JSON.stringify(rel.map((r) => r.version)));
  const vlatest = await hit('GET', '/api/version/latest');
  check('/api/version/latest 轻量接口', vlatest.data.version === PKG.version && vlatest.data.latest?.version === PKG.version);
  const dash = await hit('GET', '/api/dashboard?init=1');
  check('首屏聚合接口可用', dash.status === 200 && !!dash.data.overview && !!dash.data.today);
  check('首屏聚合接口包含持仓 / 定投 / 待确认', Array.isArray(dash.data.positions?.positions)
    && Array.isArray(dash.data.plans?.plans) && Array.isArray(dash.data.pending?.items));
  check('首屏初始化包含静态配置', !!dash.data.meta && !!dash.data.settings && !!dash.data.notify && !!dash.data.version);
  const [retiredRead, retiredWrite, retiredSync, walletBrief, notifyConfig] = await Promise.all([
    hit('GET', '/api/life'), hit('POST', '/api/life/events', {title:'retired'}),
    hit('POST', '/api/life/health/sync', {}), hit('GET', '/api/wallet/brief'), hit('GET', '/api/notify/config'),
  ]);
  check('生活查询、写入及健康同步接口均已移除', [retiredRead, retiredWrite, retiredSync].every(response => response.status === 404));
  check('首页账单摘要继续提供财务数据', walletBrief.status === 200 && !!walletBrief.data.summary && !Object.hasOwn(walletBrief.data,'life'));
  check('通知设置移除生活提醒', notifyConfig.status === 200 && !JSON.stringify(notifyConfig.data).includes('life_reminder'));

}

console.log('\n【示例数据 + 真实行情】');
{
  const seed = await hit('POST', '/api/demo/seed');
  check('载入示例数据', seed.status === 200 && Array.isArray(seed.data.created), JSON.stringify(seed.data));

  const q = await hit('GET', '/api/quotes?force=1');
  const quotes = q.data.quotes || [];
  check(`拉取到行情 ${quotes.length} 条`, quotes.length >= 5, JSON.stringify(q.data.refresh));

  const by = Object.fromEntries(quotes.map((x) => [`${x.market}:${x.symbol}`, x]));
  const show = (k) => {
    const x = by[k];
    return x ? `${x.price} (${x.changePct}%) src=${x.source}` : '缺失';
  };
  console.log(`    A股 600519   ${show('CN_STOCK:600519')}`);
  console.log(`    港股 00700   ${show('HK_STOCK:00700')}`);
  console.log(`    美股 AAPL    ${show('US_STOCK:AAPL')}`);
  console.log(`    基金 161725  ${show('CN_FUND:161725')}`);
  console.log(`    币 BTC       ${show('CRYPTO:BTC')}`);
  console.log(`    汇率         ${JSON.stringify(q.data.fx)}`);

  check('A 股价格 > 0', by['CN_STOCK:600519']?.price > 0, show('CN_STOCK:600519'));
  check('港股价格 > 0', by['HK_STOCK:00700']?.price > 0, show('HK_STOCK:00700'));
  check('美股价格 > 0', by['US_STOCK:AAPL']?.price > 0, show('US_STOCK:AAPL'));
  check('基金价格 > 0', by['CN_FUND:161725']?.price > 0, show('CN_FUND:161725'));
  check('币价 > 0', by['CRYPTO:BTC']?.price > 0, show('CRYPTO:BTC'));
  check('A 股名称已 GBK 正确解码', by['CN_STOCK:600519']?.name === '贵州茅台', show('CN_STOCK:600519'));
  check('基金识别为估值或官方净值', by['CN_FUND:161725']?.source != null);
  check('汇率表非空', Object.keys(q.data.fx || {}).length > 0);
}

console.log('\n【总览与持仓】');
{
  const ov = await hit('GET', '/api/overview');
  const o = ov.data;
  check('总市值 > 0', o.totalValue > 0, `totalValue=${o.totalValue}`);
  check('持仓数量 = 6', o.positionCount === 6, `positionCount=${o.positionCount}`);

  // 分布圆盘改成按「资产类别」聚合，不再按市场
  const alloc = o.allocation || [];
  check('类别分布已按资产类别聚合', alloc.length >= 4, JSON.stringify(alloc.map((a) => a.label)));
  check('类别分布每项带 key/label/color', alloc.every((a) => a.key && a.label && /^#[0-9a-f]{6}$/i.test(a.color)),
    JSON.stringify(alloc.map((a) => `${a.key}:${a.color}`)));
  check('类别分布不再含 market 字段', alloc.every((a) => a.market === undefined));
  check('类别占比合计 ≈ 100%', Math.abs(alloc.reduce((s, a) => s + a.pct, 0) - 100) < 0.4,
    `${alloc.reduce((s, a) => s + a.pct, 0).toFixed(2)}%`);
  check('示例数据识别出「消费」类别', alloc.some((a) => a.key === 'CONSUMER'), JSON.stringify(alloc.map((a) => a.key)));
  check('示例数据识别出「标普500」类别', alloc.some((a) => a.key === 'SP500'), JSON.stringify(alloc.map((a) => a.key)));
  check('示例数据识别出「BTC」类别', alloc.some((a) => a.key === 'BTC'), JSON.stringify(alloc.map((a) => a.key)));
  check('仍保留市场维度分布', (o.byMarket || []).length >= 3, `${(o.byMarket || []).length}`);
  check('categoryCount 与类别数一致', o.categoryCount === alloc.length);
  console.log(`    类别：${alloc.map((a) => `${a.label} ${a.pct}%`).join(' / ')}`);

  check('基准货币 CNY', o.base === 'CNY');
  check('浮盈 = 市值 - 成本', Math.abs(o.totalUnrealized - (o.totalValue - o.totalCost)) < 0.02,
    `${o.totalUnrealized} vs ${(o.totalValue - o.totalCost).toFixed(2)}`);
  console.log(`    市值 ${o.totalValue} / 成本 ${o.totalCost} / 浮盈 ${o.totalUnrealized} / 已实现 ${o.totalRealized} / 今日 ${o.todayPnl}`);

  const ps = await hit('GET', '/api/positions');
  const btc = (ps.data.positions || []).find((p) => p.symbol === 'BTC');
  check('BTC 已实现盈亏 = 0.05×(84778-80452)', Math.abs(btc.realized - 216.3) < 0.001, `realized=${btc.realized}`);
  check('BTC 持仓 = 0.15 - 0.05', Math.abs(btc.quantity - 0.1) < 1e-9, `qty=${btc.quantity}`);
  check('BTC 均价保持 80452（减仓不改均价）', Math.abs(btc.avgCost - 80452) < 0.001, `avg=${btc.avgCost}`);

  const mt = (ps.data.positions || []).find((p) => p.symbol === '600519');
  check('茅台加权均价 = 1215.3', Math.abs(mt.avgCost - 1215.3) < 0.001, `avg=${mt.avgCost}`);
  check('茅台已实现 = 50×(1320-1215.3)-5 = 5230', Math.abs(mt.realized - 5230) < 0.001, `realized=${mt.realized}`);
  console.log(`    茅台：持仓 ${mt.quantity} 均价 ${mt.avgCost} 已实现 ${mt.realized} 浮盈 ${mt.unrealizedBase}`);

  // 需求 1：持仓里要能看到「我的投入金额」
  check('持仓带投入金额 costBase', mt.costBase > 0, `costBase=${mt.costBase}`);
  check('投入金额 = 剩余份额 × 均价', Math.abs(mt.costBase - mt.quantity * mt.avgCost) < 0.05,
    `${mt.costBase} vs ${(mt.quantity * mt.avgCost).toFixed(2)}`);
  check('持仓带资产类别字段', !!mt.category && !!mt.categoryLabel && /^#[0-9a-f]{6}$/i.test(mt.categoryColor),
    `${mt.category}/${mt.categoryLabel}`);

  // 需求 2：取价状态是动态的，能区分「估值 / 净值已出 / 收盘价固定 / 实时」
  const STATES = ['LIVE', 'ESTIMATE', 'SETTLED', 'INTRADAY', 'FIXED'];
  check('持仓带取价状态', STATES.includes(mt.priceState), `${mt.priceState}`);
  check('取价状态带中文文案', !!mt.priceStateText, `${mt.priceStateText}`);
  check('BTC 取价状态为「实时」', btc.priceState === 'LIVE', `${btc.priceState}`);
  check('加密货币结算为实时确认', btc.settleDays === 0 && btc.settleText === '实时确认', `${btc.settleText}`);
  check('QDII 不会再被标成「盘中穿透」', (() => {
    const q = (ps.data.positions || []).find((p) => p.symbol === '161125');
    // QDII 官方净值 T+2 延迟，取价状态只会在三种里：净值已出(SETTLED) /
    // 用基准指数估算(QDII_ESTIMATE) / 识别不到指数退回官方(FIXED)。
    // 三种都不能是境内基金的 INTRADAY/ESTIMATE。
    return q && q.isQdii === true && ['FIXED', 'SETTLED', 'QDII_ESTIMATE'].includes(q.priceState);
  })(), JSON.stringify((ps.data.positions || []).find((p) => p.symbol === '161125')?.priceState));
}

console.log('\n【取价状态 · 资产类别】');
{
  const t = await hit('GET', '/api/today');
  const items = t.data.items || [];
  check('今日明细每项带取价状态', items.length > 0 && items.every((i) => !!i.priceState && !!i.priceStateText));
  check('今日明细每项带份额状态', items.every((i) => typeof i.shareText === 'string'));
  check('今日明细每项带资产类别', items.every((i) => !!i.category && !!i.categoryLabel));

  const groups = t.data.byMarket || [];
  check('分组带状态明细 states', groups.length > 0 && groups.every((g) => Array.isArray(g.states) && g.states.length > 0),
    JSON.stringify(groups.map((g) => `${g.label}:${(g.states || []).length}`)));
  check('分组状态明细金额自洽', groups.every((g) => {
    const s = (g.states || []).reduce((a, x) => a + x.value, 0);
    return Math.abs(s - g.value) < 0.05;
  }));

  const mm = await hit('GET', '/api/meta');
  check('/api/meta 下发类别字典', (mm.data.categories || []).length >= 10, `${(mm.data.categories || []).length}`);
  check('/api/meta 下发取价状态字典', (mm.data.priceStates || []).length === 7, `${(mm.data.priceStates || []).length}`);

  const as = await hit('GET', '/api/assets');
  const list = as.data.assets || [];
  check('标的列表返回解析后的类别', list.length > 0
    && list.every((a) => !!a.categoryLabel && /^#[0-9a-f]{6}$/i.test(a.categoryColor)));

  // 手动改类别 → 生效 → 还原；空值回到自动推断
  const target = list.find((a) => a.symbol === '161725');
  const before = target.category;
  await hit('PATCH', `/api/assets/${target.id}`, { category: 'DIVIDEND' });
  const mid = (await hit('GET', '/api/assets')).data.assets.find((a) => a.id === target.id);
  check('手动指定类别生效', mid.category === 'DIVIDEND' && mid.categoryManual === 'DIVIDEND', `${mid.category}`);
  await hit('PATCH', `/api/assets/${target.id}`, { category: '' });
  const after = (await hit('GET', '/api/assets')).data.assets.find((a) => a.id === target.id);
  check('清空后恢复自动推断', after.category === before && after.categoryManual === null, `${after.category}`);
  const badCat = await hit('PATCH', `/api/assets/${target.id}`, { category: 'NOT_A_CATEGORY' });
  check('非法类别被拒绝', badCat.status === 400, `${badCat.status}`);
}

console.log('\n【标的详情与历史】');
{
  const ps = await hit('GET', '/api/positions');
  const id = (ps.data.positions || []).find((p) => p.symbol === '161725').assetId;
  const d = await hit('GET', `/api/positions/${id}`);
  check('详情返回持仓', !!d.data.position);
  check('详情返回流水 2 笔', (d.data.transactions || []).length === 2, `${d.data.transactions?.length}`);
  check('基金历史净值有数据', (d.data.history || []).length > 5, `${d.data.history?.length} 条`);
  const h = await hit('GET', `/api/quotes/history?market=CN_FUND&symbol=161725`);
  check('历史净值接口可用', (h.data.points || []).length > 5, `${h.data.points?.length}`);
}

console.log('\n【定投引擎】');
{
  const list = await hit('GET', '/api/dca');
  const plans = list.data.plans || [];
  check('示例含 2 个定投计划', plans.length === 2, `${plans.length}`);
  const active = plans.find((p) => p.status === 'ACTIVE');
  const paused = plans.find((p) => p.status === 'PAUSED');
  check('存在进行中的计划', !!active);
  check('存在已暂停的计划', !!paused);
  check('计划带下次执行时间', !!active.next_run_at, `${active.next_run_at}`);
  check('定投统计已计算', active.stats && typeof active.stats.invested === 'number');

  const run = await hit('POST', `/api/dca/${active.id}/run`);
  // 场外基金当天官方净值还没出，手动执行会挂「待确定」（绝不能用盘中估值顶账），
  // 等官方净值公布后自动补份额 —— 这才是正确行为。
  check('手动执行返回合法状态（净值未出则待确定）',
    run.data.result && ['SUCCESS', 'AWAITING_NAV', 'SKIPPED', 'DEFERRED'].includes(run.data.result.status),
    JSON.stringify(run.data.result));
  console.log(`    执行结果：${run.data.result?.message}`);

  const after = await hit('GET', `/api/dca/${active.id}/history`);
  check('执行历史有记录', (after.data.executions || []).length >= 1);

  const pause = await hit('POST', `/api/dca/${active.id}/pause`);
  check('暂停成功', pause.data.plan.status === 'PAUSED');
  const resume = await hit('POST', `/api/dca/${active.id}/resume`);
  check('恢复成功', resume.data.plan.status === 'ACTIVE');

  const due = await hit('POST', '/api/dca/run-due');
  check('调度器跑通', Array.isArray(due.data.results));
  check('调度结果逐期带上期次日期',
    due.data.results.every((r) => r.status === 'ENDED' || typeof r.date === 'string'),
    JSON.stringify(due.data.results).slice(0, 160));
  check('已入账的期次不再重复执行（无 SUCCESS 复跑）',
    !due.data.results.some(r => r.planId===active.id && r.status==='SUCCESS'
      && (after.data.executions || []).some(e=>e.status==='SUCCESS'&&e.planned_date===r.date)),
    JSON.stringify(due.data.results.map((r) => r.message)).slice(0, 200));
}

console.log('\n【待确认份额 / 待确定期次】');
{
  const p = await hit('GET', '/api/pending');
  check('待确认接口可用', p.status === 200);
  check('待确认接口保留原有 items', Array.isArray(p.data.items));
  check('待确认接口新增 awaiting 待确定清单', Array.isArray(p.data.awaiting),
    JSON.stringify(p.data.awaiting).slice(0, 120));

  const d = await hit('GET', '/api/dca');
  const one = (d.data.plans || [])[0];
  check('计划对象带暂停生效日字段', 'paused_at' in one,
    JSON.stringify(Object.keys(one || {})).slice(0, 200));
  check('计划统计区分待确定状态',
    !!one.stats && 'AWAITING_NAV' in (one.stats.counts || {}),
    JSON.stringify(one.stats?.counts));

  const s = await hit('GET', '/api/dca/summary');
  check('定投汇总含已核验市场日历',s.data.tradingCalendars?.length === 4);
  check('美股日历已覆盖2028',s.data.tradingCalendars?.find(c=>c.market==='US_STOCK')?.years.includes(2028));
  check('港股日历已覆盖2027',s.data.tradingCalendars?.find(c=>c.market==='HK_STOCK')?.years.includes(2027));
  check('内地未猜2027日期',!s.data.tradingCalendars?.find(c=>c.market==='CN_FUND')?.years.includes(2027));
  check('汇总给出待确定期数与金额',
    Number.isFinite(s.data.awaitingCount) && Number.isFinite(s.data.awaitingAmount),
    JSON.stringify({ n: s.data.awaitingCount, amt: s.data.awaitingAmount }));
  check('汇总给出今日待确定期数', Number.isFinite(s.data.todayAwaiting));
  check('汇总内联待确定明细', Array.isArray(s.data.awaiting));
  check('待确定明细字段完整',
    s.data.awaiting.every((x) => x.date && x.planId && Number.isFinite(x.amount)),
    JSON.stringify(s.data.awaiting).slice(0, 160));
}

console.log('\n【定投金额变更 · 投额统计】');
{
  const list = await hit('GET', '/api/dca');
  const active = (list.data.plans || []).find((p) => p.status === 'ACTIVE');
  const id = active.id;

  const initials = await hit('GET', `/api/dca/${id}/amounts`);
  check('金额变更接口可用', initials.status === 200 && Array.isArray(initials.data.changes),
    JSON.stringify(initials.data).slice(0, 120));
  check('初始没有变更记录', initials.data.changes.length === 0);
  check('带基础金额与当前金额',
    Number.isFinite(initials.data.baseAmount) && Number.isFinite(initials.data.currentAmount));

  const add = await hit('POST', `/api/dca/${id}/amounts`, { effectiveFrom: '2099-01-01', amount: 1234, note: '接口测试' });
  check('新增金额变更成功', add.status === 200 && add.data.changes.length === 1,
    JSON.stringify(add.data).slice(0, 160));
  check('生效日在远期 → 不改动当前金额',
    Number(add.data.plan.amount) === Number(initials.data.currentAmount));
  check('计划对象内联带上变更记录', (add.data.plan.amountChanges || []).length === 1);

  const chgId = add.data.changes[0].id;
  const del = await hit('DELETE', `/api/dca/${id}/amounts/${chgId}`);
  check('删除金额变更成功', del.status === 200 && del.data.changes.length === 0);

  check('金额为 0 被拒绝',
    (await hit('POST', `/api/dca/${id}/amounts`, { effectiveFrom: '2099-01-01', amount: 0 })).status === 400);
  check('生效日格式错误被拒绝',
    (await hit('POST', `/api/dca/${id}/amounts`, { effectiveFrom: '2099/01/01', amount: 100 })).status === 400);
  check('不存在的计划报 404', (await hit('GET', '/api/dca/999999/amounts')).status === 404);

  const sum = await hit('GET', '/api/dca/summary');
  check('汇总带今日 / 本月 / 本年投额',
    ['todayAmount', 'monthAmount', 'yearAmount'].every((k) => Number.isFinite(sum.data[k])),
    JSON.stringify({ t: sum.data.todayAmount, m: sum.data.monthAmount, y: sum.data.yearAmount }));
  check('本年投额 ≥ 本月投额 ≥ 今日投额',
    sum.data.yearAmount >= sum.data.monthAmount && sum.data.monthAmount >= sum.data.todayAmount);
  check('本年标签是自然年', sum.data.yearLabel === String(new Date().getFullYear()), `${sum.data.yearLabel}`);
  check('本月标签是 YYYY-MM', sum.data.monthLabel === new Date().toISOString().slice(0, 7), `${sum.data.monthLabel}`);
}

console.log('\n【交易录入】');
{
  const ps = await hit('GET', '/api/positions');
  const id = (ps.data.positions || []).find((p) => p.symbol === 'AAPL').assetId;
  const buy = await hit('POST', '/api/transactions', {
    assetId: id, type: 'BUY', quantity: 10, price: 320, fee: 1, tradeDate: '2026-09-10', note: '接口测试',
  });
  check('加仓成功', buy.status === 200 && buy.data.transaction?.id > 0, JSON.stringify(buy.data));

  const oversell = await hit('POST', '/api/transactions', {
    assetId: id, type: 'SELL', quantity: 99999, price: 320,
  });
  check('超卖被拒绝', oversell.status === 400, JSON.stringify(oversell.data));

  const del = await hit('DELETE', `/api/transactions/${buy.data.transaction.id}`);
  check('删除流水成功', del.status === 200);

  const tx = await hit('GET', '/api/transactions?limit=50');
  check('流水列表带标的名称', !!tx.data.transactions?.[0]?.asset_name, JSON.stringify(tx.data.transactions?.[0]));
}

console.log('\n【交易分页】');
{
  const p1 = await hit('GET', '/api/transactions?limit=5&offset=0');
  check('分页返回总数 total', Number.isFinite(p1.data.total) && p1.data.total > 0, JSON.stringify({ total: p1.data.total }));
  check('回显 limit / offset', p1.data.limit === 5 && p1.data.offset === 0);
  check('每页条数受 limit 约束', (p1.data.transactions || []).length <= 5);
  check('还有下一页时 hasMore 为真', p1.data.hasMore === (p1.data.total > 5));

  const p2 = await hit('GET', '/api/transactions?limit=5&offset=5');
  check('第二页与第一页不重叠',
    (p2.data.transactions || [])[0]?.id !== (p1.data.transactions || [])[0]?.id,
    `${p1.data.transactions?.[0]?.id} vs ${p2.data.transactions?.[0]?.id}`);

  const all = await hit('GET', '/api/transactions?limit=2000');
  check('一次拉全：条数等于 total 且 hasMore 为假',
    (all.data.transactions || []).length === all.data.total && all.data.hasMore === false,
    `${(all.data.transactions || []).length}/${all.data.total}`);
  check('limit 有上限保护（超大便被夹到 2000）',
    (await hit('GET', '/api/transactions?limit=999999')).data.limit === 2000);
  check('负 offset 被夹到 0',
    (await hit('GET', '/api/transactions?offset=-5')).data.offset === 0);
}

console.log('\n【持仓校正】');
{
  const ps = await hit('GET', '/api/positions');
  const p = (ps.data.positions || []).find((x) => x.symbol === 'AAPL');
  const before = { q: p.quantity, c: p.cost };

  const r = await hit('POST', `/api/positions/${p.assetId}/correct`, {
    quantity: 42, cost: 1234.5, note: '跟券商对不上，校正',
  });
  check('校正接口成功', r.status === 200, JSON.stringify(r.data).slice(0, 160));
  check('返回校正前后对照',
    Math.abs(r.data.before.quantity - before.q) < 1e-6 && Math.abs(r.data.after.quantity - 42) < 1e-6,
    JSON.stringify(r.data));
  check('生成的是 ADJUST 流水',
    r.data.transaction.type === 'ADJUST' && r.data.transaction.typeText === '持仓校正');

  const ps2 = await hit('GET', '/api/positions');
  const p2 = ps2.data.positions.find((x) => x.assetId === p.assetId);
  check('份额对齐实际值', Math.abs(p2.quantity - 42) < 1e-6, `${p2.quantity}`);
  check('成本对齐实际值', Math.abs(p2.cost - 1234.5) < 1e-6, `${p2.cost}`);
  check('均价由份额与成本反推', Math.abs(p2.avgCost - 1234.5 / 42) < 1e-6, `${p2.avgCost}`);
  check('校正不产生已实现盈亏', Math.abs(p2.realized) < 1e-6, `${p2.realized}`);

  const txs = await hit('GET', '/api/transactions?limit=5');
  check('校正流水出现在流水列表里（可追溯）',
    (txs.data.transactions || []).some((t) => t.type === 'ADJUST' && t.typeText === '持仓校正'));

  check('有份额却不给成本被拒绝',
    (await hit('POST', `/api/positions/${p.assetId}/correct`, { quantity: 10, cost: 0 })).status === 400);
  check('不存在的标的报 404',
    (await hit('POST', '/api/positions/999999/correct', { quantity: 1, cost: 1 })).status === 404);

  check('删除校正流水成功', (await hit('DELETE', `/api/transactions/${r.data.transaction.id}`)).status === 200);
  const ps3 = await hit('GET', '/api/positions');
  const p3 = ps3.data.positions.find((x) => x.assetId === p.assetId);
  check('删掉校正后回到校正前的账面',
    Math.abs(p3.quantity - before.q) < 1e-6 && Math.abs(p3.cost - before.c) < 1e-6,
    `${p3.quantity}/${p3.cost} vs ${before.q}/${before.c}`);
}

console.log('\n【导入 / 导出】');
{
  const tpl = await fetch(`${B}/api/import/positions/template`);
  const csv = await tpl.text();
  const bytes = Buffer.from(await (await fetch(`${B}/api/import/positions/template`)).arrayBuffer());
  check('持仓模板可下载', tpl.status === 200 && csv.includes('market,symbol'));
  check('模板带 UTF-8 BOM 兼容 Excel', bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF,
    `首字节 ${bytes[0].toString(16)} ${bytes[1].toString(16)} ${bytes[2].toString(16)}`);

  const pre = await hit('POST', '/api/import/positions', { csv, dryRun: true, mode: 'merge' });
  check('dryRun 预览返回结果', pre.data.dryRun === true && pre.data.total === 5, JSON.stringify({ total: pre.data.total, valid: pre.data.valid }));
  check('dryRun 给出合并警告', (pre.data.warnings || []).length > 0);

  const bad = await hit('POST', '/api/import/positions', {
    csv: 'market,symbol,quantity,avgCost\nCN_STOCK,600519,-3,10\nCN_STOCK,600519,10,abc\n',
    dryRun: true,
  });
  check('脏数据被拦截', bad.data.invalid === 2, JSON.stringify(bad.data.errors));

  const dcaTpl = await fetch(`${B}/api/import/dca/template`);
  const dcaCsv = await dcaTpl.text();
  const dcaPre = await hit('POST', '/api/import/dca', { csv: dcaCsv, dryRun: true });
  check('定投模板校验通过', dcaPre.data.invalid === 0 && dcaPre.data.valid === 3, JSON.stringify(dcaPre.data.errors));

  const backup = await hit('GET', '/api/export/backup');
  check('备份可导出', backup.data.format === 'asset-tracker-backup');
  check('备份含流水', (backup.data.tables.transactions || []).length > 0);
}

console.log('\n【搜索 / 设置 / 示例清理】');
{
  const s = await hit('GET', '/api/search?q=茅台');
  const rs = s.data.results || [];
  check('搜索返回结果', rs.length > 0, `${rs.length} 条`);
  check('搜索结果名称已解码（无 \\uXXXX 残留）', rs.every((r) => !/\\u[0-9a-fA-F]{4}/.test(r.name)),
    JSON.stringify(rs.map((r) => r.name)));
  console.log(`    搜索「茅台」：${rs.slice(0, 4).map((r) => `${r.name}(${r.symbol}/${r.market})`).join('、')}`);

  const s2 = await hit('GET', '/api/search?q=161725');
  check('可搜到基金', (s2.data.results || []).some((r) => r.market === 'CN_FUND'), JSON.stringify(s2.data.results?.slice(0, 3)));

  // 基准货币按需求锁定为人民币：任何试图改成别的币种都应被拒绝
  const set1 = await hit('PUT', '/api/settings', { base_currency: 'USD' });
  check('基准货币锁定为 CNY（改 USD 被拒）', set1.status === 400, `status=${set1.status}`);
  const ovUsd = await hit('GET', '/api/overview');
  check('总览基准始终为 CNY', ovUsd.data.base === 'CNY', ovUsd.data.base);

  const badSet = await hit('PUT', '/api/settings', { base_currency: 'JPY' });
  check('非法货币被拒绝', badSet.status === 400);

  const assetCountBeforeClear = (await hit('GET', '/api/assets')).data.assets.length;
  const unconfirmedClear = await hit('POST', '/api/demo/clear');
  check('未明确确认时不清理示例账本', unconfirmedClear.status === 400);
  check('拒绝清理后数据保留', (await hit('GET', '/api/assets')).data.assets.length === assetCountBeforeClear);
  const clear = await hit('POST', '/api/demo/clear', {confirm:'CLEAR_ALL_DATA'});
  check('清空数据成功', clear.data.cleared === true);
  const after = await hit('GET', '/api/assets');
  check('清空后标的为 0', after.data.assets.length === 0, JSON.stringify(after.data));
  const nonDemoClear = await hit('POST', '/api/demo/clear', {confirm:'CLEAR_ALL_DATA'});
  check('非示例模式禁止清理账本', nonDemoClear.status === 400);
}

console.log('\n【登录保护】');
{
  // 放在最后跑：这一段会把密码保护打开，之前的用例都需要免密环境
  const ANON = { cookie: '' };   // 模拟一台「干净的新设备」
  COOKIE_JAR = '';

  const st0 = await hit('GET', '/api/auth/status');
  check('默认未开启密码保护', st0.data.enabled === false, JSON.stringify(st0.data));
  check('未开启时视为本人登录', st0.data.authenticated === true);
  check('未开启时业务接口可直接访问', (await hit('GET', '/api/positions')).status === 200);

  const set = await hit('POST', '/api/auth/password', { password: 'test-1234' });
  check('设置密码成功且即时开启保护', set.status === 200 && set.data.auth.enabled === true,
    JSON.stringify(set.data));
  check('设置密码后下发会话 Cookie', /at_sess=/.test(set.setCookie), set.setCookie);

  const st1 = await hit('GET', '/api/auth/status');
  check('状态变为已开启', st1.data.enabled === true);
  check('设完密码当前会话仍在线（不会被自己踢出去）', st1.data.authenticated === true);

  // ---- 未登录一律挡住 ----
  check('未登录访问持仓 → 401', (await hit('GET', '/api/positions', null, ANON)).status === 401);
  check('未登录访问加仓建议 → 401', (await hit('GET', '/api/advice', null, ANON)).status === 401);
  check('未登录不能更新加仓分析 → 401', (await hit('GET', '/api/advice?asset=1&refresh=1', null, ANON)).status === 401);
  check('401 带 UNAUTHENTICATED 标记',
    (await hit('GET', '/api/positions', null, ANON)).data.code === 'UNAUTHENTICATED');
  check('未登录访问总览 → 401', (await hit('GET', '/api/overview', null, ANON)).status === 401);
  check('未登录访问全量备份 → 401', (await hit('GET', '/api/export/backup', null, ANON)).status === 401);
  check('未登录访问 CSV 导出 → 401（不走路由表也不能漏）',
    (await hit('GET', '/api/export/positions.csv', null, ANON)).status === 401);
  check('未登录不能改密码 → 401',
    (await hit('POST', '/api/auth/password', { password: 'hack-1234' }, ANON)).status === 401);
  check('未登录不能关闭保护 → 401',
    (await hit('POST', '/api/auth/disable', { password: 'test-1234' }, ANON)).status === 401);
  check('探活接口仍放行', (await hit('GET', '/api/health', null, ANON)).status === 200);
  check('登录页所需的版本接口仍放行', (await hit('GET', '/api/version/latest', null, ANON)).status === 200);

  // ---- 登录 ----
  check('密码错误 → 401', (await hit('POST', '/api/auth/login', { password: 'nope' }, ANON)).status === 401);
  const right = await hit('POST', '/api/auth/login', { password: 'test-1234', remember: true }, ANON);
  check('密码正确 → 200', right.status === 200, JSON.stringify(right.data));
  const cookie = right.setCookie.split(';')[0];
  check('登录下发会话 Cookie', /at_sess=/.test(cookie), cookie);
  check('勾选「记住我」→ Cookie 带 Max-Age（重启浏览器仍在线）',
    /Max-Age=\d+/.test(right.setCookie), right.setCookie);
  check('带上会话 Cookie 即可访问持仓',
    (await hit('GET', '/api/positions', null, { cookie, keepCookie: false })).status === 200);

  const noRemember = await hit('POST', '/api/auth/login', { password: 'test-1234', remember: false }, ANON);
  check('不勾「记住我」→ 不带 Max-Age（关掉浏览器即登出）',
    !/Max-Age/.test(noRemember.setCookie), noRemember.setCookie);

  const tampered = `${cookie}tampered`;
  check('篡改签名令牌无效 → 401',
    (await hit('GET', '/api/positions', null, { cookie: tampered, keepCookie: false })).status === 401);

  // ---- 脱敏：口令哈希与会话密钥绝不能出现在任何响应里 ----
  const meta = await hit('GET', '/api/meta');
  check('/api/meta 不泄漏口令哈希', !JSON.stringify(meta.data).includes('auth_password_hash'));
  check('/api/meta 不泄漏会话签名密钥', !JSON.stringify(meta.data).includes('auth_secret'));
  check('/api/meta 不泄漏 scrypt 哈希串', !JSON.stringify(meta.data).includes('scrypt$'));
  check('/api/settings 不泄漏敏感项', !JSON.stringify((await hit('GET', '/api/settings')).data).includes('scrypt$'));
  const bk = await hit('GET', '/api/export/backup');
  const settingsRows = (bk.data.tables?.settings || []);
  check('备份保留口令哈希（恢复后密码不丢）', settingsRows.some((r) => r.key === 'auth_password_hash'));
  check('备份剔除会话签名密钥', !settingsRows.some((r) => r.key === 'auth_secret'));
  check('备份纳入定投金额变更表', Array.isArray(bk.data.tables?.dca_amount_changes));

  // ---- 改密码 ----
  check('换密码时原密码错误被拒',
    (await hit('POST', '/api/auth/password', { password: 'new-1234', oldPassword: 'wrong' }, { cookie, keepCookie: false })).status === 400);
  const chg = await hit('POST', '/api/auth/password', { password: 'new-1234', oldPassword: 'test-1234' }, { cookie, keepCookie: false });
  check('带正确原密码可改密码', chg.status === 200, JSON.stringify(chg.data));
  check('改密码后旧密码失效',
    (await hit('POST', '/api/auth/login', { password: 'test-1234' }, ANON)).status === 401);
  check('新密码可登录',
    (await hit('POST', '/api/auth/login', { password: 'new-1234' }, ANON)).status === 200);
  check('太短的密码被拒',
    (await hit('POST', '/api/auth/password', { password: 'ab' })).status === 400);

  // ---- 登出 & 关闭 ----
  const out = await hit('POST', '/api/auth/logout');
  check('登出清除本机会话 Cookie',
    /at_sess=;/.test(out.setCookie) || /Max-Age=0/.test(out.setCookie), out.setCookie);
  COOKIE_JAR = '';
  check('登出后（不带 Cookie）无法访问',
    (await hit('GET', '/api/positions', null, { cookie: '', keepCookie: false })).status === 401);
  // 改密码会轮换签名密钥 → 变更前签发的所有票据（含上面那张）一并作废
  check('改密码作废所有旧会话票据',
    (await hit('GET', '/api/positions', null, { cookie, keepCookie: false })).status === 401);

  const login2 = await hit('POST', '/api/auth/login', { password: 'new-1234' }, ANON);
  const cookie2 = login2.setCookie.split(';')[0];
  const off = await hit('POST', '/api/auth/disable', { password: 'new-1234' }, { cookie: cookie2, keepCookie: false });
  check('可关闭密码保护', off.status === 200 && off.data.auth.enabled === false, JSON.stringify(off.data));
  check('关闭后新设备恢复可访问', (await hit('GET', '/api/positions', null, ANON)).status === 200);

  // ---- 关闭之后要能重新开启 ----
  // 保护关着时任何人本就能看全部数据，所以这里不该再要旧密码；
  // 否则界面在「未开启」态只渲染「新密码 + 确认密码」，用户会被彻底锁在门外。
  const stOff = await hit('GET', '/api/auth/status', null, ANON);
  check('关闭后仍记得设过密码', stOff.data.enabled === false && stOff.data.hasPassword === true, JSON.stringify(stOff.data));
  const reopen = await hit('POST', '/api/auth/password', { password: 'again-1234' }, ANON);
  check('关闭状态下不带旧密码即可重新开启', reopen.status === 200 && reopen.data.auth.enabled === true, JSON.stringify(reopen.data));
  check('重新开启后立刻恢复拦截',
    (await hit('GET', '/api/positions', null, ANON)).status === 401);
  check('重新开启后新密码可登录',
    (await hit('POST', '/api/auth/login', { password: 'again-1234' }, ANON)).status === 200);
  // 收尾：关回去，别把状态留给下一个进程
  const c4 = (await hit('POST', '/api/auth/login', { password: 'again-1234' }, ANON)).setCookie.split(';')[0];
  check('收尾：再次关闭保护',
    (await hit('POST', '/api/auth/disable', { password: 'again-1234' }, { cookie: c4, keepCookie: false })).status === 200);
  COOKIE_JAR = '';
}

console.log(`\n${'─'.repeat(52)}`);
console.log(`  接口实测：通过 ${pass} 项，失败 ${fail} 项`);
console.log(`${'─'.repeat(52)}\n`);

server.close();
setTimeout(() => {
  try {
    for (const f of [TMP_DB, `${TMP_DB}-wal`, `${TMP_DB}-shm`]) rmSync(f, { force: true });
  } catch { /* ignore */ }
  process.exit(fail ? 1 : 0);
}, 300);
