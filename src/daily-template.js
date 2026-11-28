import {createHash} from 'node:crypto';
import {walletMutation,recordManualBenefitPayment,validWalletDay} from './wallet-finance.js';
import {addWalletEntry} from './wallet.js';
import {saveBelonging} from './belongings.js';
import {toBeijingDateStr} from './util.js';
export function dailyTemplate(day=toBeijingDateStr()){
 validWalletDay(day);return {day,text:`每日记录 ${day}
（直接填空；空白/不确定=跳过，不表示0或没有。时间按北京时间。）

支出：用途 __；金额 __；账户 __（可增加多行）
收入：来源 __；金额 __；账户 __（可增加多行）
今天实际到账的缴费（没发生就留空）：项目 __；个人 __；单位 __
今天买的大件（没买就留空）：名称/型号 __；购买价 __；颜色/配置 __

给Agent：先读取daily.record表单和真实账户/分类，把填写内容生成一次核对草稿。未填内容跳过；不猜金额或账户。账户未知用pending。缴费只记实际到账；工资已扣不再扣款。物品登记不重复扣钱。先展示本次新增、对应日期、账户影响和已有重复项，确认后一次保存。`,rule:'使用 ledger_forms(form="daily.record") 获取字段；生成预览后确认提交。'};
}
const stable=v=>Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
export function recordDaily(body={}){
 if(Object.hasOwn(body,'events'))throw Error('模板已更新，请重新获取每日账单模板');
 const day=validWalletDay(body.day),entries=body.entries||[],contributions=body.contributions||[],belongings=body.belongings||[];
 for(const [rows,max,label] of [[entries,30,'收支'],[contributions,4,'缴费'],[belongings,5,'物品']])if(!Array.isArray(rows)||rows.length>max)throw Error(label+'记录数量不正确');
 if(!entries.length&&!contributions.length&&!belongings.length)throw Error('没有已填写的内容，未保存空记录');
 for(const e of entries)if(e.date&&e.date!==day)throw Error('收支日期需与模板日期一致');
 for(const c of contributions)if(c.date&&c.date!==day)throw Error('缴费日期需与模板日期一致');
 const payload={day,events:[],entries,contributions,belongings},key='daily:'+createHash('sha256').update(JSON.stringify(stable(payload))).digest('hex');
 const {life:_legacy,counts,...result}=walletMutation('daily.record',key,stable(payload),()=>{
  const wallet=entries.map(e=>addWalletEntry({...e,date:day,requestId:undefined}));
  const benefits=contributions.map(c=>recordManualBenefitPayment({...c,date:day,mode:'PAYROLL',accountId:null,requestId:undefined}));
  const items=belongings.map(b=>saveBelonging({...b,purchaseDate:day,requestId:undefined}));
  return {day,wallet,benefits,belongings:items,counts:{entries:wallet.length,contributions:benefits.length,belongings:items.length}};
 });
 return {...result,counts:{entries:counts.entries,contributions:counts.contributions,belongings:counts.belongings}};
}
