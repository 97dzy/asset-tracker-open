import {all,get,run} from './db.js';
import {saveBelonging} from './belongings.js';
import {cents} from './wallet-finance.js';
import {nowIso} from './util.js';

const equipment={
  phone_device:['phone','手机'],tablet_device:['computer','平板'],computer_device:['computer','电脑'],
  vehicle_purchase:['vehicle','车辆'],earphones:['audio','耳机'],camera:['camera','相机'],
  speaker:['audio','音响'],game_console:['gaming','游戏设备'],smart_watch:['other','智能手表'],
  tv_device:['appliance','电视'],nas_device:['computer','NAS'],printer:['computer','打印机'],
};
const fixedServices={gpt_subscription:'ChatGPT',claude_subscription:'Claude'};
const subscriptionCategories=new Set(['music_subscription','video_subscription','streaming','software','cloud_storage','subscriptions','hosting','domain']);
function normalizedService(name){
  const value=name.trim().toLowerCase();
  if(/^(chat\s*gpt|gpt)(?:\s*(?:plus|pro|订阅|会员))*$/.test(value))return 'chatgpt';
  if(/^claude(?:\s*(?:pro|max|订阅|会员))*$/.test(value))return 'claude';
  return value;
}

export function refreshLinkedPurchase(id,before,after) {
  const link=get('SELECT belonging_id,subscription_id FROM wallet_purchase_links WHERE entry_id=?',id);
  if(!link)return null;
  if(after.kind!=='EXPENSE'||before.category!==after.category){
    run('DELETE FROM wallet_purchase_links WHERE entry_id=?',id);
    return linkWalletPurchase(after,id);
  }
  if(link.belonging_id){
    // Update original purchase facts only while they still match the source entry.
    if(before.amount!==after.amount||before.date!==after.date){
      run("UPDATE personal_belongings SET price_cents=?,purchase_date=?,updated_at=? WHERE id=? AND status='USING' AND price_cents=? AND purchase_date=? AND (warranty_until IS NULL OR warranty_until>=?)",
        cents(after.amount),after.date,nowIso(),link.belonging_id,cents(before.amount),before.date,after.date);
    }
  }
  if(link.subscription_id)run("UPDATE subscriptions SET price_cents=? WHERE id=? AND cycle='unknown' AND price_cents=? AND (SELECT COUNT(*) FROM wallet_purchase_links WHERE subscription_id=?)=1",
    cents(after.amount),link.subscription_id,cents(before.amount),link.subscription_id);
  return null;
}

export function linkWalletPurchase(entry,id) {
  if(entry.kind!=='EXPENSE')return null;
  const device=equipment[entry.category];
  if(device){
    const item=saveBelonging({category:device[0],name:entry.note||device[1],purchaseDate:entry.date,price:entry.amount});
    run('INSERT INTO wallet_purchase_links(entry_id,belonging_id) VALUES(?,?)',id,item.id);
    return {type:'belongings',id:item.id};
  }
  const vendor=fixedServices[entry.category]||(
    subscriptionCategories.has(entry.category)&&entry.note&&
    (/(?:\bchat\s*gpt\b|\bgpt\s*(?:plus\b|pro\b|订阅|会员|续费|月费|年费|$))/i.test(entry.note)?'ChatGPT':
      /\bclaude\b/i.test(entry.note)?'Claude':entry.note)
  );
  if(!vendor)return null;
  const name=vendor.slice(0,80);
  const existing=all('SELECT id,name FROM subscriptions ORDER BY active DESC,id DESC').find(row=>normalizedService(row.name)===normalizedService(name));
  const subId=existing?.id??Number(run(
    "INSERT INTO subscriptions(name,price_cents,cycle,due,anchor,auto,lead,active,note) VALUES(?,?,'unknown','',1,0,3,0,'')",
    name,cents(entry.amount),
  ).lastInsertRowid);
  run('INSERT INTO wallet_purchase_links(entry_id,subscription_id) VALUES(?,?)',id,subId);
  return {type:'subscriptions',id:subId,needsSchedule:!existing};
}
