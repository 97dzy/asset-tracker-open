/* ============================================================
   资产追踪站 · 前端（原生 JS，零依赖）
   涨 = 红，跌 = 绿
   ============================================================ */

import {createFrameMeter} from './frame-meter.js?v=interaction-1';
import {patchQuoteDom} from './quote-dom.js?v=experience-detail-20261128-1';
const $ = (sel, el = document) => el.querySelector(sel);
const root = $('#root');
const modalRoot = $('#modal-root');
const toastRoot = $('#toast-root');
let assetSearchController=null,assetSearchModule=null;
function mountAssetSearch(){
  const input=document.getElementById('a-symbol');if(!input||S.modal?.name!=='asset'||S.assetForm?.mode==='edit')return;
  (assetSearchModule||=import('./instrument-search.js?v=global-agent-20261115-2')).then(({attachInstrumentSearch})=>{
    if(S.modal?.name!=='asset'||document.getElementById('a-symbol')!==input||!input.isConnected)return;
    assetSearchController?.destroy();assetSearchController=attachInstrumentSearch(input,{api,market:()=>S.assetForm.market,local:()=>S.assets||[],allowedMarkets:MARKET_ORDER,onPick:item=>{
      if(S.modal?.name!=='asset')return;Object.assign(S.assetForm,{market:item.market,symbol:item.symbol,name:item.name,currency:item.currency||''});S.searchResults=null;renderModal();document.getElementById('a-name')?.focus();
    }});
  }).catch(()=>{assetSearchModule=null;});
}

const CUR_SYM = { CNY: '¥', USD: '$', HKD: 'HK$' };
const MARKET_COLOR = {
  CN_STOCK: '#4a8fd4', CN_FUND: '#4db6a0', HK_STOCK: '#8b7fd4', US_STOCK: '#e0a03f', CRYPTO: '#d97ba8',
};
const MARKET_LABEL = {
  CN_STOCK: 'A 股', CN_FUND: '公募基金', HK_STOCK: '港股', US_STOCK: '美股', CRYPTO: '加密货币',
};
const MARKET_ORDER = ['CN_STOCK', 'CN_FUND', 'HK_STOCK', 'US_STOCK', 'CRYPTO'];

// ------------------------------------------------------------
//  全局状态
// ------------------------------------------------------------
const S = {
  tab: typeof URLSearchParams==='function'&&typeof location!=='undefined'&&new URLSearchParams(location.search).has('agent_code')?'settings':'overview',
  booted: false,
  loading: false,
  dashboardRequest: 0,
  dashboardApplied: 0,
  err: null,
  overview: null,
  today: null,
  pending: null,
  dcaSummary: null,
  version: null,
  meta: null,
  positions: [],
  posQuery: '',
  posSort: { key: null, dir: -1 },   // 持仓表排序：key=null 保持默认顺序；数值列首次点降序、名称列升序
  wallet: null,           // 我的资产月度快照（/api/wallet，懒加载缓存）
  walletMonth: null,      // 钱包展示月份（'YYYY-MM'，null = 当月）
  benchmarkFailed: false,

  apiTokenState: null,    // 设置页令牌状态（懒加载缓存）
  apiTokenNew: '',        // 刚生成的令牌明文，仅本次显示
  plans: [],
  transactions: [],
  txTotal: 0,
  txHasMore: false,
  txLimit: 100,
  txBusy: false,
  txErr: null,
  txLoading: false,
  txRequest: 0,
  assetsErr: null,
  assets: [],
  settings: {},
  base: 'CNY',
  detail: null,
  detailLoading: false,
  detailRequest: 0,
  refreshing: false,
  apiLatency: null,
  lastTick: null,
  modal: null,
  toastSeq: 0,
  notice: null,
  trade: null,
  entry: { text:'', result:null, err:'', busy:false },
  planForm: null,
  planAmount: null,
  correct: null,
  assetForm: null,
  auth: null,
  sessionEpoch: 0,
  login: { password: '', remember: true, busy: false, err: null },
  imp: { kind: 'positions', csv: '', preview: null, mode: 'merge', busy: false, err: null },
  // 通知中心：config/channels/types 来自 /api/notify/config（密钥是掩码），
  // draft 保存「正在输入」的渠道字段值，避免自动刷新重渲染把输入洗掉
  notify: null,
  notifyDraft: {},
  notifyLog: null,
  hist: { points: null, loading: false, key: null, request: 0, err: null },
  curve: { points:null, loading:false, loadedAt:0, retryAt:0, error:false, refreshQueued:false },
  cal: { month: null, data: null, loading: false, openDate: null, request: 0, requestedMonth: null, err: null },
  calOpen: false,
  moreOpen: false,          // 手机端底部「更多」面板
  review: { month: null, mode: 'monthly', data: null, loading: false, err: null, request: 0, loadedAt: 0 },
  budget: { data: null, loading: false, err: null, request: 0, loadedAt: 0, draft: null, saving: false },
};

// ============================================================
//  视口判定：手机 / 桌面 两套排版
//    · 用 matchMedia 而不是 UA —— iPad、折叠屏展开后也按宽度走，更符合直觉
//    · 视口跨过断点（转屏 / 拖窗口）时重渲染一次，排版即时跟上
// ============================================================
const MQ_MOBILE = typeof matchMedia === 'function' ? matchMedia('(max-width: 720px)') : null;
function layoutPreference() {
  try { return localStorage.getItem('tracker.layout.v1') === 'desktop' ? 'desktop' : 'auto'; }
  catch { return 'auto'; }
}
function applyLayoutPreference() {
  document.documentElement.dataset.layout = layoutPreference();
}
applyLayoutPreference();
function isMobile() { return layoutPreference() !== 'desktop' && !!(MQ_MOBILE && MQ_MOBILE.matches); }
if (MQ_MOBILE) {
  const onViewportFlip = () => {
    S.moreOpen = false;   // 面板是手机端专属，跨断点直接收起，免得留一层遮罩
    render();
  };
  if (MQ_MOBILE.addEventListener) MQ_MOBILE.addEventListener('change', onViewportFlip);
  else if (MQ_MOBILE.addListener) MQ_MOBILE.addListener(onViewportFlip);
}

// 取价状态（动态）→ 标签样式与说明
// 注意与「取价模式」的区别：模式是资产规则（长期不变），状态是这条报价此刻的实况。
// 场外基金盘中是「盘中估值」、收盘前是上一交易日净值、当晚官方净值出来后是「净值已出」。
const PRICE_STATE_META = {
  LIVE: { label: '实时', cls: 'live', tip: '7×24 实时报价，价格与收益持续跳动' },
  LIVE_STALE: { label: '报价中断', cls: 'warn', tip: '7×24 品种，但已经一段时间没抓到新价，显示的是最后一次抓到的价格（不是此刻的实时价）' },
  ESTIMATE: { label: '盘中估值', cls: 'intraday', tip: '交易时段内的估算净值，仅供参考；官方正式净值一般当晚才公布' },
  SETTLED: { label: '净值已出', cls: 'settled', tip: '今日官方净值已公布、申购份额已确认，显示的是当日最终净值，今天不再变动' },
  QDII_ESTIMATE: { label: '估算净值', cls: 'intraday', tip: '官方净值 T+2 尚未公布，按基准指数最新涨跌估算，仅供参考' },
  INTRADAY: { label: '盘中穿透', cls: 'intraday', tip: '交易时段内穿透显示实时价，收盘后停在收盘价' },
  FIXED: { label: '收盘价固定', cls: 'fixed', tip: '非交易时段或跨境品种，只取最近一次收盘数据，白天不会跳动' },
};

/** 统一的状态标签：key / label / tip 均可覆盖，缺省回落「盘中穿透」 */
function stateTag(key, label, tip) {
  const m = PRICE_STATE_META[key] || PRICE_STATE_META.INTRADAY;
  return `<span class="tag mode ${m.cls}" title="${esc(tip || m.tip)}">${esc(label || m.label)}</span>`;
}

function priceStateTag(p) {
  return stateTag(p.priceState, p.priceStateText, p.priceStateTip);
}

/** 份额确认状态标签（和取价状态是两件事，分开显示才不歧义） */
function shareTag(p, { compact = false } = {}) {
  if (!p.shareText) return '';
  if (p.sharePending) {
    return `<span class="tag warn" title="有申购份额尚未确认，暂不计入持仓">${compact ? '待确认' : esc(p.shareText)}</span>`;
  }
  return `<span class="tag mint" title="申购份额已到账，账实相符">${compact ? '已确认' : esc(p.shareText)}</span>`;
}

// ------------------------------------------------------------
//  工具
// ------------------------------------------------------------
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** 加载态：转圈 + 可选文案 */
function spin(text = '') {
  return `<div class="loading"><span class="spinner"></span>${text ? `<span>${esc(text)}</span>` : ''}</div>`;
}

function todayStr() {
  // 场外基金交易、定投和云端核算统一按北京时间，不随设备时区漂移。
  return new Date(Date.now()+8*3600000).toISOString().slice(0,10);
}

// ------------------------------------------------------------
//  外观主题（浅色 / 深色 / 跟随系统）
//  实际主题写在 <html data-theme>，由 index.html 的内联脚本先算好防闪白；
//  这里负责切换、持久化（localStorage.theme）与 theme-color meta 同步。
// ------------------------------------------------------------
const THEME_BG = { light: '#ffffff', dark: '#000000' };

function currentThemePref() {
  try { return localStorage.getItem('theme') || 'dark'; } catch { return 'dark'; }
}

function applyTheme(pref) {
  let eff = pref;
  if (pref === 'auto') {
    eff = (typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
  }
  document.documentElement.dataset.theme = eff;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_BG[eff] || THEME_BG.light);
}

/** 系统深浅切换时，「跟随系统」模式要跟着变 */
if (typeof matchMedia === 'function') {
  try {
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (currentThemePref() === 'auto') { applyTheme('auto'); render(); }
    });
  } catch { /* 旧浏览器无 addEventListener，忽略 */ }
}

function num(v, fb = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fb;
}

/** 数字输入框的初值：不带千分位、不留多余尾零，免得 type=number 直接判为非法值 */
function inputNum(v, digits = 2) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '';
  return String(Number(n.toFixed(digits)));
}

const numberFormatters=new Map();
function fixedNumber(value,digits=2) {
  let formatter=numberFormatters.get(digits);
  if(!formatter){
    formatter=new Intl.NumberFormat('zh-CN',{minimumFractionDigits:digits,maximumFractionDigits:digits});
    if(numberFormatters.size>=24)numberFormatters.clear();
    numberFormatters.set(digits,formatter);
  }
  return formatter.format(value);
}
/** 智能小数位：数值很小时多留几位 */
function fmtSmart(v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
  const n = Math.abs(Number(v));
  if (n === 0) return '0.00';
  if (n < 0.01) return Number(v).toFixed(6);
  if (n < 1) return Number(v).toFixed(4);
  if (n < 100) return Number(v).toFixed(3);
  return fixedNumber(Number(v),2);
}

function money(v, cur = S.base, digits = 2) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  const sym = CUR_SYM[cur] || '';
  const sign = n < 0 ? '-' : '';
  return `${sign}${sym}${fixedNumber(Math.abs(n),digits)}`;
}

function signed(v, cur = S.base, digits = 2) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  return `${n > 0 ? '+' : n < 0 ? '-' : ''}${CUR_SYM[cur] || ''}${fixedNumber(Math.abs(n),digits)}`;
}

function pct(v, digits = 2) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  return `${n > 0 ? '+' : ''}${n.toFixed(digits)}%`;
}

function clsOf(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || Math.abs(n) < 1e-9) return 'flat';
  return n > 0 ? 'up' : 'down';
}

function pill(v, text) {
  const c = clsOf(v);
  return `<span class="pill ${c}">${text}</span>`;
}

function relTime(iso) {
  if (!iso) return '—';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '—';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 5) return '刚刚';
  if (s < 60) return `${s} 秒前`;
  if (s < 3600) return `${Math.round(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.round(s / 3600)} 小时前`;
  return new Date(t).toLocaleDateString('zh-CN');
}

// ------------------------------------------------------------
//  API
// ------------------------------------------------------------
async function api(path, options = {}) {
  if(Date.now()<S.cloudApiRetryAt)throw new Error(S.cloudApiError);
  const session = S.sessionEpoch;
  const started=Date.now();
  const signal=options.signal || AbortSignal.timeout(path.startsWith('/api/quotes') ? 100000 : 30000);
  const readOnly=!options.method||options.method==='GET';
  const retryable=readOnly&&!options.signal&&/^\/api\/(auth\/status|dashboard|portfolio\/curve|wallet(?:\/brief)?|belongings|subscriptions)(?:\?|$)/.test(path);
  const fetchJson=()=>fetch(path, {
    cache: 'no-store',
    ...options,
    headers: { ...(options.body ? {'Content-Type':'application/json'} : {}), ...options.headers, 'X-Ledger-Visibility':globalThis.document?.hidden?'hidden':'visible' },
    signal,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const res = await (async()=>{
    try{
      const response=await fetchJson();
      if(!retryable||![502,503,504].includes(response.status))return response;
      const quota=await response.clone().json().catch(()=>null);
      if(quota?.code==='CLOUD_STORAGE_QUOTA')return response;
      await response.body?.cancel();
    }catch(error){
      if(!retryable||!(error instanceof TypeError)||signal.aborted)throw error;
    }
    await new Promise(resolve=>setTimeout(resolve,350));
    return fetchJson();
  })().catch(error => {
    if (error.name === 'TimeoutError'||signal?.reason?.name==='TimeoutError') throw new Error('请求超时，请检查网络后重试');
    if(error.name==='TypeError'||/Failed to fetch|NetworkError|Load failed/i.test(error.message||''))throw new Error('无法连接服务，已保留现有数据，请检查网络后重试');
    throw error;
  });
  const text = await res.text();
  if(res.ok&&session===S.sessionEpoch){S.apiLatency=Math.max(0,Date.now()-started);if(typeof updateTerminalTelemetry==='function')updateTerminalTelemetry();}
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch {
    throw new Error(res.ok ? '服务返回了异常内容，已保留原数据，请稍后重试' : `服务响应异常（${res.status}），请稍后重试`);
  }
  // 退出或会话失效后，不接纳旧会话尚在路上的账本响应。
  if (!path.startsWith('/api/auth/') && session !== S.sessionEpoch) throw new Error('会话已切换，请重新加载');
  // 会话失效（密码被改 / 记住我到期 / 换浏览器）：立刻切回登录页，
  // 而不是把「请先登录」当成普通错误弹一串 toast
  if (res.status === 401 && data?.code === 'UNAUTHENTICATED' && S.auth) {
    if (S.auth.authenticated) S.sessionEpoch++;
    S.curve = { points:null, loading:false, loadedAt:0, retryAt:0, error:false, refreshQueued:false };
    investmentAccounts = [];
    if(typeof resetWalletState==='function')resetWalletState();
    if (typeof invalidateAsyncPanels === 'function') invalidateAsyncPanels({clear:true});
    S.auth = { ...S.auth, enabled: true, authenticated: false };
    S.booted = false;
    render();
  }
  if(data?.code==='CLOUD_STORAGE_QUOTA'){S.cloudApiRetryAt=Date.now()+Math.min(300,Math.max(60,Number(data.retryAfter)||60))*1000;S.cloudApiError=data.error;}
  if (!res.ok) throw new Error(data?.error || `请求失败（${res.status}）`);
  if (options.method && options.method !== 'GET' && path !== '/api/transactions/preview' && (/^\/api\/(transactions|assets|dca|fund-orders|restore|import|settings)(\/|$)/.test(path) || path === '/api/assistant/plan-actions')) {
    if (typeof invalidateAsyncPanels === 'function') invalidateAsyncPanels();
    if (!path.startsWith('/api/settings')) {
      S.walletLoadedAt = 0;
      S.curve.loadedAt = 0;
      S.curve.retryAt = 0;
      if (S.curve.loading) S.curve.refreshQueued = true;
    }
    S.review.loadedAt = 0; S.review.request++; S.review.loading = false; S.review.err = null;
    S.budget.loadedAt = 0; S.budget.request++; S.budget.loading = false; S.budget.err = null;
  }
  if(options.method&&options.method!=='GET'&&/^\/api\/wallet\//.test(path)){S.walletBrief=null;asyncPanelCache.delete('wallet-brief');}
  if(options.method==='POST'&&path==='/api/subscriptions'&&data?.walletEntryId){
    S.walletBrief=null;asyncPanelCache.delete('wallet-brief');S.walletLoadedAt=0;
  }
  return data;
}

const motionEase='cubic-bezier(.23,1,.32,1)';
const drawerEase='cubic-bezier(.32,.72,0,1)';
const MOTION_PREF_KEY='tracker.motion.v1';
const motionPreferenceLabels=[['auto','跟随系统'],['on','开启'],['off','关闭']];
const systemMotionQuery=typeof matchMedia==='function'?matchMedia('(prefers-reduced-motion: reduce)'):null;
function currentMotionPref() {
  try {
    const saved=localStorage.getItem(MOTION_PREF_KEY);
    return saved==='on'||saved==='off'?saved:'auto';
  } catch {return 'auto';}
}
function applyMotionPref(pref=currentMotionPref()) {
  const enabled=pref==='on'||pref==='auto'&&!systemMotionQuery?.matches;
  document.documentElement.dataset.motion=enabled?'on':'off';
}
systemMotionQuery?.addEventListener?.('change',()=>{applyMotionPref();if(S.tab==='settings')render();});
function allowMotion() {
  return !terminalInputKeyboard && !document.hidden && (document.documentElement?.dataset.motion??(systemMotionQuery?.matches?'off':'on'))==='on';
}
function animateUI(node,keyframes,{duration=180,delay=0,easing=motionEase,exit=false}={}) {
  if(!node?.animate || !allowMotion()) return null;
  const animation=node.animate(keyframes,{duration,delay,easing,fill:exit?'forwards':'backwards'});
  markPageMotion(duration+delay);
  return animation;
}
function animateExit(node,target,options) {
  if(!node?.animate || !allowMotion())return null;
  const style=getComputedStyle(node);
  const from={opacity:Number(style.opacity)};
  if(target.transform)from.transform=style.transform;
  for(const animation of node.getAnimations())animation.cancel();
  return animateUI(node,[from,target],{duration:145,...options,exit:true});
}
function exitLayer(node,animation) {
  if(!animation){node.remove();return;}
  node.inert=true;
  node.setAttribute('aria-hidden','true');
  node.dataset.motionLeaving='';
  animation.finished.then(()=>node.remove(),()=>node.remove());
}
function setStartupProgress(percent, description) {
  const loader=document.getElementById('site-startup');
  if(!loader||loader.hasAttribute('data-ready'))return;
  const track=loader.querySelector('[role="progressbar"]');
  track.setAttribute('aria-valuenow',String(percent));
  track.setAttribute('aria-valuetext',description);
  loader.querySelector('.startup-value').textContent=percent+'%';
  loader.style.setProperty('--startup-progress',String(percent/100));
  if(percent!==100)return;
  if(document.hidden||document.documentElement.dataset.motion==='off'){loader.remove();return;}
  loader.dataset.ready='';
  loader.setAttribute('aria-hidden','true');
  loader.inert=true;
  // The app underneath has rendered. The fade only removes this visual layer.
  setTimeout(()=>loader.remove(),160);
}

function fadeContent(node,options) {
  animateUI(node,[{opacity:.55},{opacity:1}],options);
}

const activeToasts=new Map();
function toast(msg, kind = '') {
  const key=kind+':'+String(msg),previous=activeToasts.get(key);
  if(previous)return;
  while(activeToasts.size>=3)activeToasts.values().next().value.dismiss(false);
  const id = ++S.toastSeq;
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  el.dataset.id = String(id);
  el.setAttribute?.('role',kind==='err'?'alert':'status');el.tabIndex=0;el.title='点击关闭提示';
  toastRoot.appendChild(el);
  animateUI(el,[{opacity:0,transform:'translateY(8px)'},{opacity:1,transform:'none'}],{duration:210});
  let timer;
  const dismiss=(moving=true)=>{
    clearTimeout(timer);activeToasts.delete(key);
    exitLayer(el,moving?animateExit(el,{opacity:0,transform:'translateY(8px)'}):null);
  };
  el.addEventListener('click',()=>dismiss());el.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();dismiss(false);}});
  activeToasts.set(key,{el,dismiss});timer=setTimeout(dismiss,kind==='err'?5200:3200);
}

// ------------------------------------------------------------
//  图表（手绘 SVG）
// ------------------------------------------------------------
function donut(segments, { size = 176, thickness = 22, centerLabel = '', centerValue = '' } = {}) {
  const total = segments.reduce((a, s) => a + s.value, 0);
  if (!(total > 0)) return '<div class="empty">暂无持仓</div>';
  const cx = size / 2;
  const cy = size / 2;
  const r = size / 2 - 4;
  const r2 = r - thickness;
  const rMid = (r + r2) / 2;
  const stroke = (r - r2).toFixed(2);

  // 只会剩一类时，圆弧首尾重合会画不出来 —— 直接画整圈
  if (segments.length === 1) {
    return `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" class="chart donut" role="img" aria-label="资产类别占比">
      <circle cx="${cx}" cy="${cy}" r="${rMid.toFixed(2)}" fill="none" stroke="${segments[0].color}" stroke-width="${stroke}"/>
      ${donutCenter(cx, cy, centerLabel, centerValue, segments.length)}
    </svg>`;
  }

  let a0 = -Math.PI / 2;
  const paths = [];
  for (const s of segments) {
    const sweep = (s.value / total) * Math.PI * 2;
    const a1 = a0 + sweep;
    const p = (a, rad) => [cx + rad * Math.cos(a), cy + rad * Math.sin(a)];
    const large = sweep > Math.PI ? 1 : 0;
    const [x0, y0] = p(a0, r);
    const [x1, y1] = p(a1, r);
    const [x2, y2] = p(a1, r2);
    const [x3, y3] = p(a0, r2);
    paths.push(
      `<path d="M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`
      + ` L${x2.toFixed(2)} ${y2.toFixed(2)} A${r2} ${r2} 0 ${large} 0 ${x3.toFixed(2)} ${y3.toFixed(2)} Z"`
      + ` fill="${s.color}" stroke="${donutGapColor()}" stroke-width="1.6">`
      + `<title>${esc(s.label)} · ${money(s.value)} · ${s.pct.toFixed(1)}%</title></path>`,
    );
    a0 = a1;
  }
  return `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" class="chart donut" role="img" aria-label="资产类别占比">
    ${paths.join('')}
    ${donutCenter(cx, cy, centerLabel, centerValue, segments.length)}
  </svg>`;
}

/** 圆盘扇区之间的间隙色：跟随主题，深色下别用白线 */
function donutGapColor() {
  return document.documentElement && document.documentElement.dataset.theme === 'dark' ? '#1a2229' : '#fff';
}

function donutCenter(cx, cy, label, value, fallback) {
  // 中心文字跟随主题：颜色写死时，深色卡片背景下几乎看不见
  const dark = document.documentElement && document.documentElement.dataset.theme === 'dark';
  const labelColor = dark ? '#8fa2ae' : '#92a3ac';
  const valueColor = dark ? '#e8f0f4' : '#1f2d33';
  return `<text x="${cx}" y="${cy - 7}" text-anchor="middle" font-size="10.5" fill="${labelColor}">${esc(label || '合计')}</text>
    <text x="${cx}" y="${cy + 13}" text-anchor="middle" font-size="14.5" font-weight="700" fill="${valueColor}">${esc(value || String(fallback))}</text>`;
}

/** 在升序 points 里找「日期最接近」的索引（打点用，成交日未必正好有净值） */
function nearestIndex(points, date) {
  if (!points.length) return null;
  if (date <= points[0].date) return 0;
  if (date >= points[points.length - 1].date) return points.length - 1;
  let lo = 0; let hi = points.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (points[mid].date < date) lo = mid + 1; else hi = mid; }
  const a = lo; const b = lo - 1;
  const da = Math.abs(Date.parse(points[a].date) - Date.parse(date));
  const db = Math.abs(Date.parse(points[b].date) - Date.parse(date));
  return da <= db ? a : b;
}

// ------------------------------------------------------------
//  TradingView（lightweight-charts）图表挂载
//  手绘 SVG 已弃用，K 线统一走 lightweight-charts（TradingView 同款引擎），
//  自带十字光标 crosshair、缩放、拖动、触屏交互。
// ------------------------------------------------------------
let tvLibraryPromise = null;
let marketModule = null;
let marketPromise=null,marketSession=-1;
let adviceModule = null;
let advicePromise = null;
function mountAdviceWorkspace() {
  const host = document.getElementById('advice-host');
  if (!host) { adviceModule?.detach(); return; }
  if (adviceModule) { adviceModule.attach(host,{api,sessionEpoch:S.sessionEpoch,positions:S.positions,openDetail,openNotify:()=>ACTIONS['open-notify'](),onNotificationConfig:config=>{S.notify={...S.notify,config};render();}}); return; }
  advicePromise ||= import('./advice.js?v=experience-audit-20261127-1').then(module=>{ adviceModule=module; mountAdviceWorkspace(); })
    .catch(e=>{ advicePromise=null; const target=document.getElementById('advice-host'); if(target) target.innerHTML=`<div class="card">分析模块加载失败：${esc(e.message)} <button class="btn" data-act="reload">重试</button></div>`; });
}
let globalBriefModule=null,globalBriefPromise=null,globalBriefMount=null,globalBriefHost=null;
function mountGlobalBrief() {
  const host=root.querySelector('[data-market-brief-host]');
  if(host===globalBriefHost)return;
  globalBriefMount?.destroy();globalBriefMount=null;globalBriefHost=host;
  if(!host)return;
  if(globalBriefModule){globalBriefMount=globalBriefModule.mountMarketBrief(host,{api,onSelect:openGlobalChart,eventsHost:root.querySelector('[data-market-events-host]')});return;}
  if(!globalBriefPromise)globalBriefPromise=import('./index-radar.js?v=experience-detail-20261128-1').then(module=>{
    globalBriefModule=module;globalBriefPromise=null;
    globalBriefHost=null;mountGlobalBrief();
  }).catch(()=>{globalBriefPromise=null;if(host.isConnected)host.innerHTML='<p class="empty">市场速览暂不可用，请稍后刷新</p>';});
}
async function openGlobalChart(item) {
  S.tab='market';render();
  await new Promise(resolve=>requestAnimationFrame(resolve));
  try{
    mountMarketWorkspace();await marketPromise;
    if(S.tab!=='market')return;
    marketModule?.command({action:'select',...item,interval:'1d'});
  }catch(error){toast(error.message||'图表暂不可用','err');}
}
let integrationsModule=null,integrationsPromise=null,integrationsMount=null,integrationsHost=null;
function mountIntegrationsWorkspace(){const host=root.querySelector('[data-integrations-host]');if(host===integrationsHost)return;integrationsMount?.destroy();integrationsMount=null;integrationsHost=host;if(!host)return;if(integrationsModule){integrationsMount=integrationsModule.mountIntegrations(host,{api,toast});return;}integrationsPromise||=import('./integrations-ui.js?v=retire-life-20261120-1').then(m=>{integrationsModule=m;integrationsPromise=null;integrationsHost=null;mountIntegrationsWorkspace();}).catch(()=>{integrationsPromise=null;if(host.isConnected)host.innerHTML='<div class="card">AI和Agent设置加载失败，请重新打开设置。</div>';});}
function prepareMarketWorkspace() {
  return marketPromise ||= import('./market-terminal.js?v=terminal-motion-20261128-1').then(module=>{marketModule=module;return module;}).catch(error=>{marketPromise=null;throw error;});
}
function mountMarketWorkspace() {
  const host=document.getElementById('market-host');
  if(!host){
    if(S.sessionEpoch!==marketSession||S.auth?.enabled&&!S.auth.authenticated)marketModule?.detach();
    else marketModule?.pause();
    return;
  }
  if(marketModule){
    marketSession=S.sessionEpoch;
    marketModule.attach(host,{api,positions:S.positions,session:S.sessionEpoch,preview:(S.settings.ui_preview==='1' && (window.__UI_PREVIEW_READONLY__ || ['localhost','127.0.0.1'].includes(window.location.hostname)))});
    return;
  }
  prepareMarketWorkspace().then(()=>{if(host.isConnected&&S.tab==='market')mountMarketWorkspace();}).catch(error=>{
    if(!host.isConnected)return;
    host.querySelector('[data-market-loading]').textContent=error.message||'看盘模块暂不可用';
    host.querySelector('[data-act="retry-market"]').hidden=false;
  });
}
function ensureChartLibrary() {
  if (typeof window === 'undefined' || window.LightweightCharts) return Promise.resolve();
  if (tvLibraryPromise) return tvLibraryPromise;
  tvLibraryPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = './vendor/lightweight-charts.standalone.production.js';
    script.async = true;
    script.onload = () => { resolve(); render(); };
    script.onerror = () => { script.remove(); tvLibraryPromise = null; reject(new Error('图表引擎加载失败，请重试')); };
    (document.head || document.body).appendChild(script);
  });
  return tvLibraryPromise;
}

const TV_UP = '#e5484d';               // 涨 = 红（中国习惯）
const TV_DOWN = '#16a34a';             // 跌 = 绿

/** 图表主题色随深浅模式切换（render→mountCharts 重建图表时生效） */
function tvPalette() {
  const dark = document.documentElement.dataset.theme === 'dark';
  return {
    text: dark ? '#8fa2ae' : '#7d8e99',
    grid: dark ? 'rgba(160, 180, 195, 0.10)' : 'rgba(150, 170, 185, 0.14)',
    border: dark ? 'rgba(160, 180, 195, 0.22)' : 'rgba(150, 170, 185, 0.3)',
    cross: dark ? '#7d97ab' : '#6b8395',
    labelBg: dark ? '#33506b' : '#4a8fd4',
  };
}

/** 图表实例池：render() 每次重建 DOM，旧实例必须 remove，否则 canvas 泄漏 */
let tvCharts = [];
/** 上一轮各图表的数据签名，用来判断这次刷新是不是「只是价格在跳」 */
let tvPrevSig = {};
/** 待还原的可见区间（按距末端多少个点记），让用户缩放/平移过的视图不被刷新踢走 */
let tvRestore = {};

/**
 * 图表数据签名：只反映「图形本身变没变」。
 * render() 是每 30 秒自动刷新都会走的路径；签名没变说明只是价格在跳，
 * 这时必须保住用户当前缩放/平移到的位置，否则每半分钟被踢回默认窗口。
 */
function tvDataSig(kind) {
  const dark = document.documentElement && document.documentElement.dataset.theme === 'dark' ? 'd' : 'l';
  if (kind === 'detail') {
    const pts = S.hist.points || [];
    const txs = (S.detail && S.detail.transactions) || [];
    const id = S.detail && S.detail.position ? S.detail.position.assetId : '';
    return `detail|${dark}|${id}|${pts.length}|${pts.length ? pts[pts.length - 1].date : ''}|${txs.length}`;
  }
  return kind;
}

/** 设置可见区间：图形没变就还原用户看的那一段，图形变了才回到默认窗口 */
function applyTvRange(chart, kind, n) {
  const memo = tvRestore[kind];
  if (memo && tvPrevSig[kind] === tvDataSig(kind)) {
    // 用「距末端偏移」折算，点数变化时也不会跑到空白区
    chart.timeScale().setVisibleLogicalRange({ from: n - memo.fromOffset, to: n - memo.toOffset });
  } else {
    chart.timeScale().setVisibleLogicalRange({ from: n - Math.min(n, 120) - 1, to: n + 1 });
  }
}

function mountCharts() {
  mountTerminalTrends();
  mountAllocationInteraction();
  mountHoldingMinis();
  startTerminalTelemetry();
  if (typeof window === 'undefined') return;
  if (!window.LightweightCharts) {
    if (document.querySelector('[data-tv]')) ensureChartLibrary().catch(e => toast(e.message, 'err'));
    return;
  }
  // 先记下用户当前的可见区间（换算成距末端多少个点），重建后再贴回去
  const prevSig = {};
  const prevRange = {};
  for (const c of tvCharts) {
    if (!c._tvKind) continue;
    prevSig[c._tvKind] = c._tvSig;
    try {
      const r = c.timeScale().getVisibleLogicalRange();
      if (r && c._tvN > 0) prevRange[c._tvKind] = { fromOffset: c._tvN - r.from, toOffset: c._tvN - r.to };
    } catch { /* ignore */ }
  }
  for (const c of tvCharts) {
    try { c._tvRo && c._tvRo.disconnect(); } catch { /* ignore */ }
    try { c.remove(); } catch { /* ignore */ }
  }
  tvCharts = [];
  tvPrevSig = prevSig;
  tvRestore = prevRange;
  document.querySelectorAll('[data-tv]').forEach((el) => {
    const chart = buildTvChart(el, el.dataset.tv);
    if (chart) tvCharts.push(chart);
  });
  tvPrevSig = {};
  tvRestore = {};
}

function buildTvChart(el, kind) {
  const LC = window.LightweightCharts;
  const W = el.clientWidth || 600;
  const H = el.clientHeight || 260;
  if (!W || !H) return null;

  const pal = tvPalette();
  const chart = LC.createChart(el, {
    width: W, height: H,
    layout: {
      background: { color: 'transparent' },
      textColor: pal.text,
      fontSize: 11,
      fontFamily: "-apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif",
    },
    grid: { vertLines: { color: pal.grid }, horzLines: { color: pal.grid } },
    crosshair: {
      mode: LC.CrosshairMode.Normal,   // 鼠标移到哪，就显示跟随的 X/Y 十字虚线
      vertLine: { color: pal.cross, width: 1, style: LC.LineStyle.Dashed, labelBackgroundColor: pal.labelBg },
      horzLine: { color: pal.cross, width: 1, style: LC.LineStyle.Dashed, labelBackgroundColor: pal.labelBg },
    },
    rightPriceScale: { borderColor: pal.border },
    timeScale: { borderColor: pal.border, timeVisible: false, secondsVisible: false },
    localization: { locale: 'zh-CN' },
  });

  const ok = kind === 'detail' ? buildDetailTv(chart, LC) : false;
  if (!ok) { chart.remove(); return null; }
  chart._tvKind = kind;
  chart._tvSig = tvDataSig(kind);

  // 自适应容器尺寸（窗口缩放 / 旋转 / 布局变化）
  const ro = new ResizeObserver(() => {
    const w = el.clientWidth, h = el.clientHeight;
    if (w > 0 && h > 0) chart.applyOptions({ width: w, height: h });
  });
  ro.observe(el);
  chart._tvRo = ro;
  return chart;
}

/** 价格精度：大金额 2 位、小净值 3-4 位 */
function pricePrecision(vals) {
  const m = Math.max(1, ...vals.map((v) => Math.abs(Number(v) || 0)));
  if (m >= 1000) return 2;
  if (m >= 1) return 3;
  return 4;
}

/** 详情页：标的价格蜡烛（有真实 OHLC 则画影线）+ 买卖点标记 */
function buildDetailTv(chart, LC) {
  const pts = S.hist.points || [];
  if (pts.length < 2) return false;

  const candles = pts.map((p, i) => {
    const close = p.value;
    const prev = i === 0 ? close : pts[i - 1].value;
    const open = p.open != null ? p.open : prev;
    const high = p.high != null ? p.high : Math.max(open, close);
    const low = p.low != null ? p.low : Math.min(open, close);
    return { time: p.date, open, high, low, close };
  });

  const candle = chart.addCandlestickSeries({
    upColor: TV_UP, downColor: TV_DOWN, wickUpColor: TV_UP, wickDownColor: TV_DOWN,
    borderVisible: false,
    priceFormat: { type: 'price', precision: pricePrecision(candles.map((c) => c.close)), minMove: 0.01 },
  });
  candle.setData(candles);

  // 买卖点标记（成交日未必有价格点，映射到最近的数据点）
  const txs = (S.detail && S.detail.transactions) || [];
  const marks = txs
    .filter((t) => t.type === 'BUY' || t.type === 'SELL')
    .map((t) => {
      const idx = nearestIndex(pts, t.trade_date);
      if (idx == null) return null;
      return {
        time: pts[idx].date,
        position: t.type === 'BUY' ? 'belowBar' : 'aboveBar',
        color: t.type === 'BUY' ? TV_UP : TV_DOWN,
        shape: t.type === 'BUY' ? 'arrowUp' : 'arrowDown',
        text: t.type === 'BUY' ? '买' : '卖',
        size: 1,
      };
    })
    .filter(Boolean);
  if (marks.length) candle.setMarkers(marks);

  const n = candles.length;
  chart._tvN = n;
  applyTvRange(chart, 'detail', n);
  return true;
}

// ------------------------------------------------------------
//  数据加载
// ------------------------------------------------------------
function applyDashboard(data, request = ++S.dashboardRequest) {
  if (request < S.dashboardApplied) return;
  if (!data?.overview || !Array.isArray(data.positions?.positions) || !Array.isArray(data.plans?.plans)) throw new Error('账本响应不完整，已保留上次数据，请重试');
  if (data.meta) S.meta = data.meta;
  S.overview = data.overview;
  S.today = data.today;
  S.pending = data.pending;
  S.positions = data.positions?.positions || [];
  S.base = data.positions?.base || data.overview?.base || 'CNY';
  S.plans = data.plans?.plans || [];
  S.dcaSummary = data.dcaSummary;
  if (data.settings) S.settings = data.settings;
  if (data.version) S.version = data.version;
  if (data.notify && !S.notify) S.notify = data.notify;
  S.err = null;
  S.lastTick = new Date().toISOString();
  S.dashboardApplied = request;
}

async function loadCore({ silent = false, renderNow = true } = {}) {
  const request = ++S.dashboardRequest;
  if (!silent) S.loading = true;
  try {
    const init = !S.meta || !S.notify || !Object.keys(S.settings || {}).length;
    applyDashboard(await api(`/api/dashboard${init ? '?init=1' : ''}`), request);
  } catch (e) {
    if (request >= S.dashboardApplied) S.err = e.message;
  } finally {
    S.loading = false;
    if (renderNow) render();
    if (S.tab === 'overview') loadCurve();
  }
}

/** 铃铛徽标：已启用且至少勾了一个渠道的通知类型数 */
function bellBadgeCount() {
  const types = S.notify?.config?.types;
  if (!types) return 0;
  return Object.values(types)
    .filter((t) => t.enabled && Object.values(t.channels || {}).some(Boolean))
    .length;
}

async function refreshQuotes(force = false) {
  if (S.refreshing) return;
  if (force) invalidateAsyncPanels();
  const request = ++S.dashboardRequest;
  lastAutoRefresh = Date.now();
  S.refreshing = true;
  document.querySelectorAll('[data-act="refresh"]').forEach((button) => {
    button.disabled = true;
    button.setAttribute('aria-busy','true');
  });
  try {
    const query = new URLSearchParams({ dashboard:'1', compact:'1' });
    if (force) query.set('force', '1');
    const result = await api(`/api/quotes?${query}`);
    applyDashboard(result.dashboard, request);
    S.quotePending=!!result.refresh?.pending;
    if(force&&S.quotePending){toast('已保留当前数据，上游行情仍在同步中。');setTimeout(()=>{if(!document.hidden)refreshQuotes(false);},1500);}
  } catch (e) {
    toast(`行情刷新失败：${e.message}`, 'err');
  } finally {
    S.refreshing = false;
    if (force && S.tab === 'review') loadReview({ force: true });
    if (force && S.tab === 'plans') loadBudget({ force: true });
    render({quotesOnly:true});
    if (S.tab === 'detail' && force) loadHistory({ force: true });
    if (S.tab === 'overview') loadCurve({ force });
  }
}

async function openDetail(assetId) {
  const request = ++S.detailRequest;
  S.tab = 'detail';
  S.detail = null;
  S.detailLoading = true;
  window.scrollTo({ top:0, behavior:'instant' });
  render();
  try {
    const detail = await api(`/api/positions/${assetId}`);
    if (request !== S.detailRequest || S.tab !== 'detail') return;
    S.detail = detail;
  } catch (e) {
    if (request !== S.detailRequest || S.tab !== 'detail') return;
    toast(e.message, 'err');
    S.tab = 'positions';
  } finally {
    if (request === S.detailRequest && S.tab === 'detail') {
      S.detailLoading = false;
      render();
      loadHistory();
    }
  }
}

async function loadHistory({ force = false } = {}) {
  if (S.tab !== 'detail' || !S.detail) return;
  const p = S.detail.position;
  const key = `${p.market}:${p.symbol}`;
  // 已在加载 / 已加载过同一标的就直接返回：
  // 旧写法 `&& !S.hist.loading` 在「加载中」时条件为假 → 每次刷新都会并发重拉同一段历史
  // force：行情刷新后要重新取一遍，否则新价格点不会进 K 线，买卖点也跟着旧数据。
  if (!force && S.hist.key === key) return;
  const request = ++S.hist.request;
  S.hist.key = key;
  S.hist.loading = true;
  S.hist.err = null;
  S.hist.points = null;
  render();
  try {
    const r = await api(`/api/quotes/history?market=${encodeURIComponent(p.market)}&symbol=${encodeURIComponent(p.symbol)}`);
    if (request !== S.hist.request) return;
    S.hist.points = (r.points || []).map((x) => ({
      date: x.date,
      value: num(x.price),
      open: x.open == null ? null : num(x.open),
      high: x.high == null ? null : num(x.high),
      low: x.low == null ? null : num(x.low),
    }));
  } catch (e) {
    if (request === S.hist.request) { S.hist.points = []; S.hist.key = null; S.hist.err = e.message; }
  } finally {
    if (request === S.hist.request) {
      S.hist.loading = false;
      render();
    }
  }
}

/** 首页大 K 线：组合市值曲线 + 累计净投入（成本线）+ 买卖点 */
async function loadCurve({ force = false } = {}) {
  const curve = S.curve, epoch = S.sessionEpoch;
  if (curve.loading) { if (force) curve.refreshQueued = true; return; }
  const now = Date.now();
  if (!force && (now < curve.retryAt || (curve.points && now - curve.loadedAt < 900000))) return;
  curve.loading = true;
  const hadError = curve.error;
  let changed = false;
  try {
    const r = await api('/api/portfolio/curve?days=0&pointsOnly=1');
    if (S.sessionEpoch !== epoch || S.curve !== curve || curve.refreshQueued) return;
    if (!Array.isArray(r.points)) throw new Error('走势数据不完整');
    changed = JSON.stringify(r.points) !== JSON.stringify(curve.points);
    curve.points = r.points;
    curve.loadedAt = Date.now();
    curve.retryAt = 0;
    curve.error = false;
  } catch {
    curve.retryAt = Date.now() + 45000;
    curve.error = true;
  } finally {
    curve.loading = false;
    if (S.sessionEpoch === epoch && S.curve === curve) {
      if (curve.refreshQueued) {
        curve.refreshQueued = false;
        await loadCurve({ force:true });
      } else if (S.tab === 'overview' && (changed || hadError !== curve.error)) {
        render({quotesOnly:true,updateTrends:changed});
      }
    }
  }
}

/** 收益日历：按月取每日盈亏（换月自动收起明细） */
async function loadCalendar(month) {
  const requestedMonth = month || null;
  if (S.cal.loading && S.cal.requestedMonth === requestedMonth) return;
  const request = ++S.cal.request;
  S.cal.requestedMonth = requestedMonth;
  S.cal.loading = true;
  S.cal.err = null;
  S.cal.openDate = null;
  render();
  try {
    const qs = month ? `?month=${encodeURIComponent(month)}` : '';
    const r = await api(`/api/calendar${qs}`);
    if (request !== S.cal.request) return;
    S.cal.data = r;
    S.cal.month = r.month;
  } catch (e) {
    if (request === S.cal.request) S.cal.err = e.message || '收益日历暂时取不到数据';
  } finally {
    if (request === S.cal.request) { S.cal.loading = false; render(); }
  }
}

// ============================================================
//  视图 · 收益日历
// ============================================================
/** 日历格子里的紧凑金额：+12.3 / -149.8 / 0 / — */
function calNum(v) {
  if (v === null || v === undefined) return '—';
  const n = num(v, NaN);
  if (!Number.isFinite(n)) return '—';
  const a = Math.abs(n);
  const s = a >= 1000 ? a.toFixed(0) : a >= 100 ? a.toFixed(1) : a.toFixed(2);
  return `${n > 0.005 ? '+' : n < -0.005 ? '-' : ''}${s}`;
}

function viewCalendar() {
  const d = S.cal.data;
  if (S.cal.loading && !d) return `<div class="card">${spin('正在加载收益日历…')}</div>`;
  if (S.cal.err) return `<div class="card"><div class="empty" role="status">${esc(S.cal.err)} <button class="btn sm" data-act="cal-retry">重试</button></div></div>`;
  if (!d) return `<div class="card"><div class="empty">收益日历暂无数据 <button class="btn sm" data-act="cal-retry">重新加载</button></div></div>`;

  const [y, m] = d.month.split('-').map(Number);
  const pad = (new Date(y, m - 1, 1).getDay() + 6) % 7;   // 周一起始：前面补几格
  const sm = d.summary || {};
  const r = d.range || {};
  const canPrev = r.min && d.month > r.min;
  const canNext = r.max && d.month < r.max;
  const prevMonth = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  const nextMonth = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  const today = todayStr();

  const cells = [];
  for (let i = 0; i < pad; i += 1) cells.push('<div class="cal-cell empty"></div>');
  for (const x of d.days) {
    const day = Number(x.date.slice(8));
    const cls = x.pnl === null ? 'none' : clsOf(x.pnl);
    cells.push(`<button class="cal-cell ${cls}${S.cal.openDate === x.date ? ' open' : ''}${x.date === today ? ' today' : ''}"
        data-act="cal-day" data-date="${x.date}" title="${x.date}${x.pnl===null?(x.reason?'（报价待补全）':'（无当日数据）'):` 当日 ${signed(x.pnl)}`}">
      <span class="d">${day}</span>
      <span class="v">${calNum(x.pnl)}</span>
    </button>`);
  }

  const open = S.cal.openDate ? d.days.find((x) => x.date === S.cal.openDate) : null;
  const detail = open ? `
    <div class="cal-detail">
      <div class="cd-head">
        <strong>${open.date}</strong>
        <span class="tag ${clsOf(open.pnl)}">当日 ${signed(open.pnl)}</span>
        <span class="sub">累计收益 ${signed(open.cumPnl)}　持仓市值 ${money(open.value)}</span>
        <button class="x-btn" data-act="cal-close" title="收起">✕</button>
      </div>
      ${open.reason?`<p class="sub" role="status">${open.reason==='PREVIOUS_PRICE_MISSING'?'前一记录日':'当日'}历史报价待补全${open.missingSymbols?.length?'：'+esc(open.missingSymbols.join('、')):''}；暂不计算当日盈亏，不把缺价计为亏损。</p>`:''}
      ${open.items.length ? `
      <table class="data sm">
        <thead><tr><th>标的</th><th>当日盈亏</th><th>当日市值</th></tr></thead>
        <tbody>${open.items.map((it) => `
          <tr>
            <td>${esc(it.name)}<span class="sub"> · ${esc(it.symbol)}</span></td>
            <td class="${clsOf(it.pnl)}">${signed(it.pnl)}</td>
            <td>${money(it.value)}</td>
          </tr>`).join('')}</tbody>
      </table>` : '<div class="empty">这天没有持仓盈亏</div>'}
      ${open.trades.length ? `<div class="cd-trades">当天操作：${open.trades.map((t) => `<span class="tag ${t.type === 'BUY' ? 'warn' : 'mint'}">${t.type === 'BUY' ? '买入' : '卖出'} ${esc(t.name)} ${money(t.amount)}</span>`).join(' ')}</div>` : ''}
    </div>` : '';

  return `
  <div class="card cal-panel">
    <div class="card-head">
      <div>
        <h2>收益日历</h2>
        <p class="sub">按净值日期归属（QDII 隔夜涨跌记在美股交易日）· 买入加仓不算盈亏</p>
      </div>
      <div class="cal-nav">
        <button class="btn sm" data-act="cal-month" data-month="${prevMonth}" ${canPrev ? '' : 'disabled'} title="上个月">‹</button>
        <span class="cal-title">${y} 年 ${m} 月</span>
        <button class="btn sm" data-act="cal-month" data-month="${nextMonth}" ${canNext ? '' : 'disabled'} title="下个月">›</button>
      </div>
    </div>
    <div class="cal-stats">
      <div class="metric"><div class="label">${sm.incompleteDays?'本月已核算盈亏':'本月盈亏'}</div><div class="value ${clsOf(sm.pnl)}">${signed(sm.pnl)}</div>${sm.incompleteDays?`<div class="foot">${num(sm.incompleteDays)} 天报价待补全</div>`:''}</div>
      <div class="metric"><div class="label">涨 / 跌天数</div><div class="value"><span class="up">${sm.winDays ?? 0}</span><span class="sep">/</span><span class="down">${sm.loseDays ?? 0}</span></div></div>
      <div class="metric"><div class="label">最佳单日</div><div class="value ${clsOf(sm.bestDay?.pnl)}">${sm.bestDay ? signed(sm.bestDay.pnl) : '—'}</div><div class="foot">${sm.bestDay ? sm.bestDay.date.slice(5) : ''}</div></div>
      <div class="metric"><div class="label">最差单日</div><div class="value ${clsOf(sm.worstDay?.pnl)}">${sm.worstDay ? signed(sm.worstDay.pnl) : '—'}</div><div class="foot">${sm.worstDay ? sm.worstDay.date.slice(5) : ''}</div></div>
    </div>
    <div class="cal-dow">${['一', '二', '三', '四', '五', '六', '日'].map((w) => `<span>${w}</span>`).join('')}</div>
    <div class="cal-grid">${cells.join('')}</div>
    ${detail}
  </div>`;
}

// ============================================================
//  视图 · 总览
// ============================================================
// UI preferences are separate from financial data and existing chart settings.
const WB_PREF_KEY = 'tracker-workbench-ui-v1';
const WB_UI = (() => {
  try { const p = JSON.parse(localStorage.getItem(WB_PREF_KEY) || '{}');
    return { allocation: p.allocation === 'holdings' ? 'holdings' : 'categories', collapsed: p.collapsed || {}, calendarOpen:p.calendarOpen || {}, terminalRange:[0,30,90,365,1095,1825].includes(p.terminalRange)?p.terminalRange:90,activity:p.activity==='plans'?'plans':'trades' };
  } catch { return { allocation: 'categories', collapsed: {}, calendarOpen:{} }; }
})();
function saveWorkbenchPrefs() {
  try { localStorage.setItem(WB_PREF_KEY, JSON.stringify(WB_UI)); } catch { /* private mode */ }
}
async function positionImportBatchKey(csv,mode) {
  const text=JSON.stringify([String(csv),mode]);
  if(globalThis.crypto?.subtle&&typeof TextEncoder==='function'){
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
    return 'positions_'+[...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join('');
  }
  // Old/insecure-context fallback is a retry identifier, never a security hash.
  // Server verifies the exact payload and rejects an identifier collision.
  let a=2166136261,b=5381;
  for(let i=0;i<text.length;i++){a=Math.imul(a^text.charCodeAt(i),16777619)>>>0;b=(Math.imul(b,33)^text.charCodeAt(i))>>>0;}
  return `positions_${text.length}_${a.toString(16)}_${b.toString(16)}`;
}
function wbIcon(path) {
  return `<span class="ic" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${path}</svg></span>`;
}
function wbSection(id, title, content, extra = '') {
  const closed = !!WB_UI.collapsed[id];
  return `<section class="wb-section${closed ? ' wb-closed' : ''}" aria-labelledby="wb-title-${id}">
    <div class="wb-section-head"><div class="wb-section-title"><h2 id="wb-title-${id}">${({curve:'01',allocation:'02',movers:'03'})[id] ? `<span class="wb-section-index">${({curve:'01',allocation:'02',movers:'03'})[id]}</span>` : ''}<button class="wb-collapse" data-act="wb-collapse" data-section="${id}" aria-expanded="${!closed}" aria-controls="wb-content-${id}" title="${closed ? '展开' : '收起'}${esc(title)}"><svg class="wb-caret" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg><span class="wb-collapse-label">${title}</span></button></h2></div><div class="btn-row">${extra}</div></div>
    <div id="wb-content-${id}" ${closed ? 'hidden' : ''}>${closed ? '' : content}</div></section>`;
}
function wbAllocationDial(segments, count) {
  const total = segments.reduce((n,s) => n + Math.max(0,num(s.value)),0);
  if (!(total > 0)) return '<div class="empty">暂无持仓</div>';
  const radius = 88, circumference = Math.PI * 2 * radius;
  const largest = segments.reduce((a,s) => num(s.value) > num(a.value) ? s : a, segments[0]);
  const name = Array.from(largest.label || '');
  const shortName = name.length > 11 ? name.slice(0,10).join('') + '…' : name.join('');
  let offset = 0;
  const positive = segments.filter(s => num(s.value) > 0);
  const arcs = positive.map(s => {
    const length = num(s.value) / total * circumference;
    const gap = positive.length > 1 ? Math.min(3,length * .15) : 0;
    const part = `<circle class="wb-dial-segment" data-dial-index="${positive.indexOf(s)}" data-dial-label="${esc(s.label)}" data-dial-value="${num(s.value)}" data-dial-pct="${num(s.pct)}" cx="108" cy="108" r="${radius}" fill="none" stroke="${esc(s.color)}" stroke-width="12" stroke-dasharray="${length-gap} ${circumference-length+gap}" stroke-dashoffset="${-offset}" transform="rotate(-90 108 108)"><title>${esc(s.label)} · ${money(s.value)} · ${num(s.pct).toFixed(1)}%</title></circle>`;
    offset += length; return part;
  }).join('');
  return `<svg viewBox="0 0 216 216" class="chart wb-dial" role="img" aria-label="资产占比，${count}个持仓；最大${WB_UI.allocation === 'holdings' ? '持仓' : '类别'}：${esc(largest.label)}，${num(largest.pct).toFixed(1)}%">
    <circle class="wb-dial-track" cx="108" cy="108" r="88" fill="none" stroke-width="12"/>
    ${arcs}
    <text class="wb-dial-label" data-dial-heading x="108" y="77" text-anchor="middle">最大${WB_UI.allocation === 'holdings' ? '持仓' : '类别'}</text>
    <text class="wb-dial-value" x="108" y="114" text-anchor="middle"><tspan data-dial-percent>${num(largest.pct).toFixed(1)}</tspan><tspan class="wb-dial-percent">%</tspan></text>
    <text class="wb-dial-name" x="108" y="140" text-anchor="middle"><title>${esc(largest.label)}</title><tspan data-dial-name>${esc(shortName)}</tspan></text>
    <text class="wb-dial-label" data-dial-amount x="108" y="161" text-anchor="middle">${esc(money(largest.value))}</text>
  </svg>`;
}
// Stable across sorting, category/holding switches and themes; never mutates category data.
function wbAllocationColor(key) {
  let hash = 0;
  for (const char of String(key || 'OTHER')) hash = (Math.imul(hash,31) + char.codePointAt(0)) >>> 0;
  const anchors = {NASDAQ100:0,SP500:1,BTC:2,ETH:3,DIVIDEND:4,GOLD:5,TECH:6,CONSUMER:7,MEDICAL:8,FINANCE:9,BOND:10,CN_BROAD:11,HK:12,OTHER:13};
  const tone = Object.hasOwn(anchors,key) ? anchors[key] : hash % 14;
  return `var(--allocation-tone-${tone})`;
}
function allocationRankData(segments) {
  const all=segments.filter(s=>num(s.value)>0).map(s=>({...s,value:num(s.value)})).sort((a,b)=>b.value-a.value);
  const total=all.reduce((sum,s)=>sum+s.value,0),rows=all.slice(0,5);
  return {all,rows,total,remaining:all.slice(5),remainingValue:all.slice(5).reduce((sum,s)=>sum+s.value,0)};
}
function wbAllocationMap(segments) {
 const all=segments.filter(s=>num(s.value)>0).sort((a,b)=>b.value-a.value),total=all.reduce((n,s)=>n+s.value,0);if(!total)return '<div class="empty">暂无持仓</div>';
 const visible=all.slice(0,7),rest=all.slice(7);if(rest.length)visible.push({key:'remaining',label:'其余 '+rest.length+' 项',short:'其余',value:rest.reduce((n,s)=>n+s.value,0),color:'var(--ink-3)',reference:rest.some(s=>s.reference)});
 const max=Math.max(...visible.map(s=>s.value)),readout=s=>s.label+' · '+(s.value/total*100).toFixed(1)+'% · '+money(s.value)+(s.reference?' · 参考估值':'');
 return '<div class="wb-map-wrap wb-allocation-columns"><div class="wb-allocation-caption"><span>仓位分布</span><span>市值占比 · %</span></div><div class="wb-map wb-column-chart" role="group" aria-label="持仓市值占比柱状图">'+visible.map(s=>'<button type="button" class="wb-map-tile wb-column" data-act="wb-allocation-open" aria-haspopup="dialog" data-map-readout="'+esc(readout(s))+'" title="'+esc(s.label)+'" aria-label="'+esc(readout(s))+'，查看具体持仓" style="--tile-tone:'+esc(s.color)+';--column-size:'+(s.value/max*100).toFixed(3)+'%"><span class="wb-column-track"><span class="wb-column-fill"><b>'+(s.value/total*100).toFixed(1)+'<small>%</small></b></span></span><span class="wb-column-name">'+esc(s.short||s.label)+'</span></button>').join('')+'</div><div class="wb-map-readout" data-map-default="'+esc(readout(all[0]))+'" aria-live="polite">'+esc(readout(all[0]))+'</div><div class="wb-column-legend">'+visible.map(s=>'<button type="button" data-act="wb-allocation-open" aria-haspopup="dialog" data-map-readout="'+esc(readout(s))+'"><span><i style="background:'+esc(s.color)+'"></i>'+esc(s.short||s.label)+'</span><b>'+money(s.value)+'</b></button>').join('')+'</div></div>';
}
function wbAllocationSegments(mode) {
  const held=S.positions.filter(p=>p.hasPosition&&num(p.marketValueBase)>0);
  const total=held.reduce((sum,p)=>sum+num(p.marketValueBase),0),groups=new Map();
  for(const p of held){
    const individual=mode==='holdings'||!p.category||['OTHER','CRYPTO_OTHER'].includes(p.category);
    const key=individual?`${p.market}:${p.symbol||p.assetId}`:p.category;
    const label=individual?(p.market==='CRYPTO'?p.symbol:p.name)||p.symbol:p.categoryLabel||p.categoryShort||p.name;
    const colorKey=!p.category||['OTHER','CRYPTO_OTHER'].includes(p.category)?key:p.category;
    const item=groups.get(key)||{key,label,short:individual?holdingShortName(p):(p.categoryShort||label),value:0,assetIds:[],color:wbAllocationColor(colorKey),...(mode==='holdings'?{id:p.assetId}:{})};
    item.value+=num(p.marketValueBase);item.reference=!!(item.reference||p.priceMissing);
    item.assetIds.push(p.assetId);
    groups.set(key,item);
  }
  return [...groups.values()].map(s=>({...s,pct:total>0?s.value/total*100:0})).sort((a,b)=>b.value-a.value);
}
function switchAllocationView(mode) {
  if(mode===WB_UI.allocation)return;
  const keyboard=terminalInputKeyboard;
  const moving=allowMotion();
  const snapshot=()=>{
    const segments=wbAllocationSegments(WB_UI.allocation);
    return [...root.querySelectorAll('.wb-map-tile')].slice(0,32)
      .map((node,index)=>({node,segment:segments[index],rect:node.getBoundingClientRect()})).filter(x=>x.segment);
  };
  const rendered=root.querySelector('.tl-allocation .seg [aria-pressed="true"]')?.dataset.mode;
  const before=moving&&rendered===WB_UI.allocation?snapshot():[];
  // Read all displayed bounds before cancelling an interrupted animation.
  for(const {node} of before)for(const animation of node.getAnimations?.()||[])animation.cancel();
  WB_UI.allocation=mode;saveWorkbenchPrefs();render();
  if(!before.length&&!keyboard)return;
  requestAnimationFrame(()=>{
    if(WB_UI.allocation!==mode||S.tab!=='overview')return;
    if(keyboard){root.querySelector(`.tl-allocation [data-mode="${mode}"]`)?.focus?.();return;}
    if(!allowMotion())return;
    const after=snapshot();
    for(const {node,segment,rect} of after){
      const previous=before.find(x=>x.segment.key===segment.key)||before.find(x=>x.segment.assetIds.some(id=>segment.assetIds.includes(id)));
      const dx=previous?previous.rect.x+previous.rect.width/2-rect.x-rect.width/2:0;
      const dy=previous?previous.rect.y+previous.rect.height/2-rect.y-rect.height/2:0;
      // Translate only: financial text never stretches during group split/merge.
      node.animate?.([{transform:`translate(${dx}px,${dy}px)`,opacity:.55},{transform:'translate(0px,0px)',opacity:1}],{duration:240,easing:'cubic-bezier(.16,1,.3,1)'});
    }
    if(after.length)markPageMotion(280);
  });
}

function allocationProfileData(positions) {
  const held=positions.filter(p=>p.hasPosition),markets=new Map(),currencies=new Map();
  let total=0,missing=0,stale=0,estimates=0;
  for(const p of held){
    if(p.priceMissing||p.price==null||!Number.isFinite(Number(p.price))||Number(p.price)<=0)missing++;
    if(p.isStale)stale++;if(p.isEstimate)estimates++;
    const value=Number(p.marketValueBase);if(!Number.isFinite(value)||value<=0)continue;
    total+=value;
    for(const [map,key,label] of [[markets,p.market||'OTHER',p.marketLabel||({CN_FUND:'场外基金',CRYPTO:'加密货币',CN_STOCK:'A股',US_STOCK:'美股',HK_STOCK:'港股'})[p.market]||'其他市场'],[currencies,p.currency||'未标明',p.currency||'未标明']]){
      const item=map.get(key)||{key,label,value:0,count:0};item.value+=value;item.count++;map.set(key,item);
    }
  }
  const rows=map=>[...map.values()].sort((a,b)=>b.value-a.value).map(r=>({...r,pct:total?r.value/total*100:0}));
  return {markets:rows(markets),currencies:rows(currencies),total,held:held.length,missing,stale,estimates};
}
function wbAllocationProfile() {
 const d=allocationProfileData(S.positions);if(!d.held)return '';
 return '<button type="button" class="wb-profile-status" data-act="tab" data-tab="positions"><span>可用报价 <b>'+(d.held-d.missing)+'/'+d.held+'</b></span><span>'+(d.missing?'缺价 '+d.missing+' · ':'')+(d.stale?'缓存 '+d.stale+' · ':'')+(d.estimates?'含估算 '+d.estimates+' · ':'')+'查看持仓 →</span></button>';
}

function wbAllocation(part = 'all', mode = WB_UI.allocation) {
  const held = S.positions.filter(p => p.hasPosition);
  const segments = wbAllocationSegments(mode);
  const switcher = `<div class="seg" role="group" aria-label="持仓占比方式"><button data-act="wb-allocation" data-mode="categories" class="${mode === 'categories' ? 'on' : ''}" aria-pressed="${mode === 'categories'}">投资方向</button><button data-act="wb-allocation" data-mode="holdings" class="${mode === 'holdings' ? 'on' : ''}" aria-pressed="${mode === 'holdings'}">持仓标的</button></div>`;
  const dial = part==='dial'?wbAllocationMap(segments):part !== 'list' ? `<button id="wb-open-allocation" class="alloc-chart wb-allocation-open" data-act="wb-allocation-open" aria-haspopup="dialog" aria-label="查看资产占比明细">${wbAllocationDial(segments, held.length)}</button>` : '';
  const list = part !== 'dial' ? `<div class="wb-allocation-list">${segments.map(s => `<${s.id ? 'button' : 'div'} class="wb-allocation-row" ${s.id ? `data-act="wb-summary-detail" data-id="${s.id}"` : ''}><span class="nm"><span class="legend-dot" style="background:${esc(s.color)}"></span>${esc(s.label)}<span class="wb-allocation-bar" aria-hidden="true"><i style="width:${Math.max(0,Math.min(100,num(s.pct)))}%;background:${esc(s.color)}"></i></span></span><strong>${money(s.value)}</strong><span>${num(s.pct).toFixed(1)}%</span></${s.id ? 'button' : 'div'}>`).join('')}</div>` : '';
  const body = segments.length ? `<div class="wb-allocation">${dial}${list}</div>` : '<div class="empty">暂无持仓，添加第一笔交易后显示资产占比。</div>';
  if (part === 'list') return `<div class="wb-allocation-detail">${switcher}${body}</div>`;
  return wbSection('allocation', '持仓占比', switcher + body + (part==='dial'?wbAllocationProfile():''));
}
let terminalTelemetryTimer=null,terminalFrameMeter=null,terminalFrameRate=null,terminalInteractionMs=null,terminalInputKeyboard=false;
function updateTerminalFrameReadout() {
  if(typeof document==='undefined')return;
  const text=terminalFrameRate==null?'— FPS':`${terminalFrameRate.fps} FPS`;
  document.querySelectorAll?.('[data-terminal-fps]').forEach(el=>{
    if(el.textContent!==text)el.textContent=text;
    el.dataset.state=terminalFrameRate?.active?'active':'idle';
    el.title=terminalFrameRate?`最近一次网页交互/动画采样：${terminalFrameRate.durationMs}ms；最慢帧 ${terminalFrameRate.worstFrameMs}ms；超过50ms ${terminalFrameRate.stalls}帧；输入到呈现 ${terminalInteractionMs==null?'—':terminalInteractionMs+'ms'}。非显示器刷新率，不等于GPU呈现帧率。`:'等待网页交互或动画，空闲时不持续采样。';
  });
}
function syncTerminalFrameMeter() {
  if(!terminalFrameMeter)return;
  if(document.hidden||!document.querySelector('[data-terminal-fps]'))terminalFrameMeter.stop();
}
function markPageMotion(duration=300) {
  if(typeof document==='undefined'||document.hidden||!document.querySelector('[data-terminal-fps]'))return;
  terminalFrameMeter?.activity?.(duration);
}
function startTerminalFrameMeter() {
  if(typeof requestAnimationFrame!=='function'||typeof document==='undefined')return;
  if(!terminalFrameMeter){
    terminalFrameMeter=createFrameMeter({requestFrame:cb=>requestAnimationFrame(cb),cancelFrame:id=>cancelAnimationFrame(id),onSample:fps=>{terminalFrameRate=fps;updateTerminalFrameReadout();}});
    document.addEventListener('visibilitychange',syncTerminalFrameMeter);
    window.addEventListener?.('pagehide',()=>terminalFrameMeter.stop());
    window.addEventListener?.('pageshow',syncTerminalFrameMeter);
    for(const name of ['pointerdown','wheel','scroll','keydown'])document.addEventListener(name,()=>{
      if(name==='keydown')terminalInputKeyboard=true;else if(name==='pointerdown')terminalInputKeyboard=false;
      markPageMotion(name==='scroll'?180:350);
    },{capture:true,passive:true});
    document.addEventListener('pointermove',event=>{
      const target=event.composedPath?.()[0]||event.target;
      if(event.buttons||target?.closest?.('.mt-canvas,.tl-trend-svg,.wb-map'))markPageMotion(180);
    },{capture:true,passive:true});
    document.addEventListener('animationstart',event=>markPageMotion(Math.min(1200,parseFloat(getComputedStyle(event.target).animationDuration)*1000||250)),true);
    document.addEventListener('transitionrun',()=>markPageMotion(250),true);
    if(typeof PerformanceObserver!=='undefined'&&PerformanceObserver.supportedEntryTypes?.includes('event')){
      let newest=0,interaction=0;
      try{new PerformanceObserver(list=>{
        for(const entry of list.getEntries()){
          if(!entry.interactionId||entry.startTime<newest)continue;
          terminalInteractionMs=entry.interactionId===interaction?Math.max(terminalInteractionMs||0,entry.duration):entry.duration;
          newest=entry.startTime;interaction=entry.interactionId;
        }
        updateTerminalFrameReadout();
      }).observe({type:'event',buffered:false,durationThreshold:16});}catch{/* Older browsers retain activity cadence only. */}
    }
  }
  syncTerminalFrameMeter();updateTerminalFrameReadout();
}
function updateTerminalTelemetry() {
  if(typeof document==='undefined'||document.hidden)return;
  const clock=new Date().toLocaleTimeString('en-GB',{timeZone:'Asia/Shanghai',hour12:false});
  document.querySelectorAll?.('[data-terminal-clock]').forEach(el=>{el.textContent=clock;});
  const demo=typeof window!=='undefined'&&window.__UI_PREVIEW_READONLY__;
  document.querySelectorAll?.('[data-terminal-latency]').forEach(el=>{el.textContent=!demo&&Number.isFinite(S.apiLatency)?`${Math.round(S.apiLatency)} ms`:'— ms';});
}
function startTerminalTelemetry() {
  updateTerminalTelemetry();
  startTerminalFrameMeter();
  if(terminalTelemetryTimer===null&&typeof setInterval==='function')terminalTelemetryTimer=setInterval(updateTerminalTelemetry,1000);
}
function mountAllocationInteraction() {
  const map=root.querySelector?.('.wb-allocation-rank')||root.querySelector?.('.wb-map');
  if(map){
    if(map.dataset.bound)return;map.dataset.bound='1';
    const readout=map.querySelector('.wb-map-readout')||map.parentElement.querySelector('.wb-map-readout');
    const read=ev=>{const tile=ev.target.closest?.('[data-map-readout]');if(tile&&map.contains(tile))readout.textContent=tile.dataset.mapReadout;};
    map.onpointerover=read;map.addEventListener('focusin',read);
    map.onpointerleave=()=>{if(!map.contains(document.activeElement))readout.textContent=readout.dataset.mapDefault;};
    map.addEventListener('focusout',ev=>{if(!map.contains(ev.relatedTarget))readout.textContent=readout.dataset.mapDefault;});
    return;
  }
  const button=root.querySelector?.('.wb-allocation-open');
  if(!button?.dataset||button.dataset.dialBound)return;
  const svg=button.querySelector('.wb-dial');if(!svg)return;
  button.dataset.dialBound='1';
  const arcs=[...svg.querySelectorAll('[data-dial-index]')];
  const targets=['[data-dial-heading]','[data-dial-percent]','[data-dial-name]','[data-dial-amount]'].map(s=>svg.querySelector(s));
  const initial=targets.map(el=>el.textContent);let selected=-1;
  const select=index=>{
    selected=index;svg.toggleAttribute('data-inspecting',index>=0);
    arcs.forEach((arc,i)=>arc.classList.toggle('is-active',i===index));
    if(index<0){targets.forEach((el,i)=>{el.textContent=initial[i];});return;}
    const arc=arcs[index],label=Array.from(arc.dataset.dialLabel);
    targets[0].textContent=WB_UI.allocation==='holdings'?'当前持仓':'当前类别';
    targets[1].textContent=Number(arc.dataset.dialPct).toFixed(1);
    targets[2].textContent=label.length>11?label.slice(0,10).join('')+'…':label.join('');
    targets[3].textContent=money(Number(arc.dataset.dialValue));
  };
  button.onpointermove=ev=>{const arc=ev.target.closest?.('[data-dial-index]');if(arc&&svg.contains(arc)&&selected!==Number(arc.dataset.dialIndex))select(Number(arc.dataset.dialIndex));};
  button.onpointerleave=()=>select(-1);button.onblur=()=>select(-1);
  button.onkeydown=ev=>{if(!['ArrowLeft','ArrowRight','Home','End','Escape'].includes(ev.key)||!arcs.length)return;ev.preventDefault();select(ev.key==='Escape'?-1:ev.key==='Home'?0:ev.key==='End'?arcs.length-1:(selected+(ev.key==='ArrowLeft'?-1:1)+arcs.length)%arcs.length);};
}
function terminalSemiArc(start,end) {
  const point=f=>[48+36*Math.cos(Math.PI*(1+f)),48+36*Math.sin(Math.PI*(1+f))].map(v=>v.toFixed(3)).join(' ');
  return `M${point(start)} A36 36 0 0 1 ${point(end)}`;
}
function terminalSignalWidgets(held,ov) {
  const known=held.filter(p=>!p.priceMissing&&p.unrealizedBase!=null&&Number.isFinite(Number(p.unrealizedBase))),gains=known.filter(p=>num(p.unrealizedBase)>0),losses=known.filter(p=>num(p.unrealizedBase)<0);
  const decisive=gains.length+losses.length,win=decisive?gains.length/decisive*100:0;
  const cost=num(ov.totalCost),returnPct=cost>0&&ov.totalUnrealized!=null?num(ov.totalUnrealized)/cost*100:null;
  const gainValue=gains.reduce((sum,p)=>sum+Math.max(0,num(p.marketValueBase)),0),lossValue=losses.reduce((sum,p)=>sum+Math.max(0,num(p.marketValueBase)),0),directional=gainValue+lossValue,gainPct=directional?gainValue/directional*100:0;
  return `<button class="tl-metric tl-signal" data-act="wb-summary" data-panel="total" title="按已取得报价的持仓浮动盈亏分类，不代表历史交易表现；不含未定盈亏持仓"><span>盈利 / 亏损持仓</span><div class="tl-signal-body"><strong><b class="up">${gains.length}</b><i>/</i><b class="down">${losses.length}</b></strong><svg class="tl-semi" viewBox="0 0 96 58" aria-hidden="true">${decisive?`${gains.length?`<path class="tl-gauge-gain" d="${terminalSemiArc(0,Math.max(0,win/100-(losses.length ? .004 : 0)))}"/>`:''}${losses.length?`<path class="tl-gauge-loss" d="${terminalSemiArc(Math.min(1,win/100+(gains.length ? .004 : 0)),1)}"/>`:''}`:`<path class="tl-gauge-track" d="${terminalSemiArc(0,1)}"/>`}</svg></div><small>持平 ${known.length-decisive} · 待核算 ${held.length-known.length}</small></button>
    <button class="tl-metric tl-signal" data-act="wb-summary" data-panel="total" title="当前持仓浮动盈亏 ÷ 持仓成本；不含已实现盈亏和待确认资金"><span>持仓收益率</span><div class="tl-signal-body"><strong class="${returnPct==null?'flat':clsOf(returnPct)}">${returnPct==null?'—':pct(returnPct)}</strong></div><small>浮动收益 / 持仓成本</small></button>
    <button class="tl-metric tl-signal tl-value-split" data-act="wb-summary" data-panel="assets" title="仅比较浮盈、浮亏持仓对应的市值，不是盈亏金额；持平和缺少报价不计入比例"><span>盈亏持仓市值比</span><div class="tl-signal-body"><strong><b class="up">${directional?gainPct.toFixed(1)+'%':'—'}</b><i>/</i><b class="down">${directional?(100-gainPct).toFixed(1)+'%':'—'}</b></strong></div><div class="tl-split-bar" aria-hidden="true"><i class="tl-split-gain" style="width:${gainPct}%"></i><i class="tl-split-loss" style="width:${directional?100-gainPct:0}%"></i></div><small><span class="up">盈仓 ${money(gainValue)}</span><span class="down">亏仓 ${money(lossValue)}</span></small></button>`;
}
function terminalTrendPoints(rows) {
  const valid=new Map();
  for(const p of rows||[]){
    if(!p||!/^\d{4}-\d{2}-\d{2}$/.test(p.date||'')||p.cost==null)continue;
    const time=Date.parse(p.date+'T00:00:00Z'),value=p.value==null?null:Number(p.value),cost=Number(p.cost);
    if(!Number.isFinite(time)||(value!==null&&!Number.isFinite(value))||!Number.isFinite(cost))continue;
    valid.set(p.date,{date:p.date,time,value,cost,pnl:value===null?null:value-cost,missingSymbols:p.missingSymbols||[]});
  }
  const points=[...valid.values()].sort((a,b)=>a.time-b.time),days=WB_UI.terminalRange??90;
  const cutoff=days&&points.length?points.at(-1).time-days*86400000:-Infinity;
  return points.filter(p=>p.time>=cutoff);
}
function terminalTrendTone(points,index,key) {
  return points[index]?.[key]==null?'flat':key==='cost'?'tl-amber':key==='value'?'up':clsOf(points[index]?.pnl);
}
function terminalRangeMenu() {
  const ranges=[[30,'1月'],[90,'3月'],[365,'1年'],[1095,'3年'],[1825,'5年'],[0,'全部']],days=WB_UI.terminalRange??90,label=ranges.find(r=>r[0]===days)?.[1]||'3月';
  return `<details class="tl-range-menu"><summary aria-label="调整时间跨度，当前${label}" title="调整三个图表的时间跨度">${wbIcon('<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M8 3v4m8-4v4M4 10h16"/>')}<span>${label}</span></summary><div class="tl-range-options" role="group" aria-label="图表时间跨度">${ranges.map(([value,text])=>`<button data-act="tl-range" data-days="${value}" aria-pressed="${days===value}">${text}</button>`).join('')}</div></details>`;
}
const trendControls=()=>`<div class="fin-actions"><button class="btn sm ghost" data-act="finance-return" data-metric="trend">明细</button>${terminalRangeMenu()}</div>`;
function terminalTrendPanels(rows) {
  const points=terminalTrendPoints(rows);
  return [['pnl','走势收益'],['value','持仓市值'],['cost','净投入']].map(([key,label],seriesIndex)=>{
    const last=points.at(-1),tone=terminalTrendTone(points,points.length-1,key);
    const known=points.filter(p=>p[key]!=null);
    if(points.length<2||!known.length)return `<section class="tl-panel tl-trend"><header class="tl-panel-head"><h3>${label}</h3>${key==='pnl'?trendControls():''}</header><div class="empty">${S.curve.loading?'正在读取历史…':points.some(p=>p.value===null)?'历史报价待补全，暂不计算收益':S.curve.error?'走势读取失败':'至少两个记录日后显示走势'}</div></section>`;
    const low=Math.min(...known.map(p=>p[key]),...(key==='pnl'?[0]:[])),high=Math.max(...known.map(p=>p[key]),...(key==='pnl'?[0]:[])),pad=(high-low||Math.max(1,Math.abs(high)*.02))*.12;
    const min=key!=='pnl'&&low>=0?Math.max(0,low-pad):low-pad,max=high+pad,x=p=>48+(p.time-points[0].time)/(last.time-points[0].time||1)*368,y=p=>22+(max-p[key])/(max-min)*155;
    // Each vertex is an actual observation. No invented daily interpolation data.
    const segments=[];let segment=[];
    for(const p of points){if(p[key]===null){if(segment.length)segments.push(segment);segment=[];}else segment.push(p);}
    if(segment.length)segments.push(segment);
    const draw=rows=>rows.map((p,i)=>`${i?'L':'M'}${x(p).toFixed(2)},${y(p).toFixed(2)}`).join(' ');
    const path=segments.map(draw).join(' '),zero=y({[key]:0}),base=key==='pnl'?zero:177;
    const area=segments.map(rows=>`${draw(rows)}L${x(rows.at(-1))},${base}L${x(rows[0])},${base}Z`).join(' ');
    const tickValues=Array.from({length:4},(_,i)=>min+(max-min)*i/3).filter(v=>key!=='pnl'||Math.abs(y({[key]:v})-zero)>13);
    if(key==='pnl')tickValues.push(0);
    const ticks=tickValues.map(v=>`<text class="tl-axis" x="40" y="${y({[key]:v})+3}" text-anchor="end">${Math.abs(v)>=1000?(v/1000).toFixed(Math.abs(v)>=100000?0:1).replace(/\.0$/,'')+'K':Math.round(v).toLocaleString('en-US')}</text>`).join('');
    const clips=key==='pnl'?`<clipPath id="tl-pnl-positive"><rect x="47" y="0" width="370" height="${zero}"/></clipPath><clipPath id="tl-pnl-negative"><rect x="47" y="${zero}" width="370" height="${214-zero}"/></clipPath>`:'';
    const lines=key==='pnl'?['up','down'].map((direction,i)=>`<g class="${direction}" clip-path="url(#tl-pnl-${i?'negative':'positive'})"><path class="tl-data-line" data-trend-direction="${direction}" d="${path}"/><path d="${area}" fill="currentColor" opacity=".07"/></g>`).join(''):`<path class="tl-data-line" d="${path}"/>`;
    const dates=[points[0],points[Math.floor((points.length-1)/2)],last].map((p,i)=>`<text class="tl-axis" x="${x(p)}" y="202" text-anchor="${i===0?'start':i===2?'end':'middle'}">${esc(p.date.slice(points[0].date.slice(0,4)!==last.date.slice(0,4)?0:5).replaceAll('-','/'))}</text>`).join('');
    const gradient=`tl-series-${key}`;
    return `<section class="tl-panel tl-trend ${tone}" data-trend-key="${key}" data-trend-min="${min}" data-trend-max="${max}"><header class="tl-panel-head"><h3>${label}${''}</h3><span class="sr-only" data-trend-date>${esc(last.date)}</span>${key==='pnl'?trendControls():''}</header><div class="tl-trend-readout"><strong class="${tone}" data-trend-value>${key==='pnl'?signed(last[key]):money(last[key])}</strong><span>${last[key]===null?'历史报价待补全':key==='pnl'?'市值 − 净投入':key==='value'?'市值变化含新增投入':'人民币 · 实际记录'}</span></div><svg class="tl-trend-svg" viewBox="0 0 440 214" role="group" tabindex="0" aria-label="${label}。移动鼠标或左右方向键，联动查看三个图表的记录日期与金额。空缺段为历史报价待补全。"><defs>${clips}<linearGradient id="${gradient}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="currentColor" stop-opacity=".12"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>${ticks}${key==='pnl'?`<path class="tl-zero-axis" d="M48 ${zero}H416"/>`:`<path d="${area}" fill="url(#${gradient})"/>`}${lines}${last[key]===null?'':`<circle class="tl-latest-dot" cx="${x(last)}" cy="${y(last)}" r="2.7"/>`}<g class="tl-trend-cursor" hidden><path class="tl-cursor-line" d="M416 18V180"/><circle r="3.5"/></g>${dates}</svg><span class="sr-only" data-trend-announcement aria-live="polite"></span></section>`;
  }).join('');
}
function mountTerminalTrends() {
  const host=root.querySelector?.('[data-terminal-trends]');
  if(!host||host.dataset.bound)return;
  host.dataset.bound='1';const points=terminalTrendPoints(S.curve.points);if(points.length<2)return;
  let selected=points.length-1,frame=null,inspectingPoint=false;
  const read=(index,inspecting=true)=>{
    const next=Math.max(0,Math.min(points.length-1,index));
    if(next===selected&&inspecting===inspectingPoint)return;
    selected=next;inspectingPoint=inspecting;const p=points[selected];
    for(const panel of host.querySelectorAll('[data-trend-key]')){
      const key=panel.dataset.trendKey,x=48+(p.time-points[0].time)/(points.at(-1).time-points[0].time||1)*368;
      const y=p[key]===null?null:22+(Number(panel.dataset.trendMax)-p[key])/(Number(panel.dataset.trendMax)-Number(panel.dataset.trendMin))*155;
      panel.querySelector('[data-trend-value]').textContent=key==='pnl'?signed(p[key]):money(p[key]);
      panel.querySelector('[data-trend-value]').className=terminalTrendTone(points,selected,key);
      panel.querySelector('[data-trend-date]').textContent=p.date;
      const cursor=panel.querySelector('.tl-trend-cursor');cursor.setAttribute('class','tl-trend-cursor '+terminalTrendTone(points,selected,key));cursor.toggleAttribute('hidden',!inspecting);
      cursor.querySelector('path').setAttribute('d',`M${x} 18V180`);cursor.querySelector('circle').setAttribute('visibility',y===null?'hidden':'visible');if(y!==null){cursor.querySelector('circle').setAttribute('cx',x);cursor.querySelector('circle').setAttribute('cy',y);}
    }
  };
  host.onpointermove=ev=>{
    const svg=ev.target.closest('.tl-trend-svg');if(!svg)return;
    const rect=svg.getBoundingClientRect(),ratio=Math.max(0,Math.min(1,(ev.clientX-rect.left-rect.width*48/440)/(rect.width*368/440)));
    const target=points[0].time+ratio*(points.at(-1).time-points[0].time);let low=0,high=points.length-1;
    while(low<high){const mid=(low+high)>>>1;if(points[mid].time<target)low=mid+1;else high=mid;}
    const index=low>0&&target-points[low-1].time<=points[low].time-target?low-1:low;
    if(frame)cancelAnimationFrame(frame);frame=requestAnimationFrame(()=>{if(host.isConnected)read(index);});
  };
  host.onpointerleave=()=>{cancelAnimationFrame(frame);read(points.length-1,false);};
  host.onkeydown=ev=>{if(!ev.target.matches('.tl-trend-svg'))return;if(ev.key==='Enter'){ev.preventDefault();openFinance('return','trend',points[selected].date);return;}if(!['ArrowLeft','ArrowRight','Home','End','Escape'].includes(ev.key))return;ev.preventDefault();read(ev.key==='Escape'||ev.key==='End'?points.length-1:ev.key==='Home'?0:selected+(ev.key==='ArrowLeft'?-1:1),ev.key!=='Escape');const live=ev.target.closest('[data-trend-key]').querySelector('[data-trend-announcement]');live.textContent=points[selected].date+'，'+ev.target.closest('[data-trend-key]').querySelector('[data-trend-value]').textContent;};
}
function overviewMiniAssets(held) {
  const ranked=[...held].sort((a,b)=>num(b.marketValueBase)-num(a.marketValueBase));
  const selected=[],seenCategories=new Set(),seenAssets=new Set();
  const key=p=>p.assetId??(p.market&&p.symbol?p.market+':'+p.symbol:p);
  const add=p=>{if(!seenAssets.has(key(p))){selected.push(p);seenAssets.add(key(p));}};
  for(const p of ranked){
    const category=p.category||p.market+':'+p.symbol;
    if(seenCategories.has(category))continue;
    seenCategories.add(category);add(p);if(selected.length===8)return selected;
  }
  for(const p of ranked){add(p);if(selected.length===8)break;}
  return selected.sort((a,b)=>num(b.marketValueBase)-num(a.marketValueBase));
}
function miniPricePlot(data) {
  const bars=(data.bars||[]).filter(b=>Number.isFinite(Number(b.close))&&Number(b.close)>0).slice(-28);
  if(bars.length<2)return '<span class="tl-mini-empty">历史数据不足</span>';
  const low=Math.min(...bars.map(b=>Number(b.close))),high=Math.max(...bars.map(b=>Number(b.close))),pad=(high-low||high*.02)*.12;
  const y=v=>7+(high+pad-v)/(high-low+2*pad)*58,x=i=>7+i/(bars.length-1)*126;
  const tone=clsOf(bars.at(-1).close-bars[0].close),path=bars.map((b,i)=>`${i?'L':'M'}${x(i)} ${y(b.close)}`).join(' ');
  return `<svg viewBox="0 0 140 72" role="img" aria-label="最近${bars.length}个收盘记录走势"><path class="${tone}" d="${path}"/><circle class="${tone}" cx="${x(bars.length-1)}" cy="${y(bars.at(-1).close)}" r="1.8"/></svg>`;
}
function holdingShortName(p) {
  if(p.market!=='CN_FUND')return p.symbol||p.name||'—';
  const name=String(p.name||''),issuer=(name.match(/易方达|华泰柏瑞|汇添富|南方|天弘|广发|华安|富国|嘉实|招商|建信|大成|摩根|宝盈|万家|景顺|国泰/)||[])[0]||'';
  const category=p.symbol==='000043'||/美国成长/.test(name)?'美国成长':p.symbol==='017641'||/标普\s*500|s\s*&\s*p\s*500/i.test(name)?'标普500':/(?:纳斯达克|纳指)\s*100|nasdaq[\s-]*100/i.test(name)?'纳指100':/红利低波/.test(name)?'红利低波':/红利/.test(name)?'红利':/科技/.test(name)?'科技':/黄金/.test(name)?'黄金':/债/.test(name)?'债基':/医药|医疗/.test(name)?'医药':p.symbol||'基金';
  return issuer+category+(issuer||category===p.symbol?'':' '+(p.symbol||''));
}
const holdingMiniCache=new Map();
let holdingMiniObserver;
function mountHoldingMinis() {
  holdingMiniObserver?.disconnect();
  if(typeof document==='undefined'||document.hidden)return;
  const nodes=[...root.querySelectorAll?.('[data-holding-mini]')||[]];
  if(!nodes.length)return;
  const epoch=S.sessionEpoch;
  for(const key of holdingMiniCache.keys())if(!key.startsWith(epoch+':'))holdingMiniCache.delete(key);
  const load=async node=>{
    if(!node.isConnected||epoch!==S.sessionEpoch)return;
    const key=epoch+':'+node.dataset.market+':'+node.dataset.symbol;
    let entry=holdingMiniCache.get(key);
    if(!entry||Date.now()-entry.time>(entry.failed?60000:900000)){
      entry={time:Date.now(),failed:false,promise:api(`/api/market/chart?market=${encodeURIComponent(node.dataset.market)}&symbol=${encodeURIComponent(node.dataset.symbol)}&interval=1d&view=mini`)};
      holdingMiniCache.set(key,entry);
      while(holdingMiniCache.size>24)holdingMiniCache.delete(holdingMiniCache.keys().next().value);
    }
    try{
      if(node.dataset.miniCache===String(entry.time))return;
      const data=await entry.promise;
      if(!node.isConnected||epoch!==S.sessionEpoch)return;
      if(node.dataset.miniCache===String(entry.time))return;
      const entryPaint=!entry.painted;
      node.innerHTML=miniPricePlot(data);
      node.dataset.miniCache=String(entry.time);
      node.title=[data.kind==='nav'?'净值走势':'收盘价走势',data.source,data.stale?'缓存行情':''].filter(Boolean).join(' · ');
      if(entryPaint){entry.painted=true;fadeContent(node.querySelector('svg'),{duration:150});}
    }catch{
      if(!entry.failed){entry.failed=true;entry.time=Date.now();}
      if(node.isConnected&&epoch===S.sessionEpoch){
        node.dataset.miniCache=String(entry.time);
        if(node.querySelector('svg'))node.title='走势暂未更新 · 显示上次记录';
        else node.innerHTML='<span class="tl-mini-empty">走势暂不可用</span>';
      }
    }
  };
  if(typeof IntersectionObserver==='function'){
    holdingMiniObserver=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){holdingMiniObserver.unobserve(entry.target);void load(entry.target);}},{rootMargin:'80px'});
    nodes.forEach(node=>holdingMiniObserver.observe(node));
  }else nodes.forEach(node=>void load(node));
}
function viewOverview({includeTrends=true}={}) {
  const ov = S.overview;
  if (!ov) return S.err ? '' : '<div class="empty">正在读取账本…</div>';
  const pending = S.pending?.count || ov.confirmCount || 0;
  const todo = S.plans.reduce((n,p) => n + num(p.stats?.counts?.PENDING) + num(p.stats?.counts?.FAILED),0);
  const held = S.positions.filter(p => p.hasPosition);
  const points = S.curve.points || [];
  const todayItems=S.today?.items||[];
  const todayQuotes=todayItems.filter(item=>item.isTodayQuote&&!item.priceMissing);
  const todayStatus=todayQuotes.some(item=>item.isEstimate)?' · 含估值':todayItems.length&&!todayQuotes.length?' · 暂无今日报价':'';
  const metric=(label,value,note,action,panel,tone='')=>`<button class="tl-metric" data-act="${action}" ${panel?`data-${action==='tab'?'tab':'panel'}="${panel}"`:''}><span>${label}</span><strong class="${tone}">${value}</strong><small>${note}</small></button>`;
  const active=S.plans.filter(p=>p.status==='ACTIVE'||p.status==='RUNNING');
  const panel=(title,extra,body,classes='')=>`<section class="tl-panel ${classes}"><header class="tl-panel-head"><h2>${title}</h2>${extra}</header>${body}</section>`;
  const activity='<section class="tl-panel tl-global"><header class="tl-panel-head"><h2>环球指数与要闻</h2><span>近一月 · 日线</span></header><div class="gb-host" data-market-brief-host></div></section>';
  return `<div class="wb-overview tl-dashboard">
    <div class="tl-metrics">
      ${metric('资产净值 · '+esc(S.base),money(ov.netWorth??ov.totalValue),'含已扣款待确认资金','wb-summary','assets')}
      ${metric('今日收益',signed(ov.todayPnl),pct(ov.todayPnlPct)+todayStatus,'wb-summary','today',clsOf(ov.todayPnl))}
      ${metric('累计收益',signed(ov.totalPnl),pct(ov.totalPnlPct)+' · 查看收益日历','wb-summary','total',clsOf(ov.totalPnl))}
      ${metric('持仓标的',String(ov.positionCount||0),'已确认持仓 · 查看资产明细','tab','positions')}
      ${metric('待确认金额',money(ov.confirmValue??ov.pendingValue),pending?`${pending} 笔 · 查看确认日期`:'暂无待确认事项','wb-summary','pending')}
      ${metric('定投运行',`${active.length} / ${S.plans.length}`,todo?`${todo} 笔待处理`:'查看计划与下期排期','tab','plans',todo?'tl-amber':'')}
    </div>
    <div class="tl-secondary-metrics">
      ${metric('持仓市值',money(ov.totalValue),'不含待确认资金','wb-summary','assets')}
      ${metric('持仓投入',money(ov.totalCost),'当前已确认持仓成本','wb-summary','assets')}
      ${metric('浮动盈亏',signed(ov.totalUnrealized),'已确认持仓的浮动收益','wb-summary','total',clsOf(ov.totalUnrealized))}
      ${terminalSignalWidgets(held,ov)}
    </div>
    ${upcomingUsSchedule(S.dcaSummary?.tradingCalendars)}
    <div class="tl-trend-grid" data-terminal-trends>${includeTrends?terminalTrendPanels(points):''}</div>
    <div class="hint-line" role="status" ${S.curve.error?'':'hidden'}>${S.curve.error?'走势暂未更新 <button class="btn sm" data-act="curve-retry">重试走势</button>':''}</div>
    <div class="tl-lower-grid tl-home-grid">
      ${activity}
      ${panel('持仓占比',`<span>${held.length} 个标的</span>`,wbAllocation('dial'),'tl-allocation home-allocation')}
      ${panel('持仓行情','<span>'+Math.min(8,held.length)+' 个标的 · 日线</span>',`<div class="tl-mini-grid">${overviewMiniAssets(held).map(p=>`<button class="tl-mini-card" data-act="detail" data-id="${Number(p.assetId)}" title="${esc(p.name)}"><span class="tl-mini-name">${esc(holdingShortName(p))}</span><strong class="${clsOf(p.changePct)}">${p.priceMissing?'—':fmtSmart(p.price)}</strong><small class="${clsOf(p.changePct)}">${p.priceMissing?'暂无报价':pct(p.changePct)}</small><span class="tl-mini-chart" data-holding-mini data-market="${esc(p.market)}" data-symbol="${esc(p.symbol)}"><span class="tl-mini-empty">读取走势…</span></span><span class="tl-mini-state">${esc(p.currency||S.base)} · ${esc(p.priceStateText||'最新行情')}${p.isStale?' · 缓存':''}</span></button>`).join('')||'<div class="empty">暂无持仓</div>'}</div>`,'tl-account tl-holding-minis')}
      <section class="tl-panel tl-home-events"><div data-market-events-host><div class="empty">正在读取重要事件…</div></div></section>
      ${panel('账单',`<button class="hb-link" data-act="tab" data-tab="wallet">查看账单</button>`,`<div data-wallet-brief-host aria-busy="true"><p class="hb-status" role="status">正在读取账单…</p></div>`,'tl-home-bills')}
    </div>


  </div>`;
}
// ============================================================
//  异步只读数据缓存
//  数据在 mountAsyncPanels() 里异步补齐并缓存进 S，重渲染时直接可用。
// ============================================================
// 每个面板共享在途请求。失效时更换槽位，旧请求不能覆盖新账本。
const asyncPanelCache = new Map();
let walletBriefModule=null,walletBriefPromise=null;
const walletBriefError='<div class="hb-status"><span role="status">账单暂不可用</span><button class="hb-link" data-act="wallet-brief-retry">重试</button></div>';
function invalidateAsyncPanels({clear=false}={}) {
  asyncPanelCache.clear();
  if (clear) { S.walletBrief=null; S.apiTokenState=null; S.apiTokenNew=''; }
}
async function loadAsyncPanel(key, fetcher, apply, ttl=60000) {
  const cached=asyncPanelCache.get(key);
  if (cached?.promise) return cached.promise;
  if (cached && Date.now()-cached.at < (cached.failed ? 60000 : ttl)) return;
  const epoch=S.sessionEpoch, slot={at:0,failed:false,promise:null};
  asyncPanelCache.set(key,slot);
  slot.promise=(async()=>{
    let value,failed=false;
    try { value=await fetcher(); } catch { failed=true; }
    if (epoch!==S.sessionEpoch || asyncPanelCache.get(key)!==slot) return;
    slot.at=Date.now(); slot.failed=failed;
    apply(value,failed);
  })().finally(()=>{slot.promise=null;});
  return slot.promise;
}
/** 懒加载并有界重试；不重建页面，也不覆盖目标输入框。 */
async function mountAsyncPanels() {
  const tokenEl=()=>root.querySelector('[data-token-state]');
  const jobs=[];
  const billHost=root.querySelector('[data-wallet-brief-host]');
  if(billHost&&!document.hidden)jobs.push((async()=>{
    try{
      if(!walletBriefModule)walletBriefModule=await (walletBriefPromise||=import('./wallet-brief.js?v=experience-detail-20261128-1').catch(error=>{walletBriefPromise=null;throw error;}));
      if(!billHost.isConnected)return;
      const show = value => {
        const host = root.querySelector('[data-wallet-brief-host]');
        if (!host || host.walletBriefValue === value) return;
        host.walletBriefValue = value;
        const retryFocused = host.contains(document.activeElement);
        host.setAttribute('aria-busy','false');
        host.innerHTML = value ? walletBriefModule.renderWalletBrief(value) : walletBriefError;
        if(retryFocused)(host.querySelector('button') || host.closest('.tl-home-bills')?.querySelector('.hb-link'))?.focus();
      };
      if (S.walletBrief) show(S.walletBrief);
      else if (asyncPanelCache.get('wallet-brief')?.failed) show(null);
      await loadAsyncPanel('wallet-brief',()=>api('/api/wallet/brief'),(value,failed)=>{
        if (!failed) S.walletBrief=value;
        show(S.walletBrief ?? null);
      },300000);
    }catch{if(billHost.isConnected){billHost.setAttribute('aria-busy','false');billHost.innerHTML=walletBriefError;}}
  })());
  if(tokenEl())jobs.push(loadAsyncPanel('token',()=>api('/api/auth/token'),(value,failed)=>{
    S.apiTokenState=failed?null:value;
    const el=tokenEl();if(el)el.innerHTML=failed?'<span class="sub">令牌状态暂不可用，稍后自动重试</span>':tokenStateInner(value);
  }));
  await Promise.all(jobs);
}
function modalAllocation() {
  return `<header class="wb-detail-header"><h2>持仓占比明细</h2><button class="btn ghost" data-act="close-modal" aria-label="关闭占比明细">关闭 ×</button></header><div class="wb-detail-body">${wbAllocation('list',S.modal?.props?.allocationMode||'holdings')}</div>`;
}
function wbMovers() {
  const movers = S.positions.filter(p => p.hasPosition && !p.priceMissing).sort((a,b) => Math.abs(num(b.dayChangePct)) - Math.abs(num(a.dayChangePct))).slice(0,5);
  return `<section class="wb-summary-movers" aria-labelledby="wb-movers-heading"><h3 id="wb-movers-heading">持仓异动</h3><p class="sub">按最新报价涨跌幅排序；休市及旧行情不代表今日收益。</p>${movers.length ? `<div class="wb-movers">${movers.map(p => `<button class="wb-mover" data-act="wb-summary-detail" data-id="${p.assetId}"><span class="wb-mover-name"><strong>${esc(p.name)}</strong><small>${esc(p.symbol)} · ${esc(p.priceStateText || '最新行情')}${p.isStale ? ' · 旧行情' : ''}</small></span><span class="wb-mover-value"><b class="${clsOf(p.dayChangePct)}">${pct(p.dayChangePct)}</b><small class="${clsOf(p.dayChangeBase)}">${signed(p.dayChangeBase)}</small></span></button>`).join('')}</div>` : '<div class="empty">暂无可用的持仓行情</div>'}</section>`;
}
function modalSummary({ panel = 'assets' } = {}) {
  const ov = S.overview || {};
  const tabs = [['assets','资产'],['today','今日收益'],['total','累计收益'],['pending','待确认']];
  const assets = `<div class="kv"><div><div class="k">持仓市值</div><div class="v">${money(ov.totalValue)}</div></div><div><div class="k">待确认</div><div class="v">${money(ov.confirmValue ?? ov.pendingValue)}</div></div><div><div class="k">持仓投入</div><div class="v">${money(ov.totalCost)}</div></div></div>
    <div class="wb-allocation-list">${S.positions.filter(p => p.hasPosition).map(p => `<button class="wb-allocation-row" data-act="wb-summary-detail" data-id="${p.assetId}"><span class="nm">${esc(p.name)}<small>${esc(p.symbol)} · ${p.priceMissing ? '行情缺失' : esc(p.priceStateText || '最新行情')}${p.isStale ? ' · 旧行情' : ''}</small></span><strong>${money(p.marketValueBase)}</strong></button>`).join('') || '<div class="empty">暂无持仓</div>'}</div>`;
  const total = `<div class="kv"><div><div class="k">累计总收益</div><div class="v ${clsOf(ov.totalPnl)}">${signed(ov.totalPnl)}</div></div><div><div class="k">浮动盈亏</div><div class="v ${clsOf(ov.totalUnrealized)}">${signed(ov.totalUnrealized)}</div></div><div><div class="k">已实现盈亏</div><div class="v ${clsOf(ov.totalRealized)}">${signed(ov.totalRealized)}</div></div><div><div class="k">累计净投入</div><div class="v">${money(ov.netInvested)}</div></div><div><div class="k">累计手续费</div><div class="v">${money(ov.fees)}</div></div><div><div class="k">累计分红</div><div class="v">${money(ov.dividend)}</div></div></div><p class="hint-line">累计收益包含浮动与已实现收益；日历沿用原有每日核算口径。</p>${viewCalendar()}`;
  const body = panel === 'today' ? viewTodayDetail({withMovers:true}) : panel === 'pending' ? viewPending() : panel === 'total' ? total : assets;
  const sourceButton=['today','total'].includes(panel)?'<div class="fin-actions"><button class="btn sm" data-act="finance-return" data-metric="'+panel+'">收益计算明细</button></div>':'';
  return `<header class="wb-detail-header"><div><span class="sub">账本明细</span><h2>资产与收益</h2></div><button id="wb-summary-close" class="btn ghost" data-act="close-modal" aria-label="关闭明细">关闭 ×</button></header><div class="wb-detail-tabs" role="tablist" aria-label="明细类型">${tabs.map(([key,label]) => `<button id="wb-detail-tab-${key}" role="tab" aria-selected="${panel === key}" class="btn ${panel === key ? 'on' : ''}" data-act="wb-summary" data-panel="${key}">${label}</button>`).join('')}</div><div class="wb-detail-body">${sourceButton}${body}</div>`;
}

// ============================================================
//  视图 · 今日收益明细
//  三类资产的「今日」含义不同，这里按取价模式分别列出来，
//  免得看到「QDII 白天不跳」以为程序坏了。
// ============================================================
/** '2026-09-24' → '9月24日'（拼「停在哪天」的文案用） */
function mdText(d) {
  const s = String(d || '');
  return s.length >= 10 ? `${Number(s.slice(5, 7))}月${Number(s.slice(8, 10))}日` : '';
}

/**
 * 假期 / 休市时，基金的最新报价还停在上一交易日 —— 那条涨跌不属于今天，所以不计入今日盈亏。
 * 这里把「少算的是哪些、停在哪天」如实说出来，免得让人以为数字凭空丢了。
 */

function viewTodayDetail({ withMovers = false } = {}) {
  const t = S.today;
  if (!t) return withMovers ? wbMovers() : '';
  const items = (t.items || []).filter((i) => !i.priceMissing);
  if (!items.length) {
    return `<div class="card">
      <div class="card-head"><h2>今日收益明细</h2><span class="sub">${esc(t.date || '')}</span></div>
      <div class="empty">还没有可计算的持仓</div>
      ${withMovers ? wbMovers() : ''}
    </div>`;
  }

  return `
  <div class="card">
    <div class="card-head">
      <h2>今日收益明细 <span class="sub">${esc(t.date)} · 按取价状态分开算</span></h2>
      <span class="value ${clsOf(t.total)}" style="font-size:17px;font-weight:700">${signed(t.total)} <small style="font-size:12px">(${pct(t.pct)})</small></span>
    </div>

    ${withMovers ? wbMovers() : ''}
    <div class="chips">
      ${(t.byMarket || []).map((g) => `
        <div class="chip">
          <span class="nm">${esc(g.label)}</span>
          ${(g.states && g.states.length
            ? g.states.map((s) => stateTag(s.key, s.label, s.tip)).join('')
            : priceStateTag(g))}
          <span class="vl ${clsOf(g.dayChangeToday)}">${signed(g.dayChangeToday)}</span>
          ${g.staleCount ? `<span class="vl-sub">另 ${signed(g.staleChange)} 未更新</span>` : ''}
        </div>`).join('')}
    </div>

    ${Number(t.staleCount || 0) ? `<div class="banner info" style="margin-bottom:12px">
      另有 <strong>${t.staleCount} 个标的仍未更新</strong>${mdText(t.staleAsOf) ? `（报价停在 ${mdText(t.staleAsOf)}）` : ''} ——
      它们的涨跌 <strong class="${clsOf(t.staleTotal)}">${signed(t.staleTotal)}</strong> 属于那个交易日，
      不计入上面的今日收益；否则同一个数字在假期里会天天被重复算一次。
    </div>` : ''}

    ${isMobile() ? mCards(items, todayItemCard) : `<div class="table-wrap"><table class="data">
      <thead><tr>
        <th>标的</th><th>取价状态</th><th>现价</th><th>昨收</th><th>涨跌幅</th><th>今日贡献</th>
      </tr></thead>
      <tbody>
        ${items.map((i) => `
          <tr data-act="detail" data-id="${i.assetId}">
            <td><div class="name-cell">
              <span class="nm">${esc(i.name)} ${shareTag(i, { compact: true })}</span>
              <span class="cd">
                <span class="cat-dot" style="background:${i.categoryColor || '#9aa8b0'}"></span>${esc(i.categoryLabel || i.marketShort)} · ${esc(i.symbol)} · ${fmtSmart(i.quantity)} 份
                ${i.quoteTime ? ` · ${esc(String(i.quoteTime).slice(0, 10))}` : ''}
              </span>
            </div></td>
            <td>${priceStateTag(i)}${i.isStale ? ' <span class="tag red">旧</span>' : ''}</td>
            <td>${fmtSmart(i.price)}</td>
            <td class="flat">${fmtSmart(i.prevClose)}</td>
            <td>${pill(i.changePct, pct(i.changePct))}</td>
            <td class="${i.isTodayQuote ? clsOf(i.dayChangeBase) : 'flat'}">${signed(i.dayChangeBase)}${i.isTodayQuote ? '' : `<span class="sub"> · ${mdText(i.quoteDate)}的</span>`}</td>
          </tr>`).join('')}
      </tbody>
    </table></div>`}

    ${t.pendingTotal > 0 ? `<div class="banner info" style="margin-top:12px">
      另有 <strong>待确认 ${money(t.pendingTotal)}</strong>（${t.pending.length} 笔）—— 钱已扣、份额还没到账，
      未计入上面的今日收益，到账后自动并入。
    </div>` : ''}

    <div class="divider"></div>
    <div class="hint-line">
      <strong>「取价状态」说的是此刻这条报价的实况，会随时间切换：</strong><br>
      <span class="tag mode live">实时</span> 加密货币 7×24 跳动；
      <span class="tag mode warn">报价中断</span> 加密货币本该 7×24 跳动，但已经有一阵没抓到新价（断网 / 服务停过），显示的只是最后一次抓到的价格；
      <span class="tag mode intraday">盘中估值</span> 交易时段内基金公司还没出正式净值，先用估算值顶着；
      <span class="tag mode settled">净值已出</span> 当晚官方净值已公布、份额已确认，显示的就是当日最终净值，今天不再变；
      <span class="tag mode intraday">盘中穿透</span> A股/场内品种交易时段内的实时价；
      <span class="tag mode fixed">收盘价固定</span> 非交易时段或 QDII / 美股，只吃最近一次收盘数据。
      <br>
      <strong>「份额已确认」是另一件事</strong>：它说的是你申购的份额有没有到账。
      份额没到账时这笔钱只算「待确认」，不进持仓、不参与当日盈亏。
    </div>
  </div>`;
}

// ============================================================
//  视图 · 待确认份额
// ============================================================
function settleDayText(n) {
  if (n === 0) return '今天到账';
  if (n === 1) return '明天到账';
  return `${n} 天后到账`;
}

function pendingWaitText(i) {
  if(i.calendarWarning)return i.calendarWarning;
  if(i.overdueDays>0)return `超过预计确认 ${i.overdueDays} 个交易日 · 请核对净值`;
  if(i.expectedSettleDate)return `预计 ${i.expectedSettleDate} 确认 · 等正式净值`;
  return '等净值公布';
}
function pendingRow(i) {
  const waitsNav = !!i.waitingNav;   // 「等净值公布」：连份额都还算不出来
  return `
  <tr data-act="detail" data-id="${i.assetId}">
    <td><div class="name-cell">
      <span class="nm">${esc(i.name)}</span>
      <span class="cd">${esc(i.marketShort)} · ${esc(i.symbol)}</span>
    </div></td>
    <td>${esc(i.tradeDate)}${i.plannedDate&&i.plannedDate!==i.tradeDate?`<div class="small muted">原计划 ${esc(i.plannedDate)} · 休市顺延</div>`:''}</td>
    <td>${waitsNav
      ? `<span class="tag warn">等净值公布</span><div class="small muted">${esc(pendingWaitText(i))}</div>`
      : `<span class="tag gray">${esc(i.settleText)}</span>`}</td>
    <td>${waitsNav ? '<span class="flat">待算</span>' : fmtSmart(i.quantity)}</td>
    <td>${waitsNav ? '<span class="flat">待算</span>' : fmtSmart(i.price)}</td>
    <td><strong>${money(i.amountBase)}</strong>${i.grossAmountBase>i.amountBase?`<div class="small muted">实际扣款 ${money(i.grossAmountBase)}</div>`:''}${i.feeBase > 0 ? `<div class="small muted">已扣手续费 ${money(i.feeBase)}${i.feeEstimated ? '（估算）' : ''}</div>` : ''}</td>
    <td>${(!waitsNav && i.currentPrice != null) ? fmtSmart(i.currentPrice) : '<span class="flat">—</span>'}</td>
    <td>${waitsNav && !(i.feeBase > 0) ? '<span class="flat">—</span>' : `<span class="${clsOf(i.floatingPnlBase)}">${signed(i.floatingPnlBase)}</span>${waitsNav ? '<div class="small muted">手续费损失</div>' : ''}`}</td>
    <td>${i.planName ? '<span class="tag mint">定投</span>' : '<span class="tag gray">手动</span>'}</td>
  </tr>`;
}

function viewPending() {
  const d = S.pending;
  if (!d) return `<div class="card">${spin('正在加载…')}</div>`;
  // 「在途」和「待确定」已经合并成一份「待确认」清单：
  //   已有流水、只等确认日到  ＋  定投连份额都还算不出来（等净值公布）
  const items = (d.items || []).filter(i => !i.manualOrderId);
  const groups = (d.groups || []).map(g => ({...g,items:g.items.filter(i => !i.manualOrderId)})).filter(g => g.items.length);
  // 等净值的那几笔直接从条目上数，不依赖后端字段（省得两边口径打架）
  const navCount = items.filter((x) => x.waitingNav).length;

  return `
  <div class="grid metrics" style="margin-bottom:14px">
    <div class="metric">
      <div class="label">待确认笔数</div>
      <div class="value">${d.count}</div>
      <div class="foot">已扣款，尚未确认份额</div>
    </div>
    <div class="metric">
      <div class="label">待确认金额</div>
      <div class="value">${money(d.totalAmountBase)}</div>
      <div class="foot">${d.grossDebitedBase!=null?`已扣 ${money(d.grossDebitedBase)} · 此处显示净申购额`:'净申购额，不含手续费'}</div>
    </div>
    <div class="metric">
      <div class="label">待确认参考价值</div>
      <div class="value">${money(d.totalValueBase)}</div>
      <div class="foot">已知份额按最新价；未知份额只列净申购额</div>
    </div>
    <div class="metric">
      <div class="label">等待期浮动</div>
      <div class="value ${clsOf(d.totalPnlBase)}">${signed(d.totalPnlBase)}</div>
      <div class="foot">${d.nearestSettleDate ? `最近一笔 ${esc(d.nearestSettleDate)} 到账` : '暂无'}</div>
    </div>
  </div>

  ${manualFundOrdersHTML(d.manualOrders || [])}
  <div class="card">
    <div class="card-head">
      <h2>待确认清单 <span class="sub">钱已扣，等份额到账</span></h2>
      <div style="display:flex;gap:8px">
        ${navCount ? `<button class="btn sm ghost" data-act="retry-awaiting"
          title="重新拉一次官方净值，公布后会自动算出份额">重试取净值</button>` : ''}
        <button class="btn sm ghost" data-act="reload">刷新</button>
      </div>
    </div>
    <div class="hint-line">
      场内品种与加密货币<strong>即时到账</strong>；场外基金通常 T+1、QDII 通常 T+2 个交易日，节假日顺延。金额申购默认<strong>自动获取对应日期的官方净值并核算份额</strong>；费用已知且到预计确认日才入仓，不用旧净值或估值顶替。自动核算并非销售平台回执，实际差异可手动校正。
      到账之前<strong>净申购额只算「待确认」</strong>，计入总资产但不进持仓市值；手续费计入累计亏损，不计入资产，到账后不会重复扣除。
      ${navCount ? `<br>其中定投还可能卡在<strong>当天净值还没公布</strong>（QDII 尤其，净值次日才出）——
      这种连份额都算不出来，等公布后自动补上，<strong>不拿昨天的净值顶账</strong>。` : ''}
    </div>

    ${items.length ? groups.map((g) => `
      <div class="group-head">
        ${g.waitingNav
          ? '<span class="gh-date">等净值公布</span><span class="tag warn">份额待算</span>'
          : `<span class="gh-date">${esc(g.date)}</span><span class="tag ${g.daysLeft <= 1 ? 'mint' : 'gray'}">${settleDayText(g.daysLeft)}</span>`}
        <span class="gh-sum">${g.items.length} 笔 · ${money(g.items.reduce((s,i)=>s+num(i.amountBase),0))}</span>
      </div>
      ${isMobile() ? mCards(g.items, pendingCard) : `<div class="table-wrap"><table class="data">
        <thead><tr>
          <th>标的</th><th>申购日</th><th>确认规则</th><th>份额</th><th>买入价</th>
          <th>金额</th><th>最新价</th><th>预估浮动</th><th>来源</th>
        </tr></thead>
        <tbody>${g.items.map(pendingRow).join('')}</tbody>
      </table></div>`}`).join('')
      : `<div class="empty"><div class="big">${d.manualOrders?.length?'没有其他待确认期次':'没有待确认的申购'}</div>${d.manualOrders?.length?'手动申请请在上方核对平台确认结果':'所有申购都已到账，账实相符'}</div>`}
  </div>`;
}

function manualFundOrdersHTML(orders) {
  if (!orders.length) return '';
  return `<section class="card fund-orders"><div class="card-head"><div><h2>金额申购 · 自动跟进</h2><p class="sub">官方净值公布后自动核算，通常无需二次填写；异常时保留手动核对入口。</p></div><span class="tag">${orders.length} 笔</span></div><div class="fund-order-list">${orders.map(o => {
    const paid = o.status === 'DEDUCTED', unknown = o.fee == null;
    const auto=o.automation||{enabled:o.auto_confirm!==0,message:o.auto_message||'等待官方净值后自动核算'};
    return `<article class="fund-order"><div class="fund-order-head"><div><strong>${esc(o.assetName)}</strong><div class="sub">${esc(o.symbol)} · ${esc(o.application_date)} ${esc(o.application_time)}</div></div><span class="tag ${paid?'warn':'gray'}">${paid?'已扣款 · 待确认':'仅申请 · 未扣款'}</span></div><div class="fund-order-values"><div><small>申购总额 · ${esc(o.currency)}</small><b>${money(o.gross_amount,o.currency)}</b></div><div><small>手续费${o.fee_rate!=null?` · ${esc(o.fee_rate)}%费率`:''}</small><b>${unknown?'待核对':money(o.fee,o.currency)}</b></div><div><small>待确认净额</small><b>${paid&&!unknown?money(o.gross_amount-o.fee,o.currency):'暂不计入资产'}</b></div></div><div class="banner ${auto.state==='REVIEW'||auto.state==='WAIT_FEE'?'warn':'info'}"><div><strong>${auto.enabled?'自动核算已开启':'手动核对模式'}</strong><br>${esc(auto.message)}${auto.tradeDate?`<br>净值日 ${esc(auto.tradeDate)} · 预计确认 ${esc(auto.settleDate)}`:''}${auto.nav?`<br>官方净值 ${fmtSmart(auto.nav)} · 测算份额 ${fmtSmart(auto.quantity)}`:''}</div></div><p class="sub">${!paid?'未扣款的申请不计入资产和投入。':unknown?'手续费待核对，净申购额未知，暂不计入资产合计。':'只计入待确认净资产，不改变持仓份额与均价。手续费计入亏损。'}${o.note?` · ${esc(o.note)}`:''}</p><div class="fund-order-actions">${paid?`<button class="btn sm ${unknown?'primary':''}" data-act="fund-order-open" data-mode="fee" data-id="${o.id}">设置费用 / 费率</button><button class="btn sm" data-act="fund-order-open" data-mode="confirm" data-id="${o.id}">录入平台确认结果</button>`:`<button class="btn sm primary" data-act="fund-order-open" data-mode="deduct" data-id="${o.id}">登记已扣款</button>`}<button class="btn sm ghost" data-act="fund-order-toggle" data-id="${o.id}">${auto.enabled?'暂停自动核算':'开启自动核算'}</button><button class="btn sm ghost" data-act="fund-order-cancel" data-id="${o.id}">${paid?'已退款 / 录错撤销':'撤销申请'}</button></div></article>`;
  }).join('')}</div></section>`;
}

// ============================================================
//  手机端卡片式列表
//    手机上表格只能横向滚动：列一多就得左右拖，还得回头对表头认列。
//    这里给「持仓 / 流水 / 今日明细 / 待确认」各配一套卡片模板，只留最该看的
//    信息，一屏能过好几条；桌面端（宽屏）继续用原来的表格，互不影响。
// ============================================================
function mRow(k, v, cls = '') {
  return `<div class="mf"><span class="k">${k}</span><span class="v ${cls}">${v}</span></div>`;
}

/** 持仓卡片：名称 + 市值打头，2×2 关键指标，底部补充持仓与投入 */
function posCard(p) {
  return `<article class="wb-position-row">
    <div class="wb-position-header"><button class="wb-position-name" data-act="detail" data-id="${p.assetId}"><strong>${esc(p.name)}</strong><small>${esc(p.symbol)} · ${esc(p.categoryLabel || p.marketLabel || '')}</small></button><div class="wb-position-market"><small>市值</small><strong>${money(p.marketValueBase)}</strong></div></div>
    <div class="wb-position-values"><div><small>今日收益</small><strong class="${clsOf(p.dayChangeBase)}">${signed(p.dayChangeBase)}</strong></div><div><small>累计收益</small><strong class="${clsOf(p.totalPnlBase ?? p.unrealizedBase)}">${signed(p.totalPnlBase ?? p.unrealizedBase)}</strong></div></div>
    <div class="wb-position-extra"><div><small>现价 · ${esc(p.currency)}</small><b>${p.priceMissing ? '—' : fmtSmart(p.price)}</b></div><div><small>均价 · ${esc(p.currency)}</small><b>${fmtSmart(p.avgCost)}</b></div><div><small>持仓份额</small><b>${fmtSmart(p.quantity)}</b></div><div><small>成本 · ${esc(S.base)}</small><b>${money(p.costBase)}</b></div></div>
    <div class="wb-position-footer"><div class="chips">${priceStateTag(p)}${p.priceMissing ? '<span class="tag warn">行情缺失</span>' : ''}${p.isStale ? '<span class="tag warn">旧行情</span>' : ''}${shareTag(p,{compact:true})}</div><div class="wb-position-actions">${wbPositionActions(p)}</div></div></article>`;
}
function wbPositionActions(p) {
  return `<button class="btn sm" data-act="trade" data-id="${p.assetId}" data-type="BUY">加仓</button><button class="btn sm" data-act="trade" data-id="${p.assetId}" data-type="SELL">卖出</button><button class="btn sm ghost" data-act="wb-position-more" data-id="${p.assetId}" aria-haspopup="dialog">更多</button>`;
}

function modalPositionMore({id}) {
  const p = S.positions.find(p => p.assetId === Number(id));
  if (!p) return '<div class="empty">该标的已不存在</div>';
  return `<div class="modal-head"><h3>${esc(p.name)}</h3><button class="btn ghost" data-act="modal-close" aria-label="关闭更多操作">关闭 ×</button></div><div class="modal-body"><p class="sub">${esc(p.symbol)} · ${esc(p.currency)} · ${esc(p.priceStateText || '')}</p><div class="btn-row"><button class="btn" data-act="wb-summary-detail" data-id="${p.assetId}">持仓详情</button><button class="btn" data-act="correct" data-id="${p.assetId}">校正持仓</button></div><div class="divider"></div><p class="hint-line">删除标的会连同交易流水和定投计划一并删除，请谨慎操作。</p><button class="btn danger" data-act="del-asset" data-id="${p.assetId}">删除标的</button></div>`;
}

/**
 * 流水卡片：交易页与标的详情页共用。
 * 第二参是「选项对象」而非布尔值 —— mCards 走的是 Array.map，
 * 会把数组下标当第二参传进来，用布尔默认值会出现「第 2 条起才有删除按钮」的鬼故事。
 */
function txCard(t, opts) {
  const o = opts || {};
  const isAdjust = t.type === 'ADJUST';
  const tag = TX_TAG[t.type] || 'gray';
  const srcText = t.source === 'DCA' ? '定投' : t.source === 'IMPORT' ? '导入' : (isAdjust ? '校正' : '手动');
  return `
  <div class="mcard txc">
    <div class="mc-top">
      <div class="mc-name">
        <span class="nm">${esc(t.asset_name || t.symbol || '')}</span>
        <span class="cd">${esc(t.trade_date)}${t.symbol ? ` · ${esc(t.symbol)}` : ''}</span>
      </div>
      <div class="mc-hero">
        <div class="vl">${money(t.amount)}</div>
        <div class="sh"><span class="tag ${tag}">${esc(t.typeText)}</span> <span class="tag gray">${srcText}</span></div>
      </div>
    </div>
    ${(t.quantity || t.price) ? `<div class="mc-grid">
      ${mRow('数量', t.quantity ? fmtSmart(t.quantity) : '—')}
      ${mRow('价格', t.price ? fmtSmart(t.price) : '—')}
    </div>` : ''}
    ${t.note ? `<div class="mc-note">${esc(t.note)}</div>` : ''}
    ${o.del === false ? '' : `<div class="mc-acts"><button class="btn sm danger" data-act="del-tx" data-id="${t.id}"${o.asset ? ` data-asset="${o.asset}"` : ''}>删除</button></div>`}
  </div>`;
}

/** 总览「今日收益明细」卡片 */
function todayItemCard(i) {
  return `
  <div class="mcard" data-act="detail" data-id="${i.assetId}" role="button" tabindex="0">
    <div class="mc-top">
      <div class="mc-name">
        <span class="nm">${esc(i.name)} ${shareTag(i, { compact: true })}</span>
        <span class="cd">
          <span class="cat-dot" style="background:${i.categoryColor || '#9aa8b0'}"></span>${esc(i.categoryLabel || i.marketShort)} · ${esc(i.symbol)} · ${fmtSmart(i.quantity)} 份
        </span>
      </div>
      <div class="mc-hero">
        <div class="vl ${i.isTodayQuote ? clsOf(i.dayChangeBase) : 'flat'}">${signed(i.dayChangeBase)}</div>
        <div class="sh">${i.isTodayQuote ? '今日贡献' : `${mdText(i.quoteDate) || '上一交易日'}的贡献`}</div>
      </div>
    </div>
    <div class="mc-grid">
      ${mRow('现价', fmtSmart(i.price))}
      ${mRow('涨跌幅', pill(i.changePct, pct(i.changePct)))}
      ${mRow('昨收', fmtSmart(i.prevClose), 'flat')}
      ${mRow('取价', `${priceStateTag(i)}${i.isStale ? ' <span class="tag red">旧</span>' : ''}`)}
    </div>
  </div>`;
}

/** 待确认份额卡片 */
function pendingCard(i) {
  const waitsNav = !!i.waitingNav;   // 「等净值公布」：连份额都还算不出来
  return `
  <div class="mcard" data-act="detail" data-id="${i.assetId}" role="button" tabindex="0">
    <div class="mc-top">
      <div class="mc-name">
        <span class="nm">${esc(i.name)}</span>
        <span class="cd">${esc(i.marketShort)} · ${esc(i.symbol)} · 申购 ${esc(i.tradeDate)}${i.plannedDate&&i.plannedDate!==i.tradeDate?` · 原计划 ${esc(i.plannedDate)} 顺延`:''}</span>
      </div>
      <div class="mc-hero">
        <div class="vl">${money(i.amountBase)}</div>
        <div class="sh">${waitsNav
          ? '<span class="tag warn">等净值公布</span>'
          : `<span class="tag gray">${esc(i.settleText)}</span>`}</div>
      </div>
    </div>
    <div class="mc-grid">
      ${mRow('份额', waitsNav ? '待算' : fmtSmart(i.quantity))}
      ${mRow('买入价', waitsNav ? '待算' : fmtSmart(i.price))}
      ${mRow('最新价', (!waitsNav && i.currentPrice != null) ? fmtSmart(i.currentPrice) : '—')}
      ${mRow(waitsNav && i.feeBase > 0 ? '手续费损失' : '预估浮动', waitsNav && !(i.feeBase > 0) ? '—' : signed(i.floatingPnlBase), waitsNav && !(i.feeBase > 0) ? 'flat' : clsOf(i.floatingPnlBase))}
      ${i.grossAmountBase>i.amountBase ? mRow('实际扣款', money(i.grossAmountBase)) : ''}
      ${i.feeBase > 0 ? mRow('已扣手续费', money(i.feeBase) + (i.feeEstimated ? '（估算）' : '')) : ''}
    </div>
    <div class="mc-foot">
      <span>${i.planName ? `定投 · ${esc(i.planName)}` : '手动加仓'}</span>
      <span>${waitsNav ? esc(pendingWaitText(i)) : '到账后并入持仓'}</span>
    </div>
  </div>`;
}

/** 手机端统一的卡片列表容器；rows 为空时给空态 */
function mCards(rows, render) {
  return `<div class="mcards">${rows.map(render).join('')}</div>`;
}

// ============================================================
//  视图 · 持仓
// ============================================================
function posRow(p) {
  const rate = p.unrealizedPct == null ? '—' : pct(p.unrealizedPct);
  return `<tr><td><button class="wb-position-name" data-act="detail" data-id="${p.assetId}"><strong>${esc(p.name)}</strong><small>${esc(p.symbol)} · ${esc(p.categoryLabel || '')}</small></button><div class="chips">${priceStateTag(p)}${p.priceMissing ? '<span class="tag warn">行情缺失</span>' : ''}${p.isStale ? '<span class="tag warn">旧行情</span>' : ''}${shareTag(p,{compact:true})}</div></td>
    <td><strong>${p.priceMissing ? '—' : fmtSmart(p.price)}</strong><small>${esc(p.currency)} · <span class="${clsOf(p.changePct)}">${p.priceMissing ? '—' : pct(p.changePct)}</span></small></td>
    <td><strong>${fmtSmart(p.quantity)}</strong><small>均价 ${fmtSmart(p.avgCost)} ${esc(p.currency)}</small></td>
    <td><strong>${money(p.marketValueBase)}</strong><small>成本 ${money(p.costBase)}</small></td>
    <td class="${clsOf(p.dayChangeBase)}"><strong>${signed(p.dayChangeBase)}</strong><small>${p.priceMissing ? '行情缺失' : esc(p.dayLabel || '当日收益')}</small></td>
    <td class="${clsOf(p.totalPnlBase ?? p.unrealizedBase)}"><strong>${signed(p.totalPnlBase ?? p.unrealizedBase)}</strong><small class="${clsOf(p.unrealizedPct)}">浮盈率 ${rate}</small></td>
    <td class="col-act"><div class="wb-position-actions">${wbPositionActions(p)}</div></td></tr>`;
}
/** 持仓表可排序列定义：key 对应 posRow 数据字段，null 表示不可排（操作列） */
const POS_COLS = [
  ['name', '标的'], ['price', '现价'], ['changePct', '涨跌幅'], ['quantity', '持仓'],
  ['avgCost', '均价'], ['costBase', '投入'], ['marketValueBase', '市值'],
  ['unrealizedBase', '浮动盈亏'], ['unrealizedPct', '盈亏率'], ['dayChangeBase', '今日'],
  ['realizedBase', '已实现'], [null, '操作'],
];

/** 组内排序：数值列空值（无行情 / 未实现）排最后，名称按拼音 */
function sortPosRows(rows) {
  const { key, dir } = S.posSort;
  if (!key) return rows;
  const num = (p) => {
    if (key === 'price' && p.priceMissing) return -Infinity;
    const v = p[key];
    if (v == null || v === '') return -Infinity;
    const n = Number(v);
    return Number.isFinite(n) ? n : -Infinity;
  };
  const sorted = [...rows].sort((a, b) => {
    if (key === 'name') return String(a.name || '').localeCompare(String(b.name || ''), 'zh') * dir;
    const av = num(a), bv = num(b);
    if (av === -Infinity || bv === -Infinity) return av === bv ? 0 : av === -Infinity ? 1 : -1;
    return (av - bv) * dir;
  });
  return sorted;
}

function viewPositions() {
  const query = S.posQuery.trim().toLowerCase();
  const matches = S.positions.filter(p => !query || [p.name,p.symbol,p.categoryLabel,MARKET_LABEL[p.market]].some(v => String(v || '').toLowerCase().includes(query)));
  const groups = MARKET_ORDER.map(m => ({market:m, rows:sortPosRows(matches.filter(p => p.market === m))})).filter(g => g.rows.length);
  const search = `<form class="wb-holding-search" data-form="wb-pos-search"><input type="search" id="wb-pos-search" name="query" value="${esc(S.posQuery)}" placeholder="搜索名称、代码或资产类别" aria-label="搜索持仓"><button class="btn" type="submit">搜索</button>${query ? '<button class="btn ghost" type="button" data-act="wb-pos-reset">清除</button>' : ''}<span class="sub">${matches.length} / ${S.positions.length} 个标的</span></form>`;
  const cols = [['name','标的'],['price','现价 / 涨跌'],['quantity','份额 / 均价'],['marketValueBase','市值 / 成本'],['dayChangeBase','今日收益'],['totalPnlBase','累计收益']];
  return `<div class="card-head wb-position-toolbar"><span class="sub">金额按 ${esc(S.base)} 折算 · 现价与均价按原币显示 · 净值、估值与份额状态保留</span><button class="btn" data-act="new-asset">＋ 新增标的</button></div>${search}${isMobile() ? `<div class="btn-row wb-position-sort"><select data-act="pos-sort-pick" aria-label="持仓排序字段"><option value="">默认顺序</option>${cols.map(([k,l])=>`<option value="${k}" ${S.posSort.key === k ? 'selected' : ''}>${l}</option>`).join('')}</select><button class="btn" data-act="pos-sort-dir">${S.posSort.dir < 0 ? '降序 ↓' : '升序 ↑'}</button></div>` : ''}${groups.length ? groups.map(g => wbSection('positions-'+g.market,esc(MARKET_LABEL[g.market]),isMobile() ? `<div class="wb-position-list">${g.rows.map(posCard).join('')}</div>` : `<div class="table-wrap"><table class="data wb-position-table"><thead><tr>${cols.map(([k,l])=>`<th><button class="btn sm ghost" data-act="pos-sort" data-key="${k}">${l}${S.posSort.key === k ? S.posSort.dir < 0 ? ' ↓' : ' ↑' : ''}</button></th>`).join('')}<th>操作</th></tr></thead><tbody>${g.rows.map(posRow).join('')}</tbody></table></div>`,`<span class="sub">${g.rows.length} 个标的</span>`)).join('') : query ? '<div class="empty">没有匹配的持仓 <button class="btn sm" data-act="wb-pos-reset">清除搜索</button></div>' : '<div class="empty">还没有标的，新增标的或导入持仓开始。</div>'}`;
}

// ============================================================
//  视图 · 标的详情
// ============================================================
function viewDetail() {
  if (S.detailLoading) return `<div class="card">${spin('正在加载…')}</div>`;
  if (!S.detail) return '<div class="card"><div class="empty">标的不存在</div></div>';

  const p = S.detail.position;
  const txs = S.detail.transactions || [];
  const hist = S.hist.points;

  return `
  <div class="btn-row" style="margin-bottom:12px">
    <button class="btn sm" data-act="tab" data-tab="positions">← 返回持仓</button>
  </div>

  <div class="card">
    <div class="card-head">
      <h2>${esc(p.name)} <span class="sub">${esc(p.symbol)} · ${esc(p.marketLabel)} · ${esc(p.currency)}</span></h2>
      <div class="btn-row">
        <button class="btn sm primary" data-act="trade" data-id="${p.assetId}">加仓 / 减仓</button>
        <button class="btn sm" data-act="add-plan" data-id="${p.assetId}">设置定投</button>
      </div>
    </div>

    <div class="chips">
      <div class="chip">
        <span class="cat-dot" style="background:${p.categoryColor || '#9aa8b0'}"></span>
        <span class="nm">${esc(p.categoryLabel || '其他')}</span>
      </div>
      <div class="chip"><span class="nm">取价</span>${priceStateTag(p)}</div>
      <div class="chip"><span class="nm">份额</span><span class="tag gray">${esc(p.settleText)}</span>${
        p.settleDays > 0
          ? (p.isPending ? ' <span class="tag warn">有份额待确认</span>' : ' <span class="tag mint">已确认</span>')
          : ''
      }</div>
    </div>

    <div class="grid metrics">
      <div class="metric"><div class="label">现价</div>
        <div class="value ${clsOf(p.changePct)}">${p.priceMissing ? '—' : fmtSmart(p.price)}</div>
        <div class="foot">${p.priceMissing ? '暂无行情' : `${pct(p.changePct)} · ${esc(p.priceStateText || '')}${p.isStale ? ' · 缓存' : ''}`}</div></div>
      <div class="metric"><div class="label">持仓数量</div><div class="value sm">${fmtSmart(p.quantity)}</div>
        <div class="foot">均价 ${fmtSmart(p.avgCost)}</div></div>
      <div class="metric"><div class="label">投入金额</div><div class="value sm">${money(p.costBase)}</div>
        <div class="foot">累计手续费 ${money(p.fees, p.currency)} · 已计入盈亏</div></div>
      <div class="metric"><div class="label">市值</div><div class="value sm">${money(p.marketValueBase)}</div>
        <div class="foot">占组合 ${(S.overview?.totalValue > 0 ? (p.marketValueBase / S.overview.totalValue) * 100 : 0).toFixed(1)}%</div></div>
      <div class="metric"><div class="label">浮动盈亏</div>
        <div class="value sm ${clsOf(p.unrealizedBase)}">${signed(p.unrealizedBase)}</div>
        <div class="foot">${pct(p.unrealizedPct)}</div></div>
      <div class="metric"><div class="label">已实现盈亏</div>
        <div class="value sm ${clsOf(p.realizedBase)}">${signed(p.realizedBase)}</div>
        <div class="foot">分红 ${fmtSmart(p.dividend)}</div></div>
      <div class="metric"><div class="label">累计投入</div><div class="value sm">${money(p.netInvestedBase)}</div>
        <div class="foot">买入 ${money(p.grossBuy, p.currency)} / 费用 ${fmtSmart(p.fees)}</div></div>
    </div>
  </div>

  <div class="card">
    <div class="card-head"><h2>价格走势</h2>
      <span class="sub">${hist === null ? '加载中…' : `${hist.length} 个数据点`} · <i class="dot red"></i>买入 <i class="dot green"></i>卖出</span></div>
    ${S.hist.err ? `<div class="empty" role="status">历史行情加载失败：${esc(S.hist.err)} <button class="btn sm" data-act="history-retry">重试</button></div>` : hist === null ? spin('加载中…')
      : hist.length >= 2 ? '<div class="tv-chart" data-tv="detail" style="height:240px"></div>'
      : '<div class="empty" style="padding:30px">暂无历史行情</div>'}
  </div>

  <div class="card">
    <div class="card-head"><h2>交易流水</h2><span class="sub">共 ${txs.length} 笔</span></div>
    ${!txs.length ? '<div class="empty">还没有交易记录</div>'
    : isMobile() ? mCards(txs, (t) => txCard(t, { asset: p.assetId }))
      : `<div class="table-wrap"><table class="data">
      <thead><tr><th>日期</th><th>类型</th><th>数量</th><th>价格</th><th>金额</th><th>来源</th><th>备注</th><th></th></tr></thead>
      <tbody>${txs.map((t) => `
        <tr style="cursor:default">
          <td>${esc(t.trade_date)}</td>
          <td><span class="tag ${TX_TAG[t.type] || 'gray'}">${esc(t.typeText)}</span></td>
          <td>${t.quantity ? fmtSmart(t.quantity) : '—'}</td>
          <td>${t.price ? fmtSmart(t.price) : '—'}</td>
          <td>${money(t.amount, p.currency)}</td>
          <td>${t.source === 'DCA' ? '<span class="tag">定投</span>' : t.source === 'IMPORT' ? '<span class="tag gray">导入</span>' : '<span class="tag gray">手动</span>'}</td>
          <td style="max-width:200px;overflow:hidden;text-overflow:ellipsis;text-align:left">${esc(t.note || '')}</td>
          <td><button class="btn sm danger" data-act="del-tx" data-id="${t.id}" data-asset="${p.assetId}">删除</button></td>
        </tr>`).join('')}
      </tbody></table></div>`}
  </div>`;
}

// ============================================================
//  视图 · 定投
// ============================================================
function planCard(pl) {
  const st = pl.stats || {};
  const active = pl.status === 'ACTIVE';
  const cur = pl.asset?.currency;
  const changes = pl.amountChanges || [];
  // 期内改过金额时，卡片上要把「当前」和「初始」都摆出来，免得对不上账
  const changed = changes.length > 0;
  return `
  <div class="plan ${active ? '' : 'paused'}">
    <div class="plan-top">
      <div>
        <div class="plan-name">${esc(pl.name || '定投计划')}</div>
        <div class="plan-meta">
          ${esc(pl.asset ? pl.asset.name : '')} · ${esc(pl.scheduleText)} · 每期 <strong>${money(pl.amount, cur)}</strong>
          ${pl.feeRate > 0 ? `<span class="tag" title="外扣法：手续费 = 金额 − 金额/(1+费率)">费率 ${pl.feeRate}%</span>` : ''}
          ${changed ? `<span class="tag purple" title="定投期内调整过每期金额">已变更 ${changes.length} 次</span>` : ''}
          <span class="tag gray">${esc(pl.modeText)}</span>
        </div>
      </div>
      <label class="switch" title="暂停 / 恢复">
        <input type="checkbox" data-act="toggle-plan" data-id="${pl.id}" ${active ? 'checked' : ''}>
        <span class="track"></span>
      </label>
    </div>

    ${changed ? `<div class="amt-history">
      ${changes.map((c) => `<span class="amt-chip" title="${esc(c.note || '')}">
        <b>${esc(c.effective_from)}</b> 起 ${money(c.amount, cur)}</span>`).join('')}
      <span class="amt-chip base">初始 ${money(pl.baseAmount, cur)}</span>
    </div>` : ''}

    <div class="plan-stats">
      <div class="s"><div class="l">下次执行${pl.calendarWarning ? ' · 需核对' : pl.deferredUntil ? ' · 休市顺延' : ''}</div><div class="v">${pl.next_run_at ? esc(pl.next_run_at) : '—'}</div>${pl.calendarWarning ? `<small class="warn">${esc(pl.calendarWarning)}</small>` : pl.deferredUntil ? `<small class="sub">原计划 ${esc(pl.next_planned_at)} · 未记账</small>` : ''}</div>
      <div class="s"><div class="l">累计扣款</div><div class="v">${money(st.invested, st.currency)}</div></div>
      <div class="s"><div class="l">定投收益</div>
        <div class="v ${clsOf(st.profit)}">${st.profit === null ? '—' : signed(st.profit, st.currency)}</div></div>
    </div>

    <div class="hint-line">
      已执行 ${st.periods || 0} 期 · 累计份额 ${fmtSmart(st.shares)} · 定投均价 ${fmtSmart(st.avgPrice)}
      ${pl.walletAccountName ? ` · 扣款：${esc(pl.walletAccountName)}` : ''}
      ${st.price ? ` · 现价 ${fmtSmart(st.price)}（${pct(st.profitPct)}）` : ''}
      ${num(st.fees) > 0 ? ` · <span title="这个计划每期申购费加起来交了多少">手续费累计 ${money(st.fees, st.currency)}</span>` : ''}
      ${st.counts && st.counts.AWAITING_NAV ? ` · <span class="warn" title="钱已扣，当期净值还没公布">待确认 ${st.counts.AWAITING_NAV} 期</span>` : ''}
      ${st.counts?.DEFERRED ? ` · <span class="sub">休市顺延 ${st.counts.DEFERRED} 期（未记账）</span>` : ''}
      ${st.counts && (st.counts.PENDING || st.counts.FAILED) ? ` · <span class="warn">待处理 ${st.counts.PENDING} / 失败 ${st.counts.FAILED}</span>` : ''}
    </div>

    <div class="btn-row">
      <button class="btn sm" data-act="plan-run" data-id="${pl.id}">立即执行一次</button>
      <button class="btn sm ghost" data-act="plan-amount" data-id="${pl.id}"
        title="定投期内涨工资 / 降开销，都可以在这里把每期金额改掉，历史期次不受影响">改金额</button>
      <button class="btn sm ghost" data-act="plan-backfill" data-id="${pl.id}" title="把缺失的历史期次按当日成交价补齐">补录缺期</button>
      <button class="btn sm ghost" data-act="plan-history" data-id="${pl.id}">执行历史</button>
      <button class="btn sm ghost" data-act="plan-edit" data-id="${pl.id}">编辑</button>
      <div style="flex:1"></div>
      <button class="btn sm danger" data-act="plan-del" data-id="${pl.id}">删除</button>
    </div>
  </div>`;
}

function calendarEvents(calendar) {
  return [
    ...(calendar.upcoming || []).map(item=>({
      date:item.from,
      dates:item.from===item.to?item.from:item.from+' — '+item.to,
      text:'休市 · '+(item.reopen?item.reopen+' 开市':'复市待核验'),
      short:'休市',
    })),
    ...(calendar.earlyCloses || []).map(item=>({
      date:item.date,dates:item.date,short:'提前收盘',
      text:item.beijingDate&&calendar.market==='US_STOCK'
        ?'提前收盘 · 北京时间 '+item.beijingDate+' '+item.beijingClose
        :'提前收盘 · 当地 '+item.close,
    })),
  ].sort((a,b)=>a.date.localeCompare(b.date));
}

function upcomingUsSchedule(calendars) {
  const us=calendars?.find(calendar=>calendar.market==='US_STOCK');
  if(!us?.today)return '';
  const horizon=new Date(Date.parse(us.today+'T00:00:00Z')+7*86400000).toISOString().slice(0,10);
  const soon=calendarEvents(us).filter(event=>event.date<=horizon);
  if(!soon.length)return '';
  return `<div class="hint-line"><button type="button" class="btn sm ghost" data-act="open-us-calendar"><strong>美股交易安排</strong> · ${soon.map(event=>esc(event.date.slice(5)+' '+event.short)).join(' / ')}</button></div>`;
}

function tradingCalendarView(calendars) {
  if (!Array.isArray(calendars) || !calendars.length) return '';
  const labels = {CN_FUND:'内地基金 / A 股',US_STOCK:'美股',HK_STOCK:'港股',CRYPTO:'加密货币'};
  return wbSection('trading-calendar','开市与休市安排',`<div class="wb-calendar-grid">${calendars.map(c=>`<section class="wb-calendar-market">
    <h3>${esc(labels[c.market] || c.market)}</h3><p class="hint-line">${c.alwaysOpen ? '全年 24 小时交易' : `日历覆盖至 ${esc(c.years?.at(-1) || '—')} 年 · ${c.status?.known ? c.status.open ? '交易日' : '休市日' : '日历待核验'}`}</p>
    ${c.alwaysOpen ? '' : `<p>下一个交易日 <strong>${esc(c.nextOpen || '待官方安排公布')}</strong></p><small class="sub">按 ${esc(c.timeZone)} 日期 · ${esc(c.today)}</small>
    <details data-calendar-market="${esc(c.market)}" ${WB_UI.calendarOpen[c.market] ? 'open' : ''}><summary>未来休市 / 半日市明细</summary><ul class="wb-calendar-dates">${calendarEvents(c).map(event=>`<li><b>${esc(event.dates)}</b><span>${esc(event.text)}</span></li>`).join('')||'<li>暂无已公布的特殊交易安排</li>'}</ul>
    ${c.provisional ? `<p class="hint-line"><b>${esc(c.provisional.year)} 年放假参考 · 待交易所确认</b></p><ul class="wb-calendar-dates">${c.provisional.ranges.map(([from,to])=>`<li>${esc(from===to?from:from+' — '+to)}</li>`).join('')}</ul><p class="hint-line"><a href="${esc(c.provisional.url)}" target="_blank" rel="noopener noreferrer">国务院放假通知</a></p>`:''}
    <p class="hint-line">${esc(c.note)}</p><p class="hint-line">核验于 ${esc(c.verifiedAt)} · ${(c.sources || []).map(source=>`<a href="${esc(source.url)}" target="_blank" rel="noopener noreferrer">${esc(source.year)} 官方安排</a>`).join(' / ')}</p></details>`}
  </section>`).join('')}</div>`, '<button class="btn sm" data-act="asset-calendar-year">逐标的日历</button>');
}

function assetCalendarModal({year,data,error}) {
  const list=(dates)=>dates.length?dates.map(esc).join('、'):'—';
  const source=(url,label)=>url?`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`:'';
  return `<div class="modal-head"><h2>逐标的休市日历</h2><button type="button" class="btn ghost" data-act="close-modal">关闭</button></div>
    <div class="modal-body">
      <div class="btn-row" role="group" aria-label="休市日历年份">${[2026,2027].map(y=>`<button class="btn ${y===year?'primary':''}" data-act="asset-calendar-year" data-year="${y}" aria-pressed="${y===year}">${y} 年</button>`).join('')}</div>
      ${error?`<p role="alert">${esc(error)} <button class="btn sm" data-act="asset-calendar-year" data-year="${year}">重试</button></p>`:!data?'<p class="hint-line" role="status">正在读取标的日历…</p>':data.assets.length?`<div class="wb-calendar-market">${data.assets.map(a=>`<details>
        <summary><b>${esc(a.symbol)}</b> ${esc(a.name)}</summary>
        ${a.alwaysOpen?`<p class="hint-line">常规 24 小时交易，无固定节假日休市。${a.usToken?'此处为币安代币交易。下方美股日期只对应其底层股票。':''} ${source(a.venueSource,'币安交易说明')}</p>`:`
          ${a.weekendsClosed?'<p class="hint-line">周六、周日休市</p>':''}
          <p><b>市场节假日</b> · ${a.verified?list(a.marketClosures):'正式安排待公布'} ${source(a.marketSource,'交易所公告')}</p>
          ${a.provisional?`<p><b>内地放假参考</b> · ${list(a.provisional.ranges.map(([from,to])=>from===to?from:from+' 至 '+to))} ${source(a.provisional.url,'国务院通知')}</p>`:''}
          ${a.earlyCloses.length?`<p><b>提前收盘（北京时间）</b> · ${list(a.earlyCloses.map(x=>x.date+' 交易日 '+x.beijingDate+' '+x.beijingClose))}</p>`:''}`}
        ${a.fundClosures.length?`<p><b>基金公告额外停办</b> · ${list(a.fundClosures)} ${source(a.fundSource,'基金公告')}</p>`:''}
        ${a.underlyingClosures.length?`<p><b>${a.usToken?'底层美股休市':'底层美股休市参考 · 基金公告待补'}</b> · ${list(a.underlyingClosures)} ${source(a.underlyingSource,'美股交易所日历')}</p>`:''}
      </details>`).join('')}</div>`:'<p class="empty">账本暂无标的。</p>'}
    </div>`;
}

async function readAssetCalendar(year) {
  if(!S.modal||S.modal.name!=='assetCalendar')openModal('assetCalendar',{year});
  const modal=S.modal;
  const props={year};
  modal.props=props;
  renderModal();
  try {
    const data=await api('/api/dca/asset-calendar?year='+year);
    if(S.modal===modal&&modal.props===props)props.data=data;
  }catch(error){
    if(S.modal===modal&&modal.props===props)props.error=error.message;
  }
  if(S.modal===modal&&modal.props===props){
    renderModal();
    modalRoot.querySelector('[data-act="asset-calendar-year"][aria-pressed="true"]')?.focus({preventScroll:true});
  }
}

let reviewModule, reviewModulePromise, reviewModuleErr = '', reviewStylesLoaded = false;
const reviewHelpers = () => ({ esc, money, signed, clsOf, fmtSmart });
function ensureReviewStyles() {
  if (reviewStylesLoaded) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = './review.css?v=review-1';
  link.onerror = () => { reviewStylesLoaded = false; link.remove(); };
  (document.head || document.body).appendChild(link); reviewStylesLoaded = true;
}
function mountReviewWorkspace() {
  if (!['review','plans'].includes(S.tab) || S.auth?.enabled && !S.auth.authenticated) return;
  ensureReviewStyles();
  if (!reviewModule && !reviewModulePromise && !reviewModuleErr) reviewModulePromise = import('./review.js?v=review-audit-2')
    .then(module => { reviewModule = module; render(); })
    .catch(e => { reviewModuleErr = `组件加载失败：${e.message}`; render(); })
    .finally(() => { reviewModulePromise = null; });
  if (S.tab === 'review' && !S.review.loading && !S.review.err && !S.review.loadedAt) loadReview();
  if (S.tab === 'plans' && !S.budget.loading && !S.budget.err && (!S.budget.loadedAt || S.budget.data?.month !== todayStr().slice(0,7))) loadBudget();
}
function viewBudgetPanel() {
  if (reviewModule) return reviewModule.viewBudget(S.budget,reviewHelpers());
  return `<section class="card"><h2>定投预算</h2><p class="sub">${esc(reviewModuleErr || '正在读取本月预算…')}</p>${reviewModuleErr?'<button class="btn" data-act="budget-retry">重试</button>':''}</section>`;
}
async function loadReview({ force = false, month = S.review.month || todayStr().slice(0,7) } = {}) {
  const state = S.review;
  if (state.loading && state.month === month || !force && state.month === month && state.loadedAt) return;
  const request = ++state.request;
  if (state.month !== month) state.data = null;
  state.month = month; state.loading = true; state.err = null; render();
  try {
    const data = await api(`/api/review?month=${encodeURIComponent(month)}`);
    if (state !== S.review || request !== state.request) return;
    state.data = data; state.loadedAt = Date.now();
    if (month === todayStr().slice(0,7) && !S.budget.loading) { S.budget.data = data.budget; S.budget.loadedAt = Date.now(); S.budget.err = null; }
  } catch (e) { if (state === S.review && request === state.request) state.err = e.message; }
  finally { if (state === S.review && request === state.request) { state.loading = false; render(); } }
}
async function loadBudget({ force = false } = {}) {
  const state = S.budget;
  if (state.loading || !force && state.loadedAt && state.data?.month === todayStr().slice(0,7)) return;
  const request = ++state.request; state.loading = true; state.err = null; render();
  try {
    const data = await api('/api/review/budget');
    if (state !== S.budget || request !== state.request) return;
    state.data = data; state.loadedAt = Date.now();
  } catch (e) { if (state === S.budget && request === state.request) state.err = e.message; }
  finally { if (state === S.budget && request === state.request) { state.loading = false; render(); } }
}

function viewPlans() {
  const s = S.dcaSummary;
  const metrics = s ? `<div class="wb-plan-metrics"><div><span class="label">今日应投</span><strong>${money(s.todayAmount)}</strong><small>${s.todayCount || 0} 期 · 已入账 ${s.todayExecuted || 0} 期${s.todayAwaiting ? ` · 待确认 ${s.todayAwaiting} 期` : ''}</small></div><div><span class="label">本月应投</span><strong>${money(s.monthAmount)}</strong><small>${esc(s.monthLabel || '')} · ${s.monthCount || 0} 期 · 已入账 ${s.monthExecuted || 0} 期</small></div><div><span class="label">运行中</span><strong>${s.active || 0} / ${s.total || 0}</strong><small>${s.pendingCount || 0} 期待处理</small></div></div>` : '';
  return metrics + viewBudgetPanel() + wbSection('plans','我的定投',S.plans.length ? `<div class="wb-plan-list">${S.plans.map(planCard).join('')}</div>` : '<div class="empty">暂无定投计划。点击“新建定投”开始。</div>') + tradingCalendarView(s?.tradingCalendars) +
    wbSection('plan-guide','定投规则', '<p class="hint-line">今日 / 本月 / 今年应投只统计进行中的计划，不包含已暂停计划；应投金额不等于已入账金额。开始日期填过去会按历史成交价补录期次。净值未公布的期次保留待确认，不冒充执行成功；自动执行规则与原账本一致。改金额只影响生效日期之后的期次，之前数据不变。</p>' +
      (s ? `<div class="kv"><div><div class="k">累计投入</div><div class="v">${money(s.investedBase)}</div></div><div><div class="k">定投市值</div><div class="v">${money(s.valueBase)}</div></div><div><div class="k">定投收益</div><div class="v ${clsOf(s.profitBase)}">${signed(s.profitBase)}</div></div><div><div class="k">今年应投（自然年）</div><div class="v">${money(s.yearAmount)}</div><small>${esc(s.yearLabel || '')} · ${s.yearCount || 0} 期</small></div></div>` : ''));
}

// ============================================================
//  视图 · 交易
// ============================================================
/** 流水类型 → 标签配色；校正是账面动作，用紫色跟买卖区分开 */
const TX_TAG = { BUY: 'red', SELL: 'mint', DIVIDEND: 'warn', DIV: 'warn', ADJUST: 'purple' };


function wbTradeRecord(t) {
  const currency = t.currency || S.positions.find(p => p.assetId === t.asset_id || p.symbol === t.symbol)?.currency || '';
  const source = t.source === 'DCA' ? '定投' : t.source === 'IMPORT' ? '导入' : '手动';
  return `<article class="wb-tx-record"><div class="wb-tx-main">
    <time>${esc(t.trade_date)}</time><div class="wb-tx-name"><strong>${esc(t.asset_name || t.symbol || '未命名标的')}</strong><small>${esc(t.symbol || '')} · ${esc(currency)} · ${source}</small></div>
    <span class="tag ${TX_TAG[t.type] || 'gray'}">${esc(t.typeText || t.type)}</span><div class="wb-tx-amount"><strong>${fmtSmart(t.amount)}</strong><small>${esc(currency)} · 成交金额</small></div>
    <button class="btn sm danger" data-act="del-tx" data-id="${t.id}">删除</button></div>
    <div class="wb-tx-details"><span>数量 <b>${t.quantity != null ? fmtSmart(t.quantity) : '—'}</b></span><span>价格 <b>${t.price != null ? fmtSmart(t.price) : '—'}</b></span><span>手续费 <b>${t.fee != null ? fmtSmart(t.fee) : '—'}</b></span><span>确认日期 <b>${esc(t.settle_date || '—')}</b></span></div>
    ${t.note ? `<p class="wb-tx-note">${esc(t.note)}</p>` : ''}</article>`;
}
function viewTrades() {
  const all = S.transactions, total = S.txTotal || all.length, shown = all.length;
  const more = S.txHasMore && shown < total;
  const kind = S.txKind || '', query = (S.txQuery || '').trim().toLowerCase();
  const txs = all.filter(t => (!kind || t.type === kind || kind === 'DIVIDEND' && t.type === 'DIV') && (!query || [t.asset_name,t.symbol,t.note,t.trade_date].some(v => String(v || '').toLowerCase().includes(query))));
  return `<div class="wb-trades">
    <div class="wb-trade-toolbar"><div><h2>交易流水 <span class="sub">共 ${total} 笔${more ? ` · 已显示最近 ${shown} 笔` : ''}</span></h2><p class="sub">仅记录真实成交，不替你下单。金额、价格、手续费均按原币显示。</p></div><div class="btn-row"><button class="btn primary" data-act="trade" data-type="BUY">＋ 记录加仓</button><button class="btn" data-act="trade" data-type="SELL">－ 记录减仓</button><button class="btn ghost" data-act="reload-tx">刷新</button></div></div>
    ${S.txErr ? `<div class="banner warn" role="alert">流水刷新失败：${esc(S.txErr)}。保留上次已加载的记录。<button class="btn sm" data-act="reload-tx">重试</button></div>` : ''}
    <div class="wb-trade-filters"><div class="seg" role="group" aria-label="交易类型">${[['','全部'],['BUY','买入'],['SELL','卖出'],['DIVIDEND','分红'],['ADJUST','校正']].map(([key,label]) => `<button data-act="wb-tx-kind" data-kind="${key}" class="${kind === key ? 'on' : ''}">${label}</button>`).join('')}</div><form data-form="wb-tx-search"><input id="wb-tx-search" name="query" value="${esc(S.txQuery || '')}" placeholder="名称、代码、日期或备注" aria-label="搜索已加载交易"><button class="btn" type="submit">搜索</button></form></div>
    <div class="sub">筛选当前已加载的 ${shown} 笔 · 匹配 ${txs.length} 笔${more ? '，更早记录请加载更多' : ''}</div>
    <div class="tx-scroll wb-trade-records">${txs.map(wbTradeRecord).join('') || (S.txLoading ? spin('正在读取交易流水…') : '<div class="empty">没有匹配的流水，请调整筛选或加载更多。</div>')}</div>
    <div class="tx-foot"><span class="sub">${more ? `已显示最近 ${shown} / ${total} 笔` : `全部 ${total} 笔都在这里了`}</span>${more ? `<button class="btn primary" data-act="load-more-tx" ${S.txBusy ? 'disabled' : ''}>${S.txBusy ? '加载中…' : `加载更多（还有 ${total-shown} 笔）`}</button>` : ''}</div>
    <section class="wb-trade-assets">
      ${S.assetsErr ? `<div class="banner warn" role="alert">标的清单刷新失败：${esc(S.assetsErr)}</div>` : ''}
      <div class="card-head"><h2>标的清单</h2><span class="sub">共 ${S.assets.length} 个</span></div>
      <div class="btn-row" style="margin-bottom:12px">
        <button class="btn sm primary" data-act="new-asset">＋ 新增标的</button>
      </div>
      ${S.assets.length ? `<div class="list">${S.assets.map((a) => `
        <div class="list-item">
          <div class="l">
            <div class="t">
              ${esc(a.name)}
              <span class="tag gray">${esc(MARKET_LABEL[a.market] || a.market)}</span>
              <span class="cat-chip" style="--cat:${a.categoryColor || '#9aa8b0'}">${esc(a.categoryLabel || '其他')}</span>
              ${a.categoryManual ? '' : '<span class="tag gray" title="类别按名称关键词自动判断，可在「编辑」里手动指定">自动</span>'}
            </div>
            <div class="d">
              ${esc(a.symbol)} · ${esc(a.currency)} · ${esc(a.rules?.settleText || '')} · ${esc(a.rules?.priceModeText || '')} · ${a.tx_count} 笔流水${a.plan_count ? ` · ${a.plan_count} 个定投` : ''}
            </div>
          </div>
          <button class="btn sm ghost" data-act="edit-asset" data-id="${a.id}">编辑</button>
          <button class="btn sm danger" data-act="del-asset" data-id="${a.id}">删除</button>
        </div>`).join('')}</div>` : '<div class="empty">暂无标的</div>'}
    </section>
  </div>`;
}
// ============================================================
//  视图 · 导入导出
// ============================================================
function viewImport() {
  const im = S.imp;
  const pv = im.preview;
  const isPos = im.kind === 'positions';

  let previewHtml = '';
  if (pv) {
    const rows = (pv.items || []).slice(0, 40);
    previewHtml = `
    <div class="divider"></div>
    <div class="banner ${pv.invalid ? 'warn' : 'ok'}">
      <div>
        <strong>校验结果：</strong>共 ${pv.total} 行，有效 ${pv.valid} 行，异常 ${pv.invalid} 行
        ${isPos ? `，将新建 ${pv.newAssets} 个标的、写入 ${pv.transactions} 笔流水` : `，将创建 ${pv.plans} 个计划（其中 ${pv.newAssets} 个标的需新建）`}
        ${pv.warnings && pv.warnings.length ? `<ul>${pv.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
      </div>
    </div>
    ${pv.errors && pv.errors.length ? `<div class="banner err">
      <div><strong>以下行会被跳过：</strong><ul>${pv.errors.map((e) => `<li>第 ${e.lineNo} 行：${esc(e.message)}</li>`).join('')}</ul></div>
    </div>` : ''}
    ${rows.length ? `<div class="table-wrap" style="margin:0 -18px;padding:0 18px">
      <table class="data">
        <thead><tr>
          <th>行</th><th>市场</th><th>代码</th>${isPos ? '<th>数量</th><th>成本价</th><th>日期</th>' : '<th>金额</th><th>周期</th><th>起始</th>'}
          <th>动作</th>
        </tr></thead>
        <tbody>${rows.map((it) => `
          <tr style="cursor:default">
            <td>${it.lineNo}</td>
            <td>${esc(it.market)}</td>
            <td>${esc(it.symbol)}</td>
            ${isPos
    ? `<td>${fmtSmart(it.quantity)}</td><td>${fmtSmart(it.avgCost)}</td><td>${esc(it.tradeDate)}</td>`
    : `<td>${fmtSmart(it.amount)}</td><td>${esc(it.frequency)}</td><td>${esc(it.startDate)}</td>`}
            <td><span class="tag ${it.action === 'create-asset' || it.createsAsset ? '' : 'gray'}">${it.action === 'create-asset' || it.createsAsset ? '新建标的' : (isPos ? (it.replacesExisting ? '覆盖重建' : '追加流水') : '新建计划')}</span></td>
          </tr>`).join('')}
        </tbody>
      </table></div>` : ''}
      ${(pv.items || []).length > 40 ? `<div class="hint-line" style="margin-top:8px">仅展示前 40 行，导入时全部生效。</div>` : ''}
  `;
  }

  return `
  <div class="card">
    <div class="card-head"><h2>批量导入</h2>
      <div class="btn-row">
        <a class="btn sm" href="/api/import/positions/template" download>下载持仓模板</a>
        <a class="btn sm" href="/api/import/dca/template" download>下载定投模板</a>
      </div>
    </div>
    <div class="hint-line" style="margin-bottom:14px">
      模板前两行是示例，导入前删掉即可。列名支持中英文（如「代码 / 名称 / 数量 / 成本价」）。
      导入分两步：先<strong>预览校验</strong>，确认无误再正式写入。
    </div>

    <div class="field">
      <label>导入类型</label>
      <div class="seg">
        <button class="${isPos ? 'active' : ''}" data-act="imp-kind" data-kind="positions">持仓仓位</button>
        <button class="${!isPos ? 'active' : ''}" data-act="imp-kind" data-kind="dca">定投策略</button>
      </div>
    </div>

    ${isPos ? `<div class="field">
      <label>写入方式</label>
      <div class="seg">
        <button class="${im.mode === 'merge' ? 'active' : ''}" data-act="imp-mode" data-mode="merge">合并（保留已有流水）</button>
        <button class="${im.mode === 'replace' ? 'active' : ''}" data-act="imp-mode" data-mode="replace">替换（清空后重建）</button>
      </div>
      <div class="hint">合并适合补充新持仓；替换适合用一份完整清单重新校准。无论哪种，预览都会提前告诉你会发生什么。</div>
    </div>` : ''}

    <div class="field">
      <label>粘贴 CSV 内容，或选择文件</label>
      <input type="file" accept=".csv,.txt" id="imp-file">
      <textarea id="imp-csv" placeholder="market,symbol,name,quantity,avgCost,fee,tradeDate,note&#10;CN_STOCK,600519,贵州茅台,100,1250.50,5,2026-01-10,初始建仓">${esc(im.csv)}</textarea>
    </div>

    <div class="btn-row">
      <button class="btn primary" data-act="imp-preview" ${im.busy ? 'disabled' : ''}>预览校验</button>
      <button class="btn mint" data-act="imp-apply" ${!pv || pv.invalid === pv.total || im.busy ? 'disabled' : ''}>确认导入</button>
      <button class="btn ghost" data-act="imp-reset">清空</button>
    </div>
    ${previewHtml}
  </div>

  <div class="card">
    <div class="card-head"><h2>备份与恢复</h2><span class="sub">JSON 全量导出</span></div>
    <div class="hint-line" style="margin-bottom:14px">
      备份包含所有标的、交易流水、定投计划、执行历史与设置。数据躺在
      <code>data/tracker.db</code> 里，直接复制这个文件也是一种备份方式。
    </div>
    <div class="btn-row">
      <button class="btn" data-act="backup-download">下载备份 JSON</button>
      <input type="file" accept=".json" id="restore-file" style="max-width:260px">
    </div>
  </div>`;
}

// ============================================================
//  视图 · 设置
// ============================================================
/**
 * 登录保护面板（请求 6）。
 * 「一律要密码」—— 开启之后连本机 127.0.0.1 访问也要登录，
 * 只有一个例外：勾了「记住我」，30 天内同一浏览器免密。
 */
function securityCard() {
  const a = S.auth || { enabled: false, hasPassword: false, authenticated: true, rememberDays: 30 };
  const on = !!a.enabled;
  return `
  <div class="card">
    <div class="card-head">
      <h2>登录保护 <span class="sub">只有拿到密码的人才能打开本站</span></h2>
      ${on ? '<button class="btn sm ghost" data-act="logout">退出登录</button>' : ''}
    </div>

    <div class="sec-state ${on ? 'on' : 'off'}">
      <span class="st-dot"></span>
      <span class="st-txt">${on ? '已开启' : '未开启'}</span>
      <span class="st-sub">${on
    ? `勾了「记住我」时，同一浏览器 ${a.rememberDays || 30} 天内免密进入；换设备 / 换浏览器就要重新输一次`
    : '此刻任何人只要知道这个地址，就能看到你的持仓与盈亏'}</span>
    </div>

    ${on ? `
    <div class="sub-head">修改密码 <span class="sub">改完全部旧登录（含手机）会一并失效</span></div>
    <form data-form="pw-change">
      <div class="form-row three">
        <div class="field">
          <label for="pw-old">当前密码</label>
          <input id="pw-old" type="password" autocomplete="current-password" placeholder="请输入当前密码">
        </div>
        <div class="field">
          <label for="pw-new">新密码</label>
          <input id="pw-new" type="password" autocomplete="new-password" placeholder="至少 8 位">
        </div>
        <div class="field">
          <label for="pw-confirm">确认新密码</label>
          <input id="pw-confirm" type="password" autocomplete="new-password" placeholder="再输一次">
        </div>
      </div>
      <div class="btn-row">
        <button class="btn primary" type="submit">修改密码</button>
      </div>
    </form>

    <div class="divider"></div>
    <div class="sub-head">关闭登录保护 <span class="sub">需要当前密码</span></div>
    <form data-form="pw-disable">
      <div class="form-row">
        <div class="field">
          <label for="pw-off">当前密码</label>
          <input id="pw-off" type="password" autocomplete="current-password" placeholder="输入密码以确认关闭">
          <div class="hint">关掉之后，能访问这台电脑 / 这个局域网地址的人都能直接看到全部数据</div>
        </div>
      </div>
      <div class="btn-row">
        <button class="btn danger" type="submit">关闭密码保护</button>
      </div>
    </form>` : `
    <div class="sub-head">${a.hasPassword ? '重新开启保护' : '设置密码'}
      <span class="sub">${a.hasPassword
    ? '原来的密码还在，填个新密码即可重新开启（保护关着的时候不校验旧密码，所以别在公共设备上操作）'
    : '保存后立刻生效，下次打开就要输密码'}</span></div>
    <form data-form="pw-set">
      <div class="form-row">
        <div class="field">
          <label for="pw-new">登录密码</label>
          <input id="pw-new" type="password" autocomplete="new-password" placeholder="至少 8 位">
        </div>
        <div class="field">
          <label for="pw-confirm">确认密码</label>
          <input id="pw-confirm" type="password" autocomplete="new-password" placeholder="再输一次">
        </div>
      </div>
      <div class="btn-row">
        <button class="btn primary" type="submit">开启密码保护</button>
      </div>
    </form>`}

    <div class="divider"></div>
    <div class="hint-line">
      密码以 <strong>scrypt 加盐哈希</strong>存在本地数据库（<span class="mono">data/tracker.db</span>），不存明文；
      登录状态是一张 <strong>HMAC 签名的会话票据</strong>（HttpOnly Cookie），服务重启也不掉线，改密码则全部作废。<br>
      导出的备份<strong>不含</strong>签名密钥 —— 数据库被别人拿走也伪造不出会话。<br>
      <strong>万一忘了密码</strong>：先停掉服务，然后在项目目录里跑
      <span class="mono">node --experimental-sqlite tools/reset-password.mjs --apply</span>，
      本站就退回「未开启保护」；持仓与流水<strong>一条都不会丢</strong>。
    </div>
  </div>`;
}

// ============================================================
//  通知中心（Telegram Bot，每个类型独立板块）
// ============================================================

/** 拉取通知配置与发送记录（进「设置」页时调用） */
async function loadNotify() {
  try {
    const [r, log] = await Promise.all([
      api('/api/notify/config'),
      api('/api/notify/log?limit=12').catch(() => ({ items: [] })),
    ]);
    S.notify = r;
    S.notifyLog = log.items || [];
  } catch (e) {
    S.notify = { error: e.message };
    S.notifyLog = [];
  }
  render();
}

/** 渠道字段当前值：优先取输入草稿（30 秒自动刷新重渲染时不洗掉正在输入的内容） */
function ntField(ch, key) {
  const draft = (S.notifyDraft || {})[ch] || {};
  if (draft[key] !== undefined) return draft[key];
  const cfg = S.notify?.config?.channels?.[ch] || {};
  return cfg[key] ?? '';
}

const NOTIFY_CHANNEL_HELP = {
  telegram: '在 @BotFather 建一个机器人，把完整 Token 填进来；先给机器人发一条消息，再点「获取 Chat ID」自动回填。',
};

function ntChannelBlock(ch) {
  const meta = (S.notify?.channels || []).find((c) => c.key === ch) || { fields: [], label: ch };
  const cfg = S.notify?.config?.channels?.[ch] || {};
  const label = ch === 'telegram' ? 'Telegram Bot' : meta.label;
  const input = (f) => {
    const val = ntField(ch, f.key);
    const isSecret = !!f.secret;
    return `
    <div class="field">
      <label>${esc(f.label)}</label>
      <input type="${isSecret ? 'password' : 'text'}" data-nt="${ch}.${f.key}" value="${esc(val)}" placeholder="${esc(f.placeholder || '')}" autocomplete="off">
      ${isSecret && cfg[`${f.key}Set`] ? '<div class="hint">已设置（尾号 ' + esc(String(cfg[f.key]).slice(-4)) + '），留空保存表示不修改</div>' : ''}
    </div>`;
  };
  const chatIdBtn = ch === 'telegram' ? '<button class="btn sm" data-act="notify-chatid">获取 Chat ID</button>' : '';
  return `
  <div class="nt-ch">
    <div class="nt-ch-head">
      <label class="switch" title="启用该渠道">
        <input type="checkbox" data-act="notify-ch-toggle" data-ch="${ch}" ${cfg.enabled ? 'checked' : ''}>
        <span class="track"></span>
      </label>
      <div>
        <div class="t">${esc(label)}</div>
        <div class="d">${esc(NOTIFY_CHANNEL_HELP[ch] || '')}</div>
      </div>
    </div>
    <div class="form-row">
      ${meta.fields.map(input).join('')}
    </div>
    <div class="btn-row">
      <button class="btn sm" data-act="notify-test" data-ch="${ch}">测试发送</button>
      ${chatIdBtn}
    </div>
  </div>`;
}

function ntTypeCard(t) {
  const cfg = S.notify?.config?.types?.[t.key] || {};
  const extra = t.key === 'dca_result'
    ? `<label class="chk"><input type="checkbox" data-act="notify-type" data-nt-type="${t.key}" data-nt="onlyFailures" ${cfg.onlyFailures ? 'checked' : ''}> 只发失败 / 跳过（成功不推送）</label>`
    : t.key === 'daily_digest' || t.key === 'nasdaq_quota' || t.key === 'wallet_spending'
      ? `<div class="field"><label>推送时间（北京时间）</label><input type="time" data-act="notify-type" data-nt-type="${t.key}" data-nt="time" value="${esc(cfg.time || (t.key === 'wallet_spending' ? '21:00' : t.key === 'nasdaq_quota' ? '08:00' : '20:30'))}"></div>`
      : t.key === 'quote_error'
        ? `<div class="field"><label>同一市场静默（分钟）</label><input type="number" min="5" max="1440" data-act="notify-type" data-nt-type="${t.key}" data-nt="quietMinutes" value="${esc(cfg.quietMinutes ?? 30)}"></div>`
        : t.key === 'position_move' || t.key === 'portfolio_move'
          ? `<div class="field"><label>触发阈值（单日涨跌幅 %）</label><input type="number" step="0.5" min="0.5" max="50" data-act="notify-type" data-nt-type="${t.key}" data-nt="thresholdPct" value="${esc(cfg.thresholdPct ?? (t.key === 'position_move' ? 5 : 3))}"></div>`
          : '';
  return `
  <div class="card nt-type center-rule">
    <div class="card-head">
      <h2>${esc(t.label)}</h2>
      <label class="switch" title="启用该类型">
        <input type="checkbox" data-act="notify-type" data-nt-type="${t.key}" data-nt="enabled" ${cfg.enabled ? 'checked' : ''}>
        <span class="track"></span>
      </label>
    </div>
    <details class="nt-options" ${S.notifyExpanded?.has(t.key)?"open":""} data-notify-detail="${t.key}"><summary>选项</summary><div class="hint">${esc(t.desc)}</div>
    <div class="nt-row">
      <label class="chk"><input type="checkbox" data-act="notify-type" data-nt-type="${t.key}" data-nt="ch-telegram" ${cfg.channels?.telegram !== false ? 'checked' : ''}> Telegram</label>
    </div>
    ${extra}
    ${t.key === 'nasdaq_quota' ? '<div class="btn-row"><button class="btn" data-act="notify-quota-send">立即发送明日额度参考</button><span class="hint">真实推送到已保存的 Telegram，不改定时；一分钟内避免重复发送。</span></div>' : ''}
    </details>
  </div>`;
}

function ntLogCard() {
  const items = S.notifyLog || [];
  return `
  <div class="card">
    <div class="card-head"><h2>发送记录</h2><button class="btn sm" data-act="notify-log-refresh">刷新</button></div>
    ${items.length ? `<div class="list">${items.map((i) => `
      <div class="list-item">
        <div class="l">
          <div class="t">${esc(i.title || i.typeLabel)} <span class="tag ${i.ok ? 'ok' : 'warn'}">${i.pending ? '等待 NAS' : i.ok ? '成功' : '失败'}</span></div>
          <div class="d">${esc(i.channelLabel)} · ${esc(i.typeLabel)} · ${esc(String(i.createdAt || '').slice(0, 19).replace('T', ' '))}${i.detail && !i.ok && !i.pending ? ` · ${esc(i.detail)}` : ''}</div>
        </div>
      </div>`).join('')}</div>`
      : '<div class="empty">还没有发送记录 —— 配好渠道点「测试发送」，或等第一笔定投触发。</div>'}
  </div>`;
}

/** 通知中心整体：渠道配置（Telegram）+ 每个类型独立板块 + 发送记录（首页铃铛弹出的模态框） */
function modalNotify() {
  return `
  <div class="modal-head"><h3>通知中心</h3>
    <button class="x-btn" data-act="modal-close">✕</button></div>
  <div class="modal-body">
    ${notifySectionInner()}
  </div>`;
}

function notifySectionInner() {
  if (!S.notify) return '<div class="card">'+spin('正在加载通知设置…')+'</div>';
  if (S.notify.error) return '<div class="empty">'+esc(S.notify.error)+' <button class="btn" data-act="notify-retry">重试</button></div>';
  const section=S.notifySection||'rules', channel=S.notify.config?.channels?.telegram;
  const ready=channel?.enabled&&channel.botTokenSet&&channel.chatId;
  const tabs=[['rules','提醒规则'],['delivery','Telegram'],['history','发送记录']];
  const types=S.notify.types||[];
  const groups=[
    ['订阅与账单',['subscription_due','wallet_spending']],
    ['定投与申购',['nasdaq_quota','dca_result','dca_confirm','settle_done','quota_strategy']],
    ['行情与安全',[]],
  ];
  const known=new Set(groups.flatMap(([,keys])=>keys));
  let content='';
  if(section==='rules')content=groups.map(([label,keys],i)=>{
    const rows=types.filter(t=>i===2?!known.has(t.key):keys.includes(t.key));
    return rows.length?'<section class="center-rule-group"><h4>'+label+'</h4>'+rows.map(ntTypeCard).join('')+'</section>':'';
  }).join('');
  if(section==='delivery')content='<section class="card">'+ntChannelBlock('telegram')+'<div class="btn-row"><button class="btn primary" data-act="notify-save-ch">保存渠道配置</button></div></section>';
  if(section==='history')content=ntLogCard();
  return '<div class="notify-center"><div class="center-status"><strong>Telegram '+(ready?'已配置':channel?.enabled?'待完善':'已关闭')+'</strong><span>'+bellBadgeCount()+' 项提醒已启用</span></div>'+centerTabs('notify-section',section,tabs,'通知分类')+'<div data-notify-pane>'+content+'</div></div>';
}

function tokenStateInner(st) {
  const on = !!st?.enabled;
  return `<span class="st-dot"></span><span class="st-txt">${on ? '已启用' : '未创建'}</span><span class="st-sub">${on ? '带 Authorization: Bearer 头即可只读访问 GET 接口；写操作一律拒绝' : '创建后用于快捷指令 / 自动化脚本只读访问'}</span>`;
}
function apiTokenCard() {
  const st = S.apiTokenState;
  const on = !!st?.enabled;
  return `
  <div class="card">
    <div class="card-head"><h2>API 令牌 <span class="sub">只读 · 给快捷指令 / 自动化脚本</span></h2>${on ? '<button class="btn sm ghost" data-act="token-revoke">撤销</button>' : ''}</div>
    <div class="sec-state ${on ? 'on' : 'off'}" data-token-state>${st ? tokenStateInner(st) : '<span class="st-txt">读取中…</span>'}</div>
    ${S.apiTokenNew ? `<div class="token-reveal"><code>${esc(S.apiTokenNew)}</code><button class="btn sm" data-act="token-copy">复制</button></div><p class="hint">仅显示这一次，关闭页面后无法再次查看；请立即保存到密码管理器。</p>` : ''}
    ${!on ? '<button class="btn" data-act="token-create">生成令牌</button>' : ''}
    <div class="hint">用法：<code>curl -H "Authorization: Bearer 令牌" https://你的域名/api/overview</code>。令牌仅放行 GET；交易、设置等写操作仍需登录。</div>
  </div>`;
}
// ============================================================
//  视图 · 我的资产（记账 + 债务）
//  与投资账本完全隔离：这里的钱不进持仓、收益和年化，也不参与复盘。
//  页面骨架同步渲染，数据在 mountWalletWorkspace 里懒加载后填充。
// ============================================================
let walletUI=null,walletUIPromise=null,walletTask=null,walletSeq=0;
function walletToday(){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(new Date());}
function walletTodayMonth(){return walletToday().slice(0,7);}
function walletMonthShift(month,dir){const d=new Date((month||walletTodayMonth())+'-01T00:00:00Z');d.setUTCMonth(d.getUTCMonth()+dir);return d.toISOString().slice(0,7);}
function walletBodyHTML(w){
  if(S.tab==='belongings')return walletUI.renderBelongings(S.belongings,{filter:S.belongingsFilter||'all',expanded:S.belongingsExpanded});
  if(S.tab==='subscriptions')return S.subscriptions?walletUI.renderSubscriptions(S.subscriptions,walletToday(),S.subscriptionRange):'<div class="empty">正在读取订阅…</div>';
  return walletUI.renderWallet(w,{kind:S.walletKind||'',today:walletToday(),categoryView:S.walletCategoryView||'group'});
}
function viewWallet(){
  const ready=walletUI&&(S.tab!=='wallet'||S.wallet);
  return '<div id="wallet-host">'+(ready?walletBodyHTML(S.wallet):'<div class="empty">正在读取数据…</div>')+'</div>';
}
async function ensureWalletUI(){
  if(walletUI)return walletUI;
  if(!walletUIPromise){
    const link=document.createElement('link');link.rel='stylesheet';link.href='./wallet-ui.css?v=release-1.8.115';
    const style=new Promise((resolve,reject)=>{link.onload=resolve;link.onerror=()=>{link.remove();reject(Error('钱包样式加载失败，请重试'));};});
    document.head.append(link);
    walletUIPromise=Promise.all([import('./wallet-ui.js?v=release-1.8.115'),style]).then(([module])=>walletUI=module).catch(error=>{link.remove();walletUIPromise=null;throw error;});
  }
  return walletUIPromise;
}
let collectionTask=null,paintedCollection=null;
function resetWalletState(){adviceModule?.detach({clear:true});collectionTask=null;paintedCollection=null;S.subscriptions=null;S.subscriptionRange='all';S.subscriptionAccounts=[];S.subscriptionsLoadedAt=0;S.belongings=null;S.belongingsLoadedAt=0;walletSeq++;walletTask=null;S.wallet=null;S.walletKey='';S.walletLoadedAt=0;S.walletOffset=0;}
async function mountWalletWorkspace({force=false}={}){
  if(!['wallet','belongings','subscriptions'].includes(S.tab))return;
  const tab=S.tab,host=root.querySelector('#wallet-host');if(!host)return;
  const seq=++walletSeq,epoch=S.sessionEpoch;
  const isCurrent=()=>seq===walletSeq&&epoch===S.sessionEpoch&&S.tab===tab&&host.isConnected;
  const month=S.walletMonth||walletTodayMonth(),kind=S.walletKind||'',offset=S.walletOffset||0,key=[epoch,month,kind,offset].join(':');
  const ui=ensureWalletUI();
  try{
    if(tab!=='wallet'){
      if(force||!S[tab]||Date.now()-(S[tab+'LoadedAt']||0)>60000){
        if(!collectionTask||collectionTask.tab!==tab||force){
          const task={tab,promise:api('/api/'+tab)};
          collectionTask=task;
          const clear=()=>{if(collectionTask===task)collectionTask=null;};
          task.promise.then(clear,clear);
        }
        const [,data]=await Promise.all([ui,collectionTask.promise]);
        if(!isCurrent())return;
        S[tab]=tab==='subscriptions'?data.items:data;S[tab+'LoadedAt']=Date.now();
        if(tab==='subscriptions')S.subscriptionAccounts=data.accounts||[];
      }else await ui;
      if(!isCurrent())return;
      if(paintedCollection?.host!==host||paintedCollection?.data!==S[tab]){
        host.innerHTML=walletBodyHTML(S.wallet);
        paintedCollection={host,data:S[tab]};
        if(tab==='subscriptions'&&S.subscriptionTarget){host.querySelector('[data-subscription-id="'+S.subscriptionTarget+'"]')?.scrollIntoView({block:'nearest'});S.subscriptionTarget=null;}
      }
      return;
    }
    if(!force&&S.wallet&&S.walletKey===key&&Date.now()-(S.walletLoadedAt||0)<60000){
      await ui;
      if(isCurrent())walletUI.bindWalletCharts(host);
      return;
    }
    if(!walletTask||walletTask.key!==key){
      const query=new URLSearchParams({month,limit:'20',offset:String(offset),kind});
      walletTask={key,promise:api('/api/wallet?'+query)};
    }
    const current=walletTask,[,w]=await Promise.all([ui,current.promise]);
    if(!isCurrent())return;
    if(!w.entries.length&&offset>0){S.walletOffset=Math.max(0,Math.floor(Math.max(0,w.entryCount-1)/20)*20);walletTask=null;return mountWalletWorkspace({force:true});}
    const active=document.activeElement;
    const monthFocus=host.contains(active)&&active.closest('.wallet-month-nav');
    S.wallet=w;S.walletKey=key;S.walletLoadedAt=Date.now();
    host.innerHTML=walletBodyHTML(w);
    walletUI.bindWalletCharts(host);
    if(monthFocus){
      const direction=active.dataset.dir;
      const arrow=direction?host.querySelector(`[data-act="wallet-month"][data-dir="${direction}"]:not(:disabled)`):null;
      (arrow||host.querySelector('[data-wallet-month]'))?.focus({preventScroll:true});
    }
    if(walletTask===current)walletTask=null;
  }catch(error){
    if(!isCurrent())return;
    walletTask=null;
    if(!S[tab])host.innerHTML='<div class="empty">'+esc(error.message)+'<button class="btn sm" data-act="wallet-retry">重试</button></div>';
    else toast(error.message,'err');
  }
}
async function showWalletMetric(target,offset=0,date='') {
  const props={target,offset,date};
  const current=S.modal;
  if(current?.name==='walletMetric' && current.props.target===target){current.props=props;renderModal();}
  else openModal('walletMetric',props);
  if(!['today','month','year','day'].includes(target))return;
  const modal=S.modal;
  const query=target==='day' ? '/api/wallet/day?date='+encodeURIComponent(date) : '/api/wallet/expenses?period='+encodeURIComponent(target);
  try {
    const data=await api(query+'&offset='+offset);
    if(S.modal!==modal || modal.props!==props)return;
    props.data=target==='day' ? {...data,from:date,to:date} : data;
  } catch(error) {
    if(S.modal!==modal || modal.props!==props)return;
    props.error=error.message;
  }
  renderModal();
}
async function showWalletPending(offset=0){openModal('walletPending',{});const modal=S.modal;try{const data=await api('/api/wallet/entries/pending?offset='+offset);if(S.modal!==modal)return;modal.props.data=data;renderModal();}catch(error){if(S.modal!==modal)return;modal.props.error=error.message;renderModal();}}
function modalWalletEntry(){return walletUI.renderWalletEntry(S.wallet,walletToday());}
let financeTools,financeToolsPromise;
function renderFinance(modal){
  if(S.modal!==modal)return;
  modal.financeNode=null;
  renderModal();
}
function openFinance(mode,metric,date){
  const points=S.curve.points||[];
  openModal('finance',{mode,metric,date,first:points[0]?.date,latest:points.at(-1)?.date,wallet:S.wallet});
  void loadFinance(S.modal);
}
async function loadFinance(modal){
  if(!modal||S.modal!==modal)return;
  const p=modal.props;
  const request=Symbol();
  p.request=request;
  const path=p.mode==='forecast'?'/api/wallet/forecast':p.mode==='net'?'/api/wallet/net-worth?days='+(p.days??90):
    p.mode==='return'?'/api/portfolio/explain?metric='+encodeURIComponent(p.metric)+(p.date?'&date='+encodeURIComponent(p.date):''):null;
  try{
    const ui=financeToolsPromise||=import('./finance-tools.js?v=finance-tools-20261128-1').then(module=>financeTools=module).catch(error=>{financeToolsPromise=null;throw error;});
    const [,data]=await Promise.all([ui,path?api(path):null]);
    if(S.modal!==modal||p.request!==request)return;
    p.data=data;
    p.error='';
  }catch(error){
    if(S.modal!==modal||p.request!==request)return;
    p.error=error.message;
  }
  renderFinance(modal);
}
async function financeStatement(form,commit=false){
  const modal=S.modal;
  if(modal?.name!=='finance')return;
  const p=modal.props,error=form.querySelector('[data-fin-error]'),button=form.querySelector('button[type="submit"]');
  if(button.disabled)return;
  button.disabled=true;
  error.textContent='';
  try{
    if(commit){
      const rows=new Map(p.preview.rows.map(row=>[row.line,row]));
      const actions=[...form.querySelectorAll('[data-statement-line]')].flatMap(el=>{
        const decision=el.querySelector('[name=decision]')?.value;
        if(!decision)return [];
        const line=Number(el.dataset.statementLine),included=!!el.querySelector('[name=included]')?.checked;
        if(decision==='create')return [{line,action:'create',included,category:form.elements[rows.get(line).kind.toLowerCase()].value}];
        const [,type,id]=decision.split(':');
        return [{line,action:'match',type,id:Number(id),included}];
      });
      if(!actions.length)throw Error('请至少选择一笔需要匹配或新增的账单');
      const result=await api('/api/wallet/statement/commit',{method:'POST',body:{...p.previewInput,actions}});
      if(S.modal!==modal)return;
      p.result=result;
      invalidateAsyncPanels();
      S.walletLoadedAt=0;
      walletTask=null;
      void mountWalletWorkspace({force:true});
    }else{
      const data=new FormData(form),file=data.get('file');
      let csv=p.input?.csv;
      if(file?.size){
        if(file.size>800000)throw Error('CSV 太大，请分段导入');
        const content=await file.arrayBuffer();
        try{csv=new TextDecoder('utf-8',{fatal:true}).decode(content);}
        catch{csv=new TextDecoder('gb18030',{fatal:true}).decode(content);}
      }
      if(!csv)throw Error('请选择账单 CSV');
      if(S.modal!==modal)return;
      p.input={accountId:data.get('accountId'),method:file?.size?'':data.get('method')||'',
        endDate:data.get('endDate'),statementBalance:data.get('statementBalance'),csv};
      if(file?.size)p.fileName=file.name;
      const preview=await api('/api/wallet/statement/preview',{method:'POST',body:p.input});
      if(S.modal!==modal)return;
      p.previewInput={...p.input};
      p.preview=preview;
      p.result=null;
    }
    renderFinance(modal);
  }catch(e){
    if(S.modal===modal)error.textContent=e.message||'处理失败，请重试';
  }finally{
    button.disabled=false;
  }
}
function modalWalletDebt(){return walletUI.renderWalletDebt(walletToday(),S.wallet);}
function modalWalletRepay(props){const debt=S.wallet?.debts.list.find(d=>d.id===props.id);return debt?walletUI.renderWalletRepay(debt,walletToday(),S.wallet):'<p class="empty">这笔借还款已变化，请关闭后刷新。</p><button class="btn" data-act="close-modal">关闭</button>';}
async function saveWalletForm(form,path,body,message,method='POST'){
  if(S.walletSaving)return;S.walletSaving=true;
  const button=form.querySelector('[type=submit]'),error=form.querySelector('[data-wallet-error]');
  if(button)button.disabled=true;if(error)error.textContent='';
  try{
    form.dataset.requestId ||= crypto.randomUUID();
    const result=await api(path,{method,body:{...body,requestId:form.dataset.requestId}});
    if(form.isConnected)closeModal();S.walletLoadedAt=0;walletTask=null;
    await mountWalletWorkspace({force:true});if(['wallet-balance-save','wallet-transfer-save'].includes(form.dataset.form)&&S.tab==='wallet')openModal('walletAccounts');if(form.dataset.form==='wallet-huabei-save'&&S.tab==='wallet')openModal('walletHuabei');toast(typeof message==='function'?message(result):message,'ok');
  }catch(e){if(error?.isConnected)error.textContent=e.message;else toast(e.message,'err');}
  finally{S.walletSaving=false;if(button?.isConnected)button.disabled=false;}
}
async function walletQuickAction(el,path,{method='POST',body={}}={},message='已更新'){
 if(S.walletSaving)return;S.walletSaving=true;if(el)el.disabled=true;
 try{const result=await api(path,{method,body:{...body,requestId:crypto.randomUUID()}});walletTask=null;await mountWalletWorkspace({force:true});toast(typeof message==='function'?message(result):message,'ok');}catch(error){toast(error.message,'err');}finally{S.walletSaving=false;if(el?.isConnected)el.disabled=false;}
}
function centerTabs(action,selected,tabs,label) {
  return '<nav class="center-tabs" aria-label="'+label+'">'+tabs.map(([key,name])=>'<button type="button" data-act="'+action+'" data-section="'+key+'" aria-pressed="'+(selected===key)+'">'+name+'</button>').join('')+'</nav>';
}
function viewSettings() {
  const s = S.settings;
  const section = S.settingsSection || (typeof location !== 'undefined' && new URLSearchParams(location.search).get('agent_code') ? 'integrations' : 'general');
  const tabs = [
    ['general','通用','<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M19 5l-1.5 1.5m-11 11L5 19"/>'],
    ['security','登录与安全','<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3"/>'],
    ['integrations','AI 与 Agent','<path d="m8 6-6 6 6 6m8-12 6 6-6 6m-3-15-2 18"/>'],
    ['data','数据与版本','<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14a8 3 0 0 0 16 0V5M4 12a8 3 0 0 0 16 0"/>'],
  ];
  const nav = tabs.map(([key,name,icon]) => `<button type="button" id="settings-tab-${key}" data-act="settings-section" data-section="${key}" aria-pressed="${key === section}" aria-controls="settings-content">${wbIcon(icon)}<span>${name}</span></button>`).join('');
  const appearance = currentThemePref(), layout = layoutPreference(), motion=currentMotionPref();
  let content = '';
  if (section === 'general') content = `
    <section class="settings-panel" aria-labelledby="settings-appearance">
      <h2 id="settings-appearance">显示偏好</h2>
      <div class="settings-row">
        <div class="settings-label"><h3 id="settings-theme">主题</h3><p>跟随系统时，界面与图表配色会一起切换。</p></div>
        <div class="settings-choices" role="group" aria-labelledby="settings-theme">
          ${[['auto','跟随系统'],['light','浅色'],['dark','深色']].map(([t,label])=>`<button type="button" id="settings-theme-${t}" data-act="set-theme" data-t="${t}" aria-pressed="${appearance === t}">${label}</button>`).join('')}
        </div>
      </div>
      <div class="settings-row">
        <div class="settings-label"><h3 id="settings-motion">界面动效</h3><p>${systemMotionQuery?.matches?'系统已关闭动画。选择「开启」可单独为本站播放动效。':'控制本站的切页、弹窗和按钮动画。'} 设置仅保存在当前浏览器。</p></div>
        <div class="settings-choices" role="group" aria-labelledby="settings-motion">
          ${motionPreferenceLabels.map(([mode,label])=>`<button type="button" id="settings-motion-${mode}" data-act="set-motion" data-motion-mode="${mode}" aria-pressed="${motion===mode}">${label}</button>`).join('')}
        </div>
      </div>
      <div class="settings-row">
        <div class="settings-label"><h3 id="settings-layout">页面布局</h3><p>仅保存到当前浏览器。固定电脑版在窄屏可横向滚动。</p></div>
        <div class="settings-choices" role="group" aria-labelledby="settings-layout">
          ${[['auto','自适应'],['desktop','固定电脑版']].map(([mode,label])=>`<button type="button" id="settings-layout-${mode}" data-act="set-layout" data-layout="${mode}" aria-pressed="${layout === mode}">${label}</button>`).join('')}
        </div>
      </div>
    </section>
    <section class="settings-panel" aria-labelledby="settings-market">
      <h2 id="settings-market">行情与定投</h2>
      <div class="settings-row">
        <div class="settings-label"><label for="settings-interval">前台行情刷新</label><p id="settings-interval-hint">各市场仍按自身频率更新。看盘实时行情独立运行。</p></div>
        <select id="settings-interval" data-act="set-interval" aria-describedby="settings-interval-hint">
          ${[15,30,60,300].map(v=>`<option value="${v}" ${Number(s.quote_refresh_ms) === v * 1000 ? 'selected' : ''}>${v < 60 ? `${v} 秒` : `${v / 60} 分钟`}</option>`).join('')}
        </select>
      </div>
      <div class="settings-row">
        <div class="settings-label"><label for="set-default-fee">定投默认申购费率</label><p id="settings-fee-hint">新计划未单独指定费率时按外扣法计算。填 0 表示免手续费。</p></div>
        <div class="settings-unit-field"><input type="number" step="any" min="0" max="10" data-act="set-default-fee" id="set-default-fee" aria-describedby="settings-fee-hint" value="${esc(s.dca_default_fee_rate ?? '0')}"><span aria-hidden="true">%</span></div>
      </div>
    </section>`;
  if (section === 'security') content = securityCard()+apiTokenCard();
  if (section === 'integrations') content = '<div data-integrations-host><div class="empty" role="status">正在读取 AI 与授权设置…</div></div>';
  if (section === 'data') content = `
    <section class="settings-panel" aria-labelledby="settings-data">
      <h2 id="settings-data">账本与版本</h2>
      <div class="settings-row"><div class="settings-label"><h3>账本文件</h3><p>导入记录、导出数据或下载备份。</p></div><button class="btn" data-act="tab" data-tab="import">导入与导出</button></div>
      <div class="settings-row"><div class="settings-label"><h3>当前版本</h3><p class="settings-version">v${esc(S.version?.version || '—')}</p></div><button class="btn" data-act="open-changelog">更新日志</button></div>
    </section>
    <section class="settings-panel" aria-labelledby="settings-maintenance">
      <h2 id="settings-maintenance">测试与清理</h2>
      <div class="settings-row"><div class="settings-label"><h3>示例账本</h3></div><button class="btn" data-act="demo-seed">载入示例数据</button></div>
      <details class="settings-maintenance"><summary>清空账本</summary><div class="settings-row"><div class="settings-label"><p>删除前请先导出备份。</p></div><button class="btn danger" data-act="demo-clear">清空全部数据</button></div></details>
    </section>`;
  return `<div class="settings-center"><nav class="settings-nav" aria-label="设置分类">${nav}</nav><div id="settings-content" class="settings-content settings-content--${section}" aria-labelledby="settings-tab-${section}">${content}</div></div>`;
}

// ============================================================
//  顶部与标签页
// ============================================================
/** 版本号胶囊：点击查看更新日志 */

// ============================================================
//  登录页（开启密码保护且未登录时，整站只渲染这一屏）
// ============================================================
function viewLogin() {
  const L = S.login;
  const st = S.auth || {};
  const days = st.rememberDays || 30;
  return `
  <div class="login-wrap">
    <form class="login-card" data-form="login">
      <input type="hidden" name="username" autocomplete="username" value="owner">
      <div class="login-brand">
        <div class="brand-mark">
          <img src="./icon.svg?v=brand-open-ledger-1" width="38" height="38" alt="">
        </div>
        <div>
          <h1>资产追踪站</h1>
          <p>基金 · 股票 · 加密货币资产实时追踪</p>
        </div>
      </div>

      <div class="login-lock">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="10.5" width="16" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/></svg>
        <span>本站已开启密码保护，请输入密码进入</span>
      </div>

      <div class="field">
        <label for="lg-pw">登录密码</label>
        <input id="lg-pw" type="password" autocomplete="current-password" placeholder="请输入密码"
               value="${esc(L.password)}" ${L.busy ? 'disabled' : ''}>
      </div>

      <label class="check inline">
        <input type="checkbox" id="lg-remember" ${L.remember ? 'checked' : ''}>
        <span>记住我 —— ${days} 天内自动登录，不用反复输密码</span>
      </label>

      ${st.statusError ? '<div class="login-err" role="alert">无法验证登录状态，请检查网络后重试。<button class="btn sm" type="button" data-act="auth-retry">重新连接</button></div>' : ''}
      ${L.err ? `<div class="login-err" role="alert">${esc(L.err)}</div>` : ''}

      <button class="btn primary lg-btn" type="submit" ${L.busy || st.statusError ? 'disabled' : ''}>
        ${L.busy ? '登录中…' : '登 录'}
      </button>

      <div class="login-foot">
        <span>请使用你自己的设备登录，不要向他人分享密码</span>
        ${S.version ? `<span class="lf-ver">v${esc(S.version.version || '')}</span>` : ''}
      </div>
    </form>
  </div>`;
}

let ledgerParserPromise;
let entryStyleLoaded=false;
function entryToday() { return new Date(Date.now()+8*3600000).toISOString().slice(0,10); }
function mountEntryStyles() {
  if (S.tab!=='entry' || entryStyleLoaded) return;
  const link=document.createElement('link');
  link.rel='stylesheet'; link.href='./ledger-entry.css?v=command-center-1';
  link.onerror=()=>{entryStyleLoaded=false;link.remove();};
  (document.head || document.body).appendChild(link); entryStyleLoaded=true;
}
function ledgerParser() {
  return ledgerParserPromise ||= import('./ledger-parser.js?v=local-entry-2').catch(e => { ledgerParserPromise=null; throw e; });
}
let assistantParserPromise;
function assistantParser(){return assistantParserPromise ||= import('./assistant-parser.js?v=single-quota-2').catch(e=>{assistantParserPromise=null;throw e;});}
async function querySinglePlanQuota(result) {
  const id=Number(result.draft?.planId);
  if(!result.candidates.includes(id)||!S.plans.some(p=>p.id===id))throw Error('请先选择匹配范围内的一个具体定投。');
  result.quota=null;result.proposal=null;
  const data=await api('/api/assistant/quotas?planId='+encodeURIComponent(id));
  if(S.entry.result!==result||Number(result.draft?.planId)!==id||S.entry.text.normalize('NFKC').trim()!==result.sourceText)return;
  if(data.planId!==id)throw Error('额度查询对象不一致，请重新查询。');
  const parser=await assistantParser(),all=parser.quotaProposal(S.plans,data.rows,entryToday());
  result.quota=data;
  result.proposal={planId:id,details:all.details.filter(d=>d.planId===id),actions:all.actions.filter(a=>a.planId===id)};
}
function assistantContext(){return {assets:[...new Map([...S.assets,...S.positions].map(a=>[a.assetId??a.id,a])).values()],plans:S.plans};}
function assistantHelp(){
  const groups=assistantHelpGroups;
  return `<div class="entry-help"><h3>不找按钮，直接说你要做什么</h3><p class="sub">查询、外观、排序与自选可直接操作；记账和计划修改先核对，删除、补录和真实推送再确认。文件上传、密码输入、外部TradingView内部设置仍需专用界面。</p><div class="assistant-guide">${groups.map(g=>`<details><summary>${esc(g.name)}<span>${g.examples.length} 个示例</span></summary><div class="entry-shortcuts">${g.examples.map(text=>`<button class="btn sm" data-act="entry-example" data-text="${esc(text)}">${esc(text)}</button>`).join('')}</div></details>`).join('')}</div></div>`;
}
let assistantHelpGroups=[];
function entryComposer(){
  const e=S.entry;
  return `<div class="entry-intro"><h2>你的账本，一句话操作</h2><p class="sub">本地助手 · 规则操作无模型费用。在网站里查收益、记交易、管理定投和修改通知。修改前先核对草稿，不替你下单；图表、外观与文件仍在专用页面操作。</p></div>
    <form data-form="entry-parse" class="card entry-compose"><label for="entry-text">告诉助手你想做什么</label><textarea id="entry-text" rows="3" maxlength="1000" placeholder="例如：纳指额度日报改为7:30 / 查看BTC的1小时K线">${esc(e.text)}</textarea><div class="entry-compose-foot"><span class="sub">每次一项 · Ctrl / ⌘ + Enter 解析 · 信息不明确时请你选择</span><button type="button" class="btn" data-act="entry-ai" ${e.busy?'disabled':''}>AI理解</button><button type="submit" class="btn primary" ${e.busy?'disabled':''}>${e.busy?'正在处理…':'生成操作草稿'}</button></div></form>
    <div class="entry-shortcuts"><button class="btn sm" data-act="entry-example" data-text="匹配一个定投额度">匹配单个定投额度</button><button class="btn sm" data-act="entry-example" data-text="按最新额度调整我的纳指定投">检查纳指定投额度</button><button class="btn sm" data-act="entry-example" data-text="查看我的待确认">查看待确认</button><button class="btn sm" data-act="entry-example" data-text="查看今日收益">查看今日收益</button><button class="btn sm" data-act="entry-example" data-text="查看加仓建议">查看加仓建议</button></div>
    ${e.err?`<div class="banner err" role="alert">${esc(e.err)}</div>`:''}`;
}
function viewAssistantPanel(r){
  const errors=r.errors?.length?`<div class="banner err">${r.errors.map(esc).join('<br>')}</div>`:'', warnings=r.warnings?.length?`<div class="banner warn">${r.warnings.map(esc).join('<br>')}</div>`:'';
  let body='';
  if(r.kind==='command'){
    const c=r.command,rows=c.scope==='plan'?S.plans:assistantContext().assets;
    body=`<div class="entry-draft-head"><h3>${esc(c.label)}</h3><span class="tag">${esc(r.outcome||'尚未执行')}</span></div>${c.scope?`<div class="field"><label for="entry-id">${c.scope==='plan'?'具体定投计划':'具体标的'}</label><select id="entry-id" data-entry="id"><option value="">${c.type==='newPlan'?'先不选，进入表单选择':'请选择，不自动猜测'}</option>${rows.filter(x=>!r.candidates.length||r.candidates.includes(Number(x.assetId??x.id))).map(x=>`<option value="${x.assetId??x.id}" ${Number(r.draft.id)===Number(x.assetId??x.id)?'selected':''}>${esc(x.name)} · ${esc(x.symbol||x.asset?.symbol||'')} · 编号${x.assetId??x.id}</option>`).join('')}</select></div>`:''}${c.type==='notifyPatch'?`<div class="assistant-results"><article><div><strong>${esc(r.notificationLabel||c.value)}</strong><small>当前 ${esc(r.notificationCurrent||'未加载')}</small></div><div><b>${esc(Object.entries(c.patch).map(([k,v])=>k==='enabled'?v?'启用':'关闭':k==='time'?`北京时间 ${v}`:`阈值 ${v}%`).join(' · '))}</b><small>不改其他项目、渠道与密钥；改时间不自动开启通知。</small></div></article></div>`:''}<div class="banner info">${esc(c.notice||(c.type==='deleteAsset'?'删除标的会删除该标的的全部交易和定投，下一步仍需明确确认。':c.type==='backfillPlan'?'可能新增历史交易并改变资产、成本与收益。仅核对后补录，不替你在交易平台买入。':c.type==='runPlan'?'手动执行可能新增记账，即使今天已自动执行也需要先核对历史。不会替你在交易平台下单。':c.type==='newPlan'||c.type==='editPlan'||c.type==='newAsset'||c.type==='editAsset'||c.type==='correct'||c.type==='tradeForm'?'打开原有表单，金额、日期、频率等字段请在表单中核对。不会把省略的信息自动保存。':c.type==='chart'?'自选与本站指标设置保存在本设备；纳指和标普基金看基准指数。外部TradingView内部指标不由助手控制。':'执行前先检查原句和具体对象；不会批量改动其他记录。'))}</div>${c.type==='help'?assistantHelp():`<button class="btn primary" data-act="entry-command" ${r.errors.length?'disabled':''}>${['deleteAsset','deletePlan','deleteTransaction','backfillPlan','runPlan','notifyPatch','notifyTest','settingPatch','logout'].includes(c.type)?'下一步：核对操作':'执行此操作'}</button>`}`;
  }else if(r.kind.startsWith('plan_')&&r.draft){
    const d=r.draft, p=S.plans.find(p=>Number(p.id)===Number(d.planId));
    body=`<div class="entry-draft-head"><h3>${r.kind==='plan_amount'?'修改每期定投金额':r.kind==='plan_pause'?'暂停定投':'恢复定投'}</h3><span class="tag">未执行</span></div><div class="entry-fields"><div class="field"><label for="entry-planId">选择具体计划</label><select id="entry-planId" data-entry="planId"><option value="">请选择</option>${S.plans.map(p=>`<option value="${p.id}" ${Number(d.planId)===p.id?'selected':''}>${esc(p.name)} · ${money(p.amount,p.asset?.currency)} · ${esc(p.statusText)}</option>`).join('')}</select></div>
    ${r.kind==='plan_amount'?`<div class="field"><label for="entry-amount">新每期金额（按计划原币）</label><input id="entry-amount" data-entry="amount" type="number" min="0.01" step="any" value="${esc(d.amount)}"></div><div class="field"><label for="entry-effectiveFrom">生效日期（空白按下一期）</label><input id="entry-effectiveFrom" data-entry="effectiveFrom" type="date" min="${entryToday()}" value="${esc(d.effectiveFrom)}"></div>`:''}</div>
    ${p?`<p class="sub">当前每期 ${money(p.amount,p.asset?.currency)} · ${esc(p.scheduleText)} · ${esc(p.statusText)} · 下一期 ${esc(p.next_run_at||'暂停 / 暂无排期')}</p>`:''}<div class="banner info">${r.kind==='plan_amount'?'只新增生效日期后的金额规则，不改已入账交易。若同一天已有调整，将替换该日期的规则；不改变定投周期。':r.kind==='plan_pause'?'确认后立即暂停。已发生的交易不撤销；不是预约暂停。':'确认后立即恢复，暂停期间跳过、不自动补投。恢复计划不代表基金已开放申购，请核对额度。'}</div><button class="btn primary" data-act="entry-plan-review" ${r.errors.length?'disabled':''}>下一步：核对定投操作</button>`;
  }else if(r.kind==='quota'||r.kind==='quota_adjust'){
    const data=r.quota;
    body=`<div class="entry-draft-head"><h3>${r.quotaScope==='single'?'匹配单个定投额度':'纳指申购额度检查'}</h3><span class="tag">${r.kind==='quota_adjust'?'待你确认':'只查询'}</span></div>
    ${r.quotaScope==='single'?`<div class="field"><label for="entry-quota-plan">只匹配这一个定投</label><select id="entry-quota-plan" data-entry="planId" ${S.entry.busy?'disabled':''}><option value="">请选择，不自动猜测</option>${S.plans.filter(p=>r.candidates.includes(p.id)).map(p=>`<option value="${p.id}" ${Number(r.draft?.planId)===p.id?'selected':''}>${esc(p.name)} · ${esc(p.asset?.symbol)} · ${money(p.amount,p.asset?.currency)} · 编号${p.id}</option>`).join('')}</select></div><button class="btn" data-act="entry-quota-query" ${S.entry.busy?'disabled':''}>${S.entry.busy?'正在查询…':'查询此计划最新额度'}</button><p class="hint">只查询选中的基金、只生成该计划的方案；核对确认后才保存，不改其他计划。</p>`:''}<p class="sub">${esc(data?.note||(r.quotaScope==='single'?'请选择一个计划后查询最新额度。':'未取得额度数据'))}</p>
    ${r.proposal?`<div class="assistant-results">${r.proposal.details.map(d=>`<article><div><strong>${esc(d.name)}</strong><small>计划每期 ${money(d.amount)} · 下一期 ${esc(d.date)}</small></div><div><b>${esc(d.quota?.label||'暂无额度')}</b><small>${esc(d.reason)}</small></div></article>`).join('')}</div><button class="btn primary" data-act="entry-quota-review" ${!r.proposal.actions.length?'disabled':''}>核对 ${r.proposal.actions.length} 项调整</button>`:`<div class="assistant-results">${(data?.rows||[]).map(q=>`<article><div><strong>${esc(q.name)}</strong><small>${esc(q.code)}</small></div><div><b>${esc(q.label)}</b><small>${q.stale?'旧数据 / 查询失败 · 不用于调整':'刚查询到的申购状态'} · ${esc(q.fetchedAt?new Date(q.fetchedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}):'无日期')}</small></div></article>`).join('')}</div>`}
    <div class="banner info">降额按新额度继续，只有0元才建议暂停；涨额不加大，未知不改，手动暂停不恢复。多个计划共用同一基金额度时需手动分配。数据来自基金交易状态，最终以你的购买平台为准。</div>`;
  }else if(r.kind==='lookup'){
    const target=r.target,ov=S.overview||{}, metric=target==='today'?signed(ov.todayPnl):target==='total'?signed(ov.totalPnl):target==='assets'?money(ov.netWorth??ov.totalValue):target==='pending'?`${S.pending?.count||0} 笔 · ${money(ov.confirmValue??ov.pendingValue)}`:target==='plans'?`${S.plans.filter(p=>p.status==='ACTIVE').length} 个运行 · ${S.plans.filter(p=>p.status==='PAUSED').length} 个暂停`:'';
    const labels={today:'今日收益',total:'累计收益',assets:'资产与组合',pending:'待确认',plans:'定投计划',positions:'持仓与成本',trades:'交易记录',notify:'通知设置',advice:'加仓建议',market:'行情看盘'};
    body=`<h3>${labels[target]||'查看账本'}</h3>${metric?`<p class="assistant-metric ${target==='today'?clsOf(ov.todayPnl):target==='total'?clsOf(ov.totalPnl):''}">${metric}</p>`:''}<p class="sub">基于本次已加载的账本，行情更新 ${relTime(S.lastTick)}。收益估值 / 缺失情况以详情标记为准。</p><button class="btn primary" data-act="entry-open" data-target="${esc(target)}">打开${labels[target]||'详情'}</button>`;
  }else{body=assistantHelp();}
  return `<section class="local-entry">${entryComposer()}<section class="card entry-draft">${errors}${warnings}${body}</section></section>`;
}
function confirmAssistantActions(actions){
  const copied=JSON.parse(JSON.stringify(actions));let saving=false;
  const descriptions=copied.map(a=>{const p=S.plans.find(p=>p.id===a.planId);return `<li><strong>${esc(p?.name||'计划')}</strong>：${a.kind==='plan_amount'?`${esc(a.effectiveFrom)} 起每期由 ${money(p?.amount,p?.asset?.currency)} 改为 ${money(a.amount,p?.asset?.currency)}`:a.kind==='plan_pause'?'立即暂停':'立即恢复（暂停期不补投）'}</li>`;}).join('');
  confirmDialog({title:'确认修改定投？',message:`<ul>${descriptions}</ul><p>只执行以上操作，不下单、不补投、不修改历史交易。其他设备若已改计划，本次会拒绝保存。</p>`,danger:false,okText:'确认执行',onOk:async()=>{
    if(saving)return;saving=true;const button=modalRoot.querySelector('[data-act="modal-ok"]');if(button){button.disabled=true;button.textContent='正在保存…';}
    try{await api('/api/assistant/plan-actions',{method:'POST',body:{actions:copied}});closeModal();S.entry={text:'',result:null,err:'',busy:false};await loadCore({silent:true});toast(`已完成${copied.length}项定投调整，历史交易不变`,'ok');render();}
    catch(e){toast(e.message||'保存失败，请重新检查计划','err');if(button?.isConnected){button.disabled=false;button.textContent='确认执行';}}
    finally{saving=false;}
  }});
}

function assistantConfirm(title,message,fn,{danger=false,okText='确认执行'}={}){
  confirmDialog({title,message,danger,okText,onOk:async()=>{closeModal();await fn();}});
}
async function executeAssistantCommand(r){
  const c=r.command,id=Number(r.draft.id),el={dataset:{id:String(id)}};
  if(c.scope && !(c.type==='newPlan'&&!id)){
    const rows=c.scope==='plan'?S.plans:assistantContext().assets;
    if(!rows.some(x=>Number(c.scope==='plan'?x.id:x.assetId??x.id)===id)||r.candidates.length&&!r.candidates.includes(id))throw new Error('请先选择当前匹配的具体对象；对象已变更时重新解析。');
  }
  const formActions={newAsset:'new-asset',editAsset:'edit-asset',deleteAsset:'del-asset',newPlan:'add-plan',editPlan:'plan-edit',deletePlan:'plan-del',planHistory:'plan-history',correct:'correct',assetDetail:'detail'};
  if(c.type==='editAsset'){await loadAssets();if(!S.assets.some(a=>a.id===id))throw new Error('标的信息尚未加载或已删除，请重试。');}
  if(formActions[c.type])return ACTIONS[formActions[c.type]](el);
  switch(c.type){
    case 'theme':return ACTIONS['set-theme']({dataset:{t:c.value}});
    case 'refresh':return ACTIONS.refresh();
    case 'reload':return ACTIONS.reload();
    case 'overview':case 'settings':case 'import':
      if(c.type==='import'&&c.value)S.imp.kind=c.value;
      return ACTIONS.tab({dataset:{tab:c.type}});
    case 'calendar':return ACTIONS['wb-summary']({dataset:{panel:'total'}});
    case 'changelog':return ACTIONS['open-changelog']();
    case 'backup':return ACTIONS['backup-download']();
    case 'tradeForm':return ACTIONS.trade({dataset:{type:c.value}});
    case 'sortPositions':S.posSort={key:c.value,dir:c.dir};return ACTIONS.tab({dataset:{tab:'positions'}});
    case 'allocation':WB_UI.allocation=c.value;saveWorkbenchPrefs();return ACTIONS.tab({dataset:{tab:'overview'}});
    case 'collapse':WB_UI.collapsed[c.value]=c.closed;saveWorkbenchPrefs();return ACTIONS.tab({dataset:{tab:['plans','plan-guide','trading-calendar'].includes(c.value)?'plans':'overview'}});
    case 'filterTrades':S.txKind=c.value;S.txQuery='';return ACTIONS.tab({dataset:{tab:'trades'}});
    case 'searchTrades':S.txQuery=c.value;S.txKind='';return ACTIONS.tab({dataset:{tab:'trades'}});
    case 'moreTrades':await ACTIONS.tab({dataset:{tab:'trades'}});return ACTIONS['load-more-tx']();
    case 'deleteTransaction':{
      await loadTransactions();const t=S.transactions.find(t=>Number(t.id)===c.id);
      if(!t)throw new Error('该交易不在已加载流水中。请先加载更多交易、核对编号；不猜最近一笔。');
      return ACTIONS['del-tx']({dataset:{id:String(t.id)}});
    }
    case 'runPlan':case 'backfillPlan':{
      const p=S.plans.find(p=>p.id===id);
      return assistantConfirm(c.label,`<p>计划：<strong>${esc(p.name)}</strong> · 每期 ${money(p.amount,p.asset?.currency)}</p><p>${c.type==='runPlan'?'请先核对今日是否已执行。手动执行可能生成新的交易。':'补录可能新增历史交易，并改变持仓、成本与收益。'}</p><p>这只是账本记账，不是向交易平台下单。</p>`,()=>ACTIONS[c.type==='runPlan'?'plan-run':'plan-backfill'](el),{danger:true});
    }
    case 'logout':return assistantConfirm('退出登录？','草稿不会保存。下次访问需要重新登录。',()=>ACTIONS.logout(),{okText:'退出登录'});
    case 'notifyTest':return assistantConfirm('发送真实测试消息？','使用已保存的Telegram渠道配置；不会保存通知表单中未提交的密钥。',async()=>{const res=await api('/api/notify/test',{method:'POST',body:{channel:'telegram'}});toast(res.message||'测试通知已发送','ok');});
    case 'settingPatch':return assistantConfirm('确认修改全站设置？',`<p>${esc(c.label)}：${c.value==='quote_refresh_ms'?`${c.amount/1000}秒`:`${c.amount}%`}</p><p>费率影响未单独指定费率的定投，历史已入账不变。行情仍按市场限流，设置间隔不保证上游更新频率。</p>`,async()=>{await api('/api/settings',{method:'PUT',body:{[c.value]:c.amount}});await loadCore({silent:true});render();toast('设置已更新','ok');});
    case 'notifyPatch':{
      const saved=JSON.stringify(S.notify?.config?.types?.[c.value]);
      if(saved!==r.notificationExpected)throw new Error('通知设置已变化，请重新生成并核对。');
      const patch=structuredClone(c.patch);
      return assistantConfirm('确认修改通知？',`<p>${esc(r.notificationLabel)}</p><p>当前：${esc(r.notificationCurrent)}</p><p>修改为：${esc(Object.entries(patch).map(([k,v])=>k==='enabled'?v?'开启':'关闭':k==='time'?`北京时间${v}`:`阈值${v}%`).join(' · '))}</p><p>其他通知项目、密钥与渠道保持不变；改时间不会自动启用通知。</p>`,async()=>{
        const latest=await api('/api/notify/config');
        if(JSON.stringify(latest.config.types[c.value])!==saved)throw new Error('其他设备已修改通知，请重新核对。');
        const result=await api('/api/notify/config',{method:'PUT',body:{types:{[c.value]:patch}}});
        S.notify={...latest,config:result.config};S.entry.result=null;render();toast('通知设置已更新','ok');
      });
    }
    case 'chart':{
      await ACTIONS.tab({dataset:{tab:'market'}});
      // render() batches DOM work into a frame; mounting starts the lazy import.
      await new Promise(resolve=>requestAnimationFrame(resolve));await marketPromise;
      if(!marketModule?.command)throw new Error('看盘组件尚未就绪，请稍后重试。');
      marketModule.command(c.chart);return;
    }
    default:throw new Error('此操作尚未接入，请使用下方操作指南。');
  }
}

function viewLocalEntry() {
  const e = S.entry, r = e.result, d = r?.draft;
  if(r?.kind && r.kind!=='trade')return viewAssistantPanel(r);
  const field = (label,key,type='number',hint='') => `<div class="field"><label for="entry-${key}">${label}</label><input id="entry-${key}" data-entry="${key}" type="${type}" ${type==='number'?'step="any" min="0"':''} value="${esc(d[key])}">${hint ? `<div class="hint">${hint}</div>`:''}</div>`;
  return `<section class="local-entry">${entryComposer()}
    ${r ? `<section class="card entry-draft"><div class="entry-draft-head"><h3>核对交易草稿</h3><span class="tag">尚未保存</span></div>
      ${r.errors.length ? `<div class="banner err">${r.errors.map(esc).join('<br>')}<br>请修改上面的原句后重新解析。</div>`:''}
      ${r.warnings.length ? `<div class="banner warn">${r.warnings.map(esc).join('<br>')}</div>`:''}
      <div class="entry-fields"><div class="field"><label for="entry-assetId">具体标的</label><select id="entry-assetId" data-entry="assetId"><option value="">请选择</option>${S.positions.map(p=>`<option value="${p.assetId}" ${Number(d.assetId)===p.assetId?'selected':''}>${esc(p.name)} · ${esc(p.symbol)} · ${esc(p.currency)}</option>`).join('')}</select><div class="hint">纳指等多只基金不合并记账，必须选择实际买入的那只。</div></div>
      <div class="field"><label for="entry-type">交易方向</label><select id="entry-type" data-entry="type"><option value="">请选择</option><option value="BUY" ${d.type==='BUY'?'selected':''}>买入 / 加仓</option><option value="SELL" ${d.type==='SELL'?'selected':''}>卖出 / 减仓</option></select></div>
      ${field('实际交易日期','tradeDate','date')}${field('实际成交价 / 确认净值','price','number','按标的原币填写，绝不自动使用现价。')}
      ${field('成交数量 / 份额','quantity','number','可留空，用成交金额与实际成交价计算。')}${field('成交金额（可选）','amount')}
      <div class="field"><label for="entry-amountMode">金额口径</label><select id="entry-amountMode" data-entry="amountMode"><option value="" ${d.amountMode===''?'selected':''}>请选择金额是否含手续费</option><option value="exclusive" ${d.amountMode==='exclusive'?'selected':''}>不含手续费的成交金额</option><option value="inclusive" ${d.amountMode==='inclusive'?'selected':''}>买入总扣款（含手续费）</option></select></div>
      ${field('实际手续费（没有填0）','fee')}<div class="field"><label for="entry-currency">原句金额币种</label><select id="entry-currency" data-entry="currency"><option value="">未说明（按标的原币核对）</option>${['CNY','USD','HKD','USDT'].map(c=>`<option ${d.currency===c?'selected':''}>${c}</option>`).join('')}</select><div class="hint">人民币买币、USDT买币不能自动当成美元；先核对成交记录。</div></div>
      ${field('备注（可选）','note','text')}</div><div class="banner info">场外基金尚未确定净值 / 份额时，先保留草稿，不猜份额。核对页继续使用账本原有的确认日、手续费与持仓核算规则。</div><button class="btn primary" data-act="entry-review" ${r.errors.length?'disabled':''}>下一步：打开交易确认页</button></section>` : assistantHelp()}</section>`;
}

function shellQuickActions() {
  const glyph=path=>wbIcon(`<path d="${path}"/>`);
  return `<div class="wb-quick-actions" role="group" aria-label="常用操作">${S.tab==='advice' ? `<button class="wb-icon-act" data-act="open-notify" title="通知设置 · 按收盘 / 整点自动更新" aria-label="通知设置">${glyph('M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9')}</button>` : `<button class="wb-icon-act" data-act="refresh" title="${S.refreshing?'刷新中…':`刷新行情 · 最近同步 ${relTime(S.lastTick)}`}" aria-label="刷新行情" ${S.refreshing?'disabled':''}>${glyph('M20 7a9 9 0 1 0 1 8M20 3v5h-5')}</button><button class="wb-icon-act" data-act="${S.tab==='plans'?'add-plan':'trade'}" title="${S.tab==='plans'?'新建定投':'记一笔'}" aria-label="${S.tab==='plans'?'新建定投':'记一笔'}">${glyph('M12 4v16M4 12h16')}</button>`}</div>`;
}

function viewShell({includeTrends=true}={}) {
  if (S.auth?.enabled && !S.auth.authenticated) return viewLogin();
  const icon = {
    advice: '<path d="M3 17l5-5 4 2 6-9"/><path d="M14 5h4v4M3 21h18"/>',
    overview: '<path d="M3 17l6-7 4 4 8-10"/>',
    positions: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V4h8v3"/>',
    market: '<path d="M6 3v18M12 3v18M18 3v18"/><rect x="4" y="7" width="4" height="7"/><rect x="10" y="5" width="4" height="10"/><rect x="16" y="10" width="4" height="7"/>',
    plans: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 11h18"/>',
    trades: '<path d="M4 8h13l-3-3M20 16H7l3 3"/>',
    pending: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    import: '<path d="M12 3v12m-4-4 4 4 4-4M4 20h16"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3m0 12v3M3 12h3m12 0h3M6 6l2 2m8 8 2 2M18 6l-2 2M8 16l-2 2"/>'
  };
  const tabs = [['overview','总览'],['positions','持仓'],['market','看盘'],['plans','定投'],['trades','交易'],['pending','待确认']].map(([key,label]) => ({ key,label,icon:wbIcon(icon[key]), cnt:key === 'pending' ? S.pending?.count || 0 : 0 }));
  const extras = [{key:'trades',label:'交易',icon:wbIcon(icon.trades)},{key:'pending',label:'待确认',icon:wbIcon(icon.pending),cnt:S.pending?.count || 0},{key:'import',label:'导入导出',icon:wbIcon(icon.import)},{key:'settings',label:'设置',icon:wbIcon(icon.settings)}];
  const navMark='<span class="tl-nav-mark" aria-hidden="true"></span>';
  const navButton = (t,top=false) => `<button class="wb-nav-button ${S.tab === t.key || S.tab === 'detail' && t.key === 'positions' ? 'active' : ''}" data-act="tab" data-tab="${t.key}" aria-label="${t.label}" ${S.tab === t.key ? 'aria-current="page"' : ''}>${t.icon}<span class="lb">${t.label}</span>${t.cnt ? `<span class="cnt">${t.cnt}</span>` : ''}${top?navMark:''}</button>`;
  tabs.push({key:'advice',label:'加仓建议',icon:wbIcon(icon.advice)});
  extras.push({key:'advice',label:'加仓建议',icon:wbIcon(icon.advice)});
    const entryNav = {key:'entry',label:'一句话助手',icon:wbIcon('<path d="M4 4h16v12H9l-5 4V4Z"/><path d="M8 8h8M8 12h5"/>')};
  tabs.push(entryNav); extras.push(entryNav);
  const reviewNav = { key:'review', label:'复盘与检查', icon:wbIcon('<path d="M4 3h16v18H4zM8 7h8M8 11h8M8 15h3m3 0 2 2 3-4"/>') };
  tabs.push(reviewNav); extras.push(reviewNav);
  const walletNav = { key: 'wallet', label: '我的资产', icon: wbIcon('<path d="M3 7h18v13H3zM3 7V5a2 2 0 0 1 2-2h11v2M15 13h6v4h-6z"/>') };
  tabs.push(walletNav); extras.push(walletNav);
  for(const [key,label] of [['belongings','我的物品'],['subscriptions','我的订阅']]){
    const entry={key,label,icon:wbIcon('<path d="M4 5h16v14H4zM4 9h16M8 14h4"/>')};
    tabs.push(entry);extras.push(entry);
  }
  const title = ({belongings:'我的物品',subscriptions:'我的订阅',overview:'资产总览',positions:'我的持仓',market:'行情看盘',advice:'加仓建议',entry:'一句话助手',plans:'定投计划',trades:'交易记录',pending:'待确认',review:'复盘与检查',wallet:'我的资产',import:'导入与导出',settings:'设置',detail:'持仓详情'})[S.tab] || '资产总览';
  const preview = (S.settings.ui_preview === '1' && (window.__UI_PREVIEW_READONLY__ || ['localhost','127.0.0.1'].includes(window.location.hostname)));
  const theme = typeof document !== 'undefined' && document.documentElement?.dataset.theme === 'dark' ? 'light' : 'dark';
  return `<div class="workbench terminal-shell">
    <header class="tl-header"><div class="tl-header-main"><a class="tl-brand" href="#" data-act="tab" data-tab="overview" aria-label="私人资产终端总览"><img src="./icon.svg?v=brand-open-ledger-1" width="28" height="28" alt=""><strong>私人资产终端</strong><span>PRIVATE LEDGER</span></a>
      <form class="tl-command" data-form="terminal-command"><label for="terminal-command" class="sr-only">一句话指令</label><span class="tl-command-prompt" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none"><path d="m6 4 4 4-4 4"/></svg></span><input id="terminal-command" type="text" autocomplete="off" maxlength="1000" value="${esc(S.terminalCommand||'')}" placeholder="输入一句话指令 · 按 / 聚焦"><button type="submit" title="交给助手生成草稿，不直接记账">执行</button></form>
      <div class="tl-header-actions">${preview?`<span class="tl-preview" title="虚构数据，不连接正式账本，保存和推送停用">${window.__UI_PREVIEW_READONLY__?'只读预览':'隔离预览'}</span>`:''}<button class="tl-icon-btn" data-act="open-notify" title="通知中心" aria-label="通知中心">${wbIcon('<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M10 21h4"/>')}${bellBadgeCount()?`<span class="tl-badge">${bellBadgeCount()}</span>`:''}</button><button class="tl-icon-btn" data-act="set-theme" data-t="${theme}" title="切换外观" aria-label="切换外观">${wbIcon('<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2"/>')}</button><button class="tl-icon-btn tl-settings-btn" data-act="tab" data-tab="settings" title="设置" aria-label="设置">${wbIcon('<path d="M4 7h7m4 0h5M4 17h3m4 0h9"/><circle cx="13" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>')}</button></div></div>
      <div class="tl-header-nav"><nav class="wb-nav" aria-label="主导航">${tabs.map((t,i)=>navButton(t,true).replace(t.icon,`<kbd aria-hidden="true">${i+1}</kbd>`)).join('')}${navButton(extras[2],true)}</nav><div class="tl-header-quick">${shellQuickActions()}</div></div>
    </header>
    <div class="wb-main">
<div class="tl-page-heading"><h1>${title}</h1><span class="tl-page-status">${(S.refreshing||S.quotePending)?'行情同步中…':S.lastTick?`最近同步 ${relTime(S.lastTick)}`:'等待同步'}${preview?' · 虚构演示账本':''}</span><div class="tl-telemetry"><span title="北京时间"><time data-terminal-clock>${new Date().toLocaleTimeString('en-GB',{timeZone:'Asia/Shanghai',hour12:false})}</time></span><span title="最近一次本站 API 请求耗时；不是行情源或交易所延迟。只读预览不展示虚构延迟。"><b data-terminal-latency>${typeof window!=='undefined'&&window.__UI_PREVIEW_READONLY__?'— ms':Number.isFinite(S.apiLatency)?Math.round(S.apiLatency)+' ms':'— ms'}</b></span><span title="网页交互与动画期间实测；空闲停止。点击数值查看采样详情。"><button type="button" class="tl-fps-readout" data-act="frame-info" aria-label="网页交互帧率详情" data-terminal-fps>${terminalFrameRate==null?'— FPS':terminalFrameRate.fps+' FPS'}</button></span></div></div>
      ${typeof navigator !== 'undefined' && navigator.onLine === false ? '<div class="banner warn" role="status">离线 · 保留最近显示的数据，云端同步暂不可用</div>':''}
      ${S.err ? `<div class="banner err" role="alert">加载失败：${esc(S.err)} <button class="btn sm" data-act="reload">重试</button></div>` : ''}
      ${S.notice ? `<div class="banner ok notice-banner"><div>${S.notice.html}</div><button class="x-btn" data-act="dismiss-notice" aria-label="关闭提示">×</button></div>` : ''}
      <main id="wb-content">${S.loading && !S.overview ? spin('正在读取账本…') : renderTab({includeTrends})}</main>
    </div>
    <nav class="wb-mobile-nav" aria-label="手机导航">${tabs.slice(0,4).map(tab=>navButton(tab)).join('')}<button class="wb-nav-button ${extras.some(t => t.key === S.tab) ? 'active' : ''}" data-act="open-more" aria-label="更多" ${preview?'title="隔离预览 · 虚构数据，不连接正式账本"':''}>${wbIcon('<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>')}<span class="lb">${preview?'更多·预览':'更多'}</span></button></nav>
    ${S.moreOpen ? viewMoreSheet(extras) : ''}
  </div>`;
}

/**
 * 手机端底部「更多」面板：把 待确认 / 导入导出 / 设置 收进来，
 * 底部栏就只留 4 个高频入口，不用再挤 7 个（原来窄屏换行后很难点）。
 * 桌面端不会渲染它（按钮被 CSS 隐藏）。
 */
function viewMoreSheet(extraTabs) {
  return `
  <div class="sheet-mask" data-act="close-more"></div>
  <div class="sheet" role="dialog" aria-label="更多">
    <div class="sheet-grip"></div>
    <div class="sheet-title"><span>更多</span><button class="btn ghost" data-act="close-more" aria-label="关闭更多菜单">关闭 ×</button></div>
    ${shellQuickActions()}
    ${S.settings.ui_preview==='1'?'<p class="sub">隔离预览 · 虚构数据，不连接正式账本</p>':''}
    ${extraTabs.map((t) => `
      <button class="sheet-item ${S.tab === t.key ? 'on' : ''}" data-act="tab" data-tab="${t.key}">
        ${t.icon}<span class="lb">${t.label}</span>${t.cnt ? `<span class="cnt">${t.cnt}</span>` : ''}
      </button>`).join('')}
    <button class="sheet-item" data-act="open-notify">${wbIcon('<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/>')}<span class="lb">通知中心</span></button>
    <button class="sheet-item" data-act="set-theme" data-t="${typeof document !== 'undefined' && document.documentElement?.dataset.theme === 'dark' ? 'light' : 'dark'}">${wbIcon('<circle cx="12" cy="12" r="4"/>')}<span class="lb">切换外观</span></button>
    <button class="sheet-item" data-act="set-layout" data-layout="${layoutPreference()==='desktop'?'auto':'desktop'}">${wbIcon('<rect x="3" y="4" width="18" height="13" rx="1"/><path d="M8 21h8M12 17v4"/>')}<span class="lb">${layoutPreference()==='desktop'?'返回自适应':'切换电脑版'}</span></button>
  </div>`;
}

function renderTab(options) {
  switch (S.tab) {
    case 'overview': return viewOverview(options);
    case 'positions': return viewPositions();
    case 'market': return '<div id="market-host"><div class="market-opening"><p data-market-loading role="status">正在打开行情看盘…</p><button class="btn" hidden data-act="retry-market">重试</button></div></div>';
    case 'advice': return '<div id="advice-host"><div class="card">正在读取加仓建议…</div></div>';
    case 'entry': return viewLocalEntry();
    case 'pending': return viewPending();
    case 'detail': return viewDetail();
    case 'plans': return viewPlans();
    case 'belongings':
    case 'subscriptions':
    case 'wallet': return viewWallet();
    case 'review': return reviewModule ? reviewModule.viewReview(S.review, S.budget, reviewHelpers()) : `<section class="card">${spin(reviewModuleErr || '正在打开复盘与检查…')}${reviewModuleErr?'<button class="btn" data-act="review-retry">重试</button>':''}</section>`;
    case 'trades': return viewTrades();
    case 'import': return viewImport();
    case 'settings': return viewSettings();
    default: return '';
  }
}

// ============================================================
//  模态框
// ============================================================
function closeModal() {
  if(!S.modal)return;
  assetSearchController?.destroy();assetSearchController=null;
  const wasChangelog = S.modal && S.modal.name === 'changelog';
  const wasAllocation = S.modal?.name === 'allocation';
  const wrap=modalRoot.firstElementChild;
  S.modal = null;
  root.inert = false;
  document.body.classList.remove('wb-dialog-open');
  if (wbReturnFocus?.isConnected) wbReturnFocus.focus?.();
  else if (wasAllocation) root.querySelector('#wb-open-allocation')?.focus?.();
  else [...root.querySelectorAll('.wb-mobile-nav [data-act="open-more"],.tl-header .wb-icon-act')].find(el=>el.getClientRects().length)?.focus?.();
  if(wrap){
    const detail=wrap.classList.contains('wb-detail-wrap');
    animateExit(wrap.firstElementChild,{opacity:0,transform:dialogOffset(detail)},{easing:detail?drawerEase:motionEase});
    exitLayer(wrap,animateExit(wrap,{opacity:0}));
  }
  // 关掉更新日志时清掉锚点，免得刷新后又自动弹出来
  if (wasChangelog && typeof location !== 'undefined' && location.hash === '#changelog'
    && typeof history !== 'undefined' && history.replaceState) {
    try { history.replaceState(null, '', location.pathname + location.search); } catch { /* ignore */ }
  }
}

let wbReturnFocus = null;
let investmentAccounts = [];

function investmentAccountOptions(selected,allowDefault=false) {
  const options = investmentAccounts.map(a=>`<option value="${esc(a.id)}" ${selected===a.id?'selected':''}>${esc(a.name)}</option>`).join('');
  const saved = selected && selected!=='default' && !investmentAccounts.some(a=>a.id===selected)
    ? `<option value="${esc(selected)}" selected>已关联账户</option>` : '';
  const automatic = allowDefault ? '<option value="default" '+(selected==='default'?'selected':'')+'>按标的默认 · 基金走支付宝</option>' : '';
  return '<option value="">仅记投资，不扣账户</option>'+automatic+saved+options;
}

function investmentAccountField(id,selected,hint) {
  return `<div class="field"><label for="${id}">扣款账户</label><select id="${id}" data-investment-account aria-describedby="${id}-hint">${investmentAccountOptions(selected,id==='p-wallet')}</select><div id="${id}-hint" class="hint">${hint}</div><div class="hint" data-investment-accounts-status></div></div>`;
}

async function loadInvestmentAccounts(modal) {
  const epoch = S.sessionEpoch;
  const status = value => {
    const node = modalRoot.querySelector('[data-investment-accounts-status]');
    if (node) node.textContent = value;
  };
  status('正在读取资金账户…');
  try {
    const result = await api('/api/wallet/account-choices');
    if (S.sessionEpoch!==epoch || S.modal!==modal) return;
    investmentAccounts = result.accounts;
    const select = modalRoot.querySelector('[data-investment-account]');
    if (select) select.innerHTML = investmentAccountOptions(select.value,select.id==='p-wallet');
    status(investmentAccounts.length?'':'暂未设置账户余额，可在「我的资产」设置。');
  } catch {
    if (S.sessionEpoch===epoch && S.modal===modal) status('资金账户暂不可用，请重新打开表单重试。');
  }
}

function dialogOffset(detail) {
  if(!detail)return 'translateY(9px) scale(.97)';
  return window.matchMedia?.('(max-width: 720px)').matches?'translateY(28px)':'translateX(34px)';
}

function openModal(name, props = {}) {
  const previous=S.modal?.name;
  if (!S.modal) wbReturnFocus = document.activeElement;
  S.modal = { name, props };
  renderModal();
  if (name==='trade' || name==='plan' || (name==='fundOrder' && modalRoot.querySelector('[data-investment-account]'))) void loadInvestmentAccounts(S.modal);
  const wrap=modalRoot.firstElementChild;
  if(previous===name){fadeContent(wrap?.querySelector('.wb-detail-body'));}
  else if(wrap){
    const detail=wrap.classList.contains('wb-detail-wrap');
    animateUI(wrap,[{opacity:0},{opacity:1}],{duration:180});
    animateUI(wrap.firstElementChild,[{transform:dialogOffset(detail)},{transform:'none'}],{duration:240,easing:detail?drawerEase:motionEase});
  }
  modalRoot.querySelector('button, input, select, [tabindex]')?.focus?.();
}

function associateFieldLabels(container) {
  for (const field of container.querySelectorAll('.field')) {
    const label=field.querySelector('label');
    const controls=[...field.querySelectorAll('input:not([type="hidden"]),select,textarea')];
    if (!label || label.htmlFor || controls.length!==1 || label.contains(controls[0])) continue;
    const control=controls[0];
    if (control.id) label.htmlFor=control.id;
  }
  for (const close of container.querySelectorAll('.x-btn')) {
    if (!close.getAttribute('aria-label')) close.setAttribute('aria-label','关闭对话框');
  }
}
function setDialogMarkup(name,markup) {
  const current=modalRoot.firstElementChild;
  if(current?.dataset.dialogName!==name || current.hasAttribute('data-motion-leaving')){
    modalRoot.innerHTML=markup;
    return;
  }
  // The panel identity survives async content updates so its transition can finish.
  const template=document.createElement('template');template.innerHTML=markup;
  current.firstElementChild.replaceChildren(...template.content.firstElementChild.firstElementChild.childNodes);
}

function renderModal() {
  if(!(S.auth?.enabled&&!S.auth.authenticated)&&S.modal?.name==='finance'&&S.modal.financeNode&&S.modal.financeNode===modalRoot.firstElementChild)return;
  if(!(S.auth?.enabled&&!S.auth.authenticated)&&['belongingForm','subscriptionForm'].includes(S.modal?.name)&&modalRoot.querySelector('[data-form]')===S.modal.formNode)return;
  // Wallet entry drafts live in the form; portfolio refreshes must not recreate it.
  if(!(S.auth?.enabled&&!S.auth.authenticated)&&S.modal?.name==='walletEntry'&&S.modal.entryMounted&&modalRoot.querySelector('[data-form="wallet-add"]'))return;
  if(S.modal?.name==='walletEntry')S.modal.entryMounted=true;
  assetSearchController?.destroy();assetSearchController=null;
  if (!S.modal) {
    if(!modalRoot.firstElementChild?.hasAttribute('data-motion-leaving') || (S.auth?.enabled&&!S.auth.authenticated))modalRoot.innerHTML='';
    root.inert=!S.booted&&!!document.getElementById('site-startup');document.body.classList.remove('wb-dialog-open');return;
  }
  root.inert = true;
  document.body.classList.add('wb-dialog-open');
  const { name } = S.modal;
  const body = {
    trade: modalTrade,
    fundOrder: modalFundOrder,
    asset: modalAsset,
    plan: modalPlan,
    planAmount: modalPlanAmount,
    correct: modalCorrect,
    confirm: modalConfirm,
    history: modalHistory,
    assetCalendar:assetCalendarModal,
    changelog: modalChangelog,
    notify: modalNotify,
    summary: modalSummary,
    finance:p=>financeTools?.renderFinanceTools(p)||`<header class="modal-head"><h3>账本明细</h3><button class="x-btn" data-act="close-modal" aria-label="关闭">×</button></header><p class="empty">${esc(p.error||'正在打开…')}</p>${p.error?'<button class="btn" data-act="finance-retry">重试</button>':''}`,
    allocation: modalAllocation,
    positionMore: modalPositionMore,
    walletEntry:modalWalletEntry, walletDebt:modalWalletDebt, walletRepay:modalWalletRepay,
    walletAccounts:()=>walletUI.renderWalletAccounts(S.wallet),
    walletPending:p=>walletUI.renderWalletPending(S.wallet,p),
    walletAccountLink:p=>walletUI.renderWalletAccountLink(S.wallet,p.entry),
    subscriptionForm:p=>walletUI.renderSubscriptionForm(S.subscriptions,p.id,walletToday(),S.subscriptionAccounts),
    belongingForm:p=>walletUI.renderBelongingForm(S.belongings,p.id,walletToday()),
    dailyTemplate:p=>walletUI.renderDailyTemplate(p.data),
    walletBenefitBalance:p=>walletUI.renderWalletBenefitBalance(S.wallet,p.type,walletToday()),
    walletMetric:p=>walletUI.renderWalletMetric(S.wallet,p,walletToday()),
    walletBalance:p=>walletUI.renderWalletBalance(S.wallet,p.id,walletToday()),
    walletTransfer:()=>walletUI.renderWalletTransfer(S.wallet,walletToday()),
    walletHuabei:()=>walletUI.renderWalletHuabei(S.wallet,walletToday()),
    walletHuabeiPay:p=>walletUI.renderWalletHuabeiPay(S.wallet,p.month,walletToday()),
    walletInstallments:p=>walletUI.renderWalletInstallments(S.wallet,p.id),
    walletBenefit:()=>walletUI.renderWalletBenefit(S.wallet,walletToday()),
    walletBenefitEdit:p=>walletUI.renderWalletBenefitEdit(S.wallet,p.id),
  }[name];
  if (!body) { closeModal(); return; }
  if (name === 'summary' || name === 'allocation') {
    const scroll = modalRoot.querySelector('.wb-detail-body')?.scrollTop || 0;
    document.body.classList.add('wb-dialog-open');
    setDialogMarkup(name,`<div class="wb-detail-wrap" data-act="modal-bg" data-dialog-name="${esc(name)}"><section class="wb-detail" role="dialog" aria-modal="true" aria-label="${name === 'allocation' ? '持仓占比明细' : '资产与收益明细'}">${body(S.modal.props)}</section></div>`);
    const detailBody = modalRoot.querySelector('.wb-detail-body');
    if (detailBody) detailBody.scrollTop = scroll;
    return;
  }
  const wide = ['assetCalendar','history', 'trade', 'changelog', 'planAmount', 'notify','finance','walletEntry','walletDebt','walletRepay','walletAccounts','walletPending','walletAccountLink','walletMetric','walletBalance','walletTransfer','walletInstallments','walletBenefit','walletBenefitEdit','belongingForm','subscriptionForm','dailyTemplate'].includes(name);
  setDialogMarkup(name,`<div class="modal-wrap" data-act="modal-bg" data-dialog-name="${esc(name)}">
    <div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="账本操作">${body(S.modal.props)}</div>
  </div>`);
  associateFieldLabels(modalRoot);
  mountAssetSearch();
  if(name==='finance')S.modal.financeNode=modalRoot.firstElementChild;
  if(['belongingForm','subscriptionForm'].includes(name))S.modal.formNode=modalRoot.querySelector('[data-form]');
}

function confirmDialog({ title, message, danger = true, okText = '确认', onOk }) {
  openModal('confirm', { title, message, danger, okText, onOk });
}

function modalConfirm(p) {
  return `
  <div class="modal-head"><h3>${esc(p.title)}</h3>
    <button class="x-btn" data-act="modal-close">✕</button></div>
  <div class="modal-body"><div class="hint-line">${p.message}</div></div>
  <div class="modal-foot">
    <button class="btn" data-act="modal-close">取消</button>
    <button class="btn ${p.danger ? 'danger' : 'primary'}" data-act="modal-ok">${esc(p.okText)}</button>
  </div>`;
}

// ---------------- 新增/编辑标的 ----------------
function modalAsset() {
  const f = S.assetForm || (S.assetForm = { mode: 'new', market: 'CN_STOCK', symbol: '', name: '', currency: '' });
  const isEdit = f.mode === 'edit';
  return `
  <div class="modal-head"><h3>${isEdit ? '编辑标的' : '新增标的'}</h3>
    <button class="x-btn" data-act="modal-close">✕</button></div>
  <div class="modal-body">
    ${isEdit ? '' : `
    <div class="field">
      <label>市场</label>
      <div class="seg">
        ${MARKET_ORDER.map((m) => `<button class="${f.market === m ? 'active' : ''}" data-act="a-market" data-m="${m}">${MARKET_LABEL[m]}</button>`).join('')}
      </div>
    </div>
    <div class="field">
      <label>标的代码</label>
      <div class="search-box">
        <input type="text" id="a-symbol" placeholder="输入代码或名称搜索，如 600519 / 茅台 / AAPL / BTC" value="${esc(f.symbol)}" autocomplete="off">
      </div>
      <div class="hint">A 股/基金填 6 位数字；港股 5 位；美股填代码；加密货币填币种（如 BTC）</div>
    </div>
    <div class="field">
      <label>显示名称</label>
      <input type="text" id="a-name" value="${esc(f.name)}" placeholder="留空则自动获取">
    </div>`}
    <div class="field">
      <label>计价货币</label>
      <select id="a-currency">
        ${['', 'CNY', 'USD', 'HKD'].map((c) => `<option value="${c}" ${f.currency === c ? 'selected' : ''}>${c || '跟随市场默认'}</option>`).join('')}
      </select>
    </div>
    <div class="field">
      <label>资产类别</label>
      <select id="a-category">
        <option value="" ${f.category ? '' : 'selected'}>自动识别（名称与代码）</option>
        ${(S.meta?.categories || []).map((c) => `<option value="${c.key}" ${f.category === c.key ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}
      </select>
      <div class="hint">用于持仓占比的投资方向分组，手动分类优先；同指数基金合并，其他币种单独显示。</div>
    </div>
  </div>
  <div class="modal-foot">
    <button class="btn" data-act="modal-close">取消</button>
    <button class="btn primary" data-act="a-save">${isEdit ? '保存' : '添加'}</button>
  </div>`;
}

// ---------------- 加仓 / 减仓 ----------------

/**
 * 弹窗底部的实时预览（金额 / 预计盈亏 / 成交后均价）。
 * 单独抽出来，是为了输入时只刷这一小块 —— 重建整个弹窗会把光标弄丢（见下方 input 处理）。
 */
function tradePreviewHTML() {
  const f = S.trade || {};
  const isSell = f.type === 'SELL';
  const pos = S.positions.find((p) => p.assetId === Number(f.assetId));
  const cur = pos ? pos.currency : 'CNY';
  if (isAmountTrade()) {
    const charge=amountTradeFee(f),unknown=charge==null,auto=f.autoConfirm!==false;
    return `<div><strong>${auto?'官方净值公布后自动核算份额':'手动核对模式'}</strong><br>申请金额 ${money(num(f.grossAmount),cur)} · ${f.deducted?'已扣款':'仅提交申请'}<br>${!f.deducted?'未扣款，不计入资产和投入。':unknown?'手续费待核对：暂不计入资产合计，补录后按净申购额计入待确认。':`待确认净资产 ${money(num(f.grossAmount)-charge,cur)}；手续费 ${money(charge,cur)}${f.fee===''&&f.feeRate!=null?`（按 ${esc(f.feeRate)}% 费率）`:''}计入亏损。`}<br>${auto?'按申请时间、交易日历和官方净值自动跟进，按预计确认日入仓，通常无需再次录入。份额按0.01份核算，不是销售平台回执，实际差异可校正。':'拿到平台实际确认结果后，在「待确认」补录份额与净值。'}</div>`;
  }
  const est = num(f.quantity) * num(f.price);
  const total = isSell ? est - num(f.fee) : est + num(f.fee);
  const newQty = pos ? pos.quantity + num(f.quantity) : 0;
  const newAvg = newQty > 0 ? (pos.cost + est + num(f.fee)) / newQty : 0;
  return `
      <div>
        本次成交金额（含手续费）：<strong>${money(total, cur)}</strong>
        ${isSell && pos ? `　预计实现盈亏 <strong class="${clsOf((num(f.price) - pos.avgCost) * num(f.quantity) - num(f.fee))}">${signed((num(f.price) - pos.avgCost) * num(f.quantity) - num(f.fee), cur)}</strong>` : ''}
        ${!isSell && pos ? `　成交后均价约 <strong>${fmtSmart(newAvg)}</strong>` : ''}
      </div>`;
}

function tradeBody() {
  const f = S.trade || {};
  if (isAmountTrade()) return {assetId:f.assetId,grossAmount:Number(f.grossAmount),fee:f.fee===''||f.fee==null?null:Number(f.fee),feeRate:f.feeRate==null||f.feeRate===''?null:Number(f.feeRate),autoConfirm:f.autoConfirm!==false,deducted:!!f.deducted,applicationDate:f.tradeDate,applicationTime:f.applicationTime,note:f.note,requestId:f.requestId,...(f.walletAccountId?{walletAccountId:f.walletAccountId}:{})};
  return { assetId: f.assetId, type: f.type, quantity: num(f.quantity), price: num(f.price), fee: num(f.fee), tradeDate: f.tradeDate, note: f.note,
    ...(f.type==='BUY'&&f.walletAccountId?{walletAccountId:f.walletAccountId,requestId:f.requestId}:{}) };
}
function amountTradeFee(f) {
  if(f.fee!==''&&f.fee!=null)return Number(f.fee);
  if(f.feeRate!==''&&f.feeRate!=null&&Number.isFinite(Number(f.feeRate)))return Math.round((Number(f.grossAmount)-Number(f.grossAmount)/(1+Number(f.feeRate)/100))*100)/100;
  return null;
}
function isAmountTrade() {
  const f = S.trade || {};
  return f.type === 'BUY' && f.entryMode === 'amount' && S.positions.some(p => p.assetId === Number(f.assetId) && p.market === 'CN_FUND');
}
function tradeReviewed() { return !!S.trade?.review && S.trade.reviewBody === JSON.stringify(tradeBody()); }
function tradeSaveLabel() {
  const f = S.trade || {};
  return f.saving ? (f.checking ? '正在核对…' : '正在保存…') : isAmountTrade() ? (tradeReviewed()?'确认记录申购':'下一步 · 核对申购') : tradeReviewed() ? `确认${f.type==='SELL'?'减仓':'加仓'}` : '下一步 · 核对交易';
}
function invalidateTradeReview() {
  if (!S.trade) return;
  S.trade.review = null; S.trade.reviewBody = null; S.trade.confirmWarnings = false;
  const box = document.getElementById('t-review'); if (box) box.innerHTML = '';
  const button = modalRoot.querySelector('[data-act="t-save"]'); if (button) button.textContent = tradeSaveLabel();
}
function tradeReviewHTML() {
  if (!tradeReviewed()) return '';
  const f = S.trade, r = f.review, pending = r.isPending;
  const accountName = investmentAccounts.find(a=>a.id===f.walletAccountId)?.name || '所选账户';
  const debitLine = r.walletDebit ? `<p class="sub">从 ${esc(r.walletDebit.name)} 扣款 <strong>${money(r.walletDebit.amount)}</strong>${r.walletDebit.rate!==1?` · 人民币换算汇率 ${fmtSmart(r.walletDebit.rate)}`:''}</p>` : '';
  if (isAmountTrade()) return `<section class="trade-review"><h4>请核对申购申请</h4><p>${esc(r.assetName)} · ${esc(f.tradeDate)} ${esc(f.applicationTime)}（北京时间）</p><p>申购总额 <strong>${money(num(f.grossAmount),r.currency)}</strong> · ${f.deducted?'已扣款':'尚未扣款'} · 手续费${amountTradeFee(f)==null?'待核对':money(amountTradeFee(f),r.currency)}</p>${f.walletAccountId?`<p class="sub">${f.deducted?'保存时':'登记平台扣款时'}从 ${esc(accountName)} 扣 ${money(num(f.grossAmount))}。</p>`:''}<p class="sub">此时不会添加虚拟份额或使用估值。${f.autoConfirm!==false?'已开启自动核算：官方净值公布后计算份额，按预计确认日入仓，通常不需二次填写；费用未知、休市规则不明时会保留待核对。':'已关闭自动核算，后续手动补录平台结果。'}</p></section>`;
  const before = pending ? r.projected.before : r.before, after = pending ? r.projected.after : r.after;
  return `<section class="trade-review" aria-label="保存前核对"><h4>保存前核对 · ${esc(r.asset.currency)}</h4><p class="sub">${pending?`本笔 ${esc(r.transaction.settleDate)} 预计确认；当前已确认持仓不变。以下为确认后预计结果，期间不含其他尚未确认的申购。`:'以下为记录这笔交易后的持仓结果。'}手续费计入实际支出和盈亏，不计入资产市值。</p>${debitLine}<div class="trade-review-grid"><div><span>份额</span><b>${fmtSmart(before.quantity)} → ${fmtSmart(after.quantity)}</b></div><div><span>加权均价 · ${esc(r.asset.currency)}</span><b>${fmtSmart(before.avgCost)} → ${fmtSmart(after.avgCost)}</b></div><div><span>持仓成本 · ${esc(r.asset.currency)}</span><b>${money(before.cost,r.asset.currency)} → ${money(after.cost,r.asset.currency)}</b></div></div>${r.warnings.length?`<div class="banner warn"><div><strong>请核对 ${r.warnings.length} 项提醒</strong><ul>${r.warnings.map(w=>`<li>${esc(w.message)}</li>`).join('')}</ul></div></div><label class="trade-review-ack"><input type="checkbox" id="t-warning-ack" ${f.confirmWarnings?'checked':''}>我已核对，确认这笔数据正确</label>`:'<p class="sub">未发现明显重复或异常输入；仍请核对实际成交记录。</p>'}</section>`;
}

function modalTrade(props) {
  ensureReviewStyles();
  const f = S.trade || (S.trade = {});
  const isSell = f.type === 'SELL';
  const canSell = S.positions.filter((p) => p.hasPosition);
  const pos = S.positions.find((p) => p.assetId === Number(f.assetId));
  const cur = pos ? pos.currency : 'CNY';
  const amountMode = isAmountTrade();

  return `
  <div class="modal-head"><h3>${isSell ? '记录减仓' : '记录加仓'}</h3>
    <button class="x-btn" data-act="modal-close">✕</button></div>
  <div class="modal-body">
    <div class="field">
      <label>交易类型</label>
      <div class="seg">
        <button class="${!isSell ? 'active buy' : ''}" data-act="t-type" data-t="BUY">加仓（买入）</button>
        <button class="${isSell ? 'active sell' : ''}" data-act="t-type" data-t="SELL">减仓（卖出）</button>
      </div>
    </div>

    <div class="field">
      <label>标的</label>
      <select id="t-asset">
        <option value="">— 请选择 —</option>
        ${(isSell ? canSell : S.positions).map((p) => `
          <option value="${p.assetId}" ${Number(f.assetId) === p.assetId ? 'selected' : ''}>
            ${esc(p.name)}（${esc(p.symbol)}）${p.hasPosition ? ` · 持有 ${fmtSmart(p.quantity)}` : ''}
          </option>`).join('')}
      </select>
      ${isSell && !canSell.length ? '<div class="hint">当前没有任何持仓，无法减仓</div>' : ''}
    </div>

    ${pos ? `<div class="banner info" style="margin-bottom:12px">
      <div>当前持有 <strong>${fmtSmart(pos.quantity)}</strong> 份，持仓均价 <strong>${fmtSmart(pos.avgCost)}</strong>，
      现价 <strong>${pos.priceMissing ? '暂无行情' : fmtSmart(pos.price)}</strong>，
      浮动盈亏 <span class="${clsOf(pos.unrealized)}">${fmtSmart(pos.unrealized)}</span></div>
    </div>` : ''}

    ${!isSell && pos?.market === 'CN_FUND' ? `<div class="field"><label>录入方式</label><div class="seg"><button class="${amountMode?'active':''}" data-act="t-mode" data-mode="amount">按金额申购 · 份额未知</button><button class="${!amountMode?'active':''}" data-act="t-mode" data-mode="confirmed">已有份额和成交净值</button></div></div>`:''}
    ${amountMode ? `<div class="form-row"><div class="field"><label for="t-amount">申购总金额（${esc(cur)}，含手续费）</label><input type="number" min="0.01" step="any" id="t-amount" value="${esc(f.grossAmount)}" placeholder="例如 100"></div><div class="field"><label for="t-deducted">扣款状态</label><select id="t-deducted"><option value="APPLIED" ${!f.deducted?'selected':''}>仅提交申请 · 尚未扣款</option><option value="DEDUCTED" ${f.deducted?'selected':''}>平台已扣款</option></select></div><div class="field"><label for="t-fee">实际手续费（${esc(cur)}，可空）</label><input type="number" min="0" step="any" id="t-fee" value="${esc(f.fee)}" placeholder="留空按下方费率计算"><div class="hint">已知实际费用优先使用；未知时可按费率核算。</div></div></div><div class="form-row"><div class="field"><label for="t-date">申请日期 · 北京时间</label><input type="date" id="t-date" max="${todayStr()}" value="${esc(f.tradeDate||todayStr())}"></div><div class="field"><label for="t-time">申请时间 · 北京时间</label><input type="time" id="t-time" value="${esc(f.applicationTime)}"><div class="hint">15:00起按下一交易日；休市日顺延。</div></div><div class="field"><label for="t-fee-rate">实际优惠申购费率（%）</label><input type="number" min="0" max="10" step="any" id="t-fee-rate" value="${esc(f.feeRate??'')}" placeholder="0 表示免费；未知留空"><div class="hint">请核对销售平台优惠费率；非基金原始费率。费用与费率都未知时，不自动猜测。</div></div></div><label class="trade-review-ack"><input type="checkbox" id="t-auto-confirm" ${f.autoConfirm!==false?'checked':''}> 官方净值公布后自动核算并跟进确认（推荐）</label>` : `<div class="form-row">
      <div class="field">
        <label>${isSell ? '卖出' : '买入'}数量</label>
        <input type="number" step="any" id="t-qty" value="${esc(f.quantity)}" placeholder="0">
        ${isSell && pos ? `<div class="hint">最多可卖 ${fmtSmart(pos.quantity)}${pos.market === 'CN_STOCK' ? '（A 股按 1 手 = 100 股）' : ''}</div>` : ''}
      </div>
      <div class="field">
        <label>成交价格（${esc(cur)}）</label>
        <input type="number" step="any" id="t-price" value="${esc(f.price)}" placeholder="0">
        ${pos && !pos.priceMissing && !f.fromEntry ? `<div class="hint"><a href="javascript:void(0)" data-act="t-usemarket">填入现价 ${fmtSmart(pos.price)}</a></div>` : ''}
      </div>
      <div class="field">
        <label>手续费（${esc(cur)}）</label>
        <input type="number" step="any" id="t-fee" value="${esc(f.fee)}" placeholder="0">
      </div>
      <div class="field">
        <label>成交日期</label>
        <input type="date" id="t-date" value="${esc(f.tradeDate || todayStr())}">
      </div>
    </div>`}

    ${!isSell ? investmentAccountField('t-wallet',f.walletAccountId,'选择实际付款账户。余额已包含这笔变动时，选「仅记投资」。') : ''}
    <div class="field">
      <label>备注</label>
      <input type="text" id="t-note" value="${esc(f.note)}" placeholder="可选，比如「补仓」「止盈一半」">
    </div>

    <div class="banner info" id="t-preview" style="margin-bottom:0">${tradePreviewHTML()}</div>
    <div id="t-review">${tradeReviewHTML()}</div>
  </div>
  <div class="modal-foot trade-review-foot">
    <button class="btn" data-act="modal-close">取消</button>
    <button class="btn ${isSell ? 'mint' : 'primary'}" data-act="t-save" ${f.saving?'disabled':''}>${tradeSaveLabel()}</button>
  </div>`;
}

function modalFundOrder() {
  const f = S.fundOrderForm, o = f.order, confirm = f.mode === 'confirm';
  const field = (id,label,type,value) => `<div class="field"><label for="fo-${id}">${label}</label><input id="fo-${id}" type="${type}" ${type==='number'?'min="0" step="any"':''} value="${esc(value??'')}" ${type==='date'?`max="${todayStr()}"`:''}></div>`;
  return `<div class="modal-head"><h3>${confirm?'录入平台确认结果':f.mode==='deduct'?'登记已扣款':'设置费用 / 费率'}</h3><button class="x-btn" data-act="modal-close">✕</button></div><div class="modal-body"><h4>${esc(o.assetName)}</h4><p class="sub">申请 ${esc(o.application_date)} ${esc(o.application_time)} · 总额 ${money(o.gross_amount,o.currency)}</p><div class="banner info">${confirm?'请按平台已确认的实际记录填写。份额 × 成交净值 ＋ 手续费应与申购总额相符；不会使用估算净值。':'已知实际费用优先填写；否则填写销售平台的实际优惠费率。0表示免费，全部留空仍视为费用未知。'}</div><div class="form-row">${confirm?field('quantity','实际确认份额','number',f.quantity)+field('price',`实际成交净值（${esc(o.currency)}）`,'number',f.price):''}${field('fee',`实际手续费（${esc(o.currency)}）${confirm?' · 必填':' · 可空'}`,'number',f.fee)}${!confirm?field('feeRate','实际优惠申购费率（%）','number',f.feeRate):''}</div>${confirm?`<div class="form-row">${field('tradeDate','平台交易日期','date',f.tradeDate)}${field('settleDate','平台实际确认日期','date',f.settleDate)}</div><p class="sub">节假日和 15:00 截止时间以平台交易记录为准，日期不会自动猜测。</p>`:'<p class="sub">费用设置完成后，自动跟进官方净值，不需要再次输入份额与成交净值。</p>'}${f.mode==='deduct'?investmentAccountField('fo-wallet',f.walletAccountId,'登记已扣款时更新账户余额。'):''}</div><div class="modal-foot"><button class="btn" data-act="modal-close">取消</button><button class="btn primary" data-act="fund-order-save" ${f.saving?'disabled':''}>${f.saving?'保存中…':confirm?'确认结果并入仓':f.mode==='deduct'?'确认已扣款':'保存费用设置'}</button></div>`;
}

// ---------------- 定投计划 ----------------
function modalPlan(props) {
  const f = S.planForm;
  const isEdit = !!f.id;
  const sel = S.positions.find((p) => p.assetId === Number(f.assetId));
  const cur = sel?.currency || S.base;
  return `
  <div class="modal-head"><h3>${isEdit ? '编辑定投计划' : '新建定投计划'}</h3>
    <button class="x-btn" data-act="modal-close">✕</button></div>
  <div class="modal-body">
    <div class="field">
      <label>标的</label>
      <select id="p-asset" ${isEdit ? 'disabled' : ''}>
        <option value="">— 请选择 —</option>
        ${S.positions.map((p) => `<option value="${p.assetId}" ${Number(f.assetId) === p.assetId ? 'selected' : ''}>${esc(p.name)}（${esc(p.symbol)} · ${esc(p.currency)}）</option>`).join('')}
      </select>
    </div>

    <div class="form-row">
      <div class="field">
        <label>${(f.amountChanges || []).length ? '初始每期金额（标的币种）' : '每期金额（标的币种）'}</label>
        <input type="number" step="any" id="p-amount" value="${esc(f.amount)}" placeholder="1000">
        <div class="hint">${(f.amountChanges || []).length
    ? '这个计划已有金额变更记录，改这里只影响最早几期；要改当前金额，请用计划卡片上的「改金额」'
    : '定投期内想调金额，保存后用计划卡片上的「改金额」，已发生的历史期次不受影响'}</div>
      </div>
      <div class="field">
        <label>计划名称</label>
        <input type="text" id="p-name" value="${esc(f.name)}" placeholder="留空自动命名">
      </div>
    </div>

    ${investmentAccountField('p-wallet',f.walletAccountId,'场外基金默认从已设置余额的支付宝扣款。可更换账户或仅记投资，历史期次不会补扣。')}
    <div class="field">
      <label>申购费率（% · 可空）</label>
      <input type="number" step="any" min="0" id="p-fee" value="${esc(f.feeRate ?? '')}" placeholder="留空继承全局默认">
      <div class="hint">外扣法：手续费 = 每期金额 − 每期金额/(1+费率)。留空继承「设置」里的默认费率，填 0 表示免费。</div>
    </div>

    <div class="field">
      <label>周期</label>
      <div class="seg">
        <button class="${f.frequency === 'DAILY' ? 'active' : ''}" data-act="p-freq" data-f="DAILY">每日</button>
        <button class="${f.frequency === 'WEEKLY' ? 'active' : ''}" data-act="p-freq" data-f="WEEKLY">每周</button>
        <button class="${f.frequency === 'MONTHLY' ? 'active' : ''}" data-act="p-freq" data-f="MONTHLY">每月</button>
      </div>
    </div>

    ${f.frequency === 'WEEKLY' ? `<div class="field">
      <label>星期几</label>
      <div class="seg">
        ${['日', '一', '二', '三', '四', '五', '六'].map((w, i) => `<button class="${Number(f.weekday) === i ? 'active' : ''}" data-act="p-weekday" data-w="${i}">周${w}</button>`).join('')}
      </div>
    </div>` : ''}

    ${f.frequency === 'MONTHLY' ? `<div class="field">
      <label>每月几号</label>
      <input type="number" min="1" max="31" id="p-dom" value="${esc(f.dayOfMonth)}">
      <div class="hint">遇到小月（如 2 月）会自动取当月最后一天</div>
    </div>` : ''}

    <div class="form-row">
      <div class="field">
        <label>开始日期</label>
        <input type="date" id="p-start" value="${esc(f.startDate || todayStr())}">
      </div>
      <div class="field">
        <label>结束日期（可空）</label>
        <input type="date" id="p-end" value="${esc(f.endDate || '')}">
      </div>
    </div>

    ${!isEdit ? (f.preview
    ? `<div class="banner ${f.preview.pending > 0 ? 'warn' : 'info'}">
        ${f.preview.pending > 0
    ? `开始日期在过去：创建时会<b>立刻补录 ${f.preview.pending} 期</b>（${esc(f.preview.from)} ~ ${esc(f.preview.to)}，${esc(f.preview.scheduleText)}），
             约 <b>${money(f.preview.totalAmount, cur)}</b> 直接计入总资产与持仓成本，之后的期次继续按期自动记账。
             ${f.preview.skipped > 0 ? `（另有 ${f.preview.skipped} 期已入账，不会重复）` : ''}`
    : '没有需要补录的历史期次 —— 创建后将从第一期开始按期自动记账。'}
      </div>`
    : `<div class="hint-line" style="margin-bottom:12px">
        提示：开始日期如果填在过去，系统会把已经到期的每一期都<b>按当日成交价</b>补录进账本，
        累计投入立刻计入总资产，不用手工一期期补。
      </div>`) : ''}

    <div class="field">
      <label>到期处理</label>
      <div class="seg">
        <button class="${f.mode === 'AUTO_RECORD' ? 'active' : ''}" data-act="p-mode" data-m="AUTO_RECORD">自动记账</button>
        <button class="${f.mode === 'REMIND' ? 'active' : ''}" data-act="p-mode" data-m="REMIND">提醒后确认</button>
      </div>
      <div class="hint">自动记账：到期按当日价格生成一笔买入流水。提醒后确认：先记一条待办，你确认后才写入。</div>
    </div>
  </div>
  <div class="modal-foot">
    <button class="btn" data-act="modal-close">取消</button>
    <button class="btn primary" data-act="p-save">${isEdit ? '保存' : '创建计划'}</button>
  </div>`;
}

// ---------------- 定投金额变更 ----------------
function modalPlanAmount() {
  const f = S.planAmount;
  if (!f) return '';
  const plan = f.plan || {};
  const cur = plan.asset?.currency || S.base;
  const changes = f.changes || [];
  // 计划名往往就是「标的名 + 定投」，再贴一遍标的名会显得重复，只在确实不同的时候才显示
  const assetName = plan.asset?.name || '';
  const sub = [assetName && assetName !== plan.name ? assetName : '', plan.scheduleText || '']
    .filter(Boolean).join(' · ');
  return `
  <div class="modal-head"><h3>改定投金额</h3>
    <button class="x-btn" data-act="modal-close">✕</button></div>
  <div class="modal-body">
    <div class="hint-line" style="margin-bottom:14px">
      <strong>${esc(plan.name || '定投计划')}</strong>
      ${sub ? `<span class="sub">${esc(sub)}</span>` : ''}<br>
      填「从哪天起、每期投多少」。<strong>已经发生的历史期次不会被动</strong>，
      之后到期的期次、以及补录缺期，都按各期当天生效的金额计算。
    </div>

    <div class="form-row three">
      <div class="field">
        <label for="pa-from">生效日期</label>
        <input id="pa-from" type="date" value="${esc(f.effectiveFrom)}">
        <div class="hint">从这一天（含）起按新金额</div>
      </div>
      <div class="field">
        <label for="pa-amount">每期金额（${esc(cur)}）</label>
        <input id="pa-amount" type="number" step="any" min="0" value="${esc(f.amount)}" placeholder="例如 1500">
        <div class="hint">当前每期 ${money(plan.amount, cur)} · 初始 ${money(plan.baseAmount, cur)}</div>
      </div>
      <div class="field">
        <label for="pa-note">备注（可选）</label>
        <input id="pa-note" type="text" value="${esc(f.note)}" placeholder="例如：涨工资">
      </div>
    </div>

    ${f.err ? `<div class="banner err">${esc(f.err)}</div>` : ''}

    ${changes.length ? `<div class="divider"></div>
    <div class="sub-head">已有的金额变更 <span class="sub">删除后该期间会回落到上一档金额</span></div>
    <div class="list">
      ${changes.map((c) => `<div class="list-item">
        <div class="l">
          <div class="t">${esc(c.effective_from)} 起 → <strong>${money(c.amount, cur)}</strong></div>
          <div class="d">${esc(c.note || '未填备注')}</div>
        </div>
        <button class="btn sm danger" data-act="plan-amount-del" data-id="${plan.id}" data-cid="${c.id}">删除</button>
      </div>`).join('')}
    </div>` : `<div class="hint-line">这个计划还没有金额变更记录，保存后会新增第一条。</div>`}
  </div>
  <div class="modal-foot">
    <button class="btn" data-act="modal-close">取消</button>
    <button class="btn primary" data-act="plan-amount-save" ${f.busy ? 'disabled' : ''}>${f.busy ? '保存中…' : '保存变更'}</button>
  </div>`;
}

// ---------------- 持仓校正 ----------------
/** 校正弹窗的实时预览（校正后会变成什么样），单独抽出来只为局部刷新 */
function correctPreviewHTML() {
  const f = S.correct;
  if (!f) return '';
  const p = f.pos || {};
  const cur = p.currency || S.base;
  const tq = num(f.quantity);
  const tc = num(f.cost);
  const newAvg = tq > 0 ? tc / tq : 0;
  const dQty = tq - num(p.quantity);
  const dCost = tc - num(p.cost);
  return (tq > 0 || tc > 0)
    ? `<div class="banner info"><div>
      校正后：<b>${fmtSmart(tq)}</b> 份 · 成本 <b>${money(tc, cur)}</b> · 均价 <b>${fmtSmart(newAvg)}</b>
      <br>与账面相比：份额 <b>${dQty >= 0 ? '+' : ''}${fmtSmart(dQty)}</b>，成本 <b>${dCost >= 0 ? '+' : ''}${money(dCost, cur)}</b>
    </div></div>`
    : '<div class="banner warn"><div>份额填 0 表示这笔持仓已清空（成本也要填 0），校正后不再计入持仓。</div></div>';
}

function modalCorrect() {
  const f = S.correct;
  if (!f) return '';
  const p = f.pos || {};
  const cur = p.currency || S.base;
  return `
  <div class="modal-head"><h3>校正持仓</h3>
    <button class="x-btn" data-act="modal-close">✕</button></div>
  <div class="modal-body">
    <div class="hint-line" style="margin-bottom:14px">
      <strong>${esc(p.name || '')}</strong>
      <span class="sub">${esc(p.symbol || '')} · ${esc(p.currency || '')}</span><br>
      把<strong>券商 App 里看到的实际份额、实际投入本金</strong>填进来，账面就对齐了。
      系统不改数字，而是补一条<strong>「持仓校正」流水</strong> —— 它照样出现在「交易」页里，
      可查、可删，删掉就回到校正前的账面。
    </div>

    <div class="correct-now">
      <div class="cn-item"><div class="l">账面份额</div><div class="v">${fmtSmart(p.quantity)}</div></div>
      <div class="cn-item"><div class="l">账面成本</div><div class="v">${money(p.cost, cur)}</div></div>
      <div class="cn-item"><div class="l">账面均价</div><div class="v">${fmtSmart(p.avgCost)}</div></div>
    </div>

    <div class="form-row">
      <div class="field">
        <label for="cr-qty">实际份额</label>
        <input id="cr-qty" type="number" step="any" min="0" value="${esc(f.quantity)}" placeholder="券商里显示的份额">
      </div>
      <div class="field">
        <label for="cr-cost">实际总成本（投入本金 · ${esc(cur)}）</label>
        <input id="cr-cost" type="number" step="any" min="0" value="${esc(f.cost)}" placeholder="券商里显示的持仓成本金额">
        <div class="hint">填「一共投进去多少钱」，不是现在的市值</div>
      </div>
    </div>

    <div class="form-row">
      <div class="field">
        <label for="cr-date">校正日期</label>
        <input id="cr-date" type="date" value="${esc(f.tradeDate || todayStr())}">
        <div class="hint">校正当天会体现为当日市值变化</div>
      </div>
      <div class="field">
        <label for="cr-note">备注（可选）</label>
        <input id="cr-note" type="text" value="${esc(f.note)}" placeholder="例如：跟券商对不上">
      </div>
    </div>

    ${f.err ? `<div class="banner err"><div>${esc(f.err)}</div></div>` : ''}

    <div id="cr-preview">${correctPreviewHTML()}</div>
  </div>
  <div class="modal-foot">
    <button class="btn" data-act="modal-close">取消</button>
    <button class="btn primary" data-act="correct-save" ${f.busy ? 'disabled' : ''}>${f.busy ? '保存中…' : '保存校正'}</button>
  </div>`;
}

// ---------------- 定投执行历史 ----------------
function modalHistory(props) {
  const ex = props.executions || [];
  const cls = { SUCCESS: 'mint', AWAITING_NAV: 'warn', PENDING: 'warn', DEFERRED: 'gray', SKIPPED: 'gray', FAILED: 'red' };
  return `
  <div class="modal-head"><h3>执行历史 · ${esc(props.planName || '')}</h3>
    <button class="x-btn" data-act="modal-close">✕</button></div>
  <div class="modal-body">
    ${ex.length ? `<div class="table-wrap" style="margin:0">
      <table class="data">
        <thead><tr><th>计划日期</th><th>状态</th><th>成交价</th><th>份额</th><th>扣款 / 计划金额</th><th>说明</th><th></th></tr></thead>
        <tbody>${ex.map((e) => `
          <tr style="cursor:default">
            <td>${esc(e.planned_date)}</td>
            <td><span class="tag ${cls[e.status] || 'gray'}">${esc(e.statusText)}</span></td>
            <td>${e.price ? fmtSmart(e.price) : '—'}</td>
            <td>${e.quantity ? fmtSmart(e.quantity) : '—'}</td>
            <td>${e.actualDebit!=null ? money(e.actualDebit,props.currency) : e.amount ? fmtSmart(e.amount) : '—'}</td>
            <td style="text-align:left;max-width:220px;white-space:normal">${esc(e.message || '')}</td>
            <td>${e.status === 'PENDING' && !e.transaction_id ? `<button class="btn sm primary" data-act="ex-confirm" data-id="${e.id}">确认记账</button>` : ''}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>` : '<div class="empty">还没有执行记录</div>'}
  </div>
  <div class="modal-foot"><button class="btn" data-act="modal-close">关闭</button></div>`;
}

// ---------------- 更新日志 ----------------
function modalChangelog() {
  const v = S.version;
  if (!v) {
    return `
    <div class="modal-head"><h3>更新日志</h3>
      <button class="x-btn" data-act="modal-close">✕</button></div>
    <div class="modal-body"><div class="empty">版本信息加载中或不可用，请稍后重试。</div></div>
    <div class="modal-foot"><button class="btn" data-act="modal-close">关闭</button></div>`;
  }

  const releases = v.changelog || [];
  const relHtml = releases.map((r) => `
    <li class="ch-rel ${r.latest ? 'is-latest' : ''}">
      <div class="ch-rel-head">
        <span class="ch-node"></span>
        <span class="ch-ver">v${esc(r.version)}</span>
        ${r.label ? `<span class="tag mint">${esc(r.label)}</span>` : ''}
        ${r.latest ? '<span class="tag accent">当前</span>' : ''}
        <span class="ch-spacer"></span>
        <span class="ch-date">${esc(r.date || '—')}</span>
      </div>
      ${r.subtitle ? `<div class="ch-sub">${esc(r.subtitle)}</div>` : ''}
      ${r.groups.map((g) => `
        <div class="ch-group">
          <div class="ch-g-label">
            <span class="tag ${esc(g.tone || 'gray')}">${esc(g.label)}</span>
            <span class="ch-g-count">${g.items.length}</span>
          </div>
          <ul class="ch-items">${g.items.map((it) => `<li>${esc(it)}</li>`).join('')}</ul>
        </div>`).join('')}
    </li>`).join('');

  return `
  <div class="modal-head">
    <h3>更新日志</h3>
    <span class="ch-cur">当前版本 <strong>v${esc(v.version)}</strong></span>
    <button class="x-btn" data-act="modal-close">✕</button>
  </div>
  <div class="modal-body ch-body">
    <div class="ch-summary">
      <div class="ch-sum-item"><div class="k">版本数</div><div class="v">${v.releaseCount || releases.length}</div></div>
      <div class="ch-sum-item"><div class="k">累计变更</div><div class="v">${v.changeCount || 0} 条</div></div>
      <div class="ch-sum-item"><div class="k">最近发布</div><div class="v">${esc(v.latest?.date || '—')}</div></div>
    </div>
    ${v.changelogMissing ? '<div class="banner warn"><div>未找到 <code>CHANGELOG.md</code>，暂无可展示的更新记录。</div></div>' : ''}
    ${relHtml ? `<ol class="ch-timeline">${relHtml}</ol>` : '<div class="empty">还没有任何版本记录</div>'}
  </div>
  <div class="modal-foot">
    <span class="ch-foot-hint">版本号以 package.json 为准，明细见 CHANGELOG.md</span>
    <span class="spacer"></span>
    <button class="btn" data-act="modal-close">关闭</button>
  </div>`;
}

// ============================================================
//  渲染与事件
// ============================================================
let renderTimer = null;
/**
 * 渲染是否被「用户正在操作原生下拉框」挡住了。
 * 原生 <select> 展开时替换 DOM，会把它连根拔掉 —— 用户看到的就是「点开马上就关了」。
 * 所以这时先记一笔欠账，等焦点离开再补渲染。
 */
let pendingRender = false;

function selectBusy() {
  const ae = typeof document !== 'undefined' ? document.activeElement : null;
  if (!ae || ae.tagName !== 'SELECT') return false;
  return (root && root.contains(ae)) || (modalRoot && modalRoot.contains(ae));
}

function editingBusy() {
  if (S.auth?.enabled && !S.auth.authenticated) return false;
  const ae = document.activeElement;
  return !!ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) && (root.contains(ae) || modalRoot.contains(ae));
}

/** 焦点离开表单控件后，把攒下的渲染补上 */
function flushPendingRender() {
  if (!pendingRender || editingBusy()) return;
  pendingRender = false;
  render();
}

let lastMotionTab=null,fullRenderQueued=false,quoteTrendsQueued=false;
let lastSettingsSection,lastDashboardReady=false,expandedMotionSection='',rangeMotion=false;
const topNavSelector='.tl-header .wb-nav';
const activeTopTab=':scope > .wb-nav-button.active';
function captureTopNav() {
  const nav=root.querySelector(topNavSelector);
  if(!nav)return null;
  return {nav,key:nav.querySelector(activeTopTab)?.dataset.tab,scroll:nav.scrollLeft,focus:nav.contains(document.activeElement)?document.activeElement:null};
}
function restoreTopNav(saved) {
  const fresh=root.querySelector(topNavSelector);
  if(!saved||!fresh)return;
  const {nav,key,scroll,focus}=saved;
  patchQuoteDom(nav,fresh);fresh.replaceWith(nav);
  nav.scrollLeft=scroll;
  if(focus?.isConnected&&!root.inert)focus.focus({preventScroll:true});
  const active=nav.querySelector(activeTopTab);
  if(!active?.getClientRects().length||active.dataset.tab===key)return;
  const bounds=nav.getBoundingClientRect(),button=active.getBoundingClientRect();
  if(button.left<bounds.left)nav.scrollLeft+=button.left-bounds.left;
  else if(button.right>bounds.right)nav.scrollLeft+=button.right-bounds.right;
  animateUI(active.querySelector('.tl-nav-mark'),[{opacity:0,transform:'scaleX(.18)'},{opacity:1,transform:'scaleX(1)'}],{duration:165});
}

function animatePageContent() {
  const ready=S.tab==='overview' && !!root.querySelector('.tl-dashboard');
  const changed=lastMotionTab!==null && lastMotionTab!==S.tab;
  if(changed&&S.tab!=='market'){
    animateUI(root.querySelector('#wb-content'),[{opacity:.65},{opacity:1}],{duration:155});
  }else if(ready&&!lastDashboardReady){
    fadeContent(root.querySelector('.tl-metrics'),{duration:165});
  }else if(S.tab==='settings' && S.settingsSection!==lastSettingsSection){
    fadeContent(root.querySelector('#settings-content'));
  }
  if(ready&&(changed||!lastDashboardReady)){
    animateUI(root.querySelector('.tl-split-bar'),[{opacity:.45,transform:'scaleX(.55)'},{opacity:1,transform:'scaleX(1)'}],{duration:220});
  }
  if(rangeMotion && ready)fadeContent(root.querySelector('.tl-trend-grid'));
  if(expandedMotionSection)fadeContent(document.getElementById('wb-content-'+expandedMotionSection));
  lastDashboardReady=ready;lastSettingsSection=S.settingsSection;
  expandedMotionSection='';rangeMotion=false;
}
function syncMoreMotion(previous) {
  const next=[...root.querySelectorAll('.sheet-mask,.sheet')];
  if(next.length && !previous.length){
    for(const node of next){
      const panel=node.classList.contains('sheet');
      animateUI(node,[{opacity:0,transform:panel?'translateY(24px)':'none'},{opacity:1,transform:'none'}],{duration:220,easing:drawerEase});
    }
  }else if(!next.length && !S.modal && allowMotion()){
    for(const node of previous){
      root.querySelector('.workbench')?.appendChild(node);
      const target=node.classList.contains('sheet')?{opacity:0,transform:'translateY(24px)'}:{opacity:0};
      exitLayer(node,animateExit(node,target,{easing:drawerEase}));
    }
  }
}
function render(options={}) {
  if(!options.quotesOnly)fullRenderQueued=true;
  if(options.updateTrends)quoteTrendsQueued=true;
  document.body?.classList?.toggle('wb-sheet-open',!!S.moreOpen);
  if (renderTimer) return;
  renderTimer = requestAnimationFrame(() => {
    renderTimer = null;
    if (selectBusy() || editingBusy()) { pendingRender = true; return; }
    renderFrame();
  });
}
function renderFrame() {
  const soft=!fullRenderQueued&&lastMotionTab===S.tab&&root.querySelector('.terminal-shell')&&!(S.auth?.enabled&&!S.auth.authenticated);
  const updateTrends=quoteTrendsQueued;fullRenderQueued=false;quoteTrendsQueued=false;
  if(soft){
    const template=document.createElement('template');template.innerHTML=viewShell({includeTrends:updateTrends});
    patchQuoteDom(root,template.content,{updateTrends});
    if(updateTrends)mountTerminalTrends();
    mountAllocationInteraction();mountHoldingMinis();startTerminalTelemetry();
    mountAsyncPanels();mountGlobalBrief();mountWalletWorkspace();mountIntegrationsWorkspace();
    return;
  }
  const previousNav=captureTopNav();
  const previousSheet=[...root.querySelectorAll('.sheet-mask:not([data-motion-leaving]),.sheet:not([data-motion-leaving])')];
  const active = document.activeElement;
  const keepId = active && active.id;
  const selStart = active && active.selectionStart;
  // Keep a fullscreen terminal mounted during background portfolio refreshes.
  if (S.tab === 'market' && document.fullscreenElement?.classList.contains('mt-terminal')
    && !(S.auth?.enabled && !S.auth.authenticated)) { renderModal(); return; }
  // Keep chart canvases/TradingView iframe in the document during quote ticks.
  // Detaching an iframe would reload it and discard drawing/indicator settings.
  if ((S.tab === 'market' && root.querySelector('#market-host .mt-terminal') || S.tab === 'advice' && root.querySelector('#advice-host .advice-workspace'))
    && !(S.auth?.enabled && !S.auth.authenticated)) {
    const template = document.createElement('template');
    template.innerHTML = viewShell();
    for (const selector of ['.tl-header', '.tl-page-heading', '.wb-mobile-nav']) {
      const replacement = template.content.querySelector(selector);
      if (replacement) root.querySelector(selector)?.replaceWith(replacement);
    }
    restoreTopNav(previousNav);
    renderModal();
    mountMarketWorkspace();
    mountAdviceWorkspace();
    root.querySelectorAll('.sheet,.sheet-mask').forEach(el=>el.remove());
    for(const sheet of template.content.querySelectorAll('.sheet,.sheet-mask')) root.querySelector('.workbench')?.appendChild(sheet);
    syncMoreMotion(previousSheet);
    return;
  }
  const integrationsIsland=S.tab==='settings'&&!(S.auth?.enabled&&!S.auth.authenticated)?root.querySelector('[data-integrations-host]'):null;
  root.innerHTML = viewShell();
  if(S.booted)setStartupProgress(100,'已打开');
  restoreTopNav(previousNav);
  if(integrationsIsland)root.querySelector('[data-integrations-host]')?.replaceWith(integrationsIsland);
  animatePageContent();
  syncMoreMotion(previousSheet);
  lastMotionTab=S.tab;
  mountEntryStyles();
  mountReviewWorkspace();
  renderModal();
  mountCharts();
  mountAsyncPanels();mountGlobalBrief();mountWalletWorkspace();mountIntegrationsWorkspace();
  mountMarketWorkspace();
  mountAdviceWorkspace();
  // 表单输入过程中不要把焦点弄丢
  if (keepId) {
    const el = document.getElementById(keepId);
    if (el) {
      el.focus();
      try { if (selStart != null && el.setSelectionRange) el.setSelectionRange(selStart, selStart); } catch { /* ignore */ }
    }
  }
}

function readTradeForm() {
  const f = S.trade;
  const before = JSON.stringify(tradeBody());
  const q = $('#t-qty'); const p = $('#t-price'); const fee = $('#t-fee');
  const d = $('#t-date'); const n = $('#t-note'); const a = $('#t-asset');
  if (q) f.quantity = q.value;
  if (p) f.price = p.value;
  if (fee) f.fee = fee.value;
  if (d) f.tradeDate = d.value;
  if (n) f.note = n.value;
  if (a) f.assetId = a.value ? Number(a.value) : null;
  const amount = $('#t-amount'), time = $('#t-time'), deducted = $('#t-deducted');
  if (amount) f.grossAmount = amount.value;
  if (time) f.applicationTime = time.value;
  if (deducted) f.deducted = deducted.value === 'DEDUCTED';
  const wallet = $('#t-wallet');
  if (wallet) f.walletAccountId = wallet.value;
  const rate=$('#t-fee-rate'),auto=$('#t-auto-confirm');
  if(rate)f.feeRate=rate.value;
  if(auto)f.autoConfirm=auto.checked;
  if (before !== JSON.stringify(tradeBody())) invalidateTradeReview();
}

function readPlanForm() {
  const f = S.planForm;
  const g = (id) => { const el = document.getElementById(id); return el ? el.value : undefined; };
  const asset = $('#p-asset');
  if (asset && !asset.disabled) f.assetId = asset.value ? Number(asset.value) : null;
  const v = (k, id) => { const x = g(id); if (x !== undefined) f[k] = x; };
  v('amount', 'p-amount'); v('name', 'p-name'); v('dayOfMonth', 'p-dom');
  v('startDate', 'p-start'); v('endDate', 'p-end'); v('feeRate', 'p-fee'); v('walletAccountId', 'p-wallet');
}

/** 重渲染后把光标放回原处（数字框用得上，免得输到一半跳走） */

/**
 * 表单提交中：直接改按钮，不整页重渲染。
 * 密码框的值没有回写进状态，一旦 render() 就会被清空 —— 出错要重输一遍，很烦。
 */
function formBusy(name, on, text = '保存中…') {
  const btn = document.querySelector(`[data-form="${name}"] button[type="submit"]`);
  if (!btn) return;
  if (on) {
    btn.dataset.label = btn.dataset.label || btn.textContent;
    btn.disabled = true;
    btn.textContent = text;
  } else {
    btn.disabled = false;
    if (btn.dataset.label) btn.textContent = btn.dataset.label;
  }
}

function readCorrectForm() {
  const f = S.correct;
  if (!f) return;
  const g = (id) => { const el = document.getElementById(id); return el ? el.value : undefined; };
  const v = (k, id) => { const x = g(id); if (x !== undefined) f[k] = x; };
  v('quantity', 'cr-qty'); v('cost', 'cr-cost'); v('tradeDate', 'cr-date'); v('note', 'cr-note');
}

function readPlanAmountForm() {
  const f = S.planAmount;
  if (!f) return;
  const g = (id) => { const el = document.getElementById(id); return el ? el.value : undefined; };
  const v = (k, id) => { const x = g(id); if (x !== undefined) f[k] = x; };
  v('effectiveFrom', 'pa-from'); v('amount', 'pa-amount'); v('note', 'pa-note');
}

// ---------------- 动作表 ----------------
const ACTIONS = {
  'finance-open'(el){openFinance(el.dataset.mode);},
  'finance-return'(el){openFinance('return',el.dataset.metric,el.closest('[data-trend-key]')?.querySelector('[data-trend-date]')?.textContent);},
  'finance-range'(el){S.modal.props.days=Number(el.dataset.days);void loadFinance(S.modal);},
  'finance-return-date'(form){S.modal.props.date=new FormData(form).get('date');void loadFinance(S.modal);},
  'finance-retry'(){void loadFinance(S.modal);},
  'finance-statement-preview'(form){return financeStatement(form);},
  'finance-statement-commit'(form){return financeStatement(form,true);},
  'finance-statement-bulk'(el){
    const preview=S.modal?.props?.preview;
    if(!preview)return;
    const form=el.form,rows=new Map(preview.rows.map(row=>[row.line,row]));
    const seen=new Map();
    for(const row of preview.rows)for(const m of row.matches){const key=m.type+':'+m.id;seen.set(key,(seen.get(key)||0)+1);}
    for(const node of form.querySelectorAll('[data-statement-line]')){
      const row=rows.get(Number(node.dataset.statementLine)),select=node.querySelector('[name=decision]');
      if(!row||!select||select.value)continue;
      if(el.dataset.selection==='new'&&row.canCreate&&!row.matches.length)select.value='create';
      else if(el.dataset.selection==='matches'&&row.matches.length===1){
        const [match]=row.matches,key=match.type+':'+match.id;
        const text=value=>value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
        const label=text(row.label),target=text(match.label);
        if(seen.get(key)===1&&label.length>=3&&target.length>=3&&(label.includes(target)||target.includes(label)))select.value='match:'+key;
      }
    }
  },
  'finance-statement-template'(){downloadText('账单导入模板.csv','\uFEFF日期,方向,金额,摘要,流水号\r\n');},
  'sub-filter'(el){
    if(S.tab!=='subscriptions'||!S.subscriptions)return;
    const {range}=el.dataset;
    S.subscriptionRange=S.subscriptionRange===range?'all':range;
    const host=root.querySelector('#wallet-host');
    host.innerHTML=walletBodyHTML(S.wallet);
    const buttons=[...host.querySelectorAll('[data-act="sub-filter"]')];
    const target=buttons.find(button=>button.dataset.range===range&&!button.disabled)||buttons.find(button=>!button.disabled);
    target?.focus({preventScroll:true});
  },
  'sub-edit'(el){openModal('subscriptionForm',{id:Number(el.dataset.id)||null});},
  async 'sub-save'(form){
    const e=form.elements,id=form.dataset.id;
    const body={name:e.name.value,price:e.price.value,cycle:e.cycle.value,due:e.due.value,lead:e.lead.value,auto:e.auto.checked,active:e.active.checked,note:e.note.value};
    if(!id){
      body.recordPayment=e.accountId.value!=='not-paid';
      if(body.recordPayment){body.accountId=e.accountId.value;body.paidDate=e.paidDate.value;}
    }
    await saveWalletForm(form,'/api/subscriptions'+(id?'/'+id:''),body,result=>result.walletEntryId?'订阅已保存，支出已记入我的资产':'订阅已保存',id?'PATCH':'POST');
  },
  'sub-renew'(el){
    const item=S.subscriptions.find(i=>i.id===Number(el.dataset.id));if(!item)return;
    return walletQuickAction(el,'/api/subscriptions/'+item.id+'/renew',{body:{due:item.due}},'已更新下次续费日');
  },
  'sub-delete'(el){
    assistantConfirm('删除订阅登记？','删除后将停止该项到期提醒。',()=>walletQuickAction(null,'/api/subscriptions/'+Number(el.dataset.id),{method:'DELETE'},'已删除订阅'),{danger:true,okText:'删除'});
  },
  'belonging-filter'(el){S.belongingsFilter=el.dataset.category;root.querySelector('#wallet-host').innerHTML=walletBodyHTML(S.wallet);},
  'belonging-expand'(el){S.belongingsExpanded=S.belongingsExpanded===Number(el.dataset.id)?null:Number(el.dataset.id);root.querySelector('#wallet-host').innerHTML=walletBodyHTML(S.wallet);},
  async 'wallet-linked-purchase'(el){
    const {tab,id}=el.dataset;
    S[tab+'LoadedAt']=0;
    if(tab==='belongings'){S.belongingsFilter='all';S.belongingsExpanded=Number(id);}
    else {S.subscriptionRange='all';S.subscriptionTarget=Number(id);}
    await ACTIONS.tab({dataset:{tab}});
  },
  'belonging-add'(){openModal('belongingForm',{});},
  'belonging-edit'(el){openModal('belongingForm',{id:Number(el.dataset.id)});},
  'belonging-delete'(el){const item=S.belongings.items.find(i=>i.id===Number(el.dataset.id));if(!item)return;assistantConfirm('删除这件物品的登记？',item.name+'的资料和照片将删除，购买账单保留，不办理退款。',()=>walletQuickAction(null,'/api/belongings/'+item.id,{method:'DELETE',body:{expectedUpdatedAt:item.updatedAt}},'物品登记已删除'),{danger:true,okText:'删除登记'});},
  async 'belonging-save'(form){const e=form.elements,details={};for(const k of ['color','storage','configuration','plate','mileage','insuranceUntil','serial','endDate'])details[k]=e[k].value;const body={name:e.name.value,category:e.category.value,brand:e.brand.value,model:e.model.value,purchaseDate:e.purchaseDate.value,price:e.price.value,resale:e.resale.value||null,warrantyUntil:e.warrantyUntil.value||null,status:e.status.value,note:e.note.value,details:{...details,art:e.art.value},expectedUpdatedAt:e.expectedUpdatedAt.value||null};await saveWalletForm(form,'/api/belongings'+(form.dataset.id?'/'+form.dataset.id:''),body,'物品资料已保存',form.dataset.id?'PATCH':'POST');},
  async 'wallet-daily-template'(el){try{await ensureWalletUI();const data=await api('/api/agent/daily-template'+(el?.dataset.day?'?day='+encodeURIComponent(el.dataset.day):''));openModal('dailyTemplate',{data});}catch(error){toast(error.message,'err');}},
  async 'daily-template-copy'(){const field=modalRoot.querySelector('[data-daily-template]');try{await navigator.clipboard.writeText(field.value);toast('模板已复制，填好后发给Agent','ok');}catch{field.focus();field.select();toast('请复制已选中的模板');}},
  'daily-template-download'(){const field=modalRoot.querySelector('[data-daily-template]'),url=URL.createObjectURL(new Blob([field.value],{type:'text/plain;charset=utf-8'})),link=document.createElement('a');link.href=url;link.download='每日记录-'+(S.modal?.props?.data?.day||walletToday())+'.txt';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);},
  'wallet-metric'(el){showWalletMetric(el.dataset.target);},
  'wallet-metric-page'(el){showWalletMetric(el.dataset.target,Number(el.dataset.offset)||0,el.dataset.date);},
  'wallet-accounts-open'(){openModal('walletAccounts');},
  'wallet-balance-open'(el){openModal('walletBalance',{id:el.dataset.id});},
  'wallet-transfer-open'(){openModal('walletTransfer');},
  'wallet-huabei-open'(){openModal('walletHuabei');},
  'wallet-huabei-pay'(el){openModal('walletHuabeiPay',{month:el.dataset.month});},
  'wallet-huabei-save'(form){
    const e=form.elements;
    return saveWalletForm(form,'/api/wallet/huabei/pay',{month:form.dataset.month,accountId:e.accountId.value,amount:e.amount.value,date:e.date.value},'花呗还款已登记');
  },
  'wallet-installments-open'(el){openModal('walletInstallments',{id:Number(el.dataset.id)});},
  'wallet-benefit-balance-open'(el){openModal('walletBenefitBalance',{type:el.dataset.type});},
  async 'wallet-benefit-balance-save'(form){const e=form.elements;await saveWalletForm(form,'/api/wallet/benefit-accounts/'+form.dataset.type+'/balance',{balance:e.balance.value,date:e.date.value,expectedBalance:Number(e.expectedBalance.value),expectedUpdatedAt:e.expectedUpdatedAt.value||null},'账户余额已核对');},
  'wallet-benefit-open'(){openModal('walletBenefit');},
  'wallet-benefit-edit'(el){openModal('walletBenefitEdit',{id:Number(el.dataset.id)});},
  async 'wallet-balance-save'(form){const e=form.elements;await saveWalletForm(form,'/api/wallet/accounts/'+form.dataset.id+'/balance',{balance:e.balance.value,date:e.date.value,expectedBalance:e.expectedBalance.value===''?null:Number(e.expectedBalance.value)},'余额已更新');},
  async 'wallet-transfer-save'(form){const e=form.elements;await saveWalletForm(form,'/api/wallet/transfers',{from:e.from.value,to:e.to.value,amount:e.amount.value,date:e.date.value},'转账已记录，总额不变');},
  async 'wallet-benefit-save'(form){const e=form.elements;await saveWalletForm(form,'/api/wallet/benefits',{type:e.type.value,name:e.name.value,employee:e.employee.value,employer:['medical','pension'].includes(e.type.value)?0:e.employer.value,frequency:e.frequency.value,startDate:e.startDate.value,mode:e.mode.value,accountId:e.mode.value==='ACCOUNT'?e.accountId.value:null},'缴费计划已保存');},
  async 'wallet-benefit-edit-save'(form){const e=form.elements;await saveWalletForm(form,'/api/wallet/benefits/'+form.dataset.id,{employee:e.employee.value,employer:e.employer.value,expectedUpdatedAt:e.expectedUpdatedAt.value},'后续缴费金额已修改','PATCH');},
  async 'wallet-benefit-status'(el){const p=S.wallet.benefits.plans.find(p=>p.id===Number(el.dataset.id));await walletQuickAction(el,'/api/wallet/benefits/'+p.id,{method:'PATCH',body:{status:el.dataset.status,expectedUpdatedAt:p.updatedAt}},el.dataset.status==='ACTIVE'?'已恢复，暂停期间不补记':'已暂停');},
  async 'wallet-benefit-run'(el){await walletQuickAction(el,'/api/wallet/benefits/'+el.dataset.id+'/record',{},r=>r.processed?'已处理 '+r.processed+' 期'+(r.failed?'，其中 '+r.failed+' 期需处理':''):'没有待记录的到期期次');},
  async 'wallet-benefit-retry'(el){await walletQuickAction(el,'/api/wallet/benefit-payments/'+el.dataset.id+'/retry',{},r=>r.status==='FAILED'?'仍未成功，请核对账户余额':'缴费已补记');},
  'wallet-benefit-cancel'(el){assistantConfirm('撤销本期缴费？','撤销累计金额；如已从钱包扣款，将同时撤销关联支出并退回余额。',()=>walletQuickAction(null,'/api/wallet/benefit-payments/'+el.dataset.id,{method:'DELETE'},'本期缴费已撤销'),{danger:true,okText:'撤销'});},
  'wallet-payment-undo'(el){assistantConfirm('撤销这笔还款？','将恢复待还本金并撤销关联账户和利息收支，分期状态一起更新。',()=>walletQuickAction(null,'/api/wallet/payments/'+el.dataset.id,{method:'DELETE'},'还款已撤销'),{danger:true,okText:'撤销'});},
  'wallet-pending-open'(){return showWalletPending();},
  'wallet-pending-page'(el){return showWalletPending(Number(el.dataset.offset)||0);},
  'wallet-account-open'(el){const id=Number(el.dataset.id),entry=S.wallet?.entries?.find(e=>e.id===id)||S.modal?.props?.data?.entries?.find(e=>e.id===id);if(entry?.accountPending)openModal('walletAccountLink',{entry});else toast('记录已变化，请刷新账单','err');},
  async 'wallet-account-save'(form){const e=form.elements;await saveWalletForm(form,'/api/wallet/entries/'+Number(form.dataset.id)+'/account',{accountId:e.accountId.value,mode:e.mode.value},'账户已核对');},
  'wallet-category-pick'(el){const form=el.closest('form');if(!form||!S.wallet)return;walletUI.selectWalletCategory(form,S.wallet,el.dataset.group,el.dataset.sub,el.dataset.key);form.querySelector('[data-wallet-category-results]').innerHTML='';form.elements.categorySearch.value='';},
  'wallet-entry-open'(){if(S.wallet&&walletUI)openModal('walletEntry');},
  'wallet-debt-open'(){if(walletUI)openModal('walletDebt');},
  'wallet-repay-open'(el){const id=Number(el.dataset.id);if(S.wallet?.debts.list.some(d=>d.id===id))openModal('walletRepay',{id});},
  'wallet-category-view'(el,event){
    if(!walletUI||!S.wallet)return;
    const view=el.dataset.view==='detail'?'detail':'group';
    if(view===(S.walletCategoryView||'group'))return;
    const plot=walletUI.updateWalletCategoryView(el.closest('.wl-category-panel'),S.wallet,view);
    if(!plot)return;
    S.walletCategoryView=view;
    if(event?.detail)fadeContent(plot,{duration:155});
  },
  'wallet-filter'(el){S.walletKind=['EXPENSE','INCOME'].includes(el.dataset.kind)?el.dataset.kind:'';S.walletOffset=0;walletTask=null;mountWalletWorkspace({force:true});},
  'wallet-page'(el){S.walletOffset=Math.max(0,Number(el.dataset.offset)||0);walletTask=null;mountWalletWorkspace({force:true});},
  'wallet-retry'(){mountWalletWorkspace({force:true});},
  async 'wallet-category-create'(el){const form=el.closest('form'),e=form.elements,status=form.querySelector('[data-wallet-custom-status]');if(!e.customLabel.value.trim()){status.textContent='请填写三级具体用途';e.customLabel.focus();return;}el.disabled=true;try{const result=await api('/api/wallet/categories',{method:'POST',body:{kind:e.kind.value,groupKey:e.categoryGroup.value,subKey:e.categorySub.value,groupName:e.customGroup.value,subName:e.customSub.value,label:e.customLabel.value}});S.wallet.categories=result.categories;e.categoryGroup.innerHTML='<option value="" disabled>选择一级分类</option>'+result.categories.groups[e.kind.value.toLowerCase()].map(g=>'<option value="'+esc(g.key)+'">'+esc(g.label)+'</option>').join('');walletUI.selectWalletCategory(form,S.wallet,result.groupKey,result.subKey,result.key);status.textContent='已保存并选用，金额与备注已保留';}catch(error){status.textContent=error.message;}finally{el.disabled=false;}},
  'wallet-day-all'(el){showWalletMetric('day',0,el.dataset.date);},
  async 'wallet-add'(form){const e=form.elements;await saveWalletForm(form,'/api/wallet/entries',{kind:e.kind.value,category:e.category.value,amount:e.amount.value,date:e.date.value,note:e.note.value,accountId:e.accountId?.value||null},r=>{const link=r.linkedPurchase;if(!link)return '已记一笔';S[link.type+'LoadedAt']=0;return link.type==='belongings'?'已记账并登记物品':link.needsSchedule?'已记账并登记订阅，可补充下次续费日':'已记账并关联订阅';});},
  async 'wallet-debt-add'(form){const e=form.elements;await saveWalletForm(form,'/api/wallet/debts',{name:e.name.value,direction:e.direction.value,principal:e.principal.value,rate:e.rate.value||0,startDate:e.startDate.value,dueDate:e.dueDate.value,note:e.note.value,accountId:e.accountId.value,installments:e.installments.value,firstDueDate:e.firstDueDate.value,installmentFee:e.installmentFee.value},'借还款已保存');},
  async 'wallet-repay-save'(form){const e=form.elements;await saveWalletForm(form,'/api/wallet/debts/'+Number(form.dataset.id)+'/repay',{amount:e.amount.value,date:e.date.value,note:'',accountId:e.accountId.value,fee:e.fee.value},r=>r.settled?'已结清':'已登记');},
  'wallet-del'(el){assistantConfirm('删除这条记账？','删除钱包记录并撤销关联账户变动，不影响投资账本。',async()=>{try{await api('/api/wallet/entries/'+Number(el.dataset.id),{method:'DELETE'});walletTask=null;await mountWalletWorkspace({force:true});toast('已删除','ok');}catch(e){toast(e.message,'err');}},{danger:true,okText:'删除'});},
  'wallet-debt-del'(el){assistantConfirm('删除这笔借还款？','对应还款、分期及关联利息记录也会删除，关联账户变动将一起撤销。',async()=>{try{await api('/api/wallet/debts/'+Number(el.dataset.id),{method:'DELETE'});walletTask=null;await mountWalletWorkspace({force:true});toast('已删除','ok');}catch(e){toast(e.message,'err');}},{danger:true,okText:'删除'});},
  'wallet-month'(el){const target=walletMonthShift(S.walletMonth,Number(el.dataset.dir)||0);if(target>walletTodayMonth())return;S.walletMonth=target;S.walletOffset=0;walletTask=null;mountWalletWorkspace({force:true});},
  async 'wallet-export'(){
    try{
      const w=await api('/api/wallet/export?month='+encodeURIComponent(S.walletMonth||walletTodayMonth()));
      if(!w.entries.length){toast('本月暂无流水','err');return;}
      const cell=v=>{let text=String(v??'');if(/^\s*[=+\-@\t\r]/.test(text))text="'"+text;return '"'+text.replaceAll('"','""')+'"';};
      const lines=['日期,方向,一级分类,二级用途,金额,具体事项'];
      for(const e of w.entries){const label=(e.kind==='INCOME'?w.categories.income:w.categories.expense).find(x=>x[0]===e.category)?.[1]||e.category;const group=(w.categories.groups?.[e.kind==='INCOME'?'income':'expense']||[]).find(g=>g.items.some(([key])=>key===e.category));lines.push([e.date,e.kind==='INCOME'?'收入':'支出',group?.label||'',label,Number(e.amount).toFixed(2),e.note||''].map(cell).join(','));}
      const url=URL.createObjectURL(new Blob(['\ufeff'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='wallet-'+w.month+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
      toast('本月完整流水已导出','ok');
    }catch(e){toast(e.message,'err');}
  },
  async 'token-create'() {
    try {
      const res = await api('/api/auth/token', { method: 'POST', body: { action: 'create' } });
      S.apiTokenState = { enabled: true, readOnly: true };
      S.apiTokenNew = res.token || '';
      render();
      toast('令牌已生成，仅显示这一次', 'ok');
    } catch (e) { toast(e.message || '生成失败', 'err'); }
  },
  async 'token-copy'() {
    if (!S.apiTokenNew) return;
    try { await navigator.clipboard.writeText(S.apiTokenNew); toast('已复制到剪贴板', 'ok'); }
    catch { toast('复制失败，请手动选中复制', 'err'); }
  },
  'token-revoke'() {
    assistantConfirm('撤销 API 令牌？', '已接入的快捷指令和自动化会立即失效，需要重新生成。', async () => {
      try {
        await api('/api/auth/token', { method: 'POST', body: { action: 'revoke' } });
        S.apiTokenState = { enabled: false, readOnly: true };
        S.apiTokenNew = '';
        render();
        toast('令牌已撤销', 'ok');
      } catch (e) { toast(e.message || '撤销失败', 'err'); }
    }, { danger: true, okText: '撤销' });
  },
  'frame-info'(){toast(terminalFrameRate? `网页最近交互：${terminalFrameRate.fps} FPS · 最慢帧 ${terminalFrameRate.worstFrameMs}ms · 超50ms ${terminalFrameRate.stalls}帧 · 输入到呈现 ${terminalInteractionMs==null?'—':terminalInteractionMs+'ms'}；空闲停止采样，不是显示器刷新率。`:'请先切换页面、滚动或拖动图表；只在交互和动画期间采样。');},
  'tl-range'(el) { const days=Number(el.dataset.days);rangeMotion=days!==(WB_UI.terminalRange??90);WB_UI.terminalRange=days;saveWorkbenchPrefs();document.activeElement?.blur?.();render();requestAnimationFrame(()=>root.querySelector('.tl-range-menu summary')?.focus()); },
  'tl-activity'(el) { WB_UI.activity=el.dataset.view==='plans'?'plans':'trades';saveWorkbenchPrefs();render();requestAnimationFrame(()=>root.querySelector(`#tl-activity-${WB_UI.activity}`)?.focus()); },
  'terminal-command'(form) {
    const text=$('#terminal-command',form)?.value?.trim();
    if(!text){$('#terminal-command',form)?.focus();return;}
    S.entry.text=text;S.terminalCommand='';S.tab='entry';S.moreOpen=false;
    document.activeElement?.blur?.();ACTIONS['entry-parse'](form);
  },
  'set-layout'(el) {
    const mode = el.dataset.layout === 'desktop' ? 'desktop' : 'auto';
    try { localStorage.setItem('tracker.layout.v1', mode); }
    catch { toast('浏览器禁止保存布局偏好，请允许本站本地存储', 'err'); return; }
    applyLayoutPreference();
    S.moreOpen = false;
    render();
  },
  async 'notify-quota-send'(el) {
    if (!confirm('立即向已保存的 Telegram 发送一份明日额度参考？不会修改定时设置。')) return;
    el.disabled = true;
    el.textContent = '正在抓取额度并发送…';
    try {
      const r = await api('/api/notify/quota/send', {method:'POST', body:{}, signal:AbortSignal.timeout(75000)});
      toast(r.message || '已发送', 'ok');
      await ACTIONS['notify-log-refresh']();
    } catch (e) { toast(e.message || '发送失败，请查看通知记录', 'err'); }
    finally { el.disabled = false; el.textContent = '立即发送明日额度参考'; }
  },
  'close-modal'() { closeModal(); },
  'wb-summary'(el) {
    const panel = ['assets', 'today', 'total', 'pending'].includes(el.dataset.panel) ? el.dataset.panel : 'assets';
    openModal('summary', { panel });
    modalRoot.querySelector(`[id="wb-detail-tab-${panel}"]`)?.focus?.();
    if (panel === 'total' && !S.cal.data && !S.cal.loading) loadCalendar();
  },
  'wb-summary-detail'(el) { closeModal(); openDetail(Number(el.dataset.id)); },
  'wb-allocation-open'() { openModal('allocation'); },
  'wb-collapse'(el) {
    WB_UI.collapsed[el.dataset.section] = !WB_UI.collapsed[el.dataset.section];
    if(!WB_UI.collapsed[el.dataset.section])expandedMotionSection=el.dataset.section;
    saveWorkbenchPrefs(); render();
  },
  'wb-allocation'(el) {
    if(S.modal?.name==='allocation'){
      const modal=S.modal,mode=el.dataset.mode==='holdings'?'holdings':'categories';
      modal.props.allocationMode=mode;renderModal();
      requestAnimationFrame(()=>{if(S.modal===modal)modalRoot.querySelector(`[data-mode="${mode}"]`)?.focus?.();});return;
    }
    switchAllocationView(el.dataset.mode === 'holdings' ? 'holdings' : 'categories');
  },
  'wb-tx-kind'(el) { S.txKind = el.dataset.kind; render(); },
  'wb-tx-search'(form) { S.txQuery = new FormData(form).get('query') || ''; if (form.contains(document.activeElement)) document.activeElement.blur(); render(); },
  'wb-curve-retry'() { loadCurve({ force:true }); },
  'history-retry'() { loadHistory({ force:true }); },
  'wb-pos-search'(form) { S.posQuery = String(new FormData(form).get('query') || '').trim(); if (form.contains(document.activeElement)) document.activeElement.blur(); render(); },
  'wb-pos-reset'() { S.posQuery = ''; render(); },
  'auth-retry'() { boot(); },
  'wb-position-more'(el) { openModal('positionMore', {id:Number(el.dataset.id)}); },
  // 手机端底部「更多」面板（桌面端按钮被隐藏，走不到这里）
  'open-more'() { S.moreOpen = true; render(); },
  'close-more'() { if (!S.moreOpen) return; S.moreOpen = false; render(); },

  async tab(el) {
    const t = el.dataset.tab;
    S.moreOpen = false;        // 选完页签顺手收起面板
    S.tab = t;
    window.scrollTo({ top:0, behavior:'instant' });
    if (t === 'detail' && el.dataset.id) { openDetail(Number(el.dataset.id)); return; }
    // 导航立即响应，不因低频页的网络请求阻塞切页。
    render();
    if (t === 'trades') await Promise.all([loadTransactions(), S.assets.length ? Promise.resolve() : loadAssets()]);
    if (t === 'import') await loadAssets();
    if (t === 'overview') loadCurve();

    if (t === 'entry') { try { assistantHelpGroups=(await assistantParser()).COMMAND_HELP; } catch { /* parser retry on submit */ } }
    if (t === 'review') loadReview({ force: Date.now()-S.review.loadedAt > 60000 });
    if (t === 'plans') loadBudget({ force: Date.now()-S.budget.loadedAt > 60000 });
    render();
  },
  'retry-market'(el){el.hidden=true;el.previousElementSibling.textContent='正在打开行情看盘…';mountMarketWorkspace();},
  'review-mode'(el) { S.review.mode = el.dataset.mode === 'data' ? 'data' : 'monthly'; render(); },
  'review-month'(form) { const month = new FormData(form).get('month'); if (month) loadReview({force:true,month:String(month)}); },
  'review-retry'() { reviewModuleErr = ''; mountReviewWorkspace(); loadReview({force:true}); },
  'budget-retry'() { reviewModuleErr = ''; mountReviewWorkspace(); loadBudget({force:true}); },
  async 'budget-save'(form) {
    if (S.budget.saving) return;
    const raw = new FormData(form).get('limit'), value = Number(raw);
    if (raw === '' || !Number.isFinite(value) || value < 0 || value > 1e9) { toast('请填写有效的人民币月度预算，0 表示关闭', 'err'); return; }
    S.budget.saving = true; formBusy('budget-save',true);
    try {
      S.settings = await api('/api/settings',{method:'PUT',body:{dca_monthly_budget:value}});
      S.budget.draft = null;
      await loadBudget({force:true});
      if (S.tab === 'review') await loadReview({force:true});
      toast(value > 0 ? '预算已保存，不会自动调整定投金额' : '预算预警已关闭','ok');
    } catch(e) { toast(e.message,'err'); }
    finally { S.budget.saving = false; formBusy('budget-save',false); render(); }
  },

  /** 点「累计总收益」展开 / 收起收益日历（日历就地在总览页展开） */
  'toggle-calendar'() {
    if (S.calOpen) {
      S.calOpen = false;
      render();
      return;
    }
    S.calOpen = true;
    S.tab = 'overview';        // 日历长在总览页，点开就先把页签切回去
    render();
    if (!S.cal.data) loadCalendar();
  },

  /** 收益日历 · 翻月（越界按钮是 disabled，这里再兜一道） */
  'cal-month'(el) {
    const m = el.dataset.month;
    const r = S.cal.data?.range;
    if (!m || !r) return;
    if (m < r.min || m > r.max) return;
    loadCalendar(m);
  },
  'cal-retry'() { loadCalendar(S.cal.requestedMonth); },

  /** 收益日历 · 点某天展开当日明细，再点收起 */
  'cal-day'(el) {
    const d = el.dataset.date;
    S.cal.openDate = S.cal.openDate === d ? null : d;
    render();
  },

  'cal-close'() {
    S.cal.openDate = null;
    render();
  },

  reload() { loadCore(); },
  'curve-retry'() { return loadCurve({force:true}); },
  'asset-calendar-year'(el){return readAssetCalendar(Number(el.dataset.year)||(walletToday().startsWith('2026')?2026:2027));},
  async 'open-us-calendar'() {
    WB_UI.collapsed['trading-calendar']=false;
    WB_UI.calendarOpen.US_STOCK=true;
    saveWorkbenchPrefs();
    await ACTIONS.tab({dataset:{tab:'plans'}});
    const details=root.querySelector('[data-calendar-market="US_STOCK"]');
    details?.scrollIntoView({block:'center'});
    details?.querySelector('summary')?.focus({preventScroll:true});
  },
  async 'wallet-brief-retry'(button) {
    const host=button.closest('[data-wallet-brief-host]');
    if(!host || host.getAttribute('aria-busy')==='true')return;
    button.textContent='正在重试…';
    button.setAttribute('aria-disabled','true');
    host.setAttribute('aria-busy','true');
    delete host.walletBriefValue;
    asyncPanelCache.delete('wallet-brief');
    await mountAsyncPanels();
  },

  'set-motion'(el){
    const mode=el.dataset.motionMode;
    if(!motionPreferenceLabels.some(([key])=>key===mode))return;
    try{localStorage.setItem(MOTION_PREF_KEY,mode);}catch{toast('当前浏览器无法保存动效设置','err');return;}
    applyMotionPref(mode);
    render();
  },

  /** 外观切换：跟随系统 / 浅色 / 深色，持久化到 localStorage，重渲染让图表配色生效 */
  'set-theme'(el) {
    const t = el.dataset.t;
    if (!['auto', 'light', 'dark'].includes(t)) return;
    try { localStorage.setItem('theme', t); } catch { /* ignore */ }
    applyTheme(t);
    render();
    toast(t === 'auto' ? '已跟随系统深浅' : t === 'dark' ? '已切换到深色模式' : '已切换到浅色模式', 'ok');
  },

  // 待确认里「等净值」的那几笔：重试拉一次官方净值，公布后会自动算出份额并入清单。
  async 'retry-awaiting'() {
    try {
      const r = await api('/api/dca/run-due', { method: 'POST' });
      const list = r.results || [];
      const resolved = list.filter((x) => x.status === 'SUCCESS').length;
      const still = list.filter((x) => x.status === 'AWAITING_NAV').length;
      if (resolved) toast(`已补上 ${resolved} 期${still ? `，仍有 ${still} 期等净值公布` : ''}`, 'ok');
      else if (still) toast(`${still} 期的当日净值还没公布，稍后再试`, '');
      else toast('没有待处理的期次', '');
    } catch (e) {
      toast(e.message || '重试失败', 'err');
    }
    await loadCore();
  },

  async 'open-changelog'() {
    if (!S.version?.releases) {
      try { S.version = await api('/api/version'); } catch { /* 下面弹窗会提示 */ }
    }
    // 同步锚点，方便直接分享 / 刷新回到这一页
    if (typeof location !== 'undefined' && location.hash !== '#changelog'
      && typeof history !== 'undefined' && history.replaceState) {
      try { history.replaceState(null, '', '#changelog'); } catch { /* ignore */ }
    }
    openModal('changelog');
  },

  refresh() { refreshQuotes(true); },

  advance() { loadCore(); },

  detail(el) { openDetail(Number(el.dataset.id)); },

  /** 持仓表表头排序：同列再点切换升降序；数值列首次点降序、名称列升序 */
  'pos-sort'(el) {
    const key = el.dataset.key;
    if (S.posSort.key === key) {
      S.posSort.dir = -S.posSort.dir;
    } else {
      S.posSort = { key, dir: key === 'name' ? 1 : -1 };
    }
    render();
  },

  /** 手机端持仓排序：桌面端由表头点击，这里给一个下拉 + 升降序切换 */
  'pos-sort-pick'(el) {
    const key = el.value;
    if (!key) { S.posSort = { key: null, dir: -1 }; render(); return; }
    S.posSort = { key, dir: key === 'name' ? 1 : -1 };
    render();
  },

  'pos-sort-dir'() {
    if (!S.posSort.key) return;
    S.posSort = { key: S.posSort.key, dir: -S.posSort.dir };
    render();
  },
  async 'reload-tx'() { await loadTransactions(); render(); },

  /** 流水太多时按页往上加，不再一次全塞进 DOM */
  async 'load-more-tx'() {
    if (S.txBusy) return;
    S.txBusy = true;
    S.txLimit = Math.min(S.txLimit + TX_PAGE, 2000);
    render();
    try { await loadTransactions(); } catch { /* 保持原列表 */ }
    S.txBusy = false;
    render();
  },

  // ---------- 交易 ----------
  async 'entry-ai'(){if(S.entry.busy)return;const original=document.getElementById('entry-text')?.value||S.entry.text;if(!original.trim()){toast('请先输入要做的事','err');return;}S.entry.busy=true;S.entry.err='';document.activeElement?.blur?.();render();try{const result=await api('/api/ai/assistant',{method:'POST',body:{text:original},signal:AbortSignal.timeout(25000)});S.entry.text=result.text;S.entry.result=null;toast(result.note||'已整理文字，请核对后生成操作草稿','ok');}catch(e){S.entry.text=original;S.entry.err=e.message;}finally{S.entry.busy=false;render();}},
  async 'entry-parse'(form) {
    if (S.entry.busy) return;
    S.entry.text = $('#entry-text',form)?.value || S.entry.text;
    S.entry.busy=true; S.entry.err=''; S.entry.result=null;
    document.activeElement?.blur?.(); render();
    try {
      const parser = await assistantParser();
      assistantHelpGroups=parser.COMMAND_HELP;
      const result=parser.parseAssistantText(S.entry.text,assistantContext(),entryToday());
      if(!result.errors.length&&result.command?.type==='notifyPatch'){
        const n=await api('/api/notify/config');S.notify=n;
        const type=result.command.value,cfg=n.config.types[type];
        result.notificationLabel=n.types.find(t=>t.key===type)?.label||type;
        result.notificationExpected=JSON.stringify(cfg);
        result.notificationCurrent=`${cfg.enabled?'开启':'关闭'}${cfg.time?` · 北京时间${cfg.time}`:''}${cfg.thresholdPct!=null?` · 阈值${cfg.thresholdPct}%`:''}`;
      }
      if(!result.errors.length && ['quota','quota_adjust'].includes(result.kind)){
        if(result.quotaScope==='single'){
          S.entry.result=result;
          if(result.draft.planId)await querySinglePlanQuota(result);
        }else{
          result.quota=await api('/api/assistant/quotas');
          if(result.kind==='quota_adjust'){
          const all=parser.quotaProposal(S.plans,result.quota.rows,entryToday());
          result.proposal={details:all.details.filter(d=>result.candidates.includes(d.planId)),actions:all.actions.filter(a=>result.candidates.includes(a.planId))};
          }
        }
      }
      if(S.entry.text.normalize('NFKC').trim()===result.sourceText)S.entry.result = result;
    } catch(e) { S.entry.err=e.message||'助手暂不可用，请检查网络后重试。'; }
    finally { S.entry.busy=false; render(); }
  },
  async 'entry-review'() {
    if (!S.entry.result || S.entry.result.errors.length) return;
    if (S.entry.text.normalize('NFKC').trim() !== S.entry.result.sourceText) {
      S.entry.err='原句已修改，请重新生成草稿，避免保存上一笔的内容。'; document.activeElement?.blur?.(); render(); return;
    }
    try {
      const parser = await ledgerParser();
      const {errors,body} = parser.validateLedgerDraft(S.entry.result.draft,S.positions,entryToday());
      if (errors.length) { S.entry.err=errors.join(' '); document.activeElement?.blur?.(); render(); return; }
      S.entry.err='';
      S.trade={...body,quantity:String(body.quantity),price:String(body.price),fee:String(body.fee),fromEntry:true};
      openModal('trade');
    } catch { toast('无法核对草稿，请重试。','err'); }
  },
  'entry-example'(el){S.entry.text=el.dataset.text;S.entry.result=null;S.entry.err='';document.activeElement?.blur?.();render();},
  async 'entry-plan-review'(){
    const r=S.entry.result;if(!r||r.errors.length)return;
    if(S.entry.text.normalize('NFKC').trim()!==r.sourceText){S.entry.err='原句已修改，请重新生成操作草稿。';document.activeElement?.blur?.();render();return;}
    try{const parser=await assistantParser();const {errors,action}=parser.planCommand(r,S.plans.find(p=>Number(p.id)===Number(r.draft.planId)),entryToday());
      if(errors.length){S.entry.err=errors.join(' ');document.activeElement?.blur?.();render();return;}
      confirmAssistantActions([action]);
    }catch(e){toast(e.message,'err');}
  },
  async 'entry-quota-query'(){
    const r=S.entry.result;if(S.entry.busy||r?.quotaScope!=='single'||r.errors.length)return;
    if(S.entry.text.normalize('NFKC').trim()!==r.sourceText){S.entry.err='原句已修改，请重新解析。';render();return;}
    S.entry.busy=true;S.entry.err='';render();
    try{await querySinglePlanQuota(r);}catch(e){S.entry.err=e.message||'额度查询失败，请重试';}
    finally{S.entry.busy=false;document.activeElement?.blur?.();render();}
  },
  'entry-quota-review'(){
    const r=S.entry.result;if(!r?.proposal?.actions.length)return;
    if(S.entry.text.normalize('NFKC').trim()!==r.sourceText){S.entry.err='原句已修改，请重新检查额度。';document.activeElement?.blur?.();render();return;}
    if(r.quotaScope==='single'&&(Number(r.draft?.planId)!==r.proposal.planId||!r.candidates.includes(r.proposal.planId)||r.proposal.actions.some(a=>a.planId!==r.proposal.planId))){S.entry.err='计划已切换，请重新查询该计划额度。';render();return;}
    confirmAssistantActions(r.proposal.actions);
  },
  'entry-open'(el){const target=el.dataset.target;if(['assets','today','total'].includes(target)){ACTIONS['wb-summary']({dataset:{panel:target}});return;}if(target==='notify'){ACTIONS['open-notify']();return;}if(['pending','plans','positions','trades','advice','market'].includes(target))ACTIONS.tab({dataset:{tab:target}});},
  async 'entry-command'(){
    const r=S.entry.result;if(S.entry.busy||r?.kind!=='command'||r.errors.length)return;
    if(S.entry.text.normalize('NFKC').trim()!==r.sourceText){S.entry.err='原句已修改，请重新生成操作。';render();return;}
    S.entry.busy=true;
    try{
      const parser=await assistantParser(),fresh=parser.parseAssistantText(r.sourceText,assistantContext(),entryToday());
      if(fresh.errors.length||JSON.stringify(fresh.command)!==JSON.stringify(r.command))throw new Error('对象或指令已变化，请重新生成。');
      fresh.draft.id=r.draft.id;
      await executeAssistantCommand({...r,...fresh,notificationExpected:r.notificationExpected});
      if(S.entry.result===r)r.outcome=S.modal?'已打开核对入口':'已发起操作';
    }catch(e){S.entry.err=e.message||'操作失败，请重试';render();toast(S.entry.err,'err');}
    finally{S.entry.busy=false;if(S.tab==='entry'&&!S.modal)render();const button=root.querySelector('[data-act="entry-command"]');if(button)button.disabled=false;}
  },
  trade(el) {
    const id = el.dataset.id ? Number(el.dataset.id) : null;
    const type = el.dataset.type || 'BUY';
    const pos = S.positions.find((p) => p.assetId === id);
    S.trade = {
      type, assetId: id, quantity: '', price: pos && !pos.priceMissing ? String(pos.price) : '',
      fee: '', tradeDate: todayStr(), note: '',
      entryMode:pos?.market==='CN_FUND'&&type==='BUY'?'amount':'confirmed',grossAmount:'',deducted:true,autoConfirm:true,feeRate:String(S.settings.dca_default_fee_rate??'0'),
      applicationTime:new Date().toLocaleTimeString('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit'}),
      requestId:globalThis.crypto?.randomUUID?.() || `fund-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    };
    openModal('trade');
  },

  't-type'(el) { readTradeForm(); S.trade.type = el.dataset.t; invalidateTradeReview(); renderModal(); },
  't-mode'(el) {
    readTradeForm(); S.trade.entryMode = el.dataset.mode;
    if (!S.trade.applicationTime) S.trade.applicationTime = new Date().toLocaleTimeString('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit'});
    S.trade.feeRate ??= String(S.settings.dca_default_fee_rate??'0');
    S.trade.requestId ||= globalThis.crypto?.randomUUID?.() || `fund-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    invalidateTradeReview(); renderModal();
  },

  't-usemarket'() {
    readTradeForm();
    const pos = S.positions.find((p) => p.assetId === Number(S.trade.assetId));
    if (pos && !pos.priceMissing) { S.trade.price = String(pos.price); invalidateTradeReview(); renderModal(); }
  },

  async 't-save'() {
    if (S.trade?.saving) return;
    readTradeForm();
    const f = S.trade;
    if (!f.assetId) { toast('请先选择标的', 'err'); return; }
    if (isAmountTrade()) {
      const body = tradeBody(), pos = S.positions.find(p=>p.assetId===Number(f.assetId));
      if (!Number.isFinite(body.grossAmount) || body.grossAmount<=0) { toast('请填写大于 0 的申购总金额','err'); return; }
      if (body.fee!=null && (!Number.isFinite(body.fee)||body.fee<0||body.fee>=body.grossAmount)) { toast('手续费应为非负数且小于申购金额，未知请留空','err'); return; }
      if(body.feeRate!=null&&(!Number.isFinite(body.feeRate)||body.feeRate<0||body.feeRate>10)){toast('请核对优惠申购费率（0至10%），0表示免费','err');return;}
      if (!body.applicationDate || body.applicationDate>todayStr() || !/^\d{2}:\d{2}$/.test(body.applicationTime||'')) { toast('请填写有效的申请日期和时间，不可晚于今天','err'); return; }
      if (!tradeReviewed()) {
        f.review={assetName:pos.name,currency:pos.currency};f.reviewBody=JSON.stringify(body);renderModal();return;
      }
      f.saving=true;renderModal();
      try {
        const reply=await api('/api/fund-orders',{method:'POST',body});
        closeModal(); await loadCore({silent:true});
        S.tab='pending'; render(); toast(reply.order?.status==='CONFIRMED'?'已按官方净值自动核算并入仓':body.autoConfirm?'申购已记录，系统将自动获取官方净值、计算份额并跟进确认':'申购已记录，后续可手动录入平台结果','ok');
      } catch(e) { toast(e.message,'err'); }
      finally { f.saving=false;if(S.modal?.name==='trade')renderModal(); }
      return;
    }
    if (!(num(f.quantity) > 0)) { toast('请填写数量', 'err'); return; }
    if (num(f.price) < 0) { toast('价格不合法', 'err'); return; }
    const body = tradeBody(), bodyKey = JSON.stringify(body);
    if (!tradeReviewed()) {
      f.saving = true; f.checking = true;
      const button = modalRoot.querySelector('[data-act="t-save"]');
      if (button) { button.disabled = true; button.textContent = tradeSaveLabel(); }
      try {
        const preview = await api('/api/transactions/preview',{method:'POST',body});
        if (S.trade !== f || S.modal?.name !== 'trade' || bodyKey !== JSON.stringify(tradeBody())) return;
        f.review = preview; f.reviewBody = bodyKey; f.confirmWarnings = false;
        const box = document.getElementById('t-review'); if (box) { box.innerHTML = tradeReviewHTML(); box.scrollIntoView({block:'nearest',behavior:'smooth'}); }
      } catch(e) { toast(e.message,'err'); }
      finally { f.saving = false; f.checking = false; if (button?.isConnected) { button.disabled=false; button.textContent=tradeSaveLabel(); } }
      return;
    }
    if (f.review.requiresConfirmation && !f.confirmWarnings) { toast('请勾选已核对异常提醒后再保存','err'); return; }
    body.reviewFingerprint = f.review.fingerprint; body.confirmWarnings = !!f.confirmWarnings;
    f.saving = true;
    const saveButton = modalRoot.querySelector('[data-act="t-save"]');
    if (saveButton) { saveButton.disabled=true; saveButton.textContent='正在保存…'; }
    try {
      const r = await api('/api/transactions', { method: 'POST', body });
      const tx = (r && r.transaction) || {};
      const word = f.type === 'SELL' ? '减仓' : '加仓';
      if (tx.settleDate && tx.isConfirmed === false) {
        // 份额还没到账：明确告诉用户去哪儿看
        toast(`${word}已记录，${tx.settleText || '待确认'} —— ${tx.settleDate} 到账，可到「待确认」页查看`, 'ok');
      } else {
        toast(`${word}已记录，持仓与盈亏已重算`, 'ok');
      }
      closeModal();
      if (f.fromEntry) S.entry={text:'',result:null,err:'',busy:false};
      await loadCore({ silent: true });
      if (S.tab === 'detail') openDetail(f.assetId);
      await loadTransactions();
      render();
    } catch (e) { invalidateTradeReview(); toast(e.message, 'err'); }
    finally { f.saving=false; if (saveButton?.isConnected) { saveButton.disabled=false; saveButton.textContent=tradeSaveLabel(); } }
  },

  'fund-order-open'(el) {
    const order = S.pending?.manualOrders?.find(o=>o.id===Number(el.dataset.id));
    if (!order) { toast('记录已更新，请刷新后重试','err'); return; }
    S.fundOrderForm={order,mode:el.dataset.mode,quantity:'',price:'',fee:el.dataset.mode!=='confirm'&&order.fee_rate!=null?'':order.fee??'',feeRate:order.fee_rate??'',tradeDate:'',settleDate:'',saving:false,walletAccountId:order.wallet_account_id||''};
    openModal('fundOrder');
  },
  async 'fund-order-toggle'(el) {
    const o=S.pending?.manualOrders?.find(o=>o.id===Number(el.dataset.id));if(!o)return;
    try{await api(`/api/fund-orders/${o.id}`,{method:'PATCH',body:{autoConfirm:o.auto_confirm===0}});await loadCore({silent:true});render();}catch(e){toast(e.message,'err');}
  },
  async 'fund-order-save'() {
    const f=S.fundOrderForm;if(!f||f.saving)return;
    for(const key of ['quantity','price','fee','feeRate','tradeDate','settleDate']) { const input=document.getElementById(`fo-${key}`);if(input)f[key]=input.value; }
    const fee=f.fee===''?null:Number(f.fee);
    if (fee!=null&&(!Number.isFinite(fee)||fee<0||fee>=f.order.gross_amount)) {toast('请核对手续费','err');return;}
    const body={fee};
    if(f.mode==='deduct') {
      f.walletAccountId=document.getElementById('fo-wallet')?.value??f.walletAccountId;
      body.walletAccountId=f.walletAccountId||null;
    }
    if(f.mode!=='confirm'&&fee==null&&f.feeRate!==''&&f.feeRate!=null){const rate=Number(f.feeRate);if(!Number.isFinite(rate)||rate<0||rate>10){toast('请核对优惠申购费率','err');return;}delete body.fee;body.feeRate=rate;}
    if(f.mode==='confirm') {
      if(fee==null||!(Number(f.quantity)>0)||!(Number(f.price)>0)||!f.tradeDate||!f.settleDate) {toast('请完整填写平台确认的份额、净值、手续费和日期','err');return;}
      Object.assign(body,{quantity:Number(f.quantity),price:Number(f.price),tradeDate:f.tradeDate,settleDate:f.settleDate});
    }
    f.saving=true;renderModal();
    try {
      const suffix=f.mode==='confirm'?'/confirm':f.mode==='deduct'?'/deduct':'';
      await api(`/api/fund-orders/${f.order.id}${suffix}`,{method:f.mode==='fee'?'PATCH':'POST',body});
      closeModal();await loadCore({silent:true});await loadTransactions();render();
      toast(f.mode==='confirm'?'已按平台实际确认结果入仓，份额与均价已更新':'申购状态已更新','ok');
    } catch(e) {toast(e.message,'err');}
    finally {f.saving=false;if(S.modal?.name==='fundOrder')renderModal();}
  },
  'fund-order-cancel'(el) {
    const order=S.pending?.manualOrders?.find(o=>o.id===Number(el.dataset.id));if(!order)return;
    const paid=order.status==='DEDUCTED';
    confirmDialog({title:paid?'确认已退款，或本笔是录错？':'撤销这笔申购申请？',message:paid?'只有平台已退款，或这笔申购确实录错时，才应撤销。尚未到账的退款请继续保留记录。撤销后本笔待确认净资产及对应手续费亏损会移除。':'未扣款申请将撤销，不影响已有持仓和交易。',okText:paid?'确认已退款 / 录错撤销':'撤销申请',onOk:async()=>{
      await api(`/api/fund-orders/${order.id}/cancel`,{method:'POST',body:{refundConfirmed:paid}});
      closeModal();await loadCore({silent:true});render();toast('申购已撤销','ok');
    }});
  },

  'del-tx'(el) {
    const id = Number(el.dataset.id);
    confirmDialog({
      title: '删除这笔流水？',
      message: '删除后持仓数量、成本均价与盈亏都会立即重算，且无法撤销。',
      okText: '删除',
      onOk: async () => {
        await api(`/api/transactions/${id}`, { method: 'DELETE' });
        toast('已删除并重算', 'ok');
        closeModal();
        await loadCore({ silent: true });
        if (S.tab === 'detail' && el.dataset.asset) openDetail(Number(el.dataset.asset));
        else { await loadTransactions(); render(); }
      },
    });
  },

  // ---------- 标的 ----------
  'new-asset'() {
    S.assetForm = { mode: 'new', market: 'CN_STOCK', symbol: '', name: '', currency: '' };
    S.searchResults = null;
    openModal('asset');
  },

  'edit-asset'(el) {
    const a = S.assets.find((x) => x.id === Number(el.dataset.id));
    if (!a) return;
    S.assetForm = {
      mode: 'edit', id: a.id, market: a.market, symbol: a.symbol,
      name: a.name, currency: a.currency,
      category: a.categoryManual || '',        // 手动值；空 = 自动推断
      categoryLabel: a.categoryLabel || '',
    };
    openModal('asset');
  },

  'a-market'(el) { S.assetForm.market = el.dataset.m; renderModal();document.getElementById('a-symbol')?.focus(); },

  'a-pick'(el) {
    const r = S.searchResults[Number(el.dataset.i)];
    if (!r) return;
    S.assetForm.market = r.market;
    S.assetForm.symbol = r.symbol;
    S.assetForm.name = r.name;
    S.assetForm.currency = r.currency || '';
    S.searchResults = null;
    renderModal();
  },

  async 'a-save'() {
    const f = S.assetForm;
    const symEl = document.getElementById('a-symbol');
    const nameEl = document.getElementById('a-name');
    const curEl = document.getElementById('a-currency');
    const catEl = document.getElementById('a-category');
    const symbol = symEl ? symEl.value.trim() : f.symbol;
    const name = nameEl ? nameEl.value.trim() : f.name;
    const currency = curEl ? curEl.value : f.currency;
    const category = catEl ? catEl.value : (f.category || '');

    try {
      if (f.mode === 'edit') {
        await api(`/api/assets/${f.id}`, { method: 'PATCH', body: { name: name || f.name, currency, category } });
        toast('已保存', 'ok');
      } else {
        if (!symbol) { toast('请输入标的代码', 'err'); return; }
        await api('/api/assets', { method: 'POST', body: { market: f.market, symbol, name, currency, category } });
        toast('标的已添加，正在拉取行情', 'ok');
      }
      closeModal();
      await api('/api/quotes?force=1').catch(() => null);
      await loadCore({ silent: true });
      await loadAssets();
      render();
    } catch (e) { toast(e.message, 'err'); }
  },

  'del-asset'(el) {
    const id = Number(el.dataset.id);
    const a = S.assets.find((x) => x.id === id) || S.positions.find(p => p.assetId === id);
    confirmDialog({
      title: `删除标的「${a ? a.name : ''}」？`,
      message: '该标的的<strong>全部交易流水与定投计划</strong>会一并删除，且无法撤销。',
      okText: '彻底删除',
      onOk: async () => {
        await api(`/api/assets/${id}`, { method: 'DELETE' });
        toast('已删除', 'ok');
        closeModal();
        await loadCore({ silent: true });
        await loadAssets();
        if (S.tab === 'detail') S.tab = 'positions';
        render();
      },
    });
  },

  // ---------- 定投 ----------
  async 'add-plan'(el) {
    if (!S.assets.length) await loadAssets();
    const id = el.dataset.id ? Number(el.dataset.id) : null;
    S.planForm = {
      assetId: id, amount: '', name: '', frequency: 'MONTHLY',
      weekday: 1, dayOfMonth: Math.min(28, new Date().getDate()),
      startDate: todayStr(), endDate: '', mode: 'AUTO_RECORD', feeRate: '',
      walletAccountId:'default', preview: null,
    };
    openModal('plan');
  },

  'plan-edit'(el) {
    const pl = S.plans.find((p) => p.id === Number(el.dataset.id));
    if (!pl) return;
    S.planForm = {
      id: pl.id, assetId: pl.asset_id, amount: pl.amount, name: pl.name,
      frequency: pl.frequency, weekday: pl.weekday ?? 1, dayOfMonth: pl.day_of_month ?? 1,
      startDate: pl.start_date, endDate: pl.end_date || '', mode: pl.mode,
      feeRate: pl.feeRateExplicit ? pl.feeRate : '', walletAccountId:pl.walletAccountDefault?'default':pl.wallet_account_id||'',
    };
    openModal('plan');
  },

  'p-freq'(el) { readPlanForm(); S.planForm.frequency = el.dataset.f; ACTIONS['p-check'](); },
  'p-weekday'(el) { readPlanForm(); S.planForm.weekday = Number(el.dataset.w); ACTIONS['p-check'](); },
  'p-mode'(el) { readPlanForm(); S.planForm.mode = el.dataset.m; renderModal(); },

  /**
   * 创建前预检：起始日若在过去，会补录几期、共多少钱。
   * 这是「全站联动」在创建之前就能看见的那一面。
   */
  async 'p-check'() {
    const f = S.planForm;
    if (!f || f.id) return;
    if (!f.startDate || !(num(f.amount) > 0)) {
      f.preview = null;
    } else {
      try {
        const r = await api('/api/dca/preview', {
          method: 'POST',
          body: {
            frequency: f.frequency, weekday: Number(f.weekday),
            dayOfMonth: Number(f.dayOfMonth), startDate: f.startDate,
            endDate: f.endDate || null, amount: num(f.amount),
          },
        });
        f.preview = r.preview;
      } catch { f.preview = null; }
    }
    if (S.modal && S.modal.name === 'plan') renderModal();
  },

  async 'p-save'() {
    readPlanForm();
    const f = S.planForm;
    if (!f.assetId) { toast('请先选择标的', 'err'); return; }
    if (!(num(f.amount) > 0)) { toast('请填写每期金额', 'err'); return; }
    const body = {
      assetId: Number(f.assetId), amount: num(f.amount), name: f.name,
      frequency: f.frequency, weekday: Number(f.weekday), dayOfMonth: Number(f.dayOfMonth),
      startDate: f.startDate, endDate: f.endDate || null, mode: f.mode,
      feeRate: f.feeRate === '' || f.feeRate == null ? null : num(f.feeRate),
      ...(f.walletAccountId!==undefined ? {walletAccountId:f.walletAccountId||null} : {}),
    };
    try {
      const res = f.id
        ? await api(`/api/dca/${f.id}`, { method: 'PATCH', body })
        : await api('/api/dca', { method: 'POST', body });
      closeModal();
      await loadCore({ silent: true });

      const b = res && res.backfill;
      if (b && b.booked > 0) {
        // 补录成功 —— 把「钱去哪了」讲清楚，别只弹一个「成功」
        S.notice = {
          html: `<strong>定投已建好，并补录了 ${b.booked} 期</strong>（${esc(b.from)} ~ ${esc(b.to)}），
                 共 <b>${money(b.investedAmount, b.currency)}</b> 已计入总资产与持仓成本。
                 其中 ${b.exactPrice} 期用的是当日成交价${b.approxPrice ? `，${b.approxPrice} 期用了就近交易日的价格` : ''}。
                 下一期将在 <b>${esc(res.plan?.next_run_at || '—')}</b> 自动记账。`,
        };
        S.tab = 'overview';
      } else {
        toast(f.id ? '计划已更新' : '计划已创建', 'ok');
      }
      render();
    } catch (e) { toast(e.message, 'err'); }
  },

  'dismiss-notice'() { S.notice = null; render(); },

  async 'toggle-plan'(el) {
    const id = Number(el.dataset.id);
    const checked = el.checked;
    try {
      const r = await api(`/api/dca/${id}/${checked ? 'resume' : 'pause'}`, { method: 'POST' });
      if (checked && r.plan && r.plan.missedOnResume > 0) {
        toast(`已恢复，暂停期间跳过 ${r.plan.missedOnResume} 期`, 'ok');
      } else {
        toast(checked ? '定投已恢复' : '定投已暂停', 'ok');
      }
      await loadCore({ silent: true });
      render();
    } catch (e) {
      toast(e.message, 'err');
      await loadCore({ silent: true });
      render();
    }
  },

  async 'plan-run'(el) {
    const id = Number(el.dataset.id);
    try {
      const r = await api(`/api/dca/${id}/run`, { method: 'POST' });
      const res = r.result || {};
      toast(res.message || '已执行', res.ok ? 'ok' : 'err');
      await loadCore({ silent: true });
      render();
    } catch (e) { toast(e.message, 'err'); }
  },

  /** 补录缺期：把「起始日以来还没入账」的期次按当日成交价补齐 */
  async 'plan-backfill'(el) {
    const id = Number(el.dataset.id);
    try {
      const r = await api(`/api/dca/${id}/backfill`, { method: 'POST' });
      const b = r.backfill || {};
      if (b.booked > 0) {
        S.notice = {
          html: `<strong>${esc(b.planName || '定投计划')} 补录了 ${b.booked} 期</strong>（${esc(b.from)} ~ ${esc(b.to)}），
                 共 <b>${money(b.investedAmount, b.currency)}</b> 已计入总资产与持仓成本。`,
        };
        S.tab = 'overview';
      } else {
        toast('没有需要补录的期次，账本已是最新', 'ok');
      }
      await loadCore({ silent: true });
      render();
    } catch (e) { toast(e.message, 'err'); }
  },

  async 'plan-history'(el) {
    const id = Number(el.dataset.id);
    const pl = S.plans.find((p) => p.id === id);
    const r = await api(`/api/dca/${id}/history`).catch(() => ({ executions: [] }));
    openModal('history', { executions: r.executions || [], planName: pl ? pl.name : '', currency:pl?.asset?.currency||'CNY' });
  },

  'plan-del'(el) {
    const id = Number(el.dataset.id);
    const pl = S.plans.find((p) => p.id === id);
    confirmDialog({
      title: '删除这个定投计划？',
      message: `「${esc(pl ? pl.name : '')}」将被删除，执行历史一并清除。<strong>已生成的交易流水会保留</strong>（它们是真实持仓）。`,
      okText: '删除计划',
      onOk: async () => {
        await api(`/api/dca/${id}`, { method: 'DELETE' });
        toast('已删除', 'ok');
        closeModal();
        await loadCore({ silent: true });
        render();
      },
    });
  },

  async 'ex-confirm'(el) {
    try {
      const response=await api(`/api/dca/executions/${Number(el.dataset.id)}/confirm`, { method: 'POST' });
      toast(response.result?.status==='SKIPPED' ? (response.result.message || '同日重合期已跳过，未重复记账') : '已确认并记账', 'ok');
      closeModal();
      await loadCore({ silent: true });
      render();
    } catch (e) { toast(e.message, 'err'); }
  },

  // ---------- 定投期内改金额 ----------
  /**
   * 「涨工资了，从这个月起每期多投点」——
   * 填「从哪天起、每期投多少」，历史期次一动不动，
   * 之后到期的期次和补录缺期都按各期当天生效的金额算。
   */
  'plan-amount'(el) {
    const pl = S.plans.find((p) => p.id === Number(el.dataset.id));
    if (!pl) return;
    const cur = pl.asset?.currency || S.base;
    // 默认「下一期生效」最符合直觉；金额默认当前这一档，改起来只动数字
    const nextRun = pl.next_run_at ? String(pl.next_run_at).slice(0, 10) : '';
    S.planAmount = {
      plan: pl, planId: pl.id,
      effectiveFrom: nextRun || todayStr(),
      amount: inputNum(pl.amount, 2),
      note: '', changes: pl.amountChanges || [], cur, err: null, busy: false,
    };
    openModal('planAmount');
  },

  async 'plan-amount-save'() {
    readPlanAmountForm();
    const f = S.planAmount;
    if (!f) return;
    if (!f.effectiveFrom) { f.err = '请选择生效日期'; renderModal(); return; }
    if (!(num(f.amount) > 0)) { f.err = '请填写大于 0 的每期金额'; renderModal(); return; }
    f.busy = true; f.err = null; renderModal();
    try {
      const r = await api(`/api/dca/${f.planId}/amounts`, {
        method: 'POST',
        body: { effectiveFrom: f.effectiveFrom, amount: num(f.amount), note: f.note },
      });
      closeModal();
      await loadCore({ silent: true });
      await loadTransactions();
      render();
      const a = r && r.change;
      const amt = money(a ? a.amount : num(f.amount), f.cur);
      if (r && r.appliedToBase) {
        toast(`生效日不晚于计划起始日，已直接重置「初始每期金额」为 ${amt}`, 'ok');
      } else {
        toast(`金额已改：${f.effectiveFrom} 起每期 ${amt}。之后到期的期次、以及补录缺期都按各期生效金额算`, 'ok');
      }
    } catch (e) {
      f.busy = false; f.err = e.message; renderModal();
    }
  },

  'plan-amount-del'(el) {
    const planId = Number(el.dataset.id);
    const cid = Number(el.dataset.cid);
    confirmDialog({
      title: '删除这条金额变更？',
      message: '删除后，该生效日之后的期次会<strong>回落到上一档金额</strong>重新计算。<strong>已经入账的流水不会被动</strong>。',
      okText: '删除变更',
      onOk: async () => {
        try {
          const r = await api(`/api/dca/${planId}/amounts/${cid}`, { method: 'DELETE' });
          closeModal();
          await loadCore({ silent: true });
          // 变更列表刷新后，把「改金额」弹窗重新打开，省得用户再点一次
          const pl = S.plans.find((p) => p.id === planId);
          const prev = S.planAmount;
          if (!pl) { render(); toast('已删除该条变更，之后期次的金额已回算', 'ok'); return; }
          S.planAmount = {
            plan: pl, planId: pl.id,
            effectiveFrom: (prev && prev.effectiveFrom) || (pl.next_run_at ? String(pl.next_run_at).slice(0, 10) : todayStr()),
            amount: (prev && prev.amount) || inputNum(pl.amount, 2),
            note: (prev && prev.note) || '',
            changes: (r && r.changes) || pl.amountChanges || [],
            cur: pl.asset?.currency || S.base, err: null, busy: false,
          };
          openModal('planAmount');
          toast('已删除该条变更，之后期次的金额已回算', 'ok');
        } catch (e) { toast(e.message, 'err'); }
      },
    });
  },

  // ---------- 持仓校正 ----------
  /** 跟券商 App 对不上时，把实际份额 / 实际投入本金填进来 */
  'correct'(el) {
    const p = S.positions.find((x) => x.assetId === Number(el.dataset.id));
    if (!p) return;
    S.correct = {
      pos: p, assetId: p.assetId,
      quantity: inputNum(p.quantity, 6),
      cost: inputNum(p.cost, 2),
      tradeDate: todayStr(),
      note: '', err: null, busy: false,
    };
    openModal('correct');
  },

  async 'correct-save'() {
    readCorrectForm();
    const f = S.correct;
    if (!f) return;
    const qty = num(f.quantity);
    const cost = num(f.cost);
    if (qty < 0) { f.err = '份额不能为负'; renderModal(); return; }
    if (cost < 0) { f.err = '成本不能为负'; renderModal(); return; }
    if (qty > 0 && cost <= 0) { f.err = '有持仓就必须填对应的成本（总投入本金）'; renderModal(); return; }
    if (qty <= 0 && cost > 0) { f.err = '份额为 0 时请把成本也填成 0'; renderModal(); return; }
    f.busy = true; f.err = null; renderModal();
    try {
      const r = await api(`/api/positions/${f.assetId}/correct`, {
        method: 'POST',
        body: { quantity: qty, cost, tradeDate: f.tradeDate, note: f.note },
      });
      closeModal();
      await loadCore({ silent: true });
      await Promise.all([loadAssets(), loadTransactions()]);
      render();
      const after = (r && r.after) || {};
      toast(`已校正：${fmtSmart(after.quantity ?? qty)} 份 · 成本 ${money(after.cost ?? cost, f.pos.currency)}`, 'ok');
    } catch (e) {
      f.busy = false; f.err = e.message; renderModal();
    }
  },

  // ---------- 登录保护 ----------
  /** 登录页提交（也支持回车）。成功后一次性把业务数据全拉回来。 */
  async login() {
    const L = S.login;
    const pwEl = document.getElementById('lg-pw');
    if (pwEl && pwEl.value !== L.password) L.password = pwEl.value;
    if (!L.password) { L.err = '请输入密码'; render(); return; }

    L.busy = true; L.err = null;
    render();
    try {
      await api('/api/auth/login', {
        method: 'POST',
        body: { password: L.password, remember: L.remember },
      });
      S.login = { password: '', remember: L.remember, busy: false, err: null };
      S.auth = { ...(S.auth || {}), enabled:true, authenticated:true, statusError:false };
      await loadCore({ silent: true, renderNow:false });
      S.booted = true;
      startQuotePolling();
      render();
      lastAutoRefresh=Date.now();
      toast('已登录，欢迎回来', 'ok');
    } catch (e) {
      L.busy = false;
      L.err = e.message || '登录失败';
      render();
      const el = document.getElementById('lg-pw');
      if (el) el.focus();
    }
  },

  async logout() {
    try { await api('/api/auth/logout', { method: 'POST' }); }
    catch (e) { toast(`退出失败：${e.message}。请恢复网络后重试。`, 'err'); return; }
    S.sessionEpoch++;
    investmentAccounts = [];
    resetWalletState();
    invalidateAsyncPanels({clear:true});
    await loadAuth();
    // 把内存里的账本清干净，免得退出后还残留在页面上
    S.overview = null; S.today = null; S.positions = []; S.plans = [];
    S.transactions = []; S.txTotal = 0; S.txHasMore = false; S.txLimit = 100; S.txRequest++; S.txLoading = false;
    S.assets = []; S.detail = null; S.tab = 'overview'; S.booted = false;
    S.entry = {text:'',result:null,err:'',busy:false}; S.trade=null;
    S.pending = null; S.dcaSummary = null; S.notify = null; S.notifyDraft = {}; S.notifyLog = null; S.modal = null;
    S.hist = {points:null,loading:false,key:null,request:S.hist.request+1,err:null};
    S.curve = { points:null, loading:false, loadedAt:0, retryAt:0, error:false, refreshQueued:false };
    S.cal = {month:null,data:null,loading:false,openDate:null,request:S.cal.request+1,requestedMonth:null,err:null};
    S.review = {month:null,mode:'monthly',data:null,loading:false,err:null,request:S.review.request+1,loadedAt:0};
    S.budget = {data:null,loading:false,err:null,request:S.budget.request+1,loadedAt:0,draft:null,saving:false};
    S.login = { password: '', remember: true, busy: false, err: null };
    render();
    toast('已退出登录', 'ok');
  },

  /** 首次设置密码：立刻开启保护，并给当前这位补签一张会话票据 */
  async 'pw-set'() {
    const pw = ($('#pw-new') || {}).value || '';
    const cf = ($('#pw-confirm') || {}).value || '';
    if (pw.length < 8) { toast('密码至少 8 位', 'err'); return; }
    if (pw !== cf) { toast('两次输入的密码不一致', 'err'); return; }
    formBusy('pw-set', true);
    try {
      await api('/api/auth/password', { method: 'POST', body: { password: pw } });
      await loadAuth();
      formBusy('pw-set', false);
      render();
      toast('密码已设置，本站已开启登录保护', 'ok');
    } catch (e) {
      formBusy('pw-set', false);
      toast(e.message, 'err');
    }
  },

  /** 改密码：需要原密码，改完全部旧会话作废，当前这张会自动续签 */
  async 'pw-change'() {
    const oldPw = ($('#pw-old') || {}).value || '';
    const pw = ($('#pw-new') || {}).value || '';
    const cf = ($('#pw-confirm') || {}).value || '';
    if (!oldPw) { toast('请输入当前密码', 'err'); return; }
    if (pw.length < 8) { toast('新密码至少 8 位', 'err'); return; }
    if (pw !== cf) { toast('两次输入的新密码不一致', 'err'); return; }
    formBusy('pw-change', true);
    try {
      await api('/api/auth/password', { method: 'POST', body: { password: pw, oldPassword: oldPw } });
      await loadAuth();
      formBusy('pw-change', false);
      render();
      toast('密码已修改，其他设备上的登录已失效', 'ok');
    } catch (e) {
      formBusy('pw-change', false);
      toast(e.message, 'err');
    }
  },

  'pw-disable'() {
    const pw = ($('#pw-off') || {}).value || '';
    if (!pw) { toast('请输入当前密码', 'err'); return; }
    confirmDialog({
      title: '关闭登录保护？',
      message: '关掉之后，任何能访问这个地址的人都能<strong>直接看到你的全部持仓与盈亏</strong>。密码会被保留，随时可以再开启。',
      okText: '确认关闭',
      onOk: async () => {
        try {
          await api('/api/auth/disable', { method: 'POST', body: { password: pw } });
          closeModal();
          await loadAuth();
          render();
          toast('登录保护已关闭', 'ok');
        } catch (e) { toast(e.message, 'err'); }
      },
    });
  },

  // ---------- 导入导出 ----------
  'imp-kind'(el) { S.imp.kind = el.dataset.kind; S.imp.preview = null; render(); },
  'imp-mode'(el) { S.imp.mode = el.dataset.mode; S.imp.preview = null; render(); },

  'imp-reset'() { S.imp.csv = ''; S.imp.preview = null; S.imp.err = null; render(); },

  async 'imp-preview'() {
    const ta = $('#imp-csv');
    S.imp.csv = ta ? ta.value : '';
    if (!S.imp.csv.trim()) { toast('请先粘贴或选择 CSV 内容', 'err'); return; }
    S.imp.busy = true;
    const previewBatch=JSON.stringify([S.imp.kind,S.imp.csv,S.imp.mode]);
    render();
    try {
      const path = S.imp.kind === 'positions' ? '/api/import/positions' : '/api/import/dca';
      const body = S.imp.kind === 'positions'
        ? { csv: S.imp.csv, dryRun: true, mode: S.imp.mode }
        : { csv: S.imp.csv, dryRun: true };
      S.imp.preview = await api(path, { method: 'POST', body });
      S.imp.previewBatch=previewBatch;
      if (S.imp.preview.invalid) toast(`有 ${S.imp.preview.invalid} 行有问题，已标出`, 'err');
      else toast('校验通过，可以导入', 'ok');
    } catch (e) {
      toast(e.message, 'err');
      S.imp.preview = null;
    } finally {
      S.imp.busy = false;
      render();
    }
  },

  'imp-apply'() {
    const pv = S.imp.preview;
    if (!pv) return;
    if(S.imp.previewBatch!==JSON.stringify([S.imp.kind,S.imp.csv,S.imp.mode])){toast('导入内容已变化，请重新预览确认','err');return;}
    const csv=S.imp.csv,mode=S.imp.mode;
    const isPos = S.imp.kind === 'positions';
    confirmDialog({
      title: '确认写入数据？',
      message: isPos
        ? `将新建 <strong>${pv.newAssets}</strong> 个标的、写入 <strong>${pv.transactions}</strong> 笔买入流水${S.imp.mode === 'replace' ? '，并<strong>清空相关标的的已有流水</strong>' : ''}。`
        : `将创建 <strong>${pv.plans}</strong> 个定投计划${pv.newAssets ? `，并新建 <strong>${pv.newAssets}</strong> 个标的` : ''}。`,
      danger: false,
      okText: '确认导入',
      onOk: async () => {
        closeModal();
        S.imp.busy = true;
        render();
        try {
          const path = isPos ? '/api/import/positions' : '/api/import/dca';
          const body = isPos ? { csv, dryRun: false, mode, idempotencyKey:await positionImportBatchKey(csv,mode) } : { csv, dryRun: false };
      const r = await api(path, { method: 'POST', body });
          toast(r.replayed?'该批次已导入，没有重复写入':`导入完成：${isPos ? `${r.transactions} 笔流水` : `${r.plans} 个计划`}`, 'ok');
          S.imp.csv = '';
          S.imp.preview = null;
          await api('/api/quotes?force=1').catch(() => null);
          await loadCore({ silent: true });
          await loadAssets();
        } catch (e) {
          toast(e.message, 'err');
        } finally {
          S.imp.busy = false;
          render();
        }
      },
    });
  },

  async 'backup-download'() {
    try {
      const r = await api('/api/export/backup');
      downloadText(`资产追踪备份-${todayStr()}.json`, JSON.stringify(r, null, 2), 'application/json');
      toast('备份已下载', 'ok');
    } catch (e) { toast(e.message, 'err'); }
  },

  // ---------- 设置 ----------

  async 'set-interval'(el) {
    try {
      const saved = await api('/api/settings', { method: 'PUT', body: { quote_refresh_ms: Number(el.value) * 1000 } });
      S.settings.quote_refresh_ms = saved.quote_refresh_ms;
      toast('刷新间隔已更新', 'ok');
      render();
    } catch (e) { toast(e.message || '更新失败', 'err'); render(); }
  },

  async 'set-default-fee'(el) {
    const v = el.value.trim() === '' ? NaN : Number(el.value);
    // 后端（PUT /api/settings）只接受 0~10，前端提示要对齐，不然填 10~100 会前端放行、后端必拒
    if (!(v >= 0 && v <= 10)) { toast('费率应为 0 到 10 之间的百分数', 'err'); render(); return; }
    try {
      const saved = await api('/api/settings', { method: 'PUT', body: { dca_default_fee_rate: v } });
      S.settings.dca_default_fee_rate = saved.dca_default_fee_rate;
      toast('默认申购费率已更新', 'ok');
      render();
    } catch (e) { toast(e.message || '更新失败', 'err'); render(); }
  },

  // ---------------- 通知中心 ----------------

  /** 首页铃铛：打开通知中心模态框 */
  'settings-section'(el){S.settingsSection=el.dataset.section;render();},
  'notify-section'(el){const changed=S.notifySection!==el.dataset.section;S.notifySection=el.dataset.section;if(S.notifySection==='history')ACTIONS['notify-log-refresh']();renderModal();if(changed)fadeContent(modalRoot.querySelector('[data-notify-pane]'));},
  'notify-retry'(){return loadNotify();},
  'open-notify'() {
    S.moreOpen = false;
    render();
    openModal('notify');
    if (!S.notify||S.notify.error) loadNotify();
  },

  /** 渠道输入：同步进草稿（含密钥），保存时统一提交；后端对空值/掩码一律保留原值 */
  'notify-input'(el) {
    const [ch, key] = String(el.dataset.nt || '').split('.');
    if (!ch || !key) return;
    S.notifyDraft[ch] = S.notifyDraft[ch] || {};
    S.notifyDraft[ch][key] = el.value;
  },

  /** 渠道启用开关：立即生效（字段值原样保留，不受开关影响） */
  async 'notify-ch-toggle'(el) {
    const ch = el.dataset.ch;
    try {
      const r = await api('/api/notify/config', { method: 'PUT', body: { channels: { [ch]: { enabled: el.checked } } } });
      if (S.notify) S.notify.config = r.config;
      toast(el.checked ? '渠道已启用' : '渠道已关闭', 'ok');
    } catch (e) { toast(e.message || '保存失败', 'err'); }
    render();
  },

  /** 保存全部渠道的表单字段 */
  async 'notify-save-ch'() {
    const draft = S.notifyDraft || {};
    const pick = (ch) => {
      const out = {};
      for (const f of (S.notify?.channels || []).find((c) => c.key === ch)?.fields || []) {
        const v = draft[ch]?.[f.key];
        if (v !== undefined) out[f.key] = v;
      }
      return out;
    };
    try {
      const r = await api('/api/notify/config', {
        method: 'PUT',
        body: { channels: { telegram: pick('telegram') } },
      });
      S.notify.config = r.config;
      S.notifyDraft = {};
      toast('渠道配置已保存', 'ok');
    } catch (e) { toast(e.message || '保存失败', 'err'); }
    render();
  },

  /** 类型板块里的任意开关：整卡读取并提交（partial 状态不会串） */
  async 'notify-type'(el) {
    const type = el.dataset.ntType;
    if (!type) return;
    const card = el.closest('.card');
    if (!card) return;
    (S.notifyExpanded||=new Set()).add(type);
    const q = (sel) => card.querySelector(`[data-nt="${sel}"]`);
    const patch = {
      enabled: !!q('enabled')?.checked,
      channels: {
        telegram: q('ch-telegram') ? q('ch-telegram').checked : true,
      },
    };
    if (q('onlyFailures')) patch.onlyFailures = q('onlyFailures').checked;
    if (q('time')) patch.time = q('time').value || '20:30';
    if (q('quietMinutes')) patch.quietMinutes = num(q('quietMinutes').value, 30);
    try {
      const r = await api('/api/notify/config', { method: 'PUT', body: { types: { [type]: patch } } });
      S.notify.config = r.config;
      toast('已保存', 'ok');
    } catch (e) { toast(e.message || '保存失败', 'err'); }
    render();
  },

  /** 渠道连通性测试：真实发一条测试消息 */
  async 'notify-test'(el) {
    const ch = el.dataset.ch;
    el.disabled = true;
    const old = el.textContent;
    el.textContent = '发送中…';
    try {
      // 测试前先把手头填的草稿存上，不然「填完直接点测试」用的还是旧配置
      const draft = S.notifyDraft || {};
      const pick = (c) => {
        const out = {};
        for (const f of (S.notify?.channels || []).find((x) => x.key === c)?.fields || []) {
          const v = draft[c]?.[f.key];
          if (v !== undefined) out[f.key] = v;
        }
        return out;
      };
      await api('/api/notify/config', { method: 'PUT', body: { channels: { telegram: pick('telegram') } } });
      const r = await api('/api/notify/test', { method: 'POST', body: { channel: ch } });
      toast(r.message || '测试消息已发出', 'ok');
    } catch (e) {
      toast(e.message || '测试失败', 'err');
    } finally {
      el.disabled = false;
      el.textContent = old;
      render();
    }
  },

  /** Telegram：用 Token 拉最近对话的 Chat ID，只有一个就自动回填 */
  async 'notify-chatid'() {
    try {
      const r = await api('/api/notify/telegram/chatid', {
        method: 'POST',
        body: { botToken: S.notifyDraft?.telegram?.botToken || '' },
      });
      if (r.chats.length === 1) {
        S.notifyDraft.telegram = S.notifyDraft.telegram || {};
        S.notifyDraft.telegram.chatId = r.chats[0].id;
        toast(`已填入 Chat ID（${r.chats[0].label || '未命名对话'}）`, 'ok');
      } else {
        toast(`找到 ${r.chats.length} 个对话：${r.chats.map((c) => c.id).join('、')}，请复制填入`, 'ok');
      }
    } catch (e) {
      toast(e.message || '获取失败', 'err');
    }
    render();
  },

  async 'notify-log-refresh'() {
    try {
      const r = await api('/api/notify/log?limit=12');
      S.notifyLog = r.items || [];
    } catch (e) { toast(e.message || '刷新失败', 'err'); }
    render();
  },

  'demo-seed'() {
    confirmDialog({
      title: '载入示例数据？',
      message: '会创建 5 个标的、若干交易流水和 2 个定投计划，方便你快速看到完整效果。可以随时清空。',
      danger: false,
      okText: '载入',
      onOk: async () => {
        try {
          await api('/api/demo/seed', { method: 'POST' });
          closeModal();
          await api('/api/quotes?force=1').catch(() => null);
          await loadCore({ silent: true });
          await loadAssets();
          await loadTransactions();
          toast('示例数据已载入', 'ok');
        } catch (e) { toast(e.message, 'err'); }
      },
    });
  },

  'demo-clear'() {
    confirmDialog({
      title: '清空全部数据？',
      message: '<strong>所有标的、交易流水、定投计划都会被删除</strong>，无法撤销。建议先下载一份备份。',
      okText: '确认清空',
      onOk: async () => {
        try {
          await api('/api/demo/clear', { method: 'POST',body:{confirm:'CLEAR_ALL_DATA'} });
          closeModal();
          await loadCore({ silent: true });
          await loadAssets();
          await loadTransactions();
          toast('已清空', 'ok');
        } catch (e) { toast(e.message, 'err'); }
      },
    });
  },

  // ---------- 模态框通用 ----------
  'modal-close'() { closeModal(); },
  'modal-bg'(el, ev) { if (ev.target === el&&!['belongingForm','subscriptionForm'].includes(S.modal?.name)&&S.modal?.props?.mode!=='statement') closeModal(); },
  async 'modal-ok'() {
    const p = S.modal && S.modal.props;
    if (!p || !p.onOk) { closeModal(); return; }
    if(p.executing)return;p.executing=true;
    const button=modalRoot.querySelector('[data-act="modal-ok"]');if(button)button.disabled=true;
    try { await p.onOk(); } catch (e) { toast(e.message, 'err'); }
    finally {p.executing=false;if(button?.isConnected)button.disabled=false;}
  },
};

/** 交易流水每页条数；「加载更多」按这个步长往上加 */
const TX_PAGE = 100;

async function loadTransactions() {
  const request = ++S.txRequest;
  S.txLoading = true;
  try {
    const r = await api(`/api/transactions?limit=${S.txLimit}`);
    if (request !== S.txRequest) return;
    S.transactions = r.transactions || [];
    S.txTotal = num(r.total, S.transactions.length);
    S.txHasMore = !!r.hasMore;
    S.txErr = null;
  } catch (e) {
    if (request === S.txRequest) S.txErr = e.message || '交易流水加载失败';
  } finally {
    if (request === S.txRequest) S.txLoading = false;
  }
}

async function loadAssets() {
  try {
    const r = await api('/api/assets');
    S.assets = r.assets || [];
    S.assetsErr = null;
  } catch (e) { S.assetsErr = e.message || '标的清单加载失败'; }
}

function downloadText(filename, text, mime = 'text/csv;charset=utf-8') {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

// ---------------- 事件绑定 ----------------
/**
 * 表单控件（select / input / textarea）上的 data-act 不该在 click 时触发。
 *
 * 这就是「设置里点开行情刷新间隔，下拉框马上就关掉」的根因：
 * 点 <select data-act="set-interval"> 会命中 closest('[data-act]')（就是它自己），
 * 于是立刻执行动作 → loadCore() → render() → 整块 DOM 被换成新的，
 * 刚展开的原生下拉框随之被销毁。改为只认 change / submit 即可。
 */
function isFormControl(el) {
  return !!el && /^(SELECT|OPTION|INPUT|TEXTAREA)$/.test(el.tagName);
}

const movingDropdowns='.tl-range-menu,.mt-time-menu,.mt-settings,.mt-source-menu';
const movingDisclosures=movingDropdowns+',.advice-notifications,.advice-method,.assistant-guide details,.review-detail,.wb-calendar-market details,.wl-custom-category';
const closingDropdowns=new WeakMap();
document.addEventListener('click',event=>{
  const summary=event.composedPath().find(node=>node.tagName==='SUMMARY'),details=summary?.parentElement;
  if(!details?.matches(movingDisclosures))return;
  const panel=summary.nextElementSibling;
  const dropdown=details.matches(movingDropdowns);
  const motion=event.detail&&allowMotion();
  const closing=closingDropdowns.get(details);
  if(closing){
    const style=motion&&details.open?getComputedStyle(panel):null;
    const from=style?{opacity:Number(style.opacity),transform:style.transform}:null;
    closing.onfinish=closing.oncancel=null;
    closingDropdowns.delete(details);
    closing.cancel();
    panel.inert=false;
    if(details.open){
      event.preventDefault();
      if(from)animateUI(panel,[from,{opacity:1,transform:'none'}],{duration:150});
    }
    return;
  }
  if(!motion)return;
  const offset=details.matches('.mt-source-menu')?4:-4;
  const collapsed={opacity:0,transform:`translateY(${offset}px) scale(.98)`};
  if(details.open){
    if(!dropdown)return;
    const animation=animateExit(panel,collapsed,{duration:115});
    if(!animation)return;
    event.preventDefault();
    panel.inert=true;
    closingDropdowns.set(details,animation);
    const release=()=>{closingDropdowns.delete(details);panel.inert=false;};
    animation.onfinish=()=>{details.open=false;release();animation.oncancel=null;animation.cancel();};
    animation.oncancel=release;
    return;
  }
  requestAnimationFrame(()=>{
    if(!details.isConnected||!details.open||panel?.inert)return;
    if(dropdown)animateUI(panel,[collapsed,{opacity:1,transform:'none'}],{duration:160});
    else fadeContent(panel,{duration:160});
  });
},true);

const preloadOnIntent=event=>{
  const tab=event.target.closest?.('.wb-nav-button[data-tab]')?.dataset.tab;
  if(!tab||navigator.connection?.saveData||/2g/.test(navigator.connection?.effectiveType||''))return;
  if(tab==='market')void prepareMarketWorkspace().then(module=>module.preload()).catch(()=>{});
  if(['wallet','belongings','subscriptions'].includes(tab))void ensureWalletUI().catch(()=>{});
  if(tab==='entry')void assistantParser().catch(()=>{});
};
root.addEventListener('pointerover',preloadOnIntent,{passive:true});
root.addEventListener('focusin',preloadOnIntent);

root.addEventListener('click', (ev) => {
  if (isFormControl(ev.target)) return;
  const el = ev.target.closest('[data-act]');
  if (!el) return;
  const fn = ACTIONS[el.dataset.act];
  if (!fn) return;
  if(S.moreOpen&&el.closest('.sheet')&&!['close-more','open-more'].includes(el.dataset.act)){S.moreOpen=false;render();}
  fn(el, ev);
});

modalRoot.addEventListener('click', (ev) => {
  if (isFormControl(ev.target)) return;
  const el = ev.target.closest('[data-act]');
  if (!el) return;
  const fn = ACTIONS[el.dataset.act];
  if (!fn) return;
  fn(el, ev);
});

// 表单提交（登录页可以用回车直接提交）
root.addEventListener('submit', (ev) => {
  const form = ev.target.closest('[data-form]');
  if (!form) return;
  ev.preventDefault();
  const fn = ACTIONS[form.dataset.form];
  if (fn) fn(form, ev);
});

// 焦点离开下拉框后，把被推迟的渲染补上
root.addEventListener('focusout', () => setTimeout(flushPendingRender, 0));
root.addEventListener('toggle', ev => {
  const market = ev.target?.dataset?.calendarMarket;
  if (!['CN_FUND','US_STOCK','HK_STOCK','CRYPTO'].includes(market)) return;
  if (WB_UI.calendarOpen[market] === ev.target.open) return;
  WB_UI.calendarOpen[market] = ev.target.open;
  saveWorkbenchPrefs();
},true);
modalRoot.addEventListener('focusout', () => setTimeout(flushPendingRender, 0));

// 表单实时反馈
modalRoot.addEventListener('input', (ev) => {
  const id = ev.target.id;
  if (!S.modal) return;
  // 通知中心现在位于 modalRoot。旧代码只在 root 监听，导致 Token / Chat ID
  // 看似输入了，实际上从未写进草稿，保存与测试一直拿到空配置。
  if (S.modal.name === 'notify' && ev.target.dataset?.nt) {
    ACTIONS['notify-input'](ev.target);
  }
  if (S.modal.name === 'trade' && ['t-qty', 't-price', 't-fee', 't-date', 't-amount', 't-time', 't-fee-rate'].includes(id)) {
    // 只刷底部预览，绝不重建整个弹窗：
    // 重建后光标会跑掉，而 number 输入框**不支持** setSelectionRange（会抛异常被吞掉），
    // 光标就被顶回开头，接着敲的字符全跑到前面去了 —— 表现就是「填进去的数字是反的」。
    readTradeForm();
    const box = document.getElementById('t-preview');
    if (box) box.innerHTML = tradePreviewHTML();
  }
  // 交易弹窗的备注不影响预览，但也得写回 state —— 否则 30 秒一轮的自动刷新
  // 会拿旧值重建弹窗，把刚敲进去的备注洗掉。
  if (S.modal.name === 'trade' && id === 't-note') {
    readTradeForm();
  }
  if (S.modal.name === 'fundOrder' && id.startsWith('fo-')) S.fundOrderForm[id.slice(3)] = ev.target.value;
  // 计划弹窗同理：名称/费率/起止日期输到一半最怕被重渲染洗掉。
  // 这里只写回 state，别顺手调 p-check（它会发请求 + 重建弹窗，把光标和输入一起打断）。
  if (S.modal.name === 'plan'
    && ['p-name', 'p-fee', 'p-start', 'p-end', 'p-amount', 'p-dom'].includes(id)) {
    readPlanForm();
  }
  // 校正弹窗：份额 / 成本要实时算「校正后会变成多少」，所以边输边刷；
  // 备注和日期不影响预览，别跟着重渲染，免得把光标弄丢。
  if (S.modal.name === 'correct' && ['cr-qty', 'cr-cost'].includes(id)) {
    // 同 trade：number 框重建后光标会被顶回开头，只能局部刷预览
    readCorrectForm();
    const box = document.getElementById('cr-preview');
    if (box) box.innerHTML = correctPreviewHTML();
  } else if (S.modal.name === 'correct' && ['cr-date', 'cr-note'].includes(id)) {
    readCorrectForm();
  }
  // 改金额弹窗：不重渲染，输到一半被打断很烦
  if (S.modal.name === 'planAmount' && ['pa-from', 'pa-amount', 'pa-note'].includes(id)) {
    readPlanAmountForm();
  }
  // 新增标的弹窗：输入先写回 state —— 自动刷新 / 别处触发的 renderModal
  // 会拿旧值重建 DOM，把用户刚敲的代码或名称清空。
  if (S.modal.name === 'asset' && ['a-symbol', 'a-name', 'a-currency', 'a-category'].includes(id)) {
    if (S.assetForm) {
      if (id === 'a-symbol') S.assetForm.symbol = ev.target.value;
      else if (id === 'a-name') S.assetForm.name = ev.target.value;
      else if (id === 'a-currency') S.assetForm.currency = ev.target.value;
      else if (id === 'a-category') S.assetForm.category = ev.target.value;
    }
  }
});

modalRoot.addEventListener('change', async (ev) => {
  const id = ev.target.id;
  if (!S.modal) return;
  if (S.modal.name === 'asset' && S.assetForm && id === 'a-category') S.assetForm.category = ev.target.value;
  if (S.modal.name === 'notify') {
    const act = ev.target.dataset?.act;
    if (act && ACTIONS[act]) await ACTIONS[act](ev.target, ev);
    return;
  }
  if (S.modal.name === 'trade') {
    if(id==='t-auto-confirm'){readTradeForm();const box=document.getElementById('t-preview');if(box)box.innerHTML=tradePreviewHTML();return;}
    if (id === 't-deducted' || id === 't-wallet') { readTradeForm();const box=document.getElementById('t-preview');if(box)box.innerHTML=tradePreviewHTML();return; }
    if (id === 't-warning-ack') { S.trade.confirmWarnings = !!ev.target.checked; return; }
    if (id === 't-asset') {
      const previousAsset = S.trade.assetId;
      readTradeForm();
      const pos = S.positions.find((p) => p.assetId === Number(S.trade.assetId));
      if (previousAsset!==S.trade.assetId && !S.trade.fromEntry) {
        S.trade.entryMode=pos?.market==='CN_FUND'&&S.trade.type==='BUY'?'amount':'confirmed';
        S.trade.requestId=globalThis.crypto?.randomUUID?.() || `fund-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        S.trade.applicationTime ||= new Date().toLocaleTimeString('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit'});
        S.trade.feeRate ??= String(S.settings.dca_default_fee_rate??'0');
      }
      if (pos && !pos.priceMissing && !S.trade.price && !S.trade.fromEntry) S.trade.price = String(pos.price);
      renderModal();
    }
  }
  if (S.modal.name === 'plan' && id === 'p-asset') {
    readPlanForm();
    renderModal();
    ACTIONS['p-check']();
  }
  // 改开始日期 / 金额 / 结束日期后，重新预检会补录几期
  if (S.modal.name === 'plan' && ['p-start', 'p-amount', 'p-end', 'p-dom'].includes(id)) {
    readPlanForm();
    ACTIONS['p-check']();
  }
});

// 导入页面的文件选择
root.addEventListener('change', async (ev) => {
  if (ev.target.dataset?.entry && S.entry.result) { S.entry.result.draft[ev.target.dataset.entry]=ev.target.value; S.entry.err=''; }
  if(ev.target.dataset?.entry==='planId'&&S.entry.result?.quotaScope==='single'){
    S.entry.result.proposal=null;S.entry.result.quota=null;document.activeElement?.blur?.();render();return;
  }
  if (ev.target.id === 'imp-file') {
    const file = ev.target.files && ev.target.files[0];
    if (!file) return;
    S.imp.csv = await file.text();
    S.imp.preview = null;
    render();
  }
  if (ev.target.id === 'restore-file') {
    const file = ev.target.files && ev.target.files[0];
    if (!file) return;
    const text = await file.text();
    // 备份文件里本来就有导出时间，显示出来用户才能确认自己选对了哪一份
    let backupAt = '—';
    try {
      const p = JSON.parse(text);
      if (p && p.exportedAt) {
        backupAt = `${String(p.exportedAt).slice(0, 16).replace('T', ' ')}（${relTime(p.exportedAt)}）`;
      }
    } catch { /* 不是 JSON 就交给后面的报错分支 */ }
    confirmDialog({
      title: '从备份恢复？',
      message: `备份时间：${esc(backupAt)}。恢复会<strong>覆盖当前全部数据</strong>，请确认这是你想要的那份备份。`,
      okText: '确认覆盖恢复',
      onOk: async () => {
        try {
          const payload = JSON.parse(text);
          await api('/api/restore', { method: 'POST', body: { backup: payload } });
          closeModal();
          toast('恢复完成', 'ok');
          await loadCore({ silent: true });
          await loadAssets();
          await loadTransactions();
        } catch (e) { toast(`恢复失败：${e.message}`, 'err'); }
      },
    });
  }
});

// 登录框输入时同步进状态，免得重渲染把已输入的内容洗掉
root.addEventListener('input', (ev) => {
  if (ev.target.id === 'terminal-command') S.terminalCommand=ev.target.value;
  if (ev.target.id === 'budget-limit') S.budget.draft=ev.target.value;
  if (ev.target.id === 'entry-text') S.entry.text=ev.target.value;
  if (ev.target.dataset?.entry && S.entry.result) { S.entry.result.draft[ev.target.dataset.entry]=ev.target.value; S.entry.err=''; }
  if(ev.target.dataset?.entry==='planId'&&S.entry.result?.quotaScope==='single'){S.entry.result.proposal=null;S.entry.result.quota=null;}
  if (ev.target.id === 'lg-pw') S.login.password = ev.target.value;
  // 导入页手动粘贴/输入也同步进状态 —— 否则 30 秒一轮的自动刷新
  // render() 会用旧的 S.imp.csv 重画 textarea，把正在输入的内容洗掉
  if (ev.target.id === 'imp-csv') S.imp.csv = ev.target.value;
  // 通知中心的渠道字段同理：先记草稿再等「保存」
  if (ev.target.dataset && ev.target.dataset.nt) ACTIONS['notify-input'](ev.target);
});

root.addEventListener('change', (ev) => {
  // 登录页的「记住我」只是个勾选框，不需要请求，同步进状态即可
  if (ev.target.id === 'lg-remember') { S.login.remember = !!ev.target.checked; return; }
  const act = ev.target.dataset && ev.target.dataset.act;
  if (act && ACTIONS[act]) ACTIONS[act](ev.target, ev);
});

// 键盘：Esc 关闭模态框
document.addEventListener('keydown', (ev) => {
  if(ev.altKey&&/^[0-9]$/.test(ev.key)&&!S.modal&&!/^(INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName)){const tabs=['overview','positions','market','plans','trades','pending','advice','entry','review','wallet'];ev.preventDefault();ACTIONS.tab({dataset:{tab:ev.key==='0'?'wallet':tabs[Number(ev.key)-1]}});return;}
  if(ev.key==='/'&&!S.modal&&!/^(INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName)&&!ev.target.isContentEditable){const command=document.getElementById('terminal-command');if(command){ev.preventDefault();command.focus();}return;}
  if(ev.key==='Enter'&&(ev.ctrlKey||ev.metaKey)&&ev.target.id==='entry-text'&&!S.modal){ev.preventDefault();ev.target.closest('form')?.requestSubmit();return;}
  if (ev.key === 'Tab' && S.modal) {
    const buttons = [...modalRoot.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]')].filter(el => el.getClientRects().length);
    const first = buttons[0], last = buttons[buttons.length - 1];
    if (first && ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
    else if (last && !ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
  }
  if (ev.key !== 'Escape') return;
  if (S.modal) { if(!['belongingForm','subscriptionForm'].includes(S.modal.name))closeModal(); return; }
  // 手机端「更多」面板也要能按 Esc 关掉，跟点遮罩一个效果
  if (S.moreOpen) { S.moreOpen = false; render(); }
});

// ------------------------------------------------------------
//  启动
// ------------------------------------------------------------
async function loadAuth({dashboard=false}={}) {
  let response;
  try {
    response=await api('/api/auth/status'+(dashboard?'?dashboard=1':''));
    if(typeof response?.enabled!=='boolean'||typeof response.authenticated!=='boolean')throw Error('登录状态无效');
  } catch {
    // A network failure is not evidence that authentication is disabled.
    S.auth={enabled:true,authenticated:false,statusError:true,rememberDays:30};
    return null;
  }
  const {dashboard:initial,...auth}=response;
  S.auth=auth;
  if(!initial)return null;
  try{applyDashboard(initial);return initial;}
  catch{return null;}
}

let pollingStarted = false, lastAutoRefresh = 0;
function startQuotePolling() {
  if (pollingStarted) return;
  pollingStarted = true;
  const tick = () => {
    if (document.hidden || !navigator.onLine || S.refreshing || (S.auth?.enabled && !S.auth.authenticated)) return;
    if (['wallet','belongings','subscriptions','settings'].includes(S.tab)) return;
    const configured = Number(S.settings.quote_refresh_ms) || 30000;
    const hasCrypto=S.positions.some(position=>position.market==='CRYPTO'&&position.hasPosition);
    if (Date.now() - lastAutoRefresh < (hasCrypto?15000:Math.max(30000, configured))) return;
    refreshQuotes(false);
  };
  setInterval(tick, 5000);
  const resume = () => { if (!document.hidden) { lastAutoRefresh = 0; tick(); } };
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('online', resume);
}

function loadVersionIfMissing() {
  if(!S.version)api('/api/version/latest',{signal:AbortSignal.timeout(8000)}).then(v=>{S.version=v;}).catch(()=>{});
}

async function boot() {
  applyMotionPref();
  setStartupProgress(25,'页面资源已就绪，正在检查登录');
  const initial=await loadAuth({dashboard:true});
  if(S.auth.enabled&&!S.auth.authenticated){
    S.booted=true;
    render();
    loadVersionIfMissing();
    return;
  }

  // Once authenticated, the curve and a needed dashboard fallback can run in parallel.
  setStartupProgress(initial?88:55,initial?'首屏账本已就绪':'已登录，正在读取首屏账本');
  S.loading=true;
  if(S.tab==='overview')void loadCurve();
  if(!initial)await loadCore({silent:true,renderNow:false});
  S.booted=true;S.loading=false;
  render();
  loadVersionIfMissing();
  if(typeof location!=='undefined'&&location.hash==='#changelog')openModal('changelog');
  startQuotePolling();
}

// ------------------------------------------------------------
//  调试 / 自动化把手
// ------------------------------------------------------------
/**
 * `app.js` 是 ES module，顶层绑定**不在** window 上，
 * 所以浏览器控制台、以及无头浏览器（CDP Runtime.evaluate）都够不着 S / render。
 * 这里显式开一个把手，方便：
 *   - 控制台里直接看状态：`__tracker.state.positions`
 *   - 自动化截图时切状态：`__tracker.state.auth = {...}; __tracker.render()`
 * 只暴露界面状态与渲染入口 —— 不涉及任何口令（登录后内存里也不留密码/哈希）。
 */
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => render());
  window.addEventListener('offline', () => render());
  if (['localhost','127.0.0.1'].includes(window.location?.hostname) || window.__UI_PREVIEW_READONLY__) window.__tracker = {
    state: S,
    render,
    renderModal,
    openModal,
    closeModal,
    actions: ACTIONS,
    loadCore,
    loadTransactions,
    loadCurve,
  };
}

// PWA：注册 Service Worker（网络优先、离线兜底）。注册失败不影响正常使用。
if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && !window.__UI_PREVIEW_LOCAL__ && !window.__UI_PREVIEW_READONLY__) {
  navigator.serviceWorker.register('./sw.js').catch(() => { /* 非安全上下文或 HTTP 时静默跳过 */ });
}
const walletDayRequests=new WeakMap();
document.addEventListener('wallet-day-select',async event=>{
  const date=event.detail?.date,wallet=S.wallet;
  const detail=event.target.closest('.wl-page')?.querySelector('[data-wallet-day-detail]');
  if(!date||!wallet||!detail||detail.dataset.date===date)return;
  walletDayRequests.get(detail)?.abort();
  const request=new AbortController();
  const timeout=setTimeout(()=>request.abort(new DOMException('请求超时','TimeoutError')),15000);
  walletDayRequests.set(detail,request);
  detail.dataset.date=date;
  detail.setAttribute('aria-busy','true');
  const isCurrent=()=>detail.isConnected&&walletDayRequests.get(detail)===request;
  try{
    const data=await api('/api/wallet/day?date='+encodeURIComponent(date),{signal:request.signal});
    if(isCurrent())detail.innerHTML=walletUI.renderWalletDay(wallet,data);
  }catch(error){
    if(isCurrent()){detail.dataset.date='';detail.textContent=error.message;}
  }finally{
    clearTimeout(timeout);
    if(isCurrent())detail.removeAttribute('aria-busy');
    if(walletDayRequests.get(detail)===request)walletDayRequests.delete(detail);
  }
});
document.addEventListener('input',ev=>{if(ev.target.matches?.('[data-wallet-category-search]')&&walletUI&&S.wallet)walletUI.searchWalletCategory(ev.target.form,S.wallet,ev.target.value);});
document.addEventListener('change',ev=>{
  if (ev.target.id==='wl-entry-account') delete ev.target.dataset.canteenDefault;
  if(ev.target.matches?.('[data-wallet-link-mode]')){const f=ev.target.form;f.elements.accountId.disabled=f.elements.mode.value==='unlinked';f.elements.accountId.required=f.elements.mode.value!=='unlinked';}
  if(ev.target.matches?.('[data-belonging-category]')){const panel=ev.target.form.querySelector('[data-belonging-car]');if(panel)panel.hidden=ev.target.value!=='vehicle';}
  if(ev.target.id==='wl-benefit-type'){const wrap=ev.target.form.querySelector('[data-benefit-employer]');if(wrap)wrap.hidden=['medical','pension'].includes(ev.target.value);}
  if(ev.target.matches?.('[data-wallet-benefit-mode]')){const account=ev.target.form.elements.accountId;account.disabled=ev.target.value!=='ACCOUNT';account.required=ev.target.value==='ACCOUNT';}
  if(ev.target.matches?.('[data-wallet-kind],[data-wallet-category-group],[data-wallet-category-sub]')){
    const form=ev.target.form,kindChanged=ev.target.matches('[data-wallet-kind]');
    if(walletUI&&S.wallet)walletUI.updateWalletCategoryForm(form,S.wallet,{kindChanged,subChanged:ev.target.matches('[data-wallet-category-sub]')});
    if (kindChanged) {
      const account=form.elements.accountId, credit=account?.querySelector('option[value="huabei"]');
      if (credit) { credit.disabled=form.elements.kind.value==='INCOME'; if(credit.disabled&&account.value==='huabei')account.value=''; }
    }
  }
  if(ev.target.matches?.('[data-wallet-category-leaf]')){
    const form=ev.target.form,preview=form.querySelector('[data-wallet-category-preview]');
    const account=form.elements.accountId;
    if (ev.target.value==='canteen' && !account.value) {
      const card = S.wallet?.accounts?.list.find(a=>a.id==='canteen');
      account.value=card?.initialized?'canteen':'pending';
      account.dataset.canteenDefault=account.value;
    } else if (ev.target.value!=='canteen' && account.value===account.dataset.canteenDefault) {
      account.value='';
      delete account.dataset.canteenDefault;
    }
    if(preview&&walletUI)preview.textContent=walletUI.walletCategoryPath(S.wallet,{kind:form.elements.kind.value,category:ev.target.value});
  }
  if(ev.target.matches?.('[data-wallet-month]')&&/^\d{4}-(0[1-9]|1[0-2])$/.test(ev.target.value)&&ev.target.value<=walletTodayMonth()){
    S.walletMonth=ev.target.value;S.walletOffset=0;walletTask=null;mountWalletWorkspace({force:true});
  }
});

modalRoot.addEventListener('submit',ev=>{
  const form=ev.target.closest('[data-form]');
  if(!form||!['wallet-add','wallet-account-save','wallet-debt-add','wallet-repay-save','wallet-balance-save','wallet-transfer-save','wallet-huabei-save','wallet-benefit-save','wallet-benefit-edit-save','wallet-benefit-balance-save','belonging-save','sub-save','finance-statement-preview','finance-statement-commit','finance-return-date'].includes(form.dataset.form))return;
  ev.preventDefault();ACTIONS[form.dataset.form]?.(form,ev);
});

boot();
