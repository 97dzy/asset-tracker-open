import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
process.env.TRACKER_DB=join(mkdtempSync(join(tmpdir(),'suggest-test-')),'synthetic.db');
const {searchInstruments}=await import('../src/quotes.js');const original=globalThis.fetch;let calls=0,started=0,release;
const gate=new Promise(resolve=>release=resolve);
try{
 globalThis.fetch=async url=>{calls++;started++;if(started===2)release();await gate;
  return String(url).includes('fundsuggest')?Response.json({Datas:[{CODE:'000777',NAME:'测试基金',CATEGORYDESC:'基金'}]}):new Response('v_hint="";');
 };
 const [a,b]=await Promise.all([searchInstruments('测试'),searchInstruments('测试')]);assert.equal(started,2,'Fund and stock searches launch together');assert.equal(calls,2,'Identical concurrent searches share network work');assert.equal(a,b);assert(a.some(r=>r.symbol==='000777'));
 await searchInstruments('测试');assert.equal(calls,2,'Search cache avoids duplicate upstream requests');
 const before=calls;assert.equal((await searchInstruments('比特币',{market:'CRYPTO'}))[0].symbol,'BTC');assert.equal(calls,before,'Known crypto requires no validation round trip');
 assert.equal((await searchInstruments('纳指',{market:'INDEX'}))[0].symbol,'^NDX');assert.equal(calls,before);
 assert.deepEqual(await searchInstruments('ETHS'),[]);
 console.log('Search API: parallel providers, request deduplication/cache, local-only crypto/index and retired asset rejection passed');
}finally{globalThis.fetch=original;}
