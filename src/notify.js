import {fundDcaSuspension} from './fund-holiday-notices.js';
import {dueSubscriptionReminders,markSubscriptionReminders,advanceAutomaticSubscriptions} from './subscriptions.js';
// ============================================================
//  通知中心
//    · 渠道：Telegram Bot
//    · 每个通知类型独立开关（设置页逐板块调节）
//    · 发送失败只记日志、绝不影响主流程（定投记账 / 行情刷新照常跑）
//
//  配置存 settings 表的 notify_config（JSON）：
//    { channels: { telegram: {...} },
//      types:    { <type>: { enabled, channels: { telegram }, ... } } }
//  Bot Token / Access Token 在任何对外接口里都只以「尾 4 位掩码」出现。
// ============================================================

import { get, all, run, getSettings, setSetting } from './db.js';
import { num, round, nowIso, toBeijingDateStr } from './util.js';
import { computeOverview, computePositions } from './accounting.js';
import { QDII_QUOTA_FUNDS, refreshNasdaqQuotaSnapshot, previousQuotaSnapshot, quotaReportContext } from './fund-quota.js';
import { noticeCard, noticeDetails } from './notification-layout.js';

// API 域名可以用环境变量覆盖 —— 自测时指向本地 mock 服务
export const TELEGRAM_API_BASE = process.env.TELEGRAM_API_BASE || 'https://api.telegram.org';

// ------------------------------------------------------------
//  通知类型
// ------------------------------------------------------------

/**
 * 每个类型就是一个独立的设置板块：
 *   enabled            该类型总开关
 *   channels.{ch}      该类型是否通过 Telegram 发送
 *   其余字段为该类型特有的可调项
 */
export const NOTIFY_TYPES = {
  subscription_due:{label:"订阅到期与扣费",desc:"在每项订阅设置的提前天数内提醒；自动续费会注明预计扣费金额与日期。",defaults:{enabled:true,channels:{telegram:true}}},
  wallet_spending:{label:'每日支出日报',desc:'每天北京时间21:00推送当天花费总额、笔数及主要支出；不含借还本金。',defaults:{enabled:true,channels:{telegram:true},time:'21:00'}},
  advice_daily: {
    label:'基金与股票加仓机会',
    desc:'北京时间14:30，有可分批或小额试探信号才推送；使用最新已收盘日线，A股依据上一交易日收盘。申购休市日不提示场外基金。同一组每日仅一次，没有信号静默。',
    defaults:{enabled:true,channels:{telegram:true}},
  },
  advice_crypto: {
    label:'加密货币加仓机会',
    desc:'每小时自动分析：日线筛选位置与风险，已收盘小时线确认企稳；新信号形成后立即推送。持续信号不重复，消失后再次形成才再提醒，没有信号静默。',
    defaults:{enabled:true,channels:{telegram:true}},
  },
  dca_result: {
    label: '定投执行结果',
    desc: '每期自动记账后推送：成交价、份额、手续费；失败 / 跳过也会如实说明原因。',
    defaults: { enabled: true, channels: { telegram: true }, onlyFailures: false },
  },
  dca_confirm: {
    label: '定投待手动确认',
    desc: '「提醒确认」模式的计划到期后推送提醒，点开网站确认记账。',
    defaults: { enabled: true, channels: { telegram: true } },
  },
  settle_done: {
    label: '申购份额到账',
    desc: '「待确认」的定投期次拿到当日净值、份额算出来并落账时推送。',
    defaults: { enabled: true, channels: { telegram: true } },
  },
  daily_digest: {
    label: '每日持仓汇总',
    desc: '每天固定时间推送一次总资产与今日盈亏；服务器当时没开机的话，开机后会补发一次。',
    defaults: { enabled: false, channels: { telegram: true }, time: '20:30' },
  },
  position_move: {
    label: '个人持仓大幅异动',
    desc: '任一实际持仓当日涨跌达到阈值就即时推送；同一标的同一方向每天只提醒一次。',
    defaults: { enabled: true, channels: { telegram: true }, thresholdPct: 5 },
  },
  portfolio_move: {
    label: '组合整体大幅异动',
    desc: '全部持仓合计的今日涨跌达到阈值时提醒，适合发现不是单个标的造成的组合风险。',
    defaults: { enabled: false, channels: { telegram: true }, thresholdPct: 3 },
  },
  nasdaq_quota: {
    label: 'QDII基金申购额度日报',
    desc: '按北京时间推送 20 只场外基金额度和变化，含纳斯达克100、摩根标普500人民币A（017641）、嘉实美国成长人民币（000043）；15:00 起为明日额度参考（最新状态，非已确认明日额度），此前为当日状态。变化项用 🔴 标记。',
    defaults: { enabled: true, channels: { telegram: true }, time: '08:00' },
  },
  quota_strategy: {
    label: '申购额度与定投策略变化提醒',
    desc: '仅在每日额度日报获取数据时统一核对运行中的人民币场外基金定投，不再每小时检查。日报需启用，手动补发不额外触发。暂停、限额与下期金额不一致时提醒；涨额只提示原计划可继续。不自动改计划，同一状态不重复通知，获取失败不当成额度为0。',
    defaults: { enabled:true, channels:{ telegram:true } },
  },
  quote_error: {
    label: '行情数据源异常',
    desc: '某一路行情抓不到了才推送，同一市场一段时间内不重复打扰。',
    defaults: { enabled: false, channels: { telegram: true }, quietMinutes: 30 },
  },
  auth_alert: {
    label: '登录保护告警',
    desc: '有人连续输错密码触发锁定时推送 —— 收不到这条就说明没人碰你的密码。',
    defaults: { enabled: true, channels: { telegram: true } },
  },
};

