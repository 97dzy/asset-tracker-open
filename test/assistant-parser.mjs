import assert from 'node:assert/strict';
import {parseAssistantText as parse, planCommand, quotaProposal, planFingerprint} from '../public/assistant-parser.js';

const today = '2026-10-02';
const assets = [
  {id: 1, name: '天弘纳斯达克100指数A', symbol: '018043', market: 'CN_FUND', currency: 'CNY'},
  {id: 2, name: '广发纳斯达克100指数A', symbol: '270042', market: 'CN_FUND', currency: 'CNY'},
  {id: 3, name: '沪深300指数', symbol: '510300', market: 'CN_FUND', currency: 'CNY'},
];
const makePlan = (overrides = {}) => ({
  id: 11, name: assets[0].name, asset_id: 1, asset: assets[0], status: 'ACTIVE',
  amount: 10, baseAmount: 10, frequency: 'DAILY', updated_at: '2026-10-01T08:00:00Z',
  next_run_at: '2026-10-03T00:00:00Z', amountChanges: [], ...overrides,
});
const plans = [makePlan(), makePlan({id: 12, name: assets[1].name, asset_id: 2, asset: assets[1], amount: 20, baseAmount: 20})];
let checks = 0;
function test(name, fn) { fn(); checks++; console.log(`✓ ${name}`); }
const parsed = text => parse(text, {assets, plans}, today);

test('amount and future effective date parse deterministically', () => {
  const r = parsed('天弘纳指定投从明天起改为每天12元');
  assert.equal(r.kind, 'plan_amount');
  assert.deepEqual(r.errors, []);
  assert.equal(r.draft.amount, 12);
  assert.equal(r.draft.effectiveFrom, '2026-10-03');
  assert.equal(r.draft.next, false);
});

test('historical dates and multiple dates are protected', () => {
  assert.ok(parsed('天弘纳指定投从2026-10-01起改为12元').errors.some(e => e.includes('历史')));
  assert.ok(parsed('天弘纳指定投从2026-10-03改到2026-10-04改为12元').errors.length);
  assert.ok(parsed('天弘纳指定投从昨天起改为12元').errors.length);
  assert.ok(parsed('天弘纳指定投从前天起改为12元').errors.length);
  assert.ok(parsed('天弘纳指定投从下周起改为12元').errors.length);
});

test('plan command rejects currency mismatch, daily frequency mismatch, and history', () => {
  const plan = makePlan();
  const currency = planCommand({kind:'plan_amount', draft:{amount:12,effectiveFrom:'',currency:'USD',frequency:''}}, plan, today);
  assert.ok(currency.errors.some(e => e.includes('币种')));
  const frequency = planCommand({kind:'plan_amount', draft:{amount:12,effectiveFrom:'',currency:'',frequency:'WEEKLY'}}, plan, today);
  assert.ok(frequency.errors.some(e => e.includes('周期')));
  const history = planCommand({kind:'plan_amount', draft:{amount:12,effectiveFrom:'2026-10-01',currency:'',frequency:''}}, plan, today);
  assert.ok(history.errors.some(e => e.includes('历史')));
});

test('ambiguous plan names require user selection', () => {
  const r = parse('纳指定投改为12元', {assets, plans}, today);
  assert.equal(r.kind, 'plan_amount');
  assert.equal(r.candidates.length, 2);
  assert.ok(r.warnings.some(e => e.includes('多个')));
  assert.equal(r.draft.planId, '');
});

test('pause is immediate; zero amount proposes pause; resume and duplicate statuses are checked', () => {
  const pause = parsed('天弘纳指定投暂停');
  assert.equal(pause.kind, 'plan_pause');
  assert.deepEqual(pause.errors, []);
  assert.deepEqual(planCommand(pause, makePlan(), today).errors, []);
  assert.ok(parsed('天弘纳指定投明天暂停').errors.some(e => e.includes('立即生效')));
  const zero = parsed('天弘纳指定投改为0元');
  assert.equal(zero.kind, 'plan_pause');
  assert.ok(zero.warnings.some(e => e.includes('暂停')));
  const resume = parsed('天弘纳指定投恢复');
  assert.equal(resume.kind, 'plan_resume');
  assert.deepEqual(planCommand(resume, makePlan({status:'PAUSED'}), today).errors, []);
  assert.ok(planCommand(pause, makePlan({status:'PAUSED'}), today).errors.some(e => e.includes('已经暂停')));
  assert.ok(planCommand(resume, makePlan(), today).errors.some(e => e.includes('已经运行')));
});

test('negative or conditional quota request is rejected', () => {
  const r = parsed('不要按最新额度调整我的纳指定投');
  assert.equal(r.kind, 'quota_adjust');
  assert.ok(r.errors.some(e => e.includes('否定')));
  assert.ok(parsed('不暂停天弘定投').errors.length);
  assert.ok(parsed('勿恢复广发定投').errors.length);
  const missing=parsed('按最新额度调整我的招商纳指定投');
  assert.deepEqual(missing.candidates,[]);
  assert.ok(missing.errors.length,'Missing specific brand must not broaden to all plans');
});

