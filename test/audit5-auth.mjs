import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
process.env.TRACKER_DB=join(mkdtempSync(join(tmpdir(),'audit5-auth-')),'synthetic.db');
globalThis.fetch=async()=>{throw Error('No external transport');};
const auth=await import('../src/auth.js');
const {get,run,setSetting}=await import('../src/db.js');
const {exportBackup}=await import('../src/transfer.js');
assert.throws(()=>auth.setPassword('1234567'),/至少 8/);
auth.setPassword('Synthetic-test-only');
assert.match(auth.cookieAttrs(300,true),/; Secure(?:;|$)/);
assert.match(auth.cookieAttrs(0,true),/Secure; Max-Age=0/);
assert.doesNotMatch(auth.cookieAttrs(300),/Secure/);
for(let i=0;i<5;i++)assert.throws(()=>auth.login('bad',{ip:'synthetic-ip'}));
assert.ok(auth.loginLockRemaining('synthetic-ip')>0);
assert.ok(get("SELECT value FROM meta WHERE key='auth_login_attempts'")?.value);
const fresh=await import('../src/auth.js?isolated-restart-proof');
assert.ok(fresh.loginLockRemaining('synthetic-ip')>0,'Limiter survives module restart');
assert.throws(()=>fresh.login('Synthetic-test-only',{ip:'synthetic-ip'}),e=>e.status===429);
assert.ok(!exportBackup().tables.meta.some(r=>r.key==='auth_login_attempts'),'Limiter state stays local');
run("DELETE FROM meta WHERE key='auth_login_attempts'");
// Existing short credentials remain valid; no automatic account reset.
setSetting('auth_password_hash',auth.hashPassword('old4'));
assert.equal(auth.login('old4',{ip:'legacy'}).ok,true);
const {handleApi}=await import('../src/api.js');
async function loginCookie(url){
  const headers={};const request=new Request(url,{method:'POST',body:JSON.stringify({password:'old4'})});
  await handleApi({method:'POST',headers:{'content-type':'application/json'},socket:{remoteAddress:'cookie-fixture'},webRequest:request},
    {setHeader(k,v){headers[k]=v;},writeHead(){},end(){}},new URL(url));
  return headers['Set-Cookie'];
}
assert.match(await loginCookie('https://synthetic/api/auth/login'),/; Secure(?:;|$)/,'Actual HTTPS route sets Secure');
assert.doesNotMatch(await loginCookie('http://synthetic/api/auth/login'),/Secure/,'Local HTTP route remains usable');
console.log('Audit5 auth: stronger new passwords, legacy login, secure cookies and persistent bounded lockouts passed');
