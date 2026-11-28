import {randomBytes,timingSafeEqual} from 'node:crypto';
export const SESSION_ROTATION_KEY='audit_session_rotation_20261101';
// Never ship or replay a personal ledger snapshot. Preserve existing SQL rows even
// when the old KV seed marker was lost. SQL marker + rotation commit atomically.
export function initializeCloudStore(storage){
  return storage.transactionSync(()=>{
    const sql=storage.sql,rows=q=>sql.exec(q).toArray();
    const existing=rows('SELECT COUNT(*) AS n FROM assets')[0]?.n||0;
    sql.exec("INSERT OR IGNORE INTO meta(key,value) VALUES ('cloud_bootstrap_v2',?)",existing?'existing-data':'empty-setup-required').toArray();
    const done=rows(`SELECT value FROM meta WHERE key='${SESSION_ROTATION_KEY}'`)[0];
    const password=rows("SELECT value FROM settings WHERE key='auth_password_hash'")[0]?.value;
    if(!done&&password){
      sql.exec("INSERT OR REPLACE INTO settings(key,value) VALUES('auth_secret',?)",randomBytes(32).toString('hex')).toArray();
      sql.exec('INSERT INTO meta(key,value) VALUES(?,?)',SESSION_ROTATION_KEY,new Date().toISOString()).toArray();
      return {existing:Number(existing),rotated:true};
    }
    return {existing:Number(existing),rotated:false};
  });
}
export function validBootstrapToken(request,token){
  if(typeof token!=='string'||token.length<32)return false;
  const candidate=request.headers.get('X-Ledger-Bootstrap')||'';
  const left=Buffer.from(candidate),right=Buffer.from(token);
  return left.length===right.length&&timingSafeEqual(left,right);
}