/** 渠道元数据：设置页渲染与校验都用它；optional 字段留空也算配置齐备 */
export const NOTIFY_CHANNELS = {
  telegram: {
    label: 'Telegram',
    fields: [
      { key: 'botToken', label: 'Bot Token', secret: true, placeholder: '123456:ABC-DEF…（@BotFather 申请）' },
      { key: 'chatId', label: 'Chat ID', secret: false, placeholder: '和机器人对话后点「获取 Chat ID」自动填入' },
    ],
  },
};

const DEFAULT_CONFIG = {
  channels: {
    telegram: { enabled: false, botToken: '', chatId: '' },
  },
  types: Object.fromEntries(Object.entries(NOTIFY_TYPES).map(([k, t]) => [k, structuredClone(t.defaults)])),
};

// ------------------------------------------------------------
//  配置读写
// ------------------------------------------------------------

/** 合并默认值 + 清洗（未知字段丢弃、类型纠正），返回完整配置 */
export function normalizeConfig(raw) {
  const cfg = structuredClone(DEFAULT_CONFIG);
  if (!raw || typeof raw !== 'object') return cfg;
  for (const ch of Object.keys(cfg.channels)) {
    const src = raw.channels && raw.channels[ch];
    if (!src || typeof src !== 'object') continue;
    for (const f of NOTIFY_CHANNELS[ch].fields) {
      if (src[f.key] !== undefined && src[f.key] !== null) cfg.channels[ch][f.key] = String(src[f.key]).trim();
    }
    cfg.channels[ch].enabled = !!src.enabled;
  }
  for (const key of Object.keys(cfg.types)) {
    const src = raw.types && raw.types[key];
    if (!src || typeof src !== 'object') continue;
    const dst = cfg.types[key];
    dst.enabled = !!src.enabled;
    for (const ch of Object.keys(dst.channels)) {
      if (src.channels && src.channels[ch] !== undefined) dst.channels[ch] = !!src.channels[ch];
    }
    if ((key === 'daily_digest' || key === 'nasdaq_quota' || key === 'wallet_spending') && src.time !== undefined) {
      dst.time = normalizeHm(src.time) || DEFAULT_CONFIG.types[key].time;
    }
    if (key === 'quote_error' && src.quietMinutes !== undefined) {
      const n = Math.trunc(num(src.quietMinutes, 30));
      dst.quietMinutes = Math.min(1440, Math.max(5, Number.isFinite(n) ? n : 30));
    }
    if (key === 'dca_result' && src.onlyFailures !== undefined) dst.onlyFailures = !!src.onlyFailures;
    if ((key === 'position_move' || key === 'portfolio_move') && src.thresholdPct !== undefined) {
      const n = num(src.thresholdPct, DEFAULT_CONFIG.types[key].thresholdPct);
      dst.thresholdPct = Math.min(50, Math.max(0.5, Number.isFinite(n) ? n : DEFAULT_CONFIG.types[key].thresholdPct));
    }
  }
  return cfg;
}

/** 'H:m' / 'HH:mm' → 'HH:mm'；不合法返回 null */
function normalizeHm(v) {
  const m = /^(\d{1,2}):(\d{1,2})$/.exec(String(v ?? '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function readConfig() {
  const stored = String(getSettings().notify_config || '');
  const raw = safeParse(stored);
  const clean = normalizeConfig(raw);
  // Retired third-bot QQ credentials must not survive in saved notification settings.
  const retiredChannels = ['wechat', 'qq'];
  const hadRetiredChannel = retiredChannels.some(channel =>
    Object.hasOwn(raw?.channels || {}, channel) ||
    Object.values(raw?.types || {}).some(t => Object.hasOwn(t?.channels || {}, channel)));
  if (hadRetiredChannel || Object.hasOwn(raw?.types || {},'life_reminder')) {
    setSetting('notify_config', JSON.stringify(clean));
  }
  if (hadRetiredChannel) run("DELETE FROM notify_log WHERE channel = 'qq'");
  return clean;
}

/** 当前完整配置（未脱敏，仅服务端内部使用；对外一律走 maskConfig） */
export function getNotifyConfig() {
  return readConfig();
}

function safeParse(s) {
  try { return JSON.parse(String(s || '')) || {}; } catch { return {}; }
}

/** 深合并 patch 到现有配置并落库，返回归一化后的完整配置 */
export function saveNotifyConfig(patch) {
  const cfg = readConfig();
  if (patch && typeof patch === 'object') {
    if (patch.channels && typeof patch.channels === 'object') {
      for (const ch of Object.keys(cfg.channels)) {
        const p = patch.channels[ch];
        if (!p || typeof p !== 'object') continue;
        for (const f of NOTIFY_CHANNELS[ch].fields) {
          // 密钥字段：不传 / 传空 = 保留原值（接口层已做掩码，前端只在用户输入了新值时才提交）
          if (p[f.key] !== undefined && p[f.key] !== null) cfg.channels[ch][f.key] = String(p[f.key]).trim();
        }
        if (p.enabled !== undefined) cfg.channels[ch].enabled = !!p.enabled;
      }
    }
    if (patch.types && typeof patch.types === 'object') {
      for (const key of Object.keys(cfg.types)) {
        const p = patch.types[key];
        if (!p || typeof p !== 'object') continue;
        // 类型特有可调项走白名单清洗，未知字段不会混进配置
        cfg.types[key] = normalizeTypeExtra(key, { ...cfg.types[key], ...p });
      }
    }
  }
  const out = normalizeConfig(cfg);
  setSetting('notify_config', JSON.stringify(out));
  return out;
}

/** 类型特有字段的白名单清洗（与 normalizeConfig 保持同一套规则） */
function normalizeTypeExtra(key, t) {
  const base = structuredClone(NOTIFY_TYPES[key].defaults);
  base.enabled = !!t.enabled;
  for (const ch of Object.keys(base.channels)) {
    if (t.channels && t.channels[ch] !== undefined) base.channels[ch] = !!t.channels[ch];
  }
  if (['daily_digest','nasdaq_quota','wallet_spending'].includes(key)) {
    base.time = normalizeHm(t.time) || base.time;
  }
  if (key === 'quote_error') {
    const n = Math.trunc(num(t.quietMinutes, base.quietMinutes));
    base.quietMinutes = Math.min(1440, Math.max(5, Number.isFinite(n) ? n : base.quietMinutes));
  }
  if (key === 'dca_result') base.onlyFailures = !!t.onlyFailures;
  if (key === 'position_move' || key === 'portfolio_move') {
    const n = num(t.thresholdPct, base.thresholdPct);
    base.thresholdPct = Math.min(50, Math.max(0.5, Number.isFinite(n) ? n : base.thresholdPct));
  }
  return base;
}

/** 密钥只留尾 4 位 —— 所有对外接口都走这一份 */
export function maskConfig(cfg) {
  const out = JSON.parse(JSON.stringify(cfg));
  for (const ch of Object.keys(out.channels)) {
    for (const f of NOTIFY_CHANNELS[ch].fields) {
      if (!f.secret) continue;
      const v = String(out.channels[ch][f.key] || '');
      out.channels[ch][f.key] = v ? `••••${v.slice(-4)}` : '';
      out.channels[ch][`${f.key}Set`] = v.length > 0;
    }
  }
  return out;
}

/** 渠道必填字段是否齐全（齐了才有资格发送；optional 字段留空不算缺） */
export function channelReady(cfg, ch) {
  const c = cfg.channels[ch];
  if (!c || !c.enabled) return false;
  return NOTIFY_CHANNELS[ch].fields.every((f) => f.optional || String(c[f.key] || '').trim() !== '');
}

/** 某通知类型此刻应该发到哪些渠道 */
export function targetsFor(cfg, type) {
  const t = cfg.types[type];
  if (!t || !t.enabled) return [];
  return Object.keys(NOTIFY_CHANNELS).filter((ch) => t.channels[ch] && channelReady(cfg, ch));
}

// ------------------------------------------------------------
//  消息格式化
// ------------------------------------------------------------

const escHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Telegram 文本：HTML（标题加粗），行内字符要转义 */
export function formatTelegram(title, lines = [], footer = '') {
  const body = lines.map((l) => escHtml(l)).join('\n');
  const tail = footer ? `\n\n${escHtml(footer)}` : '';
  return `<b>${escHtml(title)}</b>${body ? `\n${body}` : ''}${tail}`;
}

// ------------------------------------------------------------
//  渠道发送器
// ------------------------------------------------------------

async function postJson(url, payload, timeoutMs = 15000, headers = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = null; }
    if (!res.ok) throw new Error(`HTTP ${res.status}${json?.description ? `：${json.description}` : ''}${json?.message ? `：${json.message}` : ''}`);
    return json;
  } finally {
    clearTimeout(timer);
  }
}

