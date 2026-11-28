// Prevent an ordinary production command from accidentally shipping the pending preview.
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
export function assertProductionBoundary(root=process.cwd()) {
  const suspects=['public/app.js','public/quote-dom.js','src/worker.js','src/api.js','src/schema.sql'];
  for (const path of suspects) {
    const file=join(root,path);
    if (existsSync(file) && /major-events|major_market_events|major_event_checks/.test(readFileSync(file,'utf8')))
      throw new Error(`拒绝直接发布：${path} 含尚未批准的重大事件预览。请使用已核验的隔离正式产物，不要部署当前工作目录。`);
  }
  if (existsSync(join(root,'public')) && readdirSync(join(root,'public')).some(name=>name.startsWith('major-events.')))
    throw new Error('拒绝发布：静态产物混入重大事件预览文件。');
  return true;
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try { assertProductionBoundary(process.argv[2] ? resolve(process.argv[2]) : process.cwd()); console.log('Production release boundary passed'); }
  catch(error) { console.error(error.message); process.exitCode=1; }
}
