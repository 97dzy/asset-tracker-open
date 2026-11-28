import {createHash} from 'node:crypto';
import {all,get,run,tx} from './db.js';
import {parseCsv} from './transfer.js';
import {walletCategoryCatalog} from './wallet-category-store.js';
import {insertWalletEntry} from './wallet-entry-insert.js';
import {resolveWalletEntryAccountInTransaction} from './wallet.js';
import {cents,requireAccount,validWalletDay} from './wallet-finance.js';
import {nowIso} from './util.js';

const MAX_ROWS=500;
const names={
  date:['date','日期','交易日期','交易时间','记账日期','记账时间','入账日期','交易发生时间'],
  direction:['direction','kind','方向','收支','收/支','收支类型','收入/支出'],
  amount:['amount','金额','金额(元)','交易金额','交易金额(元)','发生额'],
  note:['note','description','摘要','备注','商品','商品说明','交易摘要','用途'],
  payee:['交易对方','对方名称','商户名称','payee'],
  method:['支付方式','收/付款方式','收付款方式','付款方式','支付渠道','method'],
  id:['id','流水号','交易单号','交易订单号','交易流水号','银行流水号','外部单号'],
  status:['当前状态','交易状态','状态','status'],
  type:['交易类型','交易分类','业务类型','type'],
};
const key=value=>String(value||'').normalize('NFKC').trim().toLowerCase().replace(/\s/g,'');
const digest=parts=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const special=/转账|提现|充值|还款|退款|理财|定投|基金申购/;

