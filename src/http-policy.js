// Shared by Node and Workers. This app has no cross-origin API consumers.
export const AUTH_OPEN=new Set(['/api/agent/device/start','/api/agent/device/poll','/api/agent/rpc','/api/auth/login','/api/auth/status','/api/auth/logout','/api/health','/api/version','/api/version/latest']);
export const MAX_BODY_BYTES=20*1024*1024;
const failure=(status,message)=>Object.assign(new Error(message),{status});
export function sameOriginRequest(origin,url){
  if(!origin)return true;try{return new URL(origin).origin===new URL(url).origin;}catch{return false;}
}
export async function readBoundedWebBody(request,limit=MAX_BODY_BYTES){
  if(Number(request.headers.get('content-length'))>limit)throw failure(413,'请求体过大（上限 20MB）');
  if(!request.body)return '';
  const reader=request.body.getReader(),decoder=new TextDecoder();let size=0;const chunks=[];
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;
    if(size>limit){await reader.cancel().catch(()=>{});throw failure(413,'请求体过大（上限 20MB）');}chunks.push(decoder.decode(value,{stream:true}));}
    chunks.push(decoder.decode());return chunks.join('');
  }finally{reader.releaseLock();}
}
