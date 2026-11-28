import {all,get,run,tx} from './db.js';
import {WALLET_CATEGORY_GROUPS} from './wallet-categories.js';
export function walletCategoryCatalog(){
 const rows=all('SELECT * FROM wallet_custom_categories ORDER BY created_at,key');
 if(!rows.length)return {groups:WALLET_CATEGORY_GROUPS,expense:WALLET_CATEGORY_GROUPS.expense.flatMap(g=>g.items),income:WALLET_CATEGORY_GROUPS.income.flatMap(g=>g.items)};
 const groups=structuredClone(WALLET_CATEGORY_GROUPS);
 for(const r of rows){const list=groups[r.kind==='INCOME'?'income':'expense'];let g=list.find(x=>x.key===r.group_key);if(!g){g={key:r.group_key,label:r.group_label,items:[],subgroups:[]};list.push(g);}let sub=g.subgroups.find(x=>x.key===r.sub_key);if(!sub){sub={key:r.sub_key,label:r.sub_label,items:[]};g.subgroups.push(sub);}const item=[r.key,r.label];sub.items.push(item);g.items.push(item);}
 return {groups,expense:groups.expense.flatMap(g=>g.items),income:groups.income.flatMap(g=>g.items)};
}
const name=v=>String(v||'').trim();
export function addWalletCategory(body={}){return tx(()=>{
 const kind=body.kind;if(!['EXPENSE','INCOME'].includes(kind))throw Error('请选择收支方向');
 const catalog=walletCategoryCatalog(),groups=catalog.groups[kind.toLowerCase()],groupName=name(body.groupName),subName=name(body.subName),label=name(body.label);
 if(!label||label.length>40||groupName.length>30||subName.length>30)throw Error('一级、二级名称最多30字，具体用途为1–40字');
 let g=groupName?groups.find(x=>x.label===groupName):groups.find(x=>x.key===body.groupKey);
 if(!g&&!groupName)throw Error('请选择一级分类');
 if(!g)g={key:'custom_'+crypto.randomUUID(),label:groupName,subgroups:[]};
 let sub=subName?g.subgroups.find(x=>x.label===subName):g.subgroups.find(x=>x.key===body.subKey);
 if(!sub&&!subName)throw Error('请选择二级分类或填写新名称');
 if(!sub)sub={key:'custom_'+crypto.randomUUID(),label:subName,items:[]};
 const existing=sub.items.find(x=>x[1]===label);if(existing)return {key:existing[0],groupKey:g.key,subKey:sub.key,categories:catalog};
 if(get('SELECT COUNT(*) AS n FROM wallet_custom_categories').n>=500)throw Error('自定义分类已达500项');
 const key='custom_'+crypto.randomUUID();run('INSERT INTO wallet_custom_categories(key,kind,group_key,group_label,sub_key,sub_label,label,created_at) VALUES(?,?,?,?,?,?,?,?)',key,kind,g.key,g.label,sub.key,sub.label,label,new Date().toISOString());
 return {key,groupKey:g.key,subKey:sub.key,categories:walletCategoryCatalog()};
});}
