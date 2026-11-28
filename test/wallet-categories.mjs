import assert from 'node:assert/strict';import {mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
process.env.TRACKER_DB=join(mkdtempSync(join(tmpdir(),'wallet-groups-')),'test.db');globalThis.fetch=async()=>{throw Error('Network disabled');};
const {WALLET_CATEGORY_GROUPS,walletCategoryGroup}=await import('../src/wallet-categories.js');
const {addWalletEntry,walletSnapshot,walletExport}=await import('../src/wallet.js');
const {renderWalletEntry,renderWallet,walletCategoryPath,updateWalletCategoryForm}=await import('../public/wallet-ui.js');
for(const groups of Object.values(WALLET_CATEGORY_GROUPS)){const keys=groups.flatMap(g=>g.items.map(([key])=>key));assert.equal(new Set(keys).size,keys.length);assert.ok(groups.every(g=>g.items.length&&g.label));}
const month=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(new Date()).slice(0,7),date=month+'-01';
for(const [kind,category,amount] of [['EXPENSE','dining',10],['EXPENSE','lunch',20],['EXPENSE','coffee',5],['EXPENSE','rent',100],['INCOME','salary',1000],['INCOME','year_bonus',200]])addWalletEntry({kind,category,amount,date,note:category==='lunch'?'牛肉面午餐':''});
assert.throws(()=>addWalletEntry({kind:'EXPENSE',category:'year_bonus',amount:1,date}));assert.throws(()=>addWalletEntry({kind:'INCOME',category:'lunch',amount:1,date}));
const w=walletSnapshot(month);assert.equal(w.summary.expense,135);assert.equal(w.summary.income,1200);assert.equal(w.byGroup.find(g=>g.key==='food').total,35);assert.equal(w.byCategory.find(g=>g.key==='dining').label,'餐饮');assert.equal(w.byGroup.reduce((n,g)=>n+g.total,0),135);
assert.equal(walletCategoryGroup('INCOME','year_bonus').label,'工资薪酬');assert.equal(walletCategoryPath(w,{kind:'EXPENSE',category:'lunch'}),'餐饮饮食 / 正餐与外食 / 午餐');assert.equal(walletCategoryPath(w,{kind:'INCOME',category:'salary'}),'工资薪酬 / 固定工资 / 工资');assert.equal(walletCategoryPath(w,{kind:'EXPENSE',category:'old_unknown'}),'old_unknown');
assert.ok(walletExport(month).categories.groups.income.length>1);const modal=renderWalletEntry(w,date);assert.match(modal,/name="categoryGroup"/);assert.match(modal,/三级具体用途/);assert.match(modal,/具体事项/);assert.match(modal,/data-wallet-category-leaf required disabled/);
assert.match(renderWallet(w,{today:date}),/牛肉面午餐/);assert.match(renderWallet(w,{today:date}),/餐饮饮食 \/ 正餐与外食 \/ 午餐/);assert.match(renderWallet(w,{today:date}),/data-act="wallet-category-view"/);
const parent={value:'food',innerHTML:''},mid={value:'',innerHTML:'',disabled:true},child={value:'',innerHTML:'',disabled:true},note={value:'保留这段事项',placeholder:''},preview={textContent:''};
const form={elements:{kind:{value:'EXPENSE'},categoryGroup:parent,categorySub:mid,category:child,note},querySelector:()=>preview};
updateWalletCategoryForm(form,w);assert.equal(mid.disabled,false);assert.equal(child.disabled,true);mid.value='meals';updateWalletCategoryForm(form,w,{subChanged:true});assert.match(child.innerHTML,/午餐/);assert.equal(note.value,'保留这段事项');
parent.value='employment';form.elements.kind.value='INCOME';updateWalletCategoryForm(form,w);mid.value='salary';updateWalletCategoryForm(form,w,{subChanged:true});assert.match(child.innerHTML,/工资/);assert.doesNotMatch(child.innerHTML,/午餐/);assert.equal(note.value,'保留这段事项');
console.log('Wallet category tree: unique stable leaves, legacy labels, direction validation, group totals, three-level paths and draft-preserving updates passed');