async function sendTelegram(ch, title, lines, footer, telegramHtml = '') {
  if (!ch.botToken || !ch.chatId) throw new Error('Telegram 未配置 Bot Token / Chat ID');
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(ch.botToken)) throw new Error('Bot Token 格式不正确，请完整复制 @BotFather 提供的 Token');
  const json = await postJson(
    `${TELEGRAM_API_BASE}/bot${ch.botToken}/sendMessage`,
    { chat_id: ch.chatId, text: telegramHtml || formatTelegram(title, lines, footer), parse_mode: 'HTML', disable_web_page_preview: true },
  );
  if (!json || json.ok !== true) throw new Error(`Telegram 错误 ${json?.error_code || ''}：${json?.description || '无有效发送回执'}`);
  return json;
}

// 测试时可以替换发送器（selftest 用，不碰网络）
const transports = {
  telegram: sendTelegram,
};
export function setTransportsForTests(map) {
  for (const [k, fn] of Object.entries(map || {})) {
    if (k in transports) transports[k] = fn;
  }
}

// ------------------------------------------------------------
//  发送日志
// ------------------------------------------------------------

function logSend(type, channel, ok, detail, title) {
  try {
    run(
      'INSERT INTO notify_log (created_at, type, channel, ok, detail, title) VALUES (?,?,?,?,?,?)',
      nowIso(), type, channel, ok ? 1 : 0, String(detail || '').slice(0, 300), String(title || '').slice(0, 120),
    );
    // 日志只留最近 500 条，防膨胀
    run('DELETE FROM notify_log WHERE id NOT IN (SELECT id FROM notify_log ORDER BY id DESC LIMIT 500)');
  } catch { /* 表还没建好等场景不碍主流程 */ }
}

/** 最近发送记录（设置页展示） */
export function notifyLog(limit = 30) {
  const n = Math.min(Math.max(Math.trunc(Number(limit) || 30), 1), 100);
  return all("SELECT * FROM notify_log WHERE type<>'life_reminder' ORDER BY id DESC LIMIT ?", n)
    .map((r) => ({
      id: r.id,
      createdAt: r.created_at,
      type: r.type,
      typeLabel: NOTIFY_TYPES[r.type]?.label || r.type,
      channel: r.channel,
      channelLabel: NOTIFY_CHANNELS[r.channel]?.label || r.channel,
      ok: !!r.ok,
      pending: false,
      detail: r.detail || '',
      title: r.title || '',
    }));
}

// ------------------------------------------------------------
//  统一入口
// ------------------------------------------------------------

/**
 * 发一条通知。绝不抛错 —— 通知挂了不能影响记账主流程。
 * @param {string} type  NOTIFY_TYPES 里的 key
 * @param {{title:string, lines?:string[], footer?:string, telegramHtml?:string}} payload
 */
