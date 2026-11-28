// No production data or real Telegram: isolated SQLite + injected sender.
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
process.env.TRACKER_DB=join(mkdtempSync(join(tmpdir(),'advice-notify-')),'isolated.db');
globalThis.fetch=async()=>{throw new Error('External network forbidden in this test');};
const {db,run,all,get}=await import('../src/db.js');
const {saveNotifyConfig,getNotifyConfig}=await import('../src/notify.js');
const {notifyAdviceSignals,dailyAdviceWindow,purchaseDay,signalBlock}=await import('../src/advice-notify.js');
const {adviceDecision}=await import('../public/advice-copy.js');
const {renderAdviceCard,summarizeAdvice,renderAdviceOverview}=await import('../public/advice.js');
let checks=0;
const eq=(a,b)=>{assert.deepEqual(a,b);checks++;};
const ok=a=>{assert.ok(a);checks++;};
const stateKey='advice_signal_notifications_v2';
const at=t=>new Date(`2026-09-30T${t}:00Z`);
const base={key:'INDEX:NASDAQ100',name:'纳斯达克100',target:{market:'INDEX',symbol:'^NDX',proxy:true},
  tier:'ready',needsUpdate:false,analysisSlot:'close:2026-09-29',kind:'candles',currency:'USD',weight:15,cap:40,
  members:[{id:1,name:'纳指基金',symbol:'018043',market:'CN_FUND',weight:100}],
  metrics:{drawdown:-9,discount50:-4,price:20000,hourlyRsi14:48},zone:{lower:18000,upper:20500},
  checks:[{name:'回调位置',pass:true,detail:'隔离测试条件'}],dataDate:'2026-09-29',analyzedAt:at('02:00').toISOString(),
  risks:['指数不是基金净值'],reasons:['条件通过'],source:'ISOLATED',exposureScope:'本组'};
const crypto={...base,key:'CRYPTO:BTC',name:'比特币',target:{market:'CRYPTO',symbol:'BTC',proxy:false},
  members:[{id:2,name:'BTC',symbol:'BTC',market:'CRYPTO'}],analysisSlot:'hour:1',priceAsOf:at('05:00').toISOString(),hourlySource:'ISOLATED_HOUR'};
