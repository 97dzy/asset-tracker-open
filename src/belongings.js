import {ITEM_ART} from '../public/item-art.js';
import {all,get,run,tx} from './db.js';
import {cents,validWalletDay,walletMutation} from './wallet-finance.js';
import {nowIso,toBeijingDateStr} from './util.js';
export const BELONGING_CATEGORIES={phone:'手机',computer:'电脑与平板',vehicle:'车辆',camera:'相机',audio:'耳机与音响',gaming:'游戏设备',appliance:'家电',other:'其他物品'};
const clean=(v,max=100)=>String(v??'').trim().slice(0,max);
const days=(from,to)=>Math.floor((Date.parse(to+'T00:00:00Z')-Date.parse(from+'T00:00:00Z'))/86400000);
function spec(body,old={}){
 const b={...old,...body};if(!Object.hasOwn(BELONGING_CATEGORIES,b.category))throw Error('请选择物品类别');
 const name=clean(b.name,80);if(!name)throw Error('请填写物品名称');
 const purchaseDate=validWalletDay(b.purchaseDate),price=cents(b.price,{zero:true});
 const resale=b.resale==null||b.resale===''?null:cents(b.resale,{zero:true});
 const warrantyUntil=b.warrantyUntil?validWalletDay(b.warrantyUntil,{future:true}):null;if(warrantyUntil&&warrantyUntil<purchaseDate)throw Error('保修到期日不能早于购买日期');
 const status=b.status||'USING';if(!['USING','SOLD','RETIRED'].includes(status))throw Error('物品状态不正确');
 if(body.image)throw Error('请选择图片库中的图片');
 const image=String(old.image||'');
 const detailSource={...(old.details||{}),...(body.details||{})},details={};for(const key of ['color','storage','plate','mileage','insuranceUntil','serial','configuration','endDate'])if(detailSource[key]!=null)details[key]=clean(detailSource[key],120);
 if(detailSource.art&&Object.hasOwn(ITEM_ART,detailSource.art))details.art=detailSource.art;
 if(status!=='USING'){details.endDate=validWalletDay(details.endDate);if(details.endDate<purchaseDate)throw Error('售出或停用日期不能早于购买日期');}else delete details.endDate;
 return {name,category:b.category,brand:clean(b.brand,40),model:clean(b.model,80),purchaseDate,price:price/100,resale:resale===null?null:resale/100,warrantyUntil,status,image,note:clean(b.note,500),details};
}
function decode(r,{images=true,today=toBeijingDateStr()}={}){const details=JSON.parse(r.details_json),usedDays=Math.max(1,days(r.purchase_date,r.status==='USING'?today:details.endDate||today)+1),price=r.price_cents/100,resale=r.resale_cents==null?null:r.resale_cents/100;return {id:r.id,name:r.name,category:r.category,brand:r.brand,model:r.model,purchaseDate:r.purchase_date,price,resale,warrantyUntil:r.warranty_until,status:r.status,note:r.note,details,...(images?{image:r.image_data}:{}),usedDays,dailyCost:Math.round(price/usedDays*100)/100,warrantyDays:r.warranty_until?days(today,r.warranty_until):null,createdAt:r.created_at,updatedAt:r.updated_at};}
export function belongingsSnapshot({images=true}={}){const rows=all('SELECT * FROM personal_belongings ORDER BY purchase_date DESC,id DESC'),items=rows.map(r=>decode(r,{images}));return {categories:BELONGING_CATEGORIES,items,total:items.length,purchaseTotal:items.reduce((n,x)=>n+Math.round(x.price*100),0)/100,resaleTotal:items.some(x=>x.resale!==null)?items.reduce((n,x)=>n+Math.round((x.resale||0)*100),0)/100:null,notice:'日均成本=购买价÷持有天数；残值由本人填写。物品单独管理，不并入投资收益或重复扣钱包。'};}
export function saveBelonging(body={},id=null){return walletMutation('belonging.save:'+String(id),body.requestId,body,()=>{
 const row=id===null?null:get('SELECT * FROM personal_belongings WHERE id=?',Number(id));if(id!==null&&!row)throw Error('物品已删除，请刷新');
 if(row&&body.expectedUpdatedAt!==row.updated_at)throw Error('物品已变化，请刷新后再修改');
 if(id===null&&get('SELECT COUNT(*) AS n FROM personal_belongings').n>=200)throw Error('最多登记200件物品，请先整理旧物品');
 const s=spec(body,row?decode(row):{}),now=row?new Date(Math.max(Date.now(),Date.parse(row.updated_at)+1)).toISOString():nowIso();
 if(row){run('UPDATE personal_belongings SET name=?,category=?,brand=?,model=?,purchase_date=?,price_cents=?,resale_cents=?,warranty_until=?,status=?,image_data=?,details_json=?,note=?,updated_at=? WHERE id=?',s.name,s.category,s.brand,s.model,s.purchaseDate,Math.round(s.price*100),s.resale===null?null:Math.round(s.resale*100),s.warrantyUntil,s.status,s.image,JSON.stringify(s.details),s.note,now,row.id);return {id:row.id};}
 const result=run('INSERT INTO personal_belongings(name,category,brand,model,purchase_date,price_cents,resale_cents,warranty_until,status,image_data,details_json,note,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',s.name,s.category,s.brand,s.model,s.purchaseDate,Math.round(s.price*100),s.resale===null?null:Math.round(s.resale*100),s.warrantyUntil,s.status,s.image,JSON.stringify(s.details),s.note,now,now);return {id:Number(result.lastInsertRowid)};
 });}
export function deleteBelonging(id,body={}){return tx(()=>{const row=get('SELECT * FROM personal_belongings WHERE id=?',Number(id));if(!row)throw Error('物品不存在');if(body.expectedUpdatedAt!==row.updated_at)throw Error('物品已变化，请刷新后再删除');run('DELETE FROM personal_belongings WHERE id=?',row.id);return {id:row.id,deleted:true};});}
