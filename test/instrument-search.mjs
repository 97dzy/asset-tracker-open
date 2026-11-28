import assert from 'node:assert/strict';
import {searchCandidates,validCandidate} from '../public/instrument-catalog.js';
for(const q of ['BTC','btc','比特币','bitcoin','BTCUSDT','BTC/USD'])assert.equal(searchCandidates(q)[0].symbol,'BTC',q);
assert.equal(searchCandidates('以太坊')[0].symbol,'ETH');assert.equal(searchCandidates('纳指')[0].symbol,'^NDX');
for(const [code,name] of [['000043','嘉实美国成长'],['017641','摩根标普500']]){
 const exact=searchCandidates(code)[0];assert.equal(exact.symbol,code);assert.equal(exact.market,'CN_FUND');assert.equal(exact.currency,'CNY');assert(exact.name.includes(name));
 assert.equal(searchCandidates(name,{allowedMarkets:['CN_FUND']})[0].symbol,code);
 assert(!searchCandidates(code,{allowedMarkets:['CRYPTO']}).length);
 assert.equal(searchCandidates(code,{local:[exact]}).filter(item=>item.symbol===code).length,1);
}
assert(!searchCandidates('000043')[0].name.includes('纳斯达克'));
assert.equal(searchCandidates('茅台')[0].symbol,'600519');assert.equal(searchCandidates('apple')[0].symbol,'AAPL');
assert.equal(searchCandidates('天弘',{local:[{market:'CN_FUND',symbol:'018043',name:'天弘纳斯达克100指数'}]})[0].symbol,'018043');
assert(!searchCandidates('纳指',{allowedMarkets:['CN_FUND','CN_STOCK']}).some(r=>r.market==='INDEX'));
assert.equal(searchCandidates('BTC',{local:[{market:'CRYPTO',symbol:'BTC',name:'比特币'}]}).filter(r=>r.symbol==='BTC').length,1);
assert.equal(searchCandidates('pinyin',{extra:[{market:'CN_FUND',symbol:'000001',name:'拼音匹配结果'}]})[0].symbol,'000001');
assert.equal(searchCandidates('ETHS').length,0);assert(!validCandidate({market:'CRYPTO',symbol:'<bad>',name:'x'}));
console.log('Instrument search: Chinese/English/pair aliases, ranking, market boundaries, local holdings, remote phonetic matches and retired asset exclusion passed');