export async function notify(type, { title, lines = [], footer = '', telegramHtml = '' } = {}) {
  const cfg = readConfig();
  const targets = targetsFor(cfg, type);
  if (!targets.length || !title) return { sent: [], skipped: true };
  const out = [];
  for (const ch of targets) {
    try {
      await transports[ch](cfg.channels[ch], title, lines, footer, telegramHtml, type);
      logSend(type, ch, true, '已发送', title);
      out.push({ channel: ch, ok: true });
    } catch (e) {
      logSend(type, ch, false, e.message || String(e), title);
      out.push({ channel: ch, ok: false, error: e.message || String(e) });
    }
  }
  return { sent: out.filter((x) => x.ok).map((x) => x.channel), results: out };
}

/** 测试某个渠道的连通性（设置页「测试发送」按钮） */
export async function testChannel(ch) {
  if (!NOTIFY_CHANNELS[ch]) throw new Error(`未知渠道：${ch}`);
  const cfg = readConfig();
  const probe = { ...cfg.channels[ch], enabled: true };
  try {
    await transports[ch](probe, '测试通知 ✅', [
      '渠道配置成功，这条是测试消息。',
      `站点时间 ${toBeijingDateStr()}（北京时间）`,
    ]);
    logSend('test', ch, true, '测试发送成功', '测试通知');
    return { ok: true, message: `测试消息已发出，请到 ${NOTIFY_CHANNELS[ch].label} 查收` };
  } catch (e) {
    logSend('test', ch, false, e.message || String(e), '测试通知');
    return { ok: false, message: e.message || String(e) };
  }
}

/** 用 Bot Token 拿最近和机器人对话的 Chat ID（设置页一键填充） */
export async function telegramChatIds(botToken) {
  const token = String(botToken || '').trim() || readConfig().channels.telegram.botToken;
  if (!token) throw new Error('请先填写 Bot Token');
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(token)) throw new Error('Bot Token 格式不正确，请完整复制 @BotFather 提供的 Token');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  let json;
  try {
    const res = await fetch(`${TELEGRAM_API_BASE}/bot${token}/getUpdates?limit=20`, { signal: ctrl.signal });
    json = await res.json().catch(() => null);
  } finally {
    clearTimeout(timer);
  }
  if (!json || json.ok === false) {
    throw new Error(`getUpdates 失败 ${json?.error_code ?? ''}：${json?.description || 'Token 无效或网络不通'}`);
  }
  const seen = new Map();
  for (const u of json.result || []) {
    const m = u.message || u.edited_message || u.channel_post;
    const chat = m && m.chat;
    if (chat && chat.id !== undefined) {
      const label = [chat.first_name, chat.last_name, chat.title].filter(Boolean).join(' ') || chat.username || '';
      seen.set(String(chat.id), label);
    }
  }
  if (!seen.size) throw new Error('还没有对话记录：先在 Telegram 里给你的机器人发一条消息，再点「获取 Chat ID」');
  return [...seen.entries()].map(([id, label]) => ({ id, label }));
}

// ------------------------------------------------------------
//  各业务接入点
// ------------------------------------------------------------

/** 定投一轮跑完后的汇总通知（runDuePlans 末尾调用） */
let settlementJob = Promise.resolve();
function processSettlements(events) {
  const job = settlementJob.catch(()=>{}).then(async()=>{
    const cfg=readConfig();
    if (!targetsFor(cfg,'settle_done').length) return;
    const raw=getSettings().notify_settle_pending || '{}';
    let pending;
    try { pending=JSON.parse(raw); } catch { pending={}; }
    if (!pending || Array.isArray(pending) || typeof pending!=='object') pending={};
    for (const e of events) if (Number.isSafeInteger(e.transactionId) && e.transactionId>0) pending[e.transactionId]={planName:e.planName,date:e.date};
    const today=toBeijingDateStr(),confirmed=[];
    for (const [id,e] of Object.entries(pending)) {
      const t=get("SELECT settle_date,quantity,price FROM transactions WHERE id=? AND type='BUY'",Number(id));
      if (!t) {delete pending[id];continue;}
      if (t.settle_date && t.settle_date<=today) confirmed.push({...e,id,quantity:t.quantity,price:t.price});
    }
    if (confirmed.length) {
      const lines=confirmed.slice(0,6).map(e=>`${e.planName} · ${e.date}：${e.quantity} 份 @ ${e.price}`);
      if (confirmed.length>6) lines.push(`…等共 ${confirmed.length} 期`);
      const result=await notify('settle_done',{title:'申购份额已到账',lines,footer:'份额已计入持仓，可在「待确认」页核对',
        telegramHtml:noticeCard({title:'✅ 申购份额已到账',lead:`${confirmed.length} 期已确认并计入持仓`,
          metrics:confirmed.slice(0,6).map(e=>[`${e.planName} · ${e.date}`,`${e.quantity} 份 · 净值 ${e.price}`]),
          footer:`${confirmed.length>6 ? `另有 ${confirmed.length-6} 期；` : ''}「待确认」页可核对明细`})});
      if (result.sent?.length) for (const e of confirmed) delete pending[e.id];
    }
    const saved=JSON.stringify(pending);
    if (saved!==raw) setSetting('notify_settle_pending',saved);
  });
  settlementJob=job;
  return job;
}

let dcaNotifyJob = Promise.resolve();
export function notifyDcaRun(entries, settleEvents = []) {
  const job = dcaNotifyJob.catch(() => {}).then(() => notifyDcaRunSerial(entries, settleEvents));
  dcaNotifyJob = job;
  return job;
}