const messages=[];
let items=[],fail=false,reads=0;
const read=async()=>{reads++;return {items};};
const send=async(type,payload)=>{if(fail)return {sent:[]};messages.push({type,...payload});return {sent:['telegram']};};
const tick=now=>notifyAdviceSignals({now,read,send});
const reset=()=>{run('DELETE FROM meta WHERE key=?',stateKey);messages.length=0;fail=false;};
try {
  eq(dailyAdviceWindow(at('06:29')),false);eq(dailyAdviceWindow(at('06:30')),true);
  eq(dailyAdviceWindow(at('06:59')),true);eq(dailyAdviceWindow(at('07:00')),false);
  eq(purchaseDay(base,new Date('2026-10-02T06:30:00Z')),false);
  const thanksgiving=new Date('2026-11-26T06:30:00Z');
  eq(purchaseDay({members:[{market:'CN_FUND',symbol:'000834'}]},thanksgiving),false);
  eq(purchaseDay({members:[{market:'CN_FUND',symbol:'000001'}]},thanksgiving),true);
  eq(purchaseDay(base,at('06:30')),true);
  items=[base];
  eq((await tick(at('06:30'))).skipped,true);eq(reads,0);
  saveNotifyConfig({channels:{telegram:{enabled:true,botToken:'FAKE_TEST_TOKEN',chatId:'ISOLATED'}},
    types:{advice_daily:{enabled:true},advice_crypto:{enabled:true}}});
  const before=all('SELECT * FROM transactions');
  await tick(at('06:29'));eq(messages.length,0);
  await Promise.all([tick(at('06:30')),tick(at('06:30'))]);eq(messages.length,1);
  ok(messages[0].telegramHtml.includes('计划14:30 北京时间'));
  ok(messages[0].telegramHtml.includes('可以考虑分批加仓'));
  ok(messages[0].telegramHtml.includes('2026-09-29'));
  await tick(at('06:35'));eq(messages.length,1);
  eq(JSON.parse(get('SELECT value FROM meta WHERE key=?',stateKey).value).daily.sent,[base.key]);
  reset();items=[{...base,tier:'watch'},{...base,key:'stale',needsUpdate:true}];
  eq((await tick(at('06:30'))).silent,true);eq(messages.length,0);
  reset();items=[base];await tick(new Date('2026-10-02T06:30:00Z'));eq(messages.length,0);
  await tick(at('07:00'));eq(messages.length,0);
  fail=true;await tick(at('06:30'));eq(messages.length,0);
  fail=false;await tick(at('06:35'));eq(messages.length,1);ok(messages[0].telegramHtml.includes('本次14:35'));
  // Successful chunks are not duplicated when only the second chunk fails.
  reset();items=Array.from({length:6},(_,i)=>({...base,key:'index:'+i,name:'虚构'+i}));
  let calls=0;
  await notifyAdviceSignals({now:at('06:30'),read,send:async(...args)=>++calls===2 ? {sent:[]} : send(...args)});
  eq(messages.length,1);
  await tick(at('06:35'));eq(messages.length,2);
  ok(messages[1].telegramHtml.includes('虚构4'));ok(!messages[1].telegramHtml.includes('虚构0'));
  ok(messages.every(m=>m.telegramHtml.length<4096));
  // Crypto is immediate at analysis completion, including outside 14:30.
  reset();items=[crypto];await tick(at('05:01'));eq(messages.length,1);eq(messages[0].type,'advice_crypto');
  ok(messages[0].telegramHtml.includes('小时收盘'));ok(messages[0].telegramHtml.includes('小时RSI'));
  await tick(at('05:05'));eq(messages.length,1);
  items=[{...crypto,analysisSlot:'hour:2'}];await tick(at('06:01'));eq(messages.length,1);
  items=[{...crypto,analysisSlot:'hour:3',tier:'unavailable',needsUpdate:true}];await tick(at('07:01'));eq(messages.length,1);
  items=[{...crypto,analysisSlot:'hour:4'}];await tick(at('08:01'));eq(messages.length,1);
  items=[{...crypto,analysisSlot:'hour:5',tier:'watch'}];await tick(at('09:01'));
  items=[{...crypto,analysisSlot:'hour:5'}];await tick(at('09:05'));eq(messages.length,1);
  items=[{...crypto,analysisSlot:'hour:6'}];await tick(at('10:01'));eq(messages.length,2);
  items=[];await tick(at('10:05'));eq(JSON.parse(get('SELECT value FROM meta WHERE key=?',stateKey).value).crypto,{});
  reset();items=[{...crypto,tier:'trial'}];await tick(at('05:01'));eq(messages.length,1);
  items=[{...crypto,analysisSlot:'hour:2'}];await tick(at('06:01'));eq(messages.length,2);
  await tick(at('06:05'));eq(messages.length,2);
  reset();items=[crypto];fail=true;await tick(at('05:01'));eq(messages.length,0);
  fail=false;await tick(at('05:05'));eq(messages.length,1);
  saveNotifyConfig({types:{advice_daily:{enabled:false},advice_crypto:{enabled:false}}});
  reset();items=[base,crypto];const previousReads=reads;
  eq((await tick(at('06:30'))).skipped,true);eq(reads,previousReads);eq(messages.length,0);
  eq(getNotifyConfig().channels.telegram.botToken,'FAKE_TEST_TOKEN');
  eq(all('SELECT * FROM transactions'),before);
  // Page and notification share the exact decision; unsafe names are escaped.
  eq(adviceDecision(base).headline,'可以考虑分批加仓');
  eq(adviceDecision({...base,tier:'watch'}).headline,'现在先不加仓');
  eq(adviceDecision({...base,tier:'avoid'}).headline,'现在暂缓加仓');
  eq(adviceDecision({...base,needsUpdate:true}).headline,'暂时不能判断');
  const unsafe={...base,name:'<script>bad</script>',members:[{...base.members[0],name:'<img>'}]};
  const html=renderAdviceCard(unsafe);
  const highWeight={...base,weight:100};
  ok(renderAdviceCard(highWeight).includes('可以考虑分批加仓'));
  ok(!renderAdviceCard(highWeight).includes('仓位参考线'));
  ok(!signalBlock(highWeight).includes('持仓占比'));
  ok(html.includes('&lt;script&gt;'));ok(!html.includes('<script>'));ok(!html.includes('data-advice="refresh"'));
  ok(html.includes('加仓依据'));ok(html.includes('可以考虑分批加仓'));
  ok(!html.includes('<details'));ok(!html.includes('<summary'));
  for(const text of ['回调位置','关键指标','下单前核对','对应持仓','日EMA200','高点回撤 -9.0%','隔离测试条件'])ok(html.includes(text));
  const unavailableHtml=renderAdviceCard({...base,tier:'unavailable',needsUpdate:true});
  ok(unavailableHtml.includes('旧数据仅供回看'));ok(unavailableHtml.includes('上次通过'));
  ok(!unavailableHtml.includes('class="pass"'));
  const emptyHtml=renderAdviceCard({...base,tier:'unavailable',needsUpdate:true,metrics:null,checks:[]});
  ok(emptyHtml.includes('尚未形成完整依据'));ok(emptyHtml.includes('暂无完整指标'));
  const tinyHtml=renderAdviceCard({...crypto,metrics:{...crypto.metrics,price:.00001234}});
  ok(tinyHtml.includes('0.00001234'));
  ok(signalBlock(unsafe).includes('&lt;script&gt;'));ok(!signalBlock(unsafe).includes('<script>'));
  for(const tier of ['ready','trial','watch','avoid','unavailable','manual']){
    const card=renderAdviceCard({...base,tier});
    const icon=card.match(/<span class="advice-decision-icon"[^>]*>(.*?)<\/span>/)?.[1];
    ok(icon?.includes('viewBox="0 0 24 24"'));ok(!icon?.includes('…'));
    ok(icon?.includes('focusable="false"'));ok(icon?.includes('stroke="currentColor"'));
  }
  ok(renderAdviceCard({...base,tier:'watch'}).includes('<circle cx="12" cy="12" r="8"/>'));
  const summaryItems=['ready','trial','watch','avoid','unavailable','manual'].map((tier,i)=>({...base,key:'s'+i,tier,members:[{id:i+1}]}));
  eq(summarizeAdvice(summaryItems),{total:6,holdings:6,counts:{buy:1,trial:1,wait:1,stop:1,unknown:2}});
  eq(summarizeAdvice([{...base,members:[{id:1},{id:2}]},{...base,members:[{id:2},{id:3}]}]).holdings,3);
  eq(summarizeAdvice([{...base,needsUpdate:true}]).counts.buy,0);
  eq(summarizeAdvice([{...base,needsUpdate:true}]).counts.unknown,1);
  const summary=renderAdviceOverview(summaryItems,{selected:'observe'});
  for(const label of ['加仓建议总览','可考虑分批','仅小额试探','继续观察','暂缓加仓','待评估','6个分析组','覆盖6个持仓标的'])ok(summary.includes(label));
  ok(summary.includes('data-filter="observe" aria-pressed="true"'));
  ok(summary.includes('恢复全部'));
  ok(!summary.includes('data-advice="holding"'));
  ok(renderAdviceOverview(null).includes('正在读取持仓分析'));
  ok(renderAdviceOverview(null).includes('<strong>—<small>组</small>'));
  ok(renderAdviceOverview([]).includes('记入持仓后开始分析'));
  ok(renderAdviceOverview([{...base,needsUpdate:true}]).includes('先补齐评估，再判断加仓'));
  ok(renderAdviceOverview([{...base,tier:'trial'}]).includes('仅适合小额试探'));
  ok(renderAdviceOverview([{...base,tier:'watch'}]).includes('当前没有通过筛选的加仓信号'));
  ok(renderAdviceOverview([base],{stale:true}).includes('以下统计为上次结果，不作为当前加仓信号'));
  console.log(`Advice notifications & UI: ${checks} assertions passed; isolated data, zero real sends.`);
} finally {db.close();}
