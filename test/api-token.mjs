// API 令牌回归：创建/状态/撤销、Bearer 只读放行、写操作 403、错误令牌 401、撤销后失效。
// 走完整 HTTP 栈（真实 server 监听），鉴权闸门在 server.js 里，必须端到端验证。
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
process.env.TRACKER_DB = join(mkdtempSync(join(tmpdir(), 'tracker-token-')), 'test.db');
process.env.HOST = '127.0.0.1';
const nativeFetch = globalThis.fetch;
const { setPassword } = await import('../src/auth.js');
setPassword('isolated-token-test');
const { server } = await import('../server.js');
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let checks = 0;
function eq(actual, expected, label) { assert.equal(actual, expected, label); checks++; }
function ok(cond, label) { assert.ok(cond, label); checks++; }

async function call(path, { method = 'GET', headers = {}, body } = {}) {
  return nativeFetch(origin + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
}

// 登录拿 Cookie
const login = await call('/api/auth/login', { method: 'POST', body: { password: 'isolated-token-test' } });
eq(login.status, 200);
const cookie = login.headers.get('set-cookie').split(';')[0];

// 未创建令牌：状态 enabled=false
const st0 = await (await call('/api/auth/token', { headers: { Cookie: cookie } })).json();
eq(st0.enabled, false, '初始无令牌');
// 未带令牌访问数据接口 → 401
eq((await call('/api/overview')).status, 401, '无凭据 401');

// 创建令牌（需要登录）
const create = await call('/api/auth/token', { method: 'POST', headers: { Cookie: cookie }, body: { action: 'create' } });
eq(create.status, 200);
const created = await create.json();
ok(/^at_[0-9a-f]{48}$/.test(created.token), `令牌格式正确（${created.token.slice(0, 8)}…）`);
eq(created.readOnly, true, '令牌承诺只读');

// Bearer 只读 GET → 200
eq((await call('/api/overview', { headers: { Authorization: `Bearer ${created.token}` } })).status, 200, '令牌读接口放行');
eq((await call('/api/xray', { headers: { Authorization: `Bearer ${created.token}` } })).status, 404, '已删除的体检接口不再提供数据');
// Bearer 写操作 → 403
eq((await call('/api/transactions', { method: 'POST', headers: { Authorization: `Bearer ${created.token}` }, body: { market: 'CN_FUND', symbol: '110022', type: 'buy', quantity: 1, price: 1 } })).status, 403, '令牌写操作 403');
eq((await call('/api/auth/token', { method: 'POST', headers: { Authorization: `Bearer ${created.token}` }, body: { action: 'revoke' } })).status, 403, '令牌不能撤销自己');
// 错误令牌 → 401
eq((await call('/api/overview', { headers: { Authorization: 'Bearer at_ffffffffffffffffffffffffffffffffffffffffffffffff' } })).status, 401, '错误令牌 401');
// 无令牌但仍无 Cookie → 401（令牌不影响 Cookie 通道）
eq((await call('/api/overview')).status, 401, '无凭据仍然 401');

// 撤销后原令牌失效
eq((await call('/api/auth/token', { method: 'POST', headers: { Cookie: cookie }, body: { action: 'revoke' } })).status, 200);
eq((await call('/api/overview', { headers: { Authorization: `Bearer ${created.token}` } })).status, 401, '撤销后令牌失效');
const st1 = await (await call('/api/auth/token', { headers: { Cookie: cookie } })).json();
eq(st1.enabled, false, '撤销后状态回未创建');

// Cookie 通道不受影响：写操作照常
eq((await call('/api/auth/token', { method: 'POST', headers: { Cookie: cookie }, body: { action: 'create' } })).status, 200, 'Cookie 下可再生成');

try { server.closeAllConnections?.(); server.close(); } catch { /* isolate */ }
globalThis.fetch = nativeFetch;
console.log(`api-token: ${checks} checks passed`);
process.exit(0);
