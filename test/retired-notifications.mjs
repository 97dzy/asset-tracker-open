// Isolated SQLite regression: no production writes or real notification sends.
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
process.env.TRACKER_DB=join(mkdtempSync(join(tmpdir(),'retired-notifications-')),'test.db');
globalThis.fetch=async()=>{throw new Error('External requests forbidden');};
const {db,run,all,get,setSetting}=await import('../src/db.js');
const {getNotifyConfig,saveNotifyConfig,NOTIFY_CHANNELS,NOTIFY_TYPES,targetsFor,notify,setTransportsForTests,notifyLog}=await import('../src/notify.js');
const {getAdvice}=await import('../src/advice.js');
let checks=0;
function equal(a,b){assert.deepEqual(a,b);checks++;}
const raw={channels:{telegram:{enabled:true,botToken:'ISOLATED_TELEGRAM',chatId:'ISOLATED'},qq:{enabled:true,accessToken:'OLD_PRIVATE_KEY',groupId:'123456'}},
  types:{daily_digest:{enabled:true,time:'07:30',channels:{telegram:true,qq:true}},position_move:{enabled:true,thresholdPct:5,channels:{telegram:true,qq:true}}}};
try{
  setSetting('notify_config',JSON.stringify(raw));
  setSetting('unrelated_value','preserve');
  run("INSERT INTO notify_log (created_at,type,channel,ok,detail,title) VALUES ('2026-10-06','daily_digest','qq',1,'OLD_QQ','old')");
  run("INSERT INTO notify_log (created_at,type,channel,ok,detail,title) VALUES ('2026-10-06','daily_digest','telegram',1,'KEEP_TG','keep')");
  const before={assets:all('SELECT * FROM assets'),transactions:all('SELECT * FROM transactions'),plans:all('SELECT * FROM dca_plans')};
  const config=getNotifyConfig();
  equal(Object.keys(NOTIFY_CHANNELS),['telegram']);
  equal(Object.keys(config.channels),['telegram']);
  equal(config.channels.telegram,raw.channels.telegram);
  equal(config.types.daily_digest.time,'07:30');
  equal(Object.values(config.types).every(rule=>!Object.hasOwn(rule.channels,'qq')),true);
  equal(Object.values(NOTIFY_TYPES).every(rule=>!Object.hasOwn(rule.defaults.channels,'qq')),true);
  equal(JSON.stringify(get('SELECT value FROM settings WHERE key=?','notify_config')).includes('OLD_PRIVATE_KEY'),false);
  equal(notifyLog().map(log=>log.channel),['telegram']);
  equal(targetsFor(config,'daily_digest'),['telegram']);
  const patched=saveNotifyConfig({channels:{qq:raw.channels.qq},types:{daily_digest:{channels:{qq:true,telegram:true}}}});
  equal(Object.hasOwn(patched.channels,'qq'),false);
  equal(Object.hasOwn(patched.types.daily_digest.channels,'qq'),false);
  const sends=[];
  setTransportsForTests({telegram:async()=>sends.push('telegram')});
  equal((await notify('daily_digest',{title:'ISOLATED'})).sent,['telegram']);
  equal(sends,['telegram']);
  // QQ alone never marks advice notifications connected or triggers a send.
  saveNotifyConfig({channels:{telegram:{enabled:false}}});
  setSetting('notify_config',JSON.stringify({...getNotifyConfig(),channels:{telegram:{enabled:false},qq:raw.channels.qq}}));
  equal((await getAdvice()).notifications.channelReady,false);
  equal(targetsFor(getNotifyConfig(),'daily_digest'),[]);
  // Simulate a local restart with old QQ logs but no QQ configuration.
  run("INSERT INTO notify_log (created_at,type,channel,ok) VALUES ('2026-10-06','daily_digest','qq',0)");
  const telegramBefore=all("SELECT * FROM notify_log WHERE channel='telegram'");
  db.exec(readFileSync(new URL('../src/schema.sql',import.meta.url),'utf8'));
  equal(all("SELECT * FROM notify_log WHERE channel='qq'"),[]);
  equal(all("SELECT * FROM notify_log WHERE channel='telegram'"),telegramBefore);
  equal(get('SELECT value FROM settings WHERE key=?','unrelated_value').value,'preserve');
  equal({assets:all('SELECT * FROM assets'),transactions:all('SELECT * FROM transactions'),plans:all('SELECT * FROM dca_plans')},before);
  for(const file of ['app.js','advice.js','index.html','sw.js']){
    assert.doesNotMatch(readFileSync(new URL('../public/'+file,import.meta.url),'utf8'),/\bqq\b|QQ群|QQ 群|onebot/i);checks++;
  }
  const app=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
  assert.match(app,/advice\.js\?v=experience-audit-20261127-1/);checks++;
  console.log(`Retired notification channels: ${checks} checks passed; no real messages sent`);
}finally{db.close();}
