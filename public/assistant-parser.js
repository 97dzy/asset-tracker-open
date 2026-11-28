import {parseLedgerText} from './ledger-parser.js?v=local-entry-2';
import {parseWebsiteCommand,commandCandidates} from './assistant-commands.js?v=command-center-2';
export {COMMAND_HELP} from './assistant-commands.js?v=command-center-2';
const norm=v=>String(v||'').normalize('NFKC').trim();
const compact=v=>norm(v).toLowerCase().replace(/\s/g,'');
const brandNames=/天弘|广发|南方|大成|摩根|招商|建信|宝盈|万家|华安|华泰柏瑞|景顺长城|国泰|嘉实|易方达|汇添富|富国/;
const validDate=s=>/^\d{4}-\d{2}-\d{2}$/.test(s||'') && Number.isFinite(Date.parse(s+'T12:00:00Z')) && new Date(s+'T12:00:00Z').toISOString().slice(0,10)===s;
const number='[+-]?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?';
export function planFingerprint(p) {
  return JSON.stringify([Number(p.id),Number(p.asset_id??p.asset?.id),p.status,Number(p.baseAmount??p.amount),p.updated_at,
    (p.amountChanges||[]).map(c=>[Number(c.id),c.effective_from,Number(c.amount)])]);
}
export function planAmountAt(p,date) {
  const changes=(p.amountChanges||[]).filter(c=>c.effective_from<=date).sort((a,b)=>a.effective_from.localeCompare(b.effective_from)||Number(a.id)-Number(b.id));
  return Number(changes.at(-1)?.amount??p.baseAmount??p.amount);
}
export function matchPlans(text,plans) {
  const t=compact(text),brand=text.match(brandNames)?.[0];
  const direct=plans.filter(p=>[p.name,p.asset?.name,p.asset?.symbol].some(v=>v && compact(v).length>=2 && t.includes(compact(v))));
  if(direct.length) return direct;
  const nasdaq=/纳斯达克|纳指|达纳斯克/.test(text),sp=/标普|S&P\s*500/i.test(text);
  if(!brand&&!nasdaq&&!sp) return [];
  return plans.filter(p=>(!brand||p.asset?.name?.includes(brand))&&(!nasdaq||/纳斯达克|纳指/.test(p.asset?.name||''))&&(!sp||/标普|S&P\s*500/i.test(p.asset?.name||'')));
}
function parseEffective(text,today) {
  if(/昨天|昨日|前天|上周|上月|去年/.test(text)) return {error:'不允许回改过去日期，请写今天或未来的明确日期。'};
  if(/下周|下月|下个?星期|月底|月初|明年/.test(text)) return {error:'请写明确生效日期，例如2026-10-08，避免猜测排期。'};
  const tokens=[...text.matchAll(/\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|(?:\d{4}年)?\d{1,2}月\d{1,2}[日号]?|今天|今日|明天|后天|下期|下一期/g)];
  if(tokens.length>1) return {error:'出现多个生效日期，请每次只调整一个日期。'};
  if(!tokens.length||/下期|下一期/.test(tokens[0][0])) return {date:'',next:true};
  const token=tokens[0][0]; let date;
  if(/今天|今日|明天|后天/.test(token)) date=new Date(Date.parse(today+'T12:00:00Z')+(/后天/.test(token)?2:/明天/.test(token)?1:0)*86400000).toISOString().slice(0,10);
  else {const parts=token.match(/\d+/g);const [y,m,d]=parts.length===3?parts:[today.slice(0,4),...parts];date=`${y}-${m.padStart(2,'0')}-${d.padStart(2,'0')}`;}
  return validDate(date)&&date>=today?{date,next:false}:{error:'助手只调整今天或未来的金额，不回改历史日期。'};
}
export function parseAssistantText(input,{assets=[],plans=[]},today) {
  const text=norm(input), errors=[];
  const result={sourceText:text,kind:'unsupported',errors,warnings:[],candidates:[],draft:null};
  if(!text||text.length>1000){errors.push('请输入一个请求，最多1000字。');return result;}
  const command=parseWebsiteCommand(text,{assets,plans});
  if(command)return command;
  if(/删除|清空|覆盖|重置|撤销|补录|立即执行|补投|密码/.test(text)){errors.push('删除、补录、立即执行和账户操作请使用专用页面，不通过助手执行。');return result;}
  const quota=/额度|限额|限购|申购状态/.test(text);
  const uncertain=/如果|假如|不(?:要|想|用|暂停|恢复|调整|改|停止)|别|勿|是否|要不要|能不能|[?？]|百分之|\d\s*%|翻倍|一半|\d\s*[万亿千百]|\d[eE][+-]?\d/;
  if(quota && /匹配|对齐|同步/.test(text)) {
    result.kind='quota_adjust';result.quotaScope='single';
    const eligible=plans.filter(p=>p.asset?.market==='CN_FUND'&&p.asset.currency==='CNY'&&/^\d{6}$/.test(p.asset.symbol));
    const matches=commandCandidates(text,eligible,'plan');
    const generic=/^(?:请|帮我|给我|我要|我想|我的|把|将|一个|某一个|某个|单个|这一个|这个|定投|计划|申购|最新|的|额度|限额|匹配|对齐|同步|一下|到|按|进行|设置|\s|[，。！!])+$/u.test(text);
    result.candidates=(matches.length?matches:generic?eligible:[]).map(p=>p.id);
    result.draft={planId:matches.length===1?matches[0].id:''};
    if(uncertain.test(text)||/不匹配|不同步|不对齐/.test(text))errors.push('请明确指定单个定投匹配额度，不执行否定或条件指令。');
    if(/全部|所有|批量|一起|同时|并且|然后|[;；]/.test(text)||new Set([...text.matchAll(new RegExp(brandNames.source,'g'))].map(m=>m[0])).size>1||new Set([...text.matchAll(/(?<!\d)\d{6}(?!\d)/g)].map(m=>m[0])).size>1)errors.push('匹配额度每次只操作一个定投，请分别处理。');
    if(!result.candidates.length)errors.push('未找到对应人民币场外基金定投，请写计划名称、基金代码或定投编号。');
    if(!result.draft.planId)result.warnings.push('请选择一个具体定投，再查询该计划的额度；不会批量调整。');
    return result;
  }
  if(quota&&/按.*(?:额度|限额)|额度.*(?:调整|降低)|检查.*定投/.test(text)) {
    result.kind='quota_adjust'; result.candidates=matchPlans(text,plans).map(p=>p.id);
    if(uncertain.test(text)) errors.push('请用明确指令检查额度，不执行否定、条件或比例操作。');
    if(!result.candidates.length && /全部|所有|我的/.test(text) && !brandNames.test(text) && !/\d{6}/.test(text)) result.candidates=plans.filter(p=>p.asset?.market==='CN_FUND'&&/纳斯达克|纳指/.test(p.asset.name)).map(p=>p.id);
    if(!result.candidates.length) errors.push('请明确要检查的定投，如“按最新额度调整我的纳指定投”。');
    return result;
  }
  const pause=/暂停|停掉|停止/.test(text),resume=/恢复|继续运行|重新开始/.test(text);
  const change=/改为|改成|调到|调整为|调整到|降到|降为|增加到|减少到|设置为|设为|调整.*金额|修改.*金额/.test(text);
  if(/定投/.test(text)&&(pause||resume||change)) {
    const modes=[pause,resume,change].filter(Boolean).length;
    result.kind=pause?'plan_pause':resume?'plan_resume':'plan_amount';
    if(modes!==1||uncertain.test(text)) errors.push('请明确一项操作：改金额、暂停或恢复，不自动执行条件、否定或比例指令。');
    const matches=matchPlans(text,plans);result.candidates=matches.map(p=>p.id);
    if(matches.length!==1) result.warnings.push(matches.length?'匹配到多个定投，请选择具体计划。':'没有唯一匹配，请选择具体计划。');
    const effective=parseEffective(text,today); if(effective.error)errors.push(effective.error);
    const amounts=[...text.matchAll(new RegExp(`(${number})\\s*(元|美元|美金|港元|港币|USDT|USD|HKD|CNY)`,'gi'))];
    const d={planId:matches.length===1?matches[0].id:'',amount:amounts.length===1?Number(amounts[0][1].replaceAll(',','')):'',effectiveFrom:effective.date||'',next:effective.next!==false,currency:amounts[0]?/USDT/i.test(amounts[0][2])?'USDT':/USD|美元|美金/i.test(amounts[0][2])?'USD':/港|HKD/i.test(amounts[0][2])?'HKD':'CNY':'',note:'一句话助手调整'};
    d.frequency=/每天|每日|\/日/.test(text)?'DAILY':/每周/.test(text)?'WEEKLY':/每月/.test(text)?'MONTHLY':'';
    if(change && (amounts.length!==1||!Number.isFinite(d.amount)||d.amount<0))errors.push('请明确一个每期金额，如“天弘定投从明天起改为每天2元”。');
    if(change && d.frequency && matches.length===1 && matches[0].frequency!==d.frequency)errors.push('计划周期与原句不一致；助手只改每期金额，不自动修改周期。');
    if(change && d.amount===0){result.kind='plan_pause';result.warnings.push('0元不能作为每期金额，改为暂停计划；暂停立即生效。');}
    if(result.kind!=='plan_amount' && (effective.date && effective.date!==today || /明天|后天|下期|下一期/.test(text)))errors.push('暂停或恢复只支持确认后立即生效，不能预约未来状态。');
    result.draft=d;return result;
  }
  if(quota){result.kind='quota';return result;}
  if(/加仓|补仓|买入|买了|购买|申购|卖出|卖了|减仓|赎回/.test(text) && !/建议|值不值得|适合|能买吗|要不要|是否/.test(text)) {
    return {...parseLedgerText(text,assets,today),kind:'trade'};
  }
  const navigation=[[/加仓建议|值得加仓|适合加仓|要不要加仓|加仓依据/,'advice'],[/通知|提醒设置/,'notify'],[/待确认|什么时候到账|何时确认/,'pending'],[/交易记录|流水/,'trades'],[/定投/,'plans'],[/今日(?:收益|盈亏|盈利|亏损)|今天.{0,8}(?:收益|盈亏|赚|亏)|当日(?:收益|盈亏)|(?:收益|盈亏).{0,8}(?:今天|今日)/,'today'],[/累计收益|总收益|一共赚|一共亏/,'total'],[/总资产|资产总览|组合|总结/,'assets'],[/持仓|成本|占比/,'positions'],[/K线|看盘|图表/i,'market']];
  const target=navigation.find(([re])=>re.test(text));
  if(target){result.kind='lookup';result.target=target[1];return result;}
  errors.push('暂未识别这个请求。可以记交易、改定投金额、暂停/恢复、检查纳指额度，或查看收益、持仓和待确认。');return result;
}
export function planCommand(result,plan,today) {
  const d=result.draft,errors=[];
  if(!plan){return {errors:['请选择具体定投计划。']};}
  const action={planId:plan.id,kind:result.kind,effectiveFrom:result.kind==='plan_amount'?(d.effectiveFrom||(plan.next_run_at&&plan.next_run_at>=today?plan.next_run_at.slice(0,10):today)):today,amount:Number(d.amount),expected:planFingerprint(plan)};
  if(result.kind==='plan_amount') {
    if(!validDate(action.effectiveFrom)||action.effectiveFrom<today)errors.push('只允许今天或未来生效，不修改历史排期。');
    if(!(action.amount>0)&&result.kind==='plan_amount')errors.push('每期金额必须大于0，0元请暂停。');
    if(d.currency&&d.currency!==plan.asset?.currency)errors.push('金额币种和计划不一致，不自动换汇。');
    if(d.frequency&&d.frequency!==plan.frequency)errors.push('计划周期与原句不一致，不自动修改周期。');
  } else if(d.effectiveFrom && d.effectiveFrom!==today) errors.push('暂停和恢复必须立即生效。');
  if(plan.end_date && (result.kind==='plan_resume' && plan.end_date<today || action.effectiveFrom>plan.end_date))errors.push('计划已结束或生效日期超过结束日，请到定投页面核对。');
  if(plan.status===(result.kind==='plan_pause'?'PAUSED':result.kind==='plan_resume'?'ACTIVE':'__'))errors.push(result.kind==='plan_pause'?'该计划已经暂停。':'该计划已经运行。');
  return {errors,action};
}
export function quotaProposal(plans,rows,today) {
  const actions=[],details=[];
  for(const p of plans) {
    const q=rows.find(r=>r.code===p.asset?.symbol), date=p.next_run_at&&p.next_run_at>=today?p.next_run_at.slice(0,10):today,amount=planAmountAt(p,date);
    let reason='不调整',action=null;
    if(p.asset?.market!=='CN_FUND'||p.asset.currency!=='CNY')reason='非人民币场外基金，不按申购额度自动换算';
    else if(!q||q.stale||q.status==='unknown')reason='额度未知或已过期，保持原计划';
    else if(p.status!=='ACTIVE')reason='计划已暂停，不擅自恢复';
    else if(p.end_date && p.end_date<today)reason='计划已结束';
    else if(q.value===0&&['paused','limited'].includes(q.status)){reason='暂停申购 / 额度0：建议暂停';action={kind:'plan_pause'};}
    else if(q.status==='limited'&&Number.isFinite(q.value)&&q.value>0&&q.value<amount){reason=`额度下降：每期降至${q.value}元，不暂停`;action={kind:'plan_amount',amount:q.value};}
    else if(q.status==='open'||q.value>=amount)reason='额度充足或上涨：保持原金额，不自动加大';
    else reason='额度口径不明确，保持原计划';
    if(action){action={...action,planId:p.id,effectiveFrom:date,expected:planFingerprint(p),quotaCode:q.code,quotaFetchedAt:q.fetchedAt};actions.push(action);}
    details.push({planId:p.id,name:p.name,amount,date,quota:q,reason,action});
  }
  // Several plans for one fund may share a per-person daily cap. Do not assume each owns the full cap.
  const counts=new Map();for(const p of plans.filter(p=>p.status==='ACTIVE'))counts.set(p.asset?.symbol,(counts.get(p.asset?.symbol)||0)+1);
  for(const d of details)if((counts.get(d.quota?.code)||0)>1&&d.quota?.status==='limited'&&d.quota.value>0){
    const i=actions.findIndex(a=>a.planId===d.planId);if(i>=0)actions.splice(i,1);d.action=null;d.reason='同一基金有多个运行计划，日额度可能共享，请手动分配，不自动给每个计划完整额度';
  }
  return {actions,details};
}
