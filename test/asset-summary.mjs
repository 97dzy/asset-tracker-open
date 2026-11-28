import assert from 'node:assert/strict';import {mkdtempSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
process.env.TRACKER_DB=join(mkdtempSync(join(tmpdir(),'asset-summary-')),'test.db');
const NativeDate=Date;globalThis.Date=class extends NativeDate{constructor(...a){super(...(a.length?a:['2026-11-15T12:00:00Z']));}static now(){return NativeDate.parse('2026-11-15T12:00:00Z');}};
const {walletExpenseDetails,addWalletEntry,addWalletDebt,walletSnapshot,walletCurrentTotals}=await import('../src/wallet.js');const {setAccountBalance,addBenefitPlan,processWalletBenefits}=await import('../src/wallet-finance.js');
const {cashflowRatio}=await import('../public/cashflow-ratio.js');const {renderWallet}=await import('../public/wallet-ui.js');const {renderWalletBrief}=await import('../public/wallet-brief.js');
for(const [amount,date] of [[10,'2026-11-15'],[20,'2026-11-01'],[30,'2026-10-01'],[50,'2025-11-15']])addWalletEntry({kind:'EXPENSE',amount,date,category:'lunch',accountId:'unlinked'});
addWalletEntry({kind:'INCOME',amount:100,date:'2026-11-15',category:'salary',accountId:'unlinked'});addWalletDebt({name:'借款',direction:'OWED',principal:200,startDate:'2026-11-15',accountId:'unlinked'});
assert.deepEqual(walletCurrentTotals('2026-11-15'),{today:'2026-11-15',month:'2026-11',year:'2026',todayExpense:10,monthExpense:30,yearExpense:60});
assert.equal(walletExpenseDetails('today').total,10);assert.equal(walletExpenseDetails('month').total,30);assert.equal(walletExpenseDetails('year').total,60);assert.equal(walletExpenseDetails('year').count,3);assert.equal(walletExpenseDetails('year',999).offset,0);assert.throws(()=>walletExpenseDetails('all'),/范围/);
const w=walletSnapshot('2026-10');assert.equal(w.summary.expense,30);assert.equal(w.debts.owedRemaining,200);assert.equal(w.currentTotals.monthExpense,30);
let html=renderWallet(w,{today:'2026-11-15'});for(const label of ['今日支出','本月日常支出','全年日常支出','待还款','待收回','医保账户余额','公积金账户余额','养老保险账户余额','企业年金账户余额'])assert.ok(html.includes(label));
assert.match(cashflowRatio(100,25),/80.0%/);assert.match(cashflowRatio(0,20),/100.0%/);assert.match(cashflowRatio(0,0),/暂无收支/);assert.doesNotMatch(cashflowRatio(0,0),/NaN|Infinity|50.0%/);assert.match(renderWalletBrief({summary:{income:100,expense:25,net:75}}),/cf-ratio/);assert.doesNotMatch(renderWalletBrief({summary:{income:100,expense:25,net:75}}),/<svg/);
const brief=renderWalletBrief({summary:{income:100,expense:25,net:75}});
assert.equal((brief.match(/¥100\.00/g)||[]).length,1);
assert.equal((brief.match(/¥25\.00/g)||[]).length,1);


const db=await import('../src/db.js');const indexed=db.all('EXPLAIN QUERY PLAN SELECT id FROM wallet_entries WHERE entry_date>=? AND entry_date<=? ORDER BY entry_date DESC,id DESC LIMIT 20','2026-11-01','2026-11-30');assert(indexed.some(r=>r.detail.includes('SEARCH')&&r.detail.includes('idx_wallet_entries_date')));const {walletExport}=await import('../src/wallet.js');assert.equal(walletExport('2026-11').entries.length,3);assert.equal(walletSnapshot('2026-11',{kind:'EXPENSE',limit:1,offset:1}).entries[0].amount,20);

const {exportBackup}=await import('../src/transfer.js');
assert.equal(db.get("SELECT name FROM sqlite_master WHERE name='life_events'"),null);
setAccountBalance('alipay',{balance:100,date:'2026-11-15'});
const ordinaryExpense=addWalletEntry({kind:'EXPENSE',amount:12,date:'2026-11-15',category:'lunch',accountId:'alipay'});
db.run('CREATE TABLE life_events (id INTEGER PRIMARY KEY, wallet_entry_id INTEGER REFERENCES wallet_entries(id) ON DELETE SET NULL, title TEXT)');
db.run('INSERT INTO life_events VALUES (?, ?, ?)',1,ordinaryExpense.id,'archived journal');
const backup=exportBackup();
assert.ok(!Object.hasOwn(backup.tables,'life_events'));
assert.ok(backup.tables.wallet_entries.some(entry=>entry.id===ordinaryExpense.id));
const {accountBalance}=await import('../src/wallet-finance.js');
const {deleteWalletEntry}=await import('../src/wallet.js');
assert.equal(accountBalance('alipay'),8800);
deleteWalletEntry(ordinaryExpense.id);
assert.equal(accountBalance('alipay'),10000);
assert.equal(db.get('SELECT title FROM life_events WHERE id=1').title,'archived journal');
assert.equal(db.get('SELECT wallet_entry_id FROM life_events WHERE id=1').wallet_entry_id,null);

const homeBill=renderWalletBrief({month:'2026-11',daily:[{expense:12.5}],summary:{income:100,expense:12.5,net:87.5},details:{count:2,todayExpense:62.5,categories:[{label:'<餐饮>',total:12.5}],recent:[]}});
assert.match(homeBill,/定投合计 ¥50\.00/);
assert.match(homeBill,/日常 ¥12\.50/);
assert.match(homeBill,/&lt;餐饮&gt;/);
const dcaOnly=renderWalletBrief({daily:[{expense:0}],details:{todayExpense:50}});
assert.match(dcaOnly,/定投合计 ¥50\.00/);
assert.match(dcaOnly,/本月还没有日常账单/);
assert.doesNotMatch(renderWalletBrief({details:{todayExpense:50}}),/定投合计/);
