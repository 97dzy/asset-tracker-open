// Explicit assistant requests only. No scheduler, notifications, or plan mutations.
import {all} from './db.js';
import {fetchFundQuota,NASDAQ_QUOTA_FUNDS} from './fund-quota.js';
const cache=new Map(),inflight=new Map();
export function cachedAssistantQuota(code){return cache.get(code);}
export async function assistantQuotas({planId}={}) {
  const deadline=Date.now()+12000;
  let held;
  if(planId!==undefined){
    if(!/^[1-9]\d*$/.test(String(planId))||!Number.isSafeInteger(Number(planId)))throw Error('定投编号无效');
    held=all("SELECT a.symbol,a.name,a.category,a.market,a.currency FROM assets a JOIN dca_plans p ON p.asset_id=a.id WHERE p.id=?",Number(planId));
    if(!held.length)throw Error('定投计划不存在');
    if(held[0].market!=='CN_FUND'||held[0].currency!=='CNY'||!/^\d{6}$/.test(held[0].symbol))throw Error('仅支持人民币场外基金定投匹配申购额度');
  }else held=all("SELECT symbol,name,category FROM assets WHERE market='CN_FUND'").filter(a=>a.category==='NASDAQ100'||/纳斯达克|纳指/.test(a.name));
  const codes=[...new Set(held.map(a=>a.symbol).filter(s=>/^\d{6}$/.test(s)))].slice(0,30);
  const requested=codes.length?codes:NASDAQ_QUOTA_FUNDS;
  const rows=new Array(requested.length);let cursor=0;
  const fallback=(code,error)=>{
    const old=cache.get(code)||all('SELECT * FROM fund_quota_history WHERE code=? ORDER BY quota_date DESC LIMIT 1',code)[0];
    return {code,name:old?.name||held.find(a=>a.symbol===code)?.name||code,status:old?.status||'unknown',
      value:old?.value??old?.limit_value??null,label:old?.label||old?.limit_label||'暂未取得额度',
      fetchedAt:old?.fetchedAt||old?.fetched_at||null,source:old?.source||'',stale:true,error};
  };
  const fetchOne=async code=>{
    const hit=cache.get(code);
    if(hit&&Date.now()-Date.parse(hit.fetchedAt)<60000)return hit;
    if(inflight.has(code))return inflight.get(code);
    // Stop starting more 9-second upstream requests after this budget. A large
    // portfolio still responds within the browser's 30-second request timeout.
    if(Date.now()>=deadline)return fallback(code,'本次查询时间预算已用完，请稍后再查；不用于调整');
    const pending=fetchFundQuota(code).then(q=>{
      const row={...q,fetchedAt:new Date().toISOString(),stale:false};cache.set(code,row);return row;
    }).catch(error=>fallback(code,error.message)).finally(()=>inflight.delete(code));
    inflight.set(code,pending);return pending;
  };
  await Promise.all(Array.from({length:Math.min(4,requested.length)},async()=>{
    while(cursor<requested.length){const i=cursor++;rows[i]=await fetchOne(requested[i]);}
  }));
  return {rows,...(planId!==undefined?{planId:Number(planId)}:{}),queriedAt:new Date().toISOString(),note:'展示基金申购状态；销售平台、单笔与每日额度可能不同，请核对实际购买渠道。不自动调整涨额或恢复手动暂停。'};
}
