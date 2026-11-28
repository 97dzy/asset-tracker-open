import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
process.env.TRACKER_DB=join(mkdtempSync(join(tmpdir(),'benefit-balances-')),'test.db');
const RealDate=Date;let today='2026-11-17';globalThis.Date=class extends RealDate{constructor(...a){super(...(a.length?a:[today+'T04:00:00Z']));}static now(){return new RealDate(today+'T04:00:00Z').getTime();}};
globalThis.fetch=async()=>{throw Error('Network forbidden');};
const f=await import('../src/wallet-finance.js'),{walletSnapshot}=await import('../src/wallet.js'),{renderWallet,renderWalletMetric,renderWalletBenefitBalance}=await import('../public/wallet-ui.js');
const {previewSiteForm,applySiteForm}=await import('../src/agent-site-forms.js');
const {exportBackup,restoreBackup}=await import('../src/transfer.js');
for(const type of ['medical','pension','housing','annuity'])f.recordManualBenefitPayment({type,date:today,employee:100,employer:200,mode:'PAYROLL'});
assert.equal(f.benefitAccount('medical').balance,100);assert.equal(f.benefitAccount('pension').balance,100);
assert.equal(f.benefitAccount('housing').balance,300);assert.equal(f.benefitAccount('annuity').balance,300);
let w=walletSnapshot('2026-11');const html=renderWallet(w,{today});
for(const [type,name] of Object.entries(f.BENEFIT_TYPES)){
 assert.ok(html.includes(name+'账户余额'));const card=html.match(new RegExp('<button class="wl-metric"[^>]*data-target="'+type+'"[\\s\\S]*?</button>'))?.[0];assert.ok(card);assert.ok(card.includes('class="up"'));
 if(f.personalBenefit(type)){assert.ok(!card.includes('单位'));assert.ok(!renderWalletMetric(w,{target:type},today).includes('单位 ¥'));}
}
assert.ok(!html.includes('累计缴费'));
const payload={type:'housing',balance:1234,date:today,expectedBalance:300,expectedUpdatedAt:null};
const preview=previewSiteForm('benefits.balance',payload,'benefit-balance-preview');assert.equal(f.benefitAccount('housing').balance,300,'preview rolls back');
assert.ok(preview);const beforeCash=f.accountSnapshot().total;
f.setBenefitBalance('housing',{...payload,requestId:'housing-balance-0001'});f.setBenefitBalance('housing',{...payload,requestId:'housing-balance-0001'});
assert.equal(f.benefitAccount('housing').balance,1234);assert.equal(f.accountSnapshot().total,beforeCash);
assert.throws(()=>f.setBenefitBalance('housing',payload),/余额已变化/);
assert.throws(()=>f.setBenefitBalance('housing',{...payload,expectedBalance:1234,date:'2027-01-01'}),/未来/);
const backup=exportBackup();restoreBackup(backup);assert.equal(f.benefitAccount('housing').balance,1234);
// A confirmed balance already includes all entries through its date. Historical
// corrections must not add/subtract the same contribution a second time.
const old=f.financeSnapshot().benefits.payments.find(p=>p.type==='housing');f.cancelBenefitPayment(old.id);assert.equal(f.benefitAccount('housing').balance,1234);
today='2026-11-18';f.recordManualBenefitPayment({type:'housing',date:today,employee:10,employer:20,mode:'PAYROLL'});assert.equal(f.benefitAccount('housing').balance,1264);
w=walletSnapshot('2026-11');assert.ok(renderWalletBenefitBalance(w,'housing',today).includes('value="1264"'));
assert.equal(f.financeSnapshot().benefits.payments.length,5);
console.log('Benefit balances: personal-only medical/pension, employer housing/annuity, red cards, official balance calibration, preview rollback, stale/idempotent writes, backups and no double counting passed');