test('single-plan quota matching accepts a name, code or plan number without broadening',()=>{
  for(const text of ['把天弘定投匹配最新额度','同步天弘定投额度','对齐018043定投的限额']){
    const r=parsed(text);assert.equal(r.kind,'quota_adjust');assert.equal(r.quotaScope,'single');assert.deepEqual(r.errors,[]);assert.deepEqual(r.candidates,[11]);assert.equal(r.draft.planId,11);
  }
  const numbered=parsed('匹配定投编号12的额度');assert.deepEqual(numbered.candidates,[12]);assert.equal(numbered.draft.planId,12);
  const choice=parsed('匹配一个定投额度');assert.deepEqual(choice.errors,[]);assert.deepEqual(choice.candidates,[11,12]);assert.equal(choice.draft.planId,'');
  const ambiguous=parsed('匹配纳指定投额度');assert.equal(ambiguous.draft.planId,'');assert.equal(ambiguous.candidates.length,2);
  assert.ok(parsed('匹配招商定投额度').errors.length);
  assert.ok(parsed('匹配定投编号999的额度').errors.length);
  assert.ok(parsed('如果额度低了就匹配天弘定投额度').errors.length);
  assert.ok(parsed('不要匹配天弘定投额度').errors.length);
  assert.ok(parsed('把天弘和广发定投同时匹配额度').errors.length);
  const invalid=parse('匹配定投编号12的额度',{assets,plans:[makePlan({id:12,asset:{...assets[0],symbol:'BAD'}})]},today);
  assert.ok(invalid.errors.length,'Malformed fund code not offered for quota matching');
});

const quota = (overrides = {}) => ({code:'018043', status:'limited', value:5, stale:false, fetchedAt:'2026-10-02T08:00:00Z', ...overrides});
test('quota decrease lowers amount, zero pauses, and increased/open quota does not increase amount', () => {
  const p = makePlan();
  const lower = quotaProposal([p], [quota()], today);
  assert.equal(lower.actions.length, 1);
  assert.deepEqual({kind:lower.actions[0].kind, amount:lower.actions[0].amount}, {kind:'plan_amount',amount:5});
  const zero = quotaProposal([p], [quota({value:0})], today);
  assert.equal(zero.actions[0].kind, 'plan_pause');
  for (const q of [quota({value:25}), quota({status:'open',value:100})]) {
    const result = quotaProposal([p], [q], today);
    assert.equal(result.actions.length, 0);
    assert.equal(result.details[0].amount, 10);
  }
});

test('unknown, stale, ended, inactive, and paused-plan quota rows do not mutate plans', () => {
  const p = makePlan();
  for (const q of [quota({status:'unknown'}), quota({stale:true}), undefined]) {
    const r = quotaProposal([p], q ? [q] : [], today);
    assert.deepEqual(r.actions, []);
  }
  assert.deepEqual(quotaProposal([makePlan({status:'PAUSED'})], [quota()], today).actions, []);
  assert.deepEqual(quotaProposal([makePlan({end_date:'2026-10-01'})], [quota()], today).actions, []);
  assert.deepEqual(quotaProposal([makePlan({asset:{...assets[0],market:'US_STOCK',currency:'USD'}})], [quota()], today).actions, []);
});

test('manual pause is preserved and shared daily cap blocks automatic per-plan allocation', () => {
  const paused = makePlan({status:'PAUSED'});
  assert.deepEqual(quotaProposal([paused], [quota({value:0})], today).actions, []);
  const second = makePlan({id:12, name:'天弘纳斯达克100指数A 第二笔', amount:8, baseAmount:8});
  const shared = quotaProposal([makePlan(), second], [quota()], today);
  assert.deepEqual(shared.actions, []);
  assert.ok(shared.details.every(d => d.reason.includes('共享')));
  assert.equal(quotaProposal([makePlan(),second],[quota({value:0})],today).actions.length,2,'Shared zero cap can pause both plans');
});

test('lookup is classified without mutating supplied data', () => {
  const snapshot = JSON.stringify({assets, plans});
  const r = parsed('查看我的持仓和成本');
  assert.equal(r.kind, 'lookup');
  assert.equal(r.target, 'positions');
  assert.equal(JSON.stringify({assets, plans}), snapshot);
});

test('natural language today-profit questions route to today, not total', () => {
  for (const text of ['今天收益怎么样', '今天赚多少', '今天赚了多少', '今日盈亏']) {
    const r = parsed(text);
    assert.equal(r.kind, 'lookup', text);
    assert.equal(r.target, 'today', text);
  }
  for (const text of ['累计收益', '总收益']) {
    const r = parsed(text);
    assert.equal(r.kind, 'lookup', text);
    assert.equal(r.target, 'total', text);
  }
});

test('completed trade wording delegates to ledger parser', () => {
  const r = parsed('今天BTC买入0.001枚，成交价65000美元，手续费0美元');
  assert.equal(r.kind, 'trade');
  assert.equal(r.draft.type, 'BUY');
  assert.equal(r.draft.tradeDate, today);
  assert.equal(r.draft.price, 65000);
});

test('plan fingerprint includes status, amount, asset, update time and history', () => {
  const p = makePlan();
  const baseline = planFingerprint(p);
  assert.equal(planFingerprint({...p}), baseline);
  for (const changed of [
    {...p, status:'PAUSED'}, {...p, amount:11, baseAmount:11}, {...p, asset_id:2},
    {...p, updated_at:'2026-10-02T08:00:00Z'},
    {...p, amountChanges:[{id:1,effective_from:'2026-10-03',amount:12}]},
  ]) assert.notEqual(planFingerprint(changed), baseline);
});

console.log(`Assistant parser: ${checks} checks passed`);
