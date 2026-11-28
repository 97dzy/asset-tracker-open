import assert from 'node:assert/strict';
import { miniSymbols, miniSource, initMiniChart } from '../public/mini-chart.js';

assert.equal(miniSymbols([{hasPosition:true,market:'CRYPTO',symbol:'ETHS',name:'ETHS'}]).some(x=>x.symbol==='ETHS'),false);
assert.ok(miniSymbols().some(x=>x.symbol==='BTC'));

class Element {
  constructor(id=''){this.id=id;this.listeners={};this.options=[];this.clientWidth=500;this.clientHeight=180;this.textContent='';this.className='';this.hidden=false;this.value='';this.classList={toggle(){}};}
  addEventListener(name,fn){(this.listeners[name] ||= []).push(fn);}
  fire(name){for(const fn of this.listeners[name]||[])fn({target:this});}
  replaceChildren(...children){this.options=children;if(!this.options.some(x=>x.value===this.value))this.value=this.options[0]?.value||'';}
  setAttribute(){}
}
const nodes=new Map(['chart-status','chart-symbol','chart-period','mini-bars','mini-chart','chart-price','chart-change','b-chart'].map(id=>[id,new Element(id)]));
nodes.get('chart-period').options=['15m','1h','4h','1d','1wk','1mo'].map(value=>({value,disabled:false}));nodes.get('chart-period').value='1d';
const handlers={};globalThis.document={hidden:false,addEventListener:(n,f)=>(handlers[n]=f),querySelector:()=>({classList:{toggle(){}}}),getElementById:id=>nodes.get(id),createElement:()=>new Element(),head:{append(){} }};
globalThis.window={addEventListener:(n,f)=>(handlers[n]=f),LightweightCharts:{createChart(){return chart;}}};
globalThis.innerHeight=500;globalThis.localStorage={getItem:()=>null,setItem(){}};globalThis.matchMedia=()=>({matches:false,addEventListener(){}});
assert.equal(miniSource({market:'CRYPTO',symbol:'BTC'}),'binance');
assert.equal(miniSource({market:'CRYPTO',symbol:'ETH'}),'binance');
localStorage.getItem=()=>JSON.stringify({'CRYPTO:BTC':{sourceMode:'okx'}});
assert.equal(miniSource({market:'CRYPTO',symbol:'BTC'}),'okx');
localStorage.getItem=()=>JSON.stringify({'CRYPTO:BTC':{sourceMode:'auto'}});
assert.equal(miniSource({market:'CRYPTO',symbol:'BTC'}),null);
localStorage.getItem=()=>null;
globalThis.ResizeObserver=class{observe(){}disconnect(){}};
const realSetInterval=globalThis.setInterval,realClearInterval=globalThis.clearInterval;let pollCallback,intervalCleared=false;
globalThis.setInterval=fn=>(pollCallback=fn,19);globalThis.clearInterval=id=>{if(id===19)intervalCleared=true;};
const updates=[];let chart;
const series={setData(){},update(bar){updates.push(bar);}};
chart={addCandlestickSeries:()=>series,addLineSeries:()=>series,timeScale:()=>({getVisibleLogicalRange:()=>({from:1,to:4}),setVisibleLogicalRange(){}}),remove(){},resize(){}};
class Socket{
  static all=[];
  constructor(url){this.url=url;this.handlers={};this.readyState=0;Socket.all.push(this);}
  addEventListener(n,f){(this.handlers[n] ||= []).push(f);}
  emit(n,data={}){for(const f of this.handlers[n]||[])f(data);}
  close(){this.readyState=3;}
}
globalThis.WebSocket=Socket;
let chartFetches=0,chartCurrency='USDT',chartProvider='binance',requestUrls=[];
globalThis.fetch=async url=>({ok:true,status:200,json:async()=>{if(url.includes('/api/positions'))return{positions:[]};chartFetches++;requestUrls.push(url);return{bars:[{time:1_800_000_000,open:100,high:110,low:90,close:105,volume:4}],currency:chartCurrency,source:'test',kind:'ohlc',liveProvider:chartProvider,liveBaseline:null};}});
const wait=async()=>{for(let i=0;i<20;i++)await new Promise(resolve=>setTimeout(resolve,0));};
const app=initMiniChart({});
try{
  await wait();
  nodes.get('chart-symbol').value='CRYPTO:BTC';nodes.get('chart-symbol').fire('change');
  await wait();
  const socket=Socket.all.at(-1);assert.ok(socket);assert.match(socket.url,/btcusdt@kline_1d$/);
  assert.match(requestUrls.at(-1),/provider=binance/,'mini must use the same Binance pair default as full chart');
  socket.emit('open');
  const live={e:'kline',s:'BTCUSDT',k:{s:'BTCUSDT',i:'1d',t:1_800_000_000_000,o:'100',h:'112',l:'95',c:'108',v:'6'}};
  socket.emit('message',{data:JSON.stringify(live)});
  await new Promise(resolve=>setTimeout(resolve,280));
  assert.deepEqual(updates.at(-1),{time:1_800_000_000,open:100,high:112,low:95,close:108,volume:6});
  assert.match(nodes.get('chart-status').textContent,/实时推送/);
  chartCurrency='USD';nodes.get('chart-period').value='1h';nodes.get('chart-period').fire('change');await wait();
  assert.equal(Socket.all.length,1,'Binance USD metadata must not open a stream');
  chartCurrency='USDT';nodes.get('chart-period').value='1d';nodes.get('chart-period').fire('change');await wait();
  const accepted=Socket.all.at(-1);assert.equal(Socket.all.length,2,'Binance USDT metadata should open a stream');
  accepted.emit('open');accepted.emit('message',{data:JSON.stringify(live)});
  const countBeforeHide=updates.length;
  handlers.visibilitychange && (document.hidden=true,handlers.visibilitychange());
  assert.equal(socket.readyState,3);
  await new Promise(resolve=>setTimeout(resolve,280));assert.equal(updates.length,countBeforeHide,'hide cancels a pending chart update');
  chartProvider='okx';document.hidden=false;handlers.visibilitychange();await wait();
  assert.match(Socket.all.at(-1).url,/ws.okx.com/,'OKX USDT is a valid live source');
}finally{app.close();globalThis.setInterval=realSetInterval;globalThis.clearInterval=realClearInterval;}
const requestsAtClose=chartFetches;pollCallback();assert.equal(chartFetches,requestsAtClose,'closed chart timer must not fetch');assert.equal(intervalCleared,true);
console.log('mini-live: ETHS filtering, Binance/USDT pairing, mismatch rejection, incremental update and hide/close cleanup passed');
