import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir = mkdtempSync(join(tmpdir(), 'tracker-quotes-test-'));
process.env.TRACKER_DB = join(dir, 'test.db');
const { db, run, get } = await import('../src/db.js');
const { refreshQuotes, cryptoDayOpen } = await import('../src/quotes.js');
const originalFetch = globalThis.fetch;
try {
  run('INSERT INTO assets(market,symbol,name,currency,created_at) VALUES (?,?,?,?,?)', 'CRYPTO','BTC','BTC','USD',new Date().toISOString());
  run('INSERT INTO assets(market,symbol,name,currency,created_at) VALUES (?,?,?,?,?)', 'CN_STOCK','600000','测试','CNY',new Date().toISOString());
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const requests = [];
  globalThis.fetch = async url => {
    requests.push(String(url));
    await gate;
    if (String(url).includes('binance')) return new Response(JSON.stringify([{symbol:'BTCUSDT',lastPrice:'12',openPrice:'10'}]));
    const fields = Array(50).fill('');
    fields[1]='测试'; fields[2]='600000'; fields[3]='12'; fields[4]='10';
    fields[30]='20260929150000'; fields[31]='2'; fields[32]='20';
    return new Response('v_sh600000="'+fields.join('~')+'";');
  };
  const whole = refreshQuotes({force:true});
  const shared = refreshQuotes({force:true,markets:['CRYPTO']});
  await new Promise(resolve => setImmediate(resolve));
  const started = requests.length;
  release();
  const [a,b] = await Promise.all([whole,shared]);
  assert.equal(started,2,'不同市场应同时启动，同市场应合并');
  assert.equal(requests.filter(u=>u.includes('binance')).length,1);
  assert.equal(a.failed.length,0); assert.equal(b.failed.length,0);
  assert.ok(requests.some(u=>u.includes('tradingDay')&&u.includes('timeZone=8')));
  assert.equal(get("SELECT prev_close FROM quotes_cache WHERE market='CRYPTO'").prev_close,10);
  assert.equal(get("SELECT date FROM price_history WHERE market='CN_STOCK'").date,'2026-09-29');
  // 指数北京时间次日收盘，但官方净值仍按美股交易日比对，不能重复加涨幅。
  const { qdiiBenchmark } = await import('../src/markets.js');
  run('INSERT INTO assets(market,symbol,name,currency,created_at) VALUES (?,?,?,?,?)', 'CN_FUND','018043','纳斯达克100(QDII)','CNY',new Date().toISOString());
  const benchmarkCode=qdiiBenchmark('纳斯达克100(QDII)').code;
  let navDate='2026-09-29';
  globalThis.fetch = async url => {
    const f=Array(50).fill('');f[1]='TEST';
    if(String(url).includes('jj018043')){f[5]='2';f[7]='1';f[8]=navDate;return new Response('v_jj018043="'+f.join('~')+'";');}
    f[3]='200';f[4]='100';f[30]='2026-09-29 16:00:00';f[32]='100';
    return new Response('v_'+benchmarkCode+'="'+f.join('~')+'";');
  };
  await refreshQuotes({force:true,markets:['CN_FUND']});
  let fundQuote=get("SELECT * FROM quotes_cache WHERE market='CN_FUND'");
  assert.equal(fundQuote.price,2);assert.equal(fundQuote.is_estimate,0);
  assert.equal(fundQuote.quote_time,'2026-09-29T20:00:00.000Z');
  assert.equal(get("SELECT date FROM price_history WHERE market='CN_FUND'").date,'2026-09-29');
  navDate='2026-09-28';
  await refreshQuotes({force:true,markets:['CN_FUND']});
  fundQuote=get("SELECT * FROM quotes_cache WHERE market='CN_FUND'");
  assert.equal(fundQuote.price,4);assert.equal(fundQuote.is_estimate,1);
  assert.equal(fundQuote.quote_time,'2026-09-29T20:00:00.000Z');
  assert.equal(get("SELECT price FROM price_history WHERE market='CN_FUND'").price,2,'已存官方净值不能被估值覆盖');

  let calls=0;
  const midnight = Date.parse('2026-09-30T00:00:00+08:00');
  globalThis.fetch = async url => {
    calls++;
    const start=Number(new URL(url).searchParams.get('since'));
    return new Response(JSON.stringify({result:{XBTUSD:[[start+3600,'99'],[start,'100']],last:start+3600}}));
  };
  const [first,second] = await Promise.all([cryptoDayOpen('kraken','BTC',midnight+1000),cryptoDayOpen('kraken','BTC',midnight+2000)]);
  assert.equal(first,100); assert.equal(second,100); assert.equal(calls,1);
  assert.equal(await cryptoDayOpen('kraken','BTC',midnight+86399000),100); assert.equal(calls,1);
  assert.equal(await cryptoDayOpen('kraken','BTC',midnight+86400000),100); assert.equal(calls,2);
  globalThis.fetch = async () => new Response(JSON.stringify([[midnight/1000,98,110,102,108,3]]));
  assert.equal(await cryptoDayOpen('coinbase','BTC',midnight+1000),102);
  globalThis.fetch = async () => new Response('[]');
  await assert.rejects(()=>cryptoDayOpen('coinbase','ETH',midnight),/零点价格/);
  console.log('Quotes: parallel markets, shared requests, real quote dates, UTC+8 daily basis, midnight cache and missing-base rejection passed.');
} finally {
  globalThis.fetch=originalFetch; db.close(); rmSync(dir,{recursive:true,force:true});
}
