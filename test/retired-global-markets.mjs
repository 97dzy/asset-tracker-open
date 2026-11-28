import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
process.env.TRACKER_DB=join(mkdtempSync(join(tmpdir(),'retired-market-')),'test.db');
process.env.HOST='127.0.0.1';
const nativeFetch=globalThis.fetch;
globalThis.fetch=async()=>{throw Error('Retired feature must not request upstreams');};
const app=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
for(const name of ['global-markets.js','global-markets.css'])assert.equal(existsSync(new URL('../public/'+name,import.meta.url)),false);
assert.equal(existsSync(new URL('../src/global-markets.js',import.meta.url)),false);
assert.ok(!/globalMarket|mountGlobalMarkets|global-market-host|case 'global'|全球市场/.test(app));
const {get}=await import('../src/db.js');
const {setPassword}=await import('../src/auth.js');
setPassword('isolated-retirement-test');
const {server}=await import('../server.js');
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
const counts=()=>['assets','transactions','dca_plans','manual_fund_orders'].map(t=>get(`SELECT COUNT(*) AS n FROM ${t}`).n);
try{
  const login=await nativeFetch(origin+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:'isolated-retirement-test'})});
  assert.equal(login.status,200);
  const headers={Cookie:login.headers.get('set-cookie').split(';')[0]},before=counts();
  assert.equal((await nativeFetch(origin+'/api/global-markets',{headers})).status,404);
  assert.deepEqual(counts(),before);
  assert.ok(app.includes('data-tab="${t.key}"')&&app.includes("case 'market':"));
  console.log('Retired global markets: no module, UI, endpoint, upstream requests or ledger writes; personal chart retained.');
}finally{await new Promise(resolve=>server.close(resolve));globalThis.fetch=nativeFetch;}
