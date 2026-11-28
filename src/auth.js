// ============================================================
//  登录保护
//    · 口令：scrypt 加盐哈希（node:crypto，零第三方依赖）
//    · 会话：HMAC-SHA256 签名的无状态令牌，放在 HttpOnly Cookie 里
//    · 「记住我」= 30 天持久 Cookie；不勾选则为浏览器会话 Cookie
//  设计取舍：本站是单用户本地工具，没有多用户 / 角色 / 权限一说，
//  所以不引入 session 表 —— 令牌自带签名与过期时间，服务重启也不掉线。
// ============================================================

import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { getSettings, setSetting, get, run } from './db.js';
import { notifyAuthLock } from './notify.js';

const COOKIE = 'at_sess';
const REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;   // 记住我：30 天
const SCRYPT_KEYLEN = 64;
// scrypt 参数：N=16384 单次约 50ms，足够挡住离线爆破又不至于登录卡顿
const SCRYPT_OPTS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

// ------------------------------------------------------------
//  口令哈希
// ------------------------------------------------------------
/** 生成 `scrypt$<salt>$<hash>` 形式的存储串 */
export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(String(password), salt, SCRYPT_KEYLEN, SCRYPT_OPTS);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

/** 校验口令，比较过程用 timingSafeEqual，避免按字节比较泄漏信息 */
export function verifyPassword(password, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  let salt; let expected;
  try {
    salt = Buffer.from(parts[1], 'hex');
    expected = Buffer.from(parts[2], 'hex');
  } catch { return false; }
  if (!salt.length || !expected.length) return false;
  let actual;
  try {
    actual = scryptSync(String(password), salt, expected.length, SCRYPT_OPTS);
  } catch { return false; }
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

// ------------------------------------------------------------
//  签名密钥（首次使用时随机生成并落库，保证重启后已签发的令牌依然有效）
// ------------------------------------------------------------
function secret() {
  const s = getSettings();
  if (s.auth_secret && String(s.auth_secret).length >= 32) return String(s.auth_secret);
  const fresh = randomBytes(32).toString('hex');
  setSetting('auth_secret', fresh);
  return fresh;
}

// ------------------------------------------------------------
//  令牌
// ------------------------------------------------------------
const b64u = (buf) => Buffer.from(buf).toString('base64url');

function sign(payloadB64, key) {
  return createHmac('sha256', key).update(payloadB64).digest('base64url');
}

export function makeToken({ ttlMs = REMEMBER_MS, now = Date.now() } = {}) {
  const payload = { sub: 'owner', iat: now, exp: now + ttlMs };
  const body = b64u(JSON.stringify(payload));
  return `${body}.${sign(body, secret())}`;
}

export function verifyToken(token, { now = Date.now() } = {}) {
  if (!token || typeof token !== 'string') return null;
  const idx = token.lastIndexOf('.');
  if (idx <= 0) return null;
  const body = token.slice(0, idx);
  const sig = token.slice(idx + 1);
  const expect = sign(body, secret());
  // 长度不同的签名不能进 timingSafeEqual，否则会抛异常
  if (sig.length !== expect.length) return null;
  if (!timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  let payload;
  try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
  if (!payload || typeof payload.exp !== 'number' || payload.exp < now) return null;
  return payload;
}

// ------------------------------------------------------------
//  Cookie
// ------------------------------------------------------------
function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    let v = part.slice(i + 1).trim();
    // 非法百分号编码（如 `Cookie: x=%`）会让 decodeURIComponent 抛错，
    // 不接住就会把普通请求打成 500。
    try { v = decodeURIComponent(v); } catch { /* 保留原值 */ }
    out[k] = v;
  }
  return out;
}

