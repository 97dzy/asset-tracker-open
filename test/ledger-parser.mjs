import assert from 'node:assert/strict';
import {parseLedgerText as parse, validateLedgerDraft as validate} from '../public/ledger-parser.js';
const assets=[
  {assetId:1,name:'比特币',symbol:'BTC',market:'CRYPTO',currency:'USD',quantity:0.5},
  {assetId:2,name:'以太坊',symbol:'ETH',market:'CRYPTO',currency:'USD',quantity:2},
  {assetId:3,name:'天弘纳斯达克100指数A',symbol:'018043',market:'CN_FUND',currency:'CNY',category:'NASDAQ100',quantity:100},
  {assetId:4,name:'广发纳斯达克100指数A',symbol:'270042',market:'CN_FUND',currency:'CNY',category:'NASDAQ100',quantity:100},
];
const today='2026-10-02';
let checks=0;
function test(name,fn){ fn(); checks++; console.log(`✓ ${name}`); }
const good = text => parse(text,assets,today);
test('crypto actual quantity, price, fees and Beijing yesterday',()=>{
  const r=good('昨天比特币买入0.001枚，成交价65000美元，手续费1美元');
  assert.deepEqual(r.errors,[]); assert.equal(r.draft.assetId,1); assert.equal(r.draft.tradeDate,'2026-10-01');
  assert.equal(r.draft.quantity,0.001); assert.equal(r.draft.price,65000); assert.equal(r.draft.fee,1);
  assert.deepEqual(validate(r.draft,assets,today).errors,[]);
});
test('code, amounts exclusive of fees, derived quantity',()=>{
  const r=good('今天018043加仓100元，净值1.25元，手续费0元');
  assert.deepEqual(r.errors,[]); assert.equal(r.draft.amount,100);
  assert.equal(validate(r.draft,assets,today).body.quantity,80);
});
test('inclusive debit removes fees from actual invested quantity',()=>{
  const r=good('今天天弘纳斯达克加仓100元（含手续费1元），成交价1.25元');
  assert.deepEqual(r.errors,[]); assert.equal(r.draft.assetId,3);
  assert.equal(validate(r.draft,assets,today).body.quantity,79.2);
});
test('exclusive wording never misread as inclusive substring',()=>{
  const r=good('今天018043加仓100元，不含手续费1元，成交价1.25元');
  assert.equal(r.draft.amountMode,'exclusive'); assert.equal(validate(r.draft,assets,today).body.quantity,80);
});
test('nonzero fee with unspecified amount convention requires choice',()=>{
  const r=good('今天018043加仓100元，手续费1元，成交价1.25元');
  assert.equal(r.draft.amountMode,''); assert.ok(validate(r.draft,assets,today).errors.some(e=>e.includes('包含手续费')));
});
test('Nasdaq funds ambiguous, never merge transactions',()=>{
  const r=good('今天纳斯达克加仓100元，净值1.25元，手续费0元');
  assert.equal(r.draft.assetId,''); assert.equal(r.candidates.length,2); assert.ok(validate(r.draft,assets,today).errors.length);
});
test('USD priced BTC cannot silently take CNY amount',()=>{
  const r=good('今天BTC加仓100元，成交价65000，手续费0');
  assert.ok(validate(r.draft,assets,today).errors.some(e=>e.includes('不自动换汇')));
});
test('USDT not silently equal to USD',()=>{
  const r=good('今天BTC加仓100USDT，成交价65000，手续费0');
  assert.ok(validate(r.draft,assets,today).errors.length);
});
test('missing actual price, date and fee require explicit entry',()=>{
  const r=good('BTC加仓100美元'); const v=validate(r.draft,assets,today);
  assert.equal(r.draft.price,''); assert.equal(r.draft.tradeDate,''); assert.equal(r.draft.fee,''); assert.ok(v.errors.length>=3);
});
test('parsed source retained to guard against stale drafts',()=>{assert.equal(good(' 今天BTC加仓100美元 ').sourceText,'今天BTC加仓100美元');});
test('no commission phrasing',()=>{assert.equal(good('今天BTC买入0.001枚，成交价65000美元，没有手续费').draft.fee,0);});
test('thousands separator and full width normalize',()=>{
  const r=good('今天ＢＴＣ买入０.００１枚，成交价６５,０００美元，手续费０美元');
  assert.deepEqual(r.errors,[]); assert.equal(r.draft.price,65000);
});
test('month/day assumes year with notice',()=>{const r=good('9月30日BTC卖出0.001枚，成交价65000美元，手续费1美元'); assert.equal(r.draft.tradeDate,'2026-09-30'); assert.ok(r.warnings.length);});
for (const phrase of ['2026-02-30','2026-10-03','今天昨天']) test(`invalid/ambiguous date ${phrase}`,()=>assert.ok(good(`${phrase}BTC加仓100美元，成交价65000美元，手续费0美元`).errors.length));
for (const phrase of ['如果今天BTC加仓100美元','明天准备BTC加仓100美元','今天BTC没买入100美元','今天BTC加仓100美元可以吗','每天BTC买入100美元','今天BTC加仓100美元，ETH买入50美元','今天BTC和ETH买入100美元','今天BTC卖出一半','今天BTC买入100万元','今天BTC买入100欧元']) test(`unsupported semantics ${phrase}`,()=>assert.ok(good(phrase).errors.length));
test('negative price / fee / quantity refused',()=>{assert.ok(good('今天BTC买入-1枚，成交价-65000美元，手续费-1美元').errors.length);});
test('unit magnitudes and scientific notation never truncated',()=>{
  assert.ok(good('今天BTC买入0.001枚，成交价6.5万美元，手续费1美元').errors.length);
  assert.ok(good('今天BTC买入0.001枚，成交价6.5e4美元，手续费1美元').errors.length);
});
test('two amounts or two quantities refused',()=>{
  assert.ok(good('今天BTC买入100美元还有50美元').errors.length);
  assert.ok(good('今天BTC买入1枚还有2枚').errors.length);
});
test('over-selling rejected',()=>{const r=good('今天BTC卖出1枚，成交价65000美元，手续费1美元');assert.ok(validate(r.draft,assets,today).errors.some(e=>e.includes('超过')));});
test('amount/quantity inconsistency rejected',()=>{const r=good('今天BTC买入0.001枚，共100美元，成交价65000美元，不含手续费1美元');assert.ok(validate(r.draft,assets,today).errors.some(e=>e.includes('不一致')));});
test('UI strings not executed and no mutation',()=>{
  const snapshot=JSON.stringify(assets); const r=good('今天BTC买入0.001枚，成交价65000美元，手续费0美元，备注：<script>alert(1)</script>');
  assert.equal(r.draft.note,'<script>alert(1)</script>'); assert.equal(JSON.stringify(assets),snapshot);
});
console.log(`Ledger parser: ${checks} checks passed`);