async function notifyDcaRunSerial(entries, settleEvents) {
  if (!Array.isArray(entries)) return;
  // Confirmation reminders persist until the real settlement day, even when no new period runs.
  await processSettlements(settleEvents);
  if (!entries.length) return;
  const cfg = readConfig();
  const raw = getSettings().notify_dca_sent || '{}';
  let sent;
  try { sent = JSON.parse(raw); } catch { sent = {}; }
  if (!sent || Array.isArray(sent) || typeof sent !== 'object') sent = {};
  const keyOf = (r, type) => `${type}:${r.planId}:${r.date || ''}`;
  // Only business fields: scheduler timestamps/ok flags must not retrigger a notice.
  const fingerprint = r => JSON.stringify([r.status, r.message || '', r.amount ?? null,
    r.quantity ?? null, r.price ?? null, r.fee ?? null, r.transactionId ?? null, r.settleDate ?? null]);
  const fresh = (r, type) => sent[keyOf(r, type)] !== fingerprint(r);
  const remember = (items, type, result) => {
    if (!result.sent?.length) return; // disabled channels and failures remain retryable
    for (const r of items) {
      const key = keyOf(r, type);
      delete sent[key];
      sent[key] = fingerprint(r);
    }
    const keys = Object.keys(sent);
    for (const key of keys.slice(0, Math.max(0, keys.length - 2000))) delete sent[key];
    setSetting('notify_dca_sent', JSON.stringify(sent));
  };

  // 2) 执行结果汇总（每个计划一条摘要；PENDING 有专属的「待手动确认」通知，不在这里重复）
  const summaryEntries = entries.filter((r) => r.status !== 'PENDING' && r.status !== 'DEFERRED' && fresh(r, 'dca_result'));
  const byPlan = new Map();
  for (const r of summaryEntries) {
    const k = r.planId;
    if (!byPlan.has(k)) byPlan.set(k, { planName: r.planName || `计划 #${k}`, items: [] });
    byPlan.get(k).items.push(r);
  }
  for (const [, { planName, items }] of byPlan) {
    const typeCfg = cfg.types.dca_result;
    const okCount = items.filter((i) => i.status === 'SUCCESS').length;
    if (typeCfg.onlyFailures && !items.some((i) => i.status === 'FAILED' || i.status === 'SKIPPED')) continue;
    const lines = items.slice(0, 6).map((i) => {
      const mark = i.status === 'SUCCESS' ? '✅' : i.status === 'FAILED' ? '❌' : i.status === 'SKIPPED' ? '⏭' : '☁️';
      const detail = i.status === 'SUCCESS' && i.quantity != null ? `已记账 ${i.quantity} 份 @ ${i.price}` : (i.message || i.status);
      return `${i.date} ${mark} ${detail}`;
    });
    if (items.length > 6) lines.push(`…等共 ${items.length} 期`);
    const failedCount = items.filter(i=>i.status==='FAILED').length;
    const awaitingCount = items.filter(i=>i.status==='AWAITING_NAV').length;
    const skippedCount = items.filter(i=>i.status==='SKIPPED').length;
    const result = await notify('dca_result', { title: `定投「${planName}」执行 ${okCount} 期成功`, lines,
      telegramHtml:noticeCard({title:`${failedCount ? '⚠️ 定投有失败，请核对' : awaitingCount ? '⏳ 定投待净值确认' : '定投执行结果'}`,
        lead:planName,
        metrics:[okCount && ['已记账',`${okCount} 期`],awaitingCount && ['待净值确认',`${awaitingCount} 期`],
          failedCount && ['失败',`${failedCount} 期`],skippedCount && ['已跳过',`${skippedCount} 期`]].filter(Boolean),
        body:lines,footer:'网站记账结果，非销售平台交易回执；进入「定投」查看明细。'}) });
    remember(items, 'dca_result', result);
  }

  // 3) 提醒确认模式的期次
  const pendings = entries.filter((r) => r.status === 'PENDING' && fresh(r, 'dca_confirm'));
  if (pendings.length) {
    const lines = pendings.slice(0, 6).map((r) => `${r.planName || `计划 #${r.planId}`} · ${r.date}：${r.message || '待核对成交并确认记账'}`);
    const result = await notify('dca_confirm', { title: '定投待确认', lines, footer: '打开网站在「定投」页点「确认记账」',
      telegramHtml:noticeCard({title:'📝 需要你核对：定投待确认',metrics:[['待处理',`${pendings.length} 期`]],
        body:lines,footer:'打开网站「定投」页，核对实际成交后点「确认记账」。'}) });
    remember(pendings, 'dca_confirm', result);
  }
}

// 行情异常去重：同一市场 quietMinutes 内不重复推送
const quoteErrAt = new Map();
const quoteErrPending = new Set();

export async function notifyQuoteFailures(failed = []) {
  if (!Array.isArray(failed) || !failed.length) return;
  const cfg = readConfig();
  const quietMs = num(cfg.types.quote_error.quietMinutes, 30) * 60 * 1000;
  const now = Date.now();
  const seen = new Set();
  const fresh = failed.filter((f) => {
    if (seen.has(f.market) || quoteErrPending.has(f.market)) return false;
    seen.add(f.market);
    const last = quoteErrAt.get(f.market) || 0;
    if (now - last < quietMs) return false;
    return true;
  });
  if (!fresh.length) return;
  for (const f of fresh) quoteErrPending.add(f.market);
  try {
    const result = await notify('quote_error', {
      title: '行情数据源异常',
      lines: fresh.map((f) => `${f.market}：${f.error}`),
      footer: '页面会沿用上次缓存并标「旧」，不影响记账',
    });
    // 未启用或投递失败不占用静默窗口，恢复渠道后下一轮仍可提醒。
    if (result.sent?.length) for (const f of fresh) quoteErrAt.set(f.market, Date.now());
    return result;
  } finally {
    for (const f of fresh) quoteErrPending.delete(f.market);
  }
}

function readJsonSetting(key) {
  try { return JSON.parse(String(getSettings()[key] || '{}')) || {}; } catch { return {}; }
}

function signedPct(v) {
  const n = num(v);
  return `${n > 0 ? '+' : ''}${n.toFixed(2)}%`;
}

/** 行情刷新后检查持仓和组合整体异动；成功发送后才写去重状态。 */
export async function notifyMarketMoves() {
  const cfg = readConfig();
  const today = toBeijingDateStr();
  const result = { position:{ skipped:true }, portfolio:{ skipped:true } };

  if (cfg.types.position_move.enabled && targetsFor(cfg, 'position_move').length) {
    const threshold = num(cfg.types.position_move.thresholdPct, 5);
    const state = readJsonSetting('notify_position_move_state');
    const hits = computePositions().positions.filter((p) => {
      if (!p.hasPosition || !p.isTodayQuote || p.isStale || p.priceMissing) return false;
      const direction = num(p.changePct) >= 0 ? 'up' : 'down';
      return Math.abs(num(p.changePct)) >= threshold && state[p.assetId] !== `${today}:${direction}`;
    });
    if (hits.length) {
      result.position = await notify('position_move', {
        title:`持仓异动：${hits.length} 项超过 ${threshold}%`,
        lines:hits.map((p) => `${num(p.changePct) >= 0 ? '📈' : '📉'} ${p.name}（${p.symbol}） ${signedPct(p.changePct)} · 今日贡献 ¥${num(p.todayChangeBase).toFixed(2)}`),
        footer:'按当日涨跌幅触发；同一标的同一方向每天只提醒一次',
        telegramHtml:noticeCard({title:`⚠️ 持仓异动｜${hits.length} 项达到阈值`,lead:`你设置的阈值：${threshold}%`,
          metrics:hits.map(p=>[`${num(p.changePct)>=0?'🔴 涨':'🟢 跌'} ${String(p.name).slice(0,48)}（${p.symbol}）`,
            `${signedPct(p.changePct)} · 今日贡献 ¥${num(p.todayChangeBase).toFixed(2)}`]),
          footer:'按当日涨跌幅提醒，不代表买卖建议；同标的同方向每天仅一次。'}),
      });
      if (result.position.sent?.length) {
        for (const p of hits) state[p.assetId] = `${today}:${num(p.changePct) >= 0 ? 'up' : 'down'}`;
        setSetting('notify_position_move_state', JSON.stringify(state));
      }
    }
  }

  if (cfg.types.portfolio_move.enabled && targetsFor(cfg, 'portfolio_move').length) {
    const threshold = num(cfg.types.portfolio_move.thresholdPct, 3);
    const ov = computeOverview();
    const direction = num(ov.todayPnlPct) >= 0 ? 'up' : 'down';
    const last = String(getSettings().notify_portfolio_move_state || '');
    if (Math.abs(num(ov.todayPnlPct)) >= threshold && last !== `${today}:${direction}`) {
      result.portfolio = await notify('portfolio_move', {
        title:`组合整体${direction === 'up' ? '上涨' : '下跌'}提醒`,
        lines:[`今日 ${signedPct(ov.todayPnlPct)} · 盈亏 ${num(ov.todayPnl) >= 0 ? '+' : ''}¥${num(ov.todayPnl).toFixed(2)}`, `当前总资产 ¥${num(ov.netWorth).toFixed(2)}`],
        footer:`已达到你设置的 ${threshold}% 阈值`,
        telegramHtml:noticeCard({title:`${direction==='up'?'🔴 组合上涨':'🟢 组合下跌'}｜达到 ${threshold}% 阈值`,
          metrics:[['今日涨跌',signedPct(ov.todayPnlPct)],['今日盈亏',`${num(ov.todayPnl)>=0?'+':''}¥${num(ov.todayPnl).toFixed(2)}`],
            ['当前总资产',`¥${num(ov.netWorth).toFixed(2)}`]],footer:'基于账本当日行情计算，不代表买卖建议。'}),
      });
      if (result.portfolio.sent?.length) setSetting('notify_portfolio_move_state', `${today}:${direction}`);
    }
  }
  return result;
}

export async function notifyAuthLock(ip, waitSec) {
  await notify('auth_alert', {
    title: '登录保护已触发锁定',
    lines: [`来源 IP：${ip || '未知'}`, `连续密码错误，锁定 ${waitSec} 秒`],
    footer: '如果不是你本人，请尽快修改密码',
  });
}

// ------------------------------------------------------------
//  每日汇总
// ------------------------------------------------------------

/** 纯函数：此刻该不该发每日汇总（selftest 直测） */
export function digestDue(nowHm, cfgTime, lastSentDate, todayStr) {
  return String(nowHm) >= String(cfgTime) && lastSentDate !== todayStr;
}

/**
 * 每日持仓汇总。调度器每分钟 / 云端每 5 分钟调一次，
 * 到点且今天没发过就发（服务器关机错过时点，开机后补发）。
 */
export async function maybeDailyDigest(now = new Date()) {
  const cfg = readConfig();
  const t = cfg.types.daily_digest;
  if (!t.enabled || !targetsFor(cfg, 'daily_digest').length) return { skipped: true };
  const bjNow = new Date(now.getTime() + 8 * 3600 * 1000).toISOString();
  const hm = bjNow.slice(11, 16);
  const today = bjNow.slice(0, 10);
  const last = getSettings().notify_digest_last || '';
  if (!digestDue(hm, t.time, last, today)) return { skipped: true };

  const ov = computeOverview();
  const sign = (v) => (num(v) > 0 ? '+' : '') + num(v).toFixed(2);
  const lines = [
    `总资产 ¥${num(ov.netWorth).toFixed(2)}（持仓 ¥${num(ov.totalValue).toFixed(2)}${num(ov.confirmValue) > 0 ? ` ＋ 待确认 ¥${num(ov.confirmValue).toFixed(2)}` : ''}）`,
    `今日盈亏 ${sign(ov.todayPnl)}${ov.todayPnlPct ? `（${sign(ov.todayPnlPct)}%）` : ''}`,
    `累计总收益 ${sign(ov.totalPnl)} · 净投入 ¥${num(ov.netInvested).toFixed(2)}`,
  ];
  if (num(ov.staleCount) > 0) {
    lines.push(`另有 ${ov.staleCount} 个标的报价停在 ${ov.staleAsOf || '上一交易日'}，未计入今日`);
  }
  const res = await notify('daily_digest', { title: '今日持仓汇总', lines, footer: `${today} · 资产追踪站`,
    telegramHtml:noticeCard({title:`${num(ov.todayPnl)>0?'🔴 今日盈利':num(ov.todayPnl)<0?'🟢 今日亏损':'今日持平'}｜持仓日报`,
      metrics:[['今日盈亏',`${num(ov.todayPnl)>0?'+':''}¥${num(ov.todayPnl).toFixed(2)} · ${sign(ov.todayPnlPct)}%`],
        ['总资产',`¥${num(ov.netWorth).toFixed(2)}`],['累计收益',`${num(ov.totalPnl)>0?'+':''}¥${num(ov.totalPnl).toFixed(2)}`]],
      body:num(ov.staleCount)>0 ? [`⚠️ ${ov.staleCount} 个标的沿用 ${ov.staleAsOf || '旧'} 报价，未计入今日。`] : [],
      details:[{title:'资产构成与投入（展开查看）',lines:[`持仓 ¥${num(ov.totalValue).toFixed(2)}`,
        `待确认 ¥${num(ov.confirmValue).toFixed(2)}`,`净投入 ¥${num(ov.netInvested).toFixed(2)}`]}],footer:`${today} · 资产追踪站`}) });
  // 只有至少发成功过一个渠道才记「今天已发」，否则下个周期重试
  if (res.sent && res.sent.length) setSetting('notify_digest_last', today);
  return res;
}

function quotaComparable(row) {
  return `${row?.status || ''}:${row?.value ?? row?.limit_value ?? ''}`;
}

function shortFundName(name) {
  const text = String(name || '').replace(/\s+/g, '');
  return text.length > 28 ? `${text.slice(0, 27)}…` : text;
}

/** 按用户设置的北京时间发送纳指场外基金额度日报。 */
let quotaDigestBusy = false;
export async function maybeNasdaqQuotaDigest(now = new Date(), { manual = false } = {}) {
  if (quotaDigestBusy) return { skipped:true, error:'额度报告正在发送，请勿重复点击' };
  if (manual && Date.now() - Number(getSettings().notify_quota_manual_last || 0) < 60000) {
    return { skipped:true, error:'刚刚已发送，请一分钟后再试' };
  }
  quotaDigestBusy = true;
  try { return await sendQuotaDigest(now, manual); }
  finally { quotaDigestBusy = false; }
}

async function sendQuotaDigest(now, manual) {
  const cfg = readConfig();
  const t = cfg.types.nasdaq_quota;
  if (!t.enabled || !targetsFor(cfg, 'nasdaq_quota').length) return { skipped:true, error:manual ? '请先启用额度通知并配置 Telegram 渠道' : undefined };
  const bjNow = new Date(now.getTime() + 8 * 3600 * 1000).toISOString();
  const hm = bjNow.slice(11, 16);
  const today = bjNow.slice(0, 10);
  const last = getSettings().notify_nasdaq_quota_last || '';
  if (!manual && !digestDue(hm, t.time, last, today)) return { skipped:true };

  const current = await refreshNasdaqQuotaSnapshot(today);
  if (!current.rows.length) return { sent:[], error:'申购额度源暂时不可用' };
  if (!manual) await (await import('./quota-plan-notify.js')).notifyQuotaStrategies({ now, rows:current.rows }).catch(() => {});
  const previous = previousQuotaSnapshot(today);
  const report = quotaReportContext(today, manual ? '20:30' : t.time);
  const title = report.nextDay ? 'QDII基金明日额度参考' : 'QDII基金申购额度日报';
  const previousMap = new Map(previous.rows.map((r) => [r.code, r]));
  const order = new Map(QDII_QUOTA_FUNDS.map((code, i) => [code, i]));
  const rows = [...current.rows].sort((a, b) => order.get(a.code) - order.get(b.code));
  const changes = rows.filter((r) => previousMap.has(r.code) && quotaComparable(r) !== quotaComparable(previousMap.get(r.code)));
  const limitedTotal = rows.filter((r) => r.status === 'limited').reduce((sum, r) => sum + num(r.value), 0);
  const changedLines = changes.map((r) => {
    const prev = previousMap.get(r.code);
    const changed = !!prev && quotaComparable(r) !== quotaComparable(prev);
    const oldLabel = prev?.limit_label || '—';
    const currentLabel = changed ? `🔴 <b>${escHtml(r.label)}</b>` : escHtml(r.label);
    return `<b>${escHtml(shortFundName(r.name))}</b> <code>${escHtml(r.code)}</code>\n　${escHtml(oldLabel)} → ${currentLabel}`;
  });
  const uncomparable = previous.date ? rows.filter(r=>!previousMap.has(r.code)) : [];
  const remaining = rows.filter(r=>!changes.some(c=>c.code===r.code) && (!previous.date || previousMap.has(r.code)));
  const remainingList = remaining.map(r=>`${r.code} ${shortFundName(r.name)} · ${r.label}`);
  const summary = previous.date
    ? `变化 <b>${changes.length}</b> 只 · 无变化 ${remaining.length} 只${uncomparable.length ? ` · 无可比记录 ${uncomparable.length} 只` : ''} · 对比 ${escHtml(previous.date)}`
    : '首次建立额度基线，明日起显示每日变化';
  const scope = report.nextDay
    ? `<b>📅 明日 ${escHtml(report.targetDate)} · 额度参考</b>\n⚠️ 明日正式额度未确认，以下是最新参考。`
    : `<b>📅 当日 ${escHtml(report.targetDate)} · 最新申购状态</b>`;
  const timing = manual ? `${escHtml(today)} · 手动发送 ${escHtml(hm)}（北京时间）` : `${escHtml(today)} · 计划 ${escHtml(t.time)}（北京时间）${hm !== t.time ? ` · 本次发送 ${escHtml(hm)}` : ''}`;
  const pauseCount = rows.filter(r=>r.status==='paused' || r.value===0).length;
  const suspendedCodes=QDII_QUOTA_FUNDS.filter(symbol=>fundDcaSuspension({market:'CN_FUND',symbol},report.targetDate)?.confirmed);
  const warnings = [
    suspendedCodes.length ? `⚠️ <b>基金公告暂停申购及定投</b>：${suspendedCodes.map(escHtml).join('、')}（${escHtml(report.targetDate)}）` : '',
    /非交易日|尚未确认/.test(report.calendarNote) ? `⚠️ <b>${escHtml(report.calendarNote)}</b>` : '',
    current.failed.length ? `⚠️ <b>${current.failed.length} 只获取失败</b>：${current.failed.map(x=>escHtml(x.code)).join('、')}` : '',
    uncomparable.length ? `⚠️ <b>${uncomparable.length} 只缺少上次记录，无法比较变化</b>` : '',
  ].filter(Boolean).join('\n');
  const telegramHtml = [
    `<b>🇺🇸 ${title}</b>`,scope,
    `<b>${previous.date ? `🔴 额度变化 ${changes.length} 只` : '📌 首次建立额度基线'}</b>\n<b>⏸ 暂停：${pauseCount} 只</b> · <b>✅ 获取成功：${rows.length} 只</b>\n<b>💰 有限额度合计：${limitedTotal} 元/日</b>（不含开放未限额项，非可购买保证）`,
    warnings,
    changedLines.length ? `<b>👉 需要留意的变化</b>\n${changedLines.join('\n\n')}` : previous.date ? '✅ 可比记录中未发现额度变化。' : '',
    noticeDetails(previous.date ? `无变化清单 · ${remaining.length} 只（展开查看）` : `首次额度清单 · ${remaining.length} 只（展开查看）`,remainingList),
    noticeDetails('缺少对比记录的最新额度（展开查看）',uncomparable.map(r=>`${r.code} ${shortFundName(r.name)} · ${r.label}`)),
    `<i>⏰ ${timing}\n${summary}\n🔴 表示相较上次记录发生变化</i>`,
    noticeDetails('来源与口径说明',[
      report.calendarNote,'来源：东方财富基金实时交易状态。数据源不提供明日生效日期。',
      '实际申购以提交时销售平台公布的额度为准。']),
  ].filter(Boolean).join('\n\n');
  const res = await notify('nasdaq_quota', { title, telegramHtml });
  if (res.sent?.length) setSetting(manual ? 'notify_quota_manual_last' : 'notify_nasdaq_quota_last', manual ? String(Date.now()) : today);
  return { ...res, changed:changes.length, rows:rows.length, failed:current.failed.length };
}

let walletSpendingBusy=false;
export async function maybeWalletSpending(now=new Date()){
 if(walletSpendingBusy)return {skipped:true};const cfg=readConfig(),setting=cfg.types.wallet_spending;if(!setting.enabled||!targetsFor(cfg,'wallet_spending').length)return {skipped:true};
 const stamp=new Date(now.getTime()+8*3600000).toISOString(),today=stamp.slice(0,10);if(!digestDue(stamp.slice(11,16),setting.time,getSettings().notify_wallet_spending_last||'',today))return {skipped:true};
 walletSpendingBusy=true;try{
 const totals=get("SELECT COUNT(*) AS count,COALESCE(SUM(amount),0) AS total,SUM(account_pending) AS pending FROM wallet_entries WHERE kind='EXPENSE' AND entry_date=?",today);
 const top=all("SELECT note,category,amount FROM wallet_entries WHERE kind='EXPENSE' AND entry_date=? ORDER BY amount DESC,id DESC LIMIT 3",today);
 const money=n=>'¥'+Number(n||0).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
 const {walletCategoryLabel}=await import('./wallet.js');
 const {dailyDcaOutflows}=await import('./wallet-investment-summary.js');
 const investment=dailyDcaOutflows(today,today).get(today)||0;
 const spent=round(num(totals.total)+investment,2);
 const telegramHtml=['<b>💸 今日花了多少钱</b>','<b>'+escHtml(today)+' · '+money(spent)+'</b>','共 <b>'+totals.count+' 笔</b> 支出'+(investment?' · 另含定投':''),top.length?'<b>主要花费</b>\n'+top.map(x=>'• '+escHtml(x.note||walletCategoryLabel('EXPENSE',x.category))+' · <b>'+money(x.amount)+'</b>').join('\n'):investment?'':'今天还没有支出记录。',investment?'定投合计 · <b>'+money(investment)+'</b>（含手续费）':'',totals.pending?'⚠️ '+totals.pending+' 笔账户待核对，已计入支出，暂未扣余额。':'','<i>截至发送时的当日已记录支出；不含借还款本金。</i>'].filter(Boolean).join('\n\n');
 const result=await notify('wallet_spending',{title:'今日花费 '+money(spent),telegramHtml});if(result.sent?.length)setSetting('notify_wallet_spending_last',today);return result;
 }finally{walletSpendingBusy=false;}
}

let subscriptionSending=false;
export async function maybeSubscriptionReminder(now=new Date()){
  if(subscriptionSending)return;
  advanceAutomaticSubscriptions(toBeijingDateStr(now));
  if(!targetsFor(readConfig(),'subscription_due').length)return;
  const rows=dueSubscriptionReminders(toBeijingDateStr(now)).slice(0,20);
  if(!rows.length)return;
  subscriptionSending=true;
  try{
    const result=await notify('subscription_due',{title:'订阅到期与扣费提醒',lines:rows.map(r=>r.due+' · '+r.name+' · '+(r.auto?'预计自动扣费 ':'到期 · 续费价 ')+'¥'+r.price.toFixed(2))});
    if(result.sent.length)markSubscriptionReminders(rows);
    return result;
  }finally{subscriptionSending=false;}
}
