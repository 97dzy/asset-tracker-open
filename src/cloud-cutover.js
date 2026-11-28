import {createHash,timingSafeEqual} from 'node:crypto';
import {readBoundedWebBody} from './http-policy.js';

const marker='nas-cloud-cutover-active';
const hash=value=>createHash('sha256').update(value).digest('hex');
const schema=sql=>sql.exec("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY rowid").toArray().map(row=>row.name);
const columns=(sql,name)=>sql.exec('PRAGMA table_info("'+name+'")').toArray();
const digest=rows=>hash(JSON.stringify(rows.map(row=>JSON.stringify(Object.fromEntries(Object.keys(row).sort().map(key=>[key,row[key]])))).sort()));

export function cloudCutoverActive(sql,env) {
  if(!env.CUTOVER_HASH)return true;
  return !!sql.exec('SELECT 1 FROM meta WHERE key=?',marker).toArray().length;
}

export async function handleCloudCutover(request,storage,env) {
  const json=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'no-store'}});
  const configured=env.CUTOVER_HASH||'';
  if(!/^[a-f0-9]{64}$/.test(configured)||!timingSafeEqual(Buffer.from(configured),Buffer.from(hash(request.headers.get('X-Ledger-Transfer')||''))))return json({error:'Not found'},404);
  if(cloudCutoverActive(storage.sql,env))return json({error:'Transfer closed'},409);
  const sql=storage.sql,action=new URL(request.url).pathname.split('/').at(-1);
  const names=schema(sql);
  if(action==='verify'&&request.method==='GET'){
    return json({tables:Object.fromEntries(names.map(name=>[name,digest(sql.exec('SELECT * FROM "'+name+'"').toArray())]))});
  }
  if(request.method!=='POST')return json({error:'Method not allowed'},405);
  try{
    const body=JSON.parse(await readBoundedWebBody(request,4*1024*1024));
    if(action==='activate'){
      const settings=Object.fromEntries(sql.exec("SELECT key,value FROM settings WHERE key IN ('auth_enabled','auth_secret','auth_password_hash')").toArray().map(x=>[x.key,x.value]));
      if(settings.auth_enabled!=='1'||!settings.auth_password_hash||!settings.auth_secret)throw Error('Auth configuration missing');
      if(!names.every(name=>body.tables?.[name]===digest(sql.exec('SELECT * FROM "'+name+'"').toArray())))throw Error('Final copy does not match');
      sql.exec('INSERT INTO meta(key,value) VALUES(?,?)',marker,new Date().toISOString());
      return json({active:true});
    }
    if(action!=='apply'||!Array.isArray(body.changes))return json({error:'Invalid transfer operation'},400);
    storage.transactionSync(()=>{
      // The caller supplies deletes from children to parents, then inserts
      // from parents to children. Identifiers are checked against this schema.
      for(const {table,rows,mode} of body.changes){
        if(!names.includes(table)||!Array.isArray(rows)||!['clear','delete','upsert'].includes(mode))throw Error('Invalid transfer table');
        if(mode==='clear'){sql.exec('DELETE FROM "'+table+'"');continue;}
        const info=columns(sql,table),cols=info.map(c=>c.name),pk=info.filter(c=>c.pk).sort((a,b)=>a.pk-b.pk).map(c=>c.name);
        if(!pk.length)throw Error('Primary key required');
        const quote=c=>'"'+c+'"';
        const update=cols.filter(c=>!pk.includes(c)).map(c=>quote(c)+'=excluded.'+quote(c));
        const statement=mode==='delete'
          ? 'DELETE FROM "'+table+'" WHERE '+pk.map(c=>quote(c)+'=?').join(' AND ')
          : 'INSERT INTO "'+table+'" ('+cols.map(quote).join(',')+') VALUES ('+cols.map(()=>'?').join(',')+') ON CONFLICT('+pk.map(quote).join(',')+') '+(update.length?'DO UPDATE SET '+update.join(','):'DO NOTHING');
        const fields=mode==='delete'?pk:cols;
        for(const row of rows){
          if(fields.some(c=>!Object.hasOwn(row,c)))throw Error('Column mismatch in '+table);
          sql.exec(statement,...fields.map(c=>row[c])).toArray();
        }
      }
    });
    return json({applied:true});
  }catch(error){
    // Validation failures must not expose row values or imported secrets.
    return json({error:'Transfer validation failed',kind:error.name},400);
  }
}
