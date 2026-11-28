import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { retireThirdQq, retireThirdQqNotifications } from '../src/retire-third-qq.js';

function fixture() {
  const values = new Map([
    ['cloud-seed-version', 'keep'], ['theme', 'dark'],
    ['qq-relay-index-v1', ['old']], ['qq-relay-state-v1', { online:true }],
    ['qq-assistant-v1:index', ['receipt']], ['qq-assistant-v1:draft:owner', { secret:true }],
    ['qq-assistant-v10:keep', 'not this namespace'],
    ['qq-relay-job-other', 'not this namespace'],
  ]);
  for (let i = 0; i < 270; i++) values.set('qq-relay-job:' + i, { id:i });
  let listCalls = 0;
  const storage = {
    get: async key => values.get(key),
    put: async (key, value) => values.set(key, value),
    delete: async keys => { for (const key of keys) values.delete(key); },
    list: async ({prefix,limit}) => {
      listCalls++;
      assert.equal(limit, 128);
      return new Map([...values].filter(([key]) => key.startsWith(prefix)).slice(0,limit));
    },
    get sql() { throw new Error('Ledger SQL must not be touched'); },
  };
  return {values,storage,listCalls:() => listCalls};
}

test('only dedicated third-bot KV keys removed, bounded batches and idempotent', async () => {
  const {values,storage,listCalls} = fixture();
  assert.equal(await retireThirdQq(storage), true);
  assert.deepEqual([...values.keys()].sort(), [
    'cloud-seed-version','theme','qq-assistant-v10:keep','qq-relay-job-other','retired-third-qq-v2',
  ].sort());
  const calls = listCalls();
  assert.ok(calls >= 5);
  assert.equal(await retireThirdQq(storage), false);
  assert.equal(listCalls(), calls);
});

test('interrupted cleanup resumes without premature marker', async () => {
  const {values,storage} = fixture();
  const remove = storage.delete;
  let once = true;
  storage.delete = async keys => {
    await remove(keys);
    if (once) { once=false; throw new Error('interrupted'); }
  };
  await assert.rejects(() => retireThirdQq(storage), /interrupted/);
  assert.equal(values.has('retired-third-qq-v2'), false);
  assert.equal(await retireThirdQq(storage), true);
  assert.equal([...values.keys()].some(key => key.startsWith('qq-assistant-v1:') || key.startsWith('qq-relay-job:')), false);
  assert.equal(values.get('cloud-seed-version'), 'keep');
});

test('earlier completion marker does not skip the final channel cleanup', async () => {
  const {values,storage}=fixture();
  values.set('retired-third-qq-v1',true);
  let cleaned=0;
  assert.equal(await retireThirdQq(storage,()=>cleaned++),true);
  assert.equal(cleaned,1);
  assert.equal(values.get('retired-third-qq-v2'),true);
  assert.equal(values.has('qq-relay-state-v1'),false);
  assert.equal(await retireThirdQq(storage,()=>cleaned++),false);
  assert.equal(cleaned,1);
});

test('worker never initializes retired bot modules or reads their old credentials', () => {
  const worker = readFileSync(new URL('../src/worker.js', import.meta.url), 'utf8');
  assert.doesNotMatch(worker, /QQ_ASSISTANT_TOKEN|QQ_RELAY_TOKEN|new QqAssistant|new QqRelay|__ASSET_TRACKER_QQ_RELAY__/);
  assert.match(worker, /await retireThirdQq\(ctx\.storage,/);
  assert.match(worker, /url\.pathname === '\/api\/assistant\/qq'/);
  assert.match(worker, /url\.pathname === '\/api\/notify\/qq\/relay'/);
});

test('notification cleanup preserves Telegram and all unrelated settings/rules', () => {
  const before = {
    channels:{telegram:{botToken:'preserve',enabled:true},qq:{accessToken:'remove',enabled:true}},
    types:{daily_digest:{time:'07:30',enabled:true,channels:{telegram:true,qq:true}},other:{value:42}},
  };
  const queries=[];
  let updated;
  retireThirdQqNotifications({exec(query,...params) {
    queries.push(query);
    if(query.startsWith('SELECT'))return {toArray:()=>[{value:JSON.stringify(before)}]};
    if(query.startsWith('UPDATE'))updated=JSON.parse(params[0]);
    return {toArray:()=>[]};
  }});
  assert.deepEqual(updated,{channels:{telegram:before.channels.telegram},types:{daily_digest:{time:'07:30',enabled:true,channels:{telegram:true}},other:{value:42}}});
  assert.deepEqual(queries,["SELECT value FROM settings WHERE key = 'notify_config'","UPDATE settings SET value = ? WHERE key = 'notify_config'","DELETE FROM notify_log WHERE channel = 'qq'"]);
});

test('failed notification cleanup does not write completion marker', async () => {
  const {values,storage}=fixture();
  await assert.rejects(()=>retireThirdQq(storage,()=>{throw new Error('retry');}),/retry/);
  assert.equal(values.has('retired-third-qq-v2'),false);
  assert.equal(await retireThirdQq(storage,()=>{}),true);
});
