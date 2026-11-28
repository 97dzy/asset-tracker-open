import assert from 'node:assert/strict';
import {existsSync,mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
process.env.TRACKER_DB=join(mkdtempSync(join(tmpdir(),'retired-instruments-')),'test.db');
const {normalizeSymbol}=await import('../src/markets.js');
const {searchInstruments,fetchCrypto}=await import('../src/quotes.js');
const {db}=await import('../src/db.js');
const originalFetch=globalThis.fetch;
globalThis.fetch=async()=>{throw Error('Retired instrument must not reach upstream');};
try{
  for(const code of ['ETHS','eths','ETHSUSDT','ETHS/USD'])assert.equal(normalizeSymbol('CRYPTO',code),'');
  assert.equal(normalizeSymbol('CRYPTO','ETHUSD'),'ETH');
  assert.deepEqual(await searchInstruments('ETHS'),[]);assert.equal((await fetchCrypto([{market:'CRYPTO',symbol:'ETHS'}])).size,0);
  assert.equal(existsSync(new URL('../src/eths.js',import.meta.url)),false);
}finally{globalThis.fetch=originalFetch;db.close();}
console.log('Retired instrument: no creation, discovery, quote fetch or adapter remains');