function cookieAttrs(maxAgeSec, secure = false) {
  // SameSite=Lax：本站是 GET/POST 同源调用，Lax 足够且能防住跨站携带
  const base = `Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
  // 0 表示「明确过期」（退出登录清 Cookie）；null/undefined 才是浏览器会话级
  if (maxAgeSec === 0) return `${base}; Max-Age=0`;
  return maxAgeSec ? `${base}; Max-Age=${maxAgeSec}` : base;
}

/** 会话 Cookie 的过期时间（秒）；null 表示浏览器会话级 Cookie */
function maxAgeFor(remember) {
  return remember ? Math.floor(REMEMBER_MS / 1000) : null;
}

// ------------------------------------------------------------
//  状态
// ------------------------------------------------------------
export function authState() {
  const s = getSettings();
  const enabled = String(s.auth_enabled ?? '0') === '1';
  const hasPassword = !!s.auth_password_hash;
  return { enabled: enabled && hasPassword, hasPassword, rememberMs: REMEMBER_MS };
}

// ------------------------------------------------------------
//  API 令牌（只读）：给快捷指令 / 自动化脚本用的 Bearer 令牌
//    · 与登录 Cookie 完全独立的通道：只放行 GET，任何写操作一律 403
//    · 存 settings 表（api_token），对前端掩码；比对走 sha256 + timingSafeEqual
//    · 未启用登录保护时令牌依然有效（本站默认即本人），但控制台可随时撤销
// ------------------------------------------------------------
const API_TOKEN_KEY = 'api_token';

export function apiTokenState() {
  const stored = get('SELECT value FROM settings WHERE key = ?', API_TOKEN_KEY)?.value;
  return { enabled: !!stored, readOnly: true };
}

export function createApiToken() {
  const bytes = new Uint8Array(24);
  globalThis.crypto.getRandomValues(bytes);
  const token = 'at_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  setSetting(API_TOKEN_KEY, token);
  return { ...apiTokenState(), token, createdAt: new Date().toISOString() };
}

export function revokeApiToken() {
  setSetting(API_TOKEN_KEY, '');
  return { enabled: false, readOnly: true };
}

/** Bearer 令牌校验：Node IncomingMessage 与 Worker Request 的头形态都兼容 */
export function apiTokenAuth(req) {
  const h = req?.headers;
  const headerValue = typeof h?.get === 'function' ? h.get('authorization') : h?.authorization;
  const m = /^Bearer\s+(\S{16,128})$/i.exec(String(headerValue || '').trim());
  if (!m) return false;
  const stored = get('SELECT value FROM settings WHERE key = ?', API_TOKEN_KEY)?.value;
  if (!stored) return false;
  const a = createHash('sha256').update(m[1]).digest();
  const b = createHash('sha256').update(stored).digest();
  try { return timingSafeEqual(a, b); } catch { return false; }
}

export function tokenFromRequest(req) {
  const cookies = parseCookies(req?.headers?.cookie);
  return cookies[COOKIE] || null;
}

/** 这次请求是否已经通过验证 */
export function isAuthenticated(req) {
  const st = authState();
  if (!st.enabled) return true;              // 没开密码保护，视为本人
  const payload = verifyToken(tokenFromRequest(req));
  return !!payload;
}

// ------------------------------------------------------------
//  登录失败限流：小型持久化窗口，进程/DO 重启不清空计数。
// ------------------------------------------------------------
const FAIL_LIMIT = 5;
const LOCK_MS = 60 * 1000;
const ATTEMPTS_KEY = 'auth_login_attempts';
const ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const ipKey = ip => createHash('sha256').update(String(ip)).digest('hex');
function readAttempts() {
  const raw = get('SELECT value FROM meta WHERE key=?', ATTEMPTS_KEY)?.value;
  let rows;try { rows = JSON.parse(raw || '[]'); } catch { rows = []; }
  return new Map((Array.isArray(rows) ? rows : []).filter(row => Array.isArray(row) &&
    row.length === 2 && typeof row[0] === 'string' && row[1] && Number.isFinite(row[1].updated) &&
    row[1].updated > Date.now() - ATTEMPT_WINDOW_MS && Number.isFinite(row[1].count) && Number.isFinite(row[1].until)).slice(-256));
}
function saveAttempts(attempts) {
  run('INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)', ATTEMPTS_KEY, JSON.stringify([...attempts].slice(-256)));
}

export function loginLockRemaining(ip) {
  const a = readAttempts().get(ipKey(ip));
  if (!a) return 0;
  if (a.until > Date.now()) return Math.ceil((a.until - Date.now()) / 1000);
  return 0;
}

function noteFailure(ip) {
  const key = ipKey(ip), attempts = readAttempts();
  const a = attempts.get(key) || { count: 0, until: 0 };
  a.updated = Date.now();
  a.count += 1;
  if (a.count >= FAIL_LIMIT) {
    a.until = Date.now() + LOCK_MS;
    a.count = 0;
    // 刚触发锁定的这一刻推送告警（fire-and-forget：通知挂了不影响登录流程本身）。
    // 每个锁定期只推一次 —— 锁定期间锁定计数不累计，不会再走到这里。
    notifyAuthLock(String(ip), Math.ceil(LOCK_MS / 1000)).catch(() => { /* 尽力而为 */ });
  }
  attempts.delete(key);attempts.set(key, a);saveAttempts(attempts);
}

function clearFailures(ip) {
  const attempts = readAttempts();
  if(attempts.delete(ipKey(ip)))saveAttempts(attempts);
}

// ------------------------------------------------------------
//  动作
// ------------------------------------------------------------
export function login(password, { remember = false, ip = '' } = {}) {
  const st = authState();
  if (!st.enabled) return { ok: true, token: null, enabled: false };

  const wait = loginLockRemaining(ip);
  if (wait > 0) {
    const e = new Error(`密码错误次数过多，请 ${wait} 秒后再试`);
    e.status = 429;
    throw e;
  }

  const s = getSettings();
  if (!verifyPassword(password, s.auth_password_hash)) {
    noteFailure(ip);
    const e = new Error('密码不正确');
    e.status = 401;
    throw e;
  }
  clearFailures(ip);
  return { ok: true, token: makeToken({ ttlMs: REMEMBER_MS }), enabled: true, maxAge: maxAgeFor(remember), remember };
}

/**
 * 设置 / 修改密码。
 *
 * 只有**保护已开启**时才要求旧密码：
 * 保护关着的时候，能摸到这台机器/这个地址的人本来就能看全部数据，
 * 让他直接设个新密码重新开启并不构成提权；反过来，如果这里要求旧密码，
 * 而界面在「未开启」状态下只渲染「新密码 + 确认密码」，
 * 用户一旦关过保护就再也开不回来了（会被「原密码不正确」卡死，且没有输入旧密码的地方）。
 */
export function setPassword(next, oldPassword = '') {
  const pw = String(next || '');
  if (pw.length < 8) throw new Error('新密码至少 8 位');
  if (pw.length > 200) throw new Error('密码过长');

  const st = authState();
  if (st.hasPassword && st.enabled) {
    const s = getSettings();
    if (!verifyPassword(oldPassword, s.auth_password_hash)) throw new Error('原密码不正确');
  }
  setSetting('auth_password_hash', hashPassword(pw));
  setSetting('auth_secret', randomBytes(32).toString('hex'));   // 换密码即作废所有旧会话
  setSetting('auth_enabled', '1');
  return authState();
}

/** 关闭密码保护（需给出当前密码） */
export function disableAuth(password) {
  const st = authState();
  if (!st.enabled) return authState();
  const s = getSettings();
  if (!verifyPassword(password, s.auth_password_hash)) throw new Error('密码不正确');
  setSetting('auth_enabled', '0');
  // 关保护同样轮换签名密钥：若某张票据已经泄漏，只改 enabled 的话，
  // 「关掉再开（同一密码）」之后那张旧票依然有效 —— 与「改密即全废」的口径对齐
  setSetting('auth_secret', randomBytes(32).toString('hex'));
  return authState();
}

export { COOKIE, cookieAttrs, REMEMBER_MS };