function statementRows(csv) {
  if(typeof csv!=='string'||!csv.trim()||csv.length>480000)throw Error('请选择有效 CSV，单次最多 500 笔');
  const lines=parseCsv(csv);
  let header,first;
  for(let i=0;i<Math.min(lines.length,80);i++){
    const columns=lines[i].map(key);
    const found=Object.fromEntries(Object.entries(names).map(([field,options])=>[field,columns.findIndex(column=>options.includes(column))]));
    if(found.date>=0&&found.amount>=0){header=found;first=i+1;break;}
  }
  if(!header)throw Error('找不到日期和金额列，请使用支付宝、微信 CSV，或下载通用模板');
  const records=[],seen=new Map();
  for(let i=first;i<lines.length;i++){
    const read=field=>String(lines[i][header[field]]??'').trim();
    const timestamp=read('date').normalize('NFKC');
    if(!/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/.test(timestamp)){
      if(!timestamp||/^(?:[-_=]{3,}|共\s*\d+\s*笔|合计[:：\s]*$)/.test(timestamp))continue;
      throw Error('CSV 第 '+(i+1)+' 行日期无法识别');
    }
    const date=validWalletDay(timestamp.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/).slice(1).map((part,j)=>j?part.padStart(2,'0'):part).join('-'));
    const raw=read('amount').normalize('NFKC').replace(/[¥,\s]/g,'');
    if(!/^[+-]?\d+(?:\.\d{1,2})?$/.test(raw))throw Error('CSV 第 '+(i+1)+' 行金额无效');
    const amount=cents(Math.abs(Number(raw)),{zero:true});
    if(!amount)continue;
    const direction=key(read('direction'));
    const kind=['支出','支','expense','借'].includes(direction)?'EXPENSE':['收入','收','income','贷'].includes(direction)?'INCOME':
      header.direction<0?(Number(raw)<0?'EXPENSE':'INCOME'):null;
    const type=read('type'),status=read('status');
    const label=read('note')||read('payee')||type||'账单导入';
    const blocked=!!status&&!/成功|已收款|已收钱|已转账|已入账|已到账|已存入|completed|success/i.test(status);
    const record={line:i+1,date,kind,amount:amount/100,label:label.slice(0,200),method:read('method').slice(0,160),
      special:special.test(type)||special.test(label)||/退款/.test(status),blocked};
    const external=read('id').replace(/^['\t]+/,'').trim();
    const signature=digest(external&&external!=='/'&&external!=='—'?['id',external]:[timestamp,kind,amount,label,record.method]);
    const ordinal=(seen.get(signature)||0)+1;
    seen.set(signature,ordinal);
    record.fingerprint=external&&external!=='/'&&external!=='—'?signature:digest([signature,ordinal]);
    records.push(record);
    if(records.length>MAX_ROWS)throw Error('单次最多 500 笔，请分段导入');
  }
  if(!records.length)throw Error('CSV 中没有可读取的账单行');
  return records;
}

function statementPlan({accountId,csv,method='',endDate='',statementBalance}={}) {
  const account=requireAccount(accountId);
  if(!account||account.id==='huabei')throw Error('请选择已设置余额的现金账户；花呗还款请使用花呗账单');
  const parsed=statementRows(csv);
  const methods=[...new Set(parsed.map(row=>row.method).filter(Boolean))].sort();
  const methodRequired=methods.length>1&&!method;
  if(method&&!methods.includes(method))throw Error('该账单没有此支付方式');
  const rows=parsed.filter(row=>!method||row.method===method);
  const dates=rows.map(row=>row.date).sort();
  const start=dates[0],end=validWalletDay(endDate||dates.at(-1));
  if(end<dates.at(-1))throw Error('账单截止日不能早于最后一条交易');
  const balanceDate=get("SELECT MIN(movement_date) AS date FROM wallet_movements WHERE account_id=? AND reference_type='balance'",account.id)?.date;
  const balance=balanceDate&&end>=balanceDate?get('SELECT COALESCE(SUM(delta_cents),0) AS n FROM wallet_movements WHERE account_id=? AND movement_date<=?',account.id,end).n:null;
  const target=statementBalance==null||statementBalance===''?null:cents(statementBalance,{zero:true});
  const links=all('SELECT fingerprint,target_kind,target_id FROM wallet_statement_links WHERE account_id=?',account.id);
  const done=new Set(links.map(link=>link.fingerprint)),used=new Set(links.map(link=>link.target_kind+':'+link.target_id));
  const candidates=new Map();
  const add=(signature,value)=>{if(!candidates.has(signature))candidates.set(signature,[]);candidates.get(signature).push(value);};
  if(!methodRequired){
    const movements=all(`SELECT m.id,m.delta_cents,m.movement_date,m.reference_type,m.note,
      e.id AS entry_id,e.note AS entry_note,e.entry_date,e.kind,e.amount
      FROM wallet_movements m LEFT JOIN wallet_entries e ON m.reference_type='entry' AND m.reference_id=CAST(e.id AS TEXT)
      WHERE m.account_id=? AND COALESCE(e.entry_date,m.movement_date) BETWEEN ? AND ?
        AND m.reference_type<>'balance' AND (m.delta_cents<>0 OR e.id IS NOT NULL)`,account.id,start,end);
    for(const m of movements){
      const type=m.entry_id?'entry':'movement',id=m.entry_id||m.id;
      const delta=m.entry_id?Math.round(m.amount*100)*(m.kind==='EXPENSE'?-1:1):m.delta_cents;
      if(!used.has(type+':'+id))add((m.entry_date||m.movement_date)+':'+delta,{type,id,mode:'existing',label:m.entry_note||m.note||m.reference_type});
    }
    const entries=all(`SELECT e.id,e.kind,e.amount,e.entry_date,e.note,e.category,e.account_pending FROM wallet_entries e
      WHERE e.entry_date BETWEEN ? AND ? AND NOT EXISTS(
        SELECT 1 FROM wallet_movements m WHERE m.reference_type='entry' AND m.reference_id=CAST(e.id AS TEXT)
      )`,start,end);
    for(const e of entries)if(!used.has('entry:'+e.id)){
      add(e.entry_date+':'+Math.round(e.amount*100)*(e.kind==='EXPENSE'?-1:1),
        {type:'entry',id:e.id,mode:e.account_pending?'pending':'unlinked',label:e.note||e.category});
    }
  }
  return {account:{id:account.id,name:account.name,baseline:account.baseline_date},methods,methodRequired,end,
    balance:balance===null?null:balance/100,statementBalance:target===null?null:target/100,
    difference:target===null||balance===null?null:(target-balance)/100,
    rows:rows.map(row=>{
      const duplicate=done.has(row.fingerprint);
      done.add(row.fingerprint);
      const signed=Math.round(row.amount*100)*(row.kind==='EXPENSE'?-1:1);
      const matches=row.kind&&!row.blocked&&!duplicate?candidates.get(row.date+':'+signed)||[]:[];
      return {...row,duplicate,matches:matches.filter(m=>!row.special||m.mode==='existing').slice(0,12),
        canCreate:!duplicate&&!row.blocked&&!!row.kind&&!row.special,requiresIncluded:row.date<account.baseline_date};
    })};
}

export function previewWalletStatement(body){return statementPlan(body);}

export function commitWalletStatement(body={}) {
  const {actions}=body;
  if(!Array.isArray(actions)||!actions.length||actions.length>MAX_ROWS)throw Error('请选择需要处理的账单行');
  return tx(()=>{
    const plan=statementPlan(body);
    if(plan.methodRequired)throw Error('请先选择实际支付方式');
    const rows=new Map(plan.rows.map(row=>[row.line,row]));
    const categories=walletCategoryCatalog();
    const seen=new Set(),targets=new Set();
    let matched=0,created=0,already=0;
    const ordered=[...actions].sort((a,b)=>Number(rows.get(b?.line)?.kind==='INCOME')-Number(rows.get(a?.line)?.kind==='INCOME'));
    for(const action of ordered){
      const row=rows.get(action?.line);
      if(!row||seen.has(row.line))throw Error('账单选择已变化，请重新预览');
      seen.add(row.line);
      if(row.duplicate){already++;continue;}
      let type='entry',id;
      if(action.action==='match'){
        const match=row.matches.find(item=>item.type===action.type&&item.id===action.id);
        if(!match)throw Error('第 '+row.line+' 行的匹配对象已变化，请重新预览');
        ({type,id}=match);
        const target=type+':'+id;
        if(targets.has(target))throw Error('两条账单选中了同一笔记录，请分别核对');
        targets.add(target);
        if(match.mode!=='existing'){
          const mode=action.included?'included':'apply';
          if(match.mode==='pending')resolveWalletEntryAccountInTransaction(id,{accountId:plan.account.id,mode});
          else {
            run('UPDATE wallet_entries SET account_pending=1 WHERE id=? AND account_pending=0',id);
            resolveWalletEntryAccountInTransaction(id,{accountId:plan.account.id,mode});
          }
        }
        matched++;
      }else if(action.action==='create'&&row.canCreate){
        const allowed=categories[row.kind==='INCOME'?'income':'expense'];
        const category=String(action.category||'other');
        if(!allowed.some(item=>(Array.isArray(item)?item[0]:item.key)===category))throw Error('账单分类无效');
        if(row.requiresIncluded&&!action.included)throw Error('第 '+row.line+' 行早于余额起算日，请核对是否已计入余额');
        id=insertWalletEntry({kind:row.kind,category,amount:row.amount,date:row.date,note:row.label,
          accountId:action.included?'pending':plan.account.id}).id;
        if(action.included)resolveWalletEntryAccountInTransaction(id,{accountId:plan.account.id,mode:'included'});
        created++;
      }else throw Error('第 '+row.line+' 行不支持此处理方式，请核对账单');
      run('INSERT INTO wallet_statement_links(account_id,fingerprint,target_kind,target_id,created_at) VALUES(?,?,?,?,?)',
        plan.account.id,row.fingerprint,type,id,nowIso());
    }
    const after=statementPlan(body);
    return {matched,created,already,end:after.end,balance:after.balance,statementBalance:after.statementBalance,difference:after.difference};
  });
}
