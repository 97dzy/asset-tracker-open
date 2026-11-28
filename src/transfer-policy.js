// Backups may retain a password HASH to avoid silently disabling authentication,
// but never transport session signing keys or notification delivery credentials.
export function portableSettings(rows,{seed=false}={}){
  return rows.filter(row=>{
    const key=String(row?.key||'');
    if(/^(life_|health_sync_|ai_)/i.test(key)||key==='notify_life_last')return false;
    if(seed&&/^(auth_|notify_)/i.test(key))return false;
    if(key==='auth_password_hash')return !seed;
    return key!=='notify_config'&&!/(secret|token|password|credential|api[_-]?key)/i.test(key);
  });
}
