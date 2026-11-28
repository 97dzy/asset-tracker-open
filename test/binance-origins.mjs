import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const dir=mkdtempSync(join(tmpdir(),'binance-origins-'));
process.env.TRACKER_DB=join(dir,'test.db');
const {db,run,get}=await import('../src/db.js');
const {fetchCrypto,backfillCryptoHistory,refreshQuotes,repairMissingCryptoHistory}=await import('../src/quotes.js');
const original=globalThis.fetch,requests=[];
try{
  globalThis.fetch=async url=>{
    const u=new URL(url);requests.push(u);
    if(u.hostname!=='api.binance.com')throw Error('Unavailable origin');
    if(u.pathname.endsWith('klines')){
      assert.equal(u.searchParams.get('symbol'),'MSTRBUSDT');
      assert.equal(u.searchParams.get('timeZone'),'8');
      return new Response(JSON.stringify([[Date.parse('2026-11-11T00:00:00+08:00'),'100','112','99','110','123']]));
    }
    assert.equal(u.searchParams.get('timeZone'),'8');
    return new Response(JSON.stringify([{symbol:'MSTRBUSDT',lastPrice:'110',openPrice:'100'}]));
  };
  const quotes=await fetchCrypto([{market:'CRYPTO',symbol:'MSTRB',name:'Strategy bStocks'}]);
  assert.equal(quotes.get('CRYPTO:MSTRB').price,110);
  assert.equal(quotes.get('CRYPTO:MSTRB').prevClose,100);
  assert.equal(quotes.get('CRYPTO:MSTRB').source,'binance');
  const history=await backfillCryptoHistory('MSTRB');
  assert.equal(history.rows,1);assert.equal(history.source,'binance');
  assert.equal(get("SELECT price FROM price_history WHERE symbol='MSTRB' AND date='2026-11-11'").price,110);
  assert(!requests.some(u=>/MSTRX|MSTRUSD|MSTR-USDT/.test(u.href)),'Never substitute a different instrument');
  assert.equal(get('SELECT COUNT(*) AS n FROM transactions').n,0,'Quotes never create trades');
  run('DELETE FROM price_history');
  const id=Number(run('INSERT INTO assets(market,symbol,name,currency,created_at) VALUES(?,?,?,?,?)','CRYPTO','MSTRB','Synthetic bStocks','CNY',new Date().toISOString()).lastInsertRowid);
  const {addTransaction,computeOverview,portfolioCurve}=await import('../src/accounting.js');
  addTransaction({assetId:id,type:'BUY',quantity:1,price:100,tradeDate:'2026-11-11'});
  await refreshQuotes({force:true,markets:['CRYPTO']});
  assert.equal(get("SELECT price FROM quotes_cache WHERE symbol='MSTRB'").price,110);
  assert.equal(get("SELECT price FROM price_history WHERE symbol='MSTRB' AND date='2026-11-11'").price,110,'Ordinary refresh repairs missing first-holding history without another entry');
  assert.equal(portfolioCurve(0).points.at(-1).value-portfolioCurve(0).points.at(-1).cost,computeOverview().totalPnl,'Real quote/history recovery aligns cumulative and curve profits');
  const calls=requests.filter(u=>u.pathname.endsWith('klines')).length;
  await refreshQuotes({force:true,markets:['CRYPTO']});
  assert.equal(requests.filter(u=>u.pathname.endsWith('klines')).length,calls,'Complete history does not add steady-state history requests');
  run("DELETE FROM price_history WHERE date='2026-11-11'");
  assert.deepEqual(await repairMissingCryptoHistory(),[],'Retry has a persisted six-hour backoff');
  assert.equal(get('SELECT COUNT(*) AS n FROM transactions').n,1,'Recovery leaves the original trade unchanged');
  console.log('Binance origins: blocked primary, exact MSTRB pair, UTC+8 history and isolated data repair passed');
}finally{globalThis.fetch=original;db.close();rmSync(dir,{recursive:true,force:true});}
