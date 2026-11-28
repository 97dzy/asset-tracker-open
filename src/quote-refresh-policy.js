// Per runtime/isolate, not a user-supplied bypass. Regular refresh still uses
// quote TTLs and in-flight deduplication; repeated force falls back to that path.
export function createForceRefreshGate(cooldownMs=10000) {
  let last=null;
  return (requested,now=Date.now())=>{
    if(!requested)return false;
    if(last!==null&&now-last>=0&&now-last<cooldownMs)return false;
    last=now;return true;
  };
}

// Bounded response wait. The original task keeps running under Workers
// waitUntil (or the Node server), with handled rejection and no duplicate fetch.
export async function boundedRefresh(task,{budgetMs=650,waitUntil}={}) {
  const safe=Promise.resolve(task);
  waitUntil?.(safe.catch(()=>{}));
  let timer;
  try{return await Promise.race([safe,new Promise(resolve=>{timer=setTimeout(()=>resolve({refreshed:[],skipped:[],failed:[],pending:true}),budgetMs);})]);}
  finally{clearTimeout(timer);}
}
