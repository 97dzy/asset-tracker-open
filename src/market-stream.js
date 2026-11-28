import {providerInterval,periodAllowed} from '../public/market-periods.js';
export function marketStreamConfig(provider,symbol,interval){
  if(!['binance','okx','kraken'].includes(provider)||!/^[A-Z0-9]{2,20}$/.test(symbol)||symbol==='ETHS'||!periodAllowed('CRYPTO',interval))throw Error('不支持的实时行情');
  const native=providerInterval(provider,interval);if(native==null)throw Error('该来源不支持此周期');
  if(provider==='binance')return {url:`https://data-stream.binance.vision/ws/${symbol.toLowerCase()}usdt@kline_${native}`};
  if(provider==='okx')return {url:'https://ws.okx.com/ws/v5/business',subscribe:{op:'subscribe',args:[{channel:'candle'+native,instId:symbol+'-USDT'}]},heartbeat:true};
  return {url:'https://ws.kraken.com/v2',subscribe:{method:'subscribe',params:{channel:'ohlc',symbol:[symbol+'/USD'],interval:native,snapshot:true}}};
}

// Called ONLY after normal session and same-origin checks. One fixed market
// subscription, no client commands, no arbitrary URLs and no account data.
export async function openMarketStream(request,{fetcher=fetch,Pair=globalThis.WebSocketPair,respond=(client)=>new Response(null,{status:101,webSocket:client})}={}){
  if(request.method!=='GET')return new Response('Method not allowed',{status:405});
  const query=new URL(request.url).searchParams;
  let config;
  try{config=marketStreamConfig(query.get('provider'),String(query.get('symbol')||'').toUpperCase(),query.get('interval')||'1d');}
  catch(error){return Response.json({error:error.message},{status:400});}
  if(request.headers.get('Upgrade')?.toLowerCase()!=='websocket')return new Response('WebSocket upgrade required',{status:426});
  let upstream;
  // AbortSignal.timeout survives the successful handshake and can terminate
  // the established WebSocket later. Bound only the handshake, then disarm.
  const handshake=new AbortController(),handshakeTimer=setTimeout(()=>handshake.abort(),10000);
  try{
    const response=await fetcher(config.url,{headers:{Upgrade:'websocket'},signal:handshake.signal});
    upstream=response.webSocket;
    if(response.status!==101||!upstream)throw Error('Upstream handshake rejected');
  }catch{return Response.json({error:'实时通道暂不可用，将继续备用更新'},{status:502});}
  finally{clearTimeout(handshakeTimer);}
  const [client,server]=Object.values(new Pair());let closed=false,heartbeat,lifetime,lastUpstream=Date.now();
  const stop=(code=1000,reason='Market stream closed')=>{if(closed)return;closed=true;clearInterval(heartbeat);clearTimeout(lifetime);for(const socket of [server,upstream])try{socket.close(code,reason);}catch{}};
  server.accept();upstream.accept();
  upstream.addEventListener('message',event=>{
    if(closed)return;
    lastUpstream=Date.now();
    if(typeof event.data!=='string'||event.data.length>131072){stop();return;}
    try{server.send(event.data);}catch{stop();}
  });
  for(const socket of [server,upstream])for(const name of ['close','error'])socket.addEventListener(name,()=>stop());
  // A client may subscribe only to the validated market chosen in the URL.
  server.addEventListener('message',event=>{if(event.data==='{"type":"market-ping"}')try{server.send('{"type":"market-heartbeat"}');}catch{stop();}});
  try{if(config.subscribe)upstream.send(JSON.stringify(config.subscribe));}catch{stop();return Response.json({error:'实时通道已断开'},{status:502});}
  heartbeat=setInterval(()=>{if(Date.now()-lastUpstream>45000){stop(1011,'Upstream timeout');return;}try{if(config.heartbeat)upstream.send('ping');server.send('{"type":"market-heartbeat"}');}catch{stop();}},15000);
  lifetime=setTimeout(()=>stop(1012,'Session refresh'),20*60*1000); // planned reconnect rechecks session without source penalty
  return respond(client);
}
