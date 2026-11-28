// UI-only examples. Never imported by the production API or market adapters.
import {MARKET_INDEXES} from '../public/market-indexes.js';
export function previewMarketRadar(now=Date.now()){
 const bases=[3300,3900,100,25000,6000,22,2600,75,2500,39000];
 return {preview:true,items:MARKET_INDEXES.map((def,i)=>{const price=bases[i]||100,changePct=i%3===0?1.24:i%3===1?-0.86:0;return {...def,price,changePct,description:'本地虚构行情，仅供布局预览',quoteLabel:def.quoteLabel||'',time:new Date(now).toISOString(),source:'SYNTHETIC_UI_PREVIEW',sparkline:{points:Array.from({length:24},(_,n)=>({time:Math.floor(now/1000)-(23-n)*86400,price:price*(.96+n*.0015+Math.sin(n*.48+i)*.015)}))}};})};
}
export function previewMarketEvents(now=Date.now()){
 const definitions=[['美国非农就业人数','180K','160K','200K'],['美国CPI年率','2.4%','2.3%','2.5%'],['美国PPI月率','0.2%','0.1%','0%']];
 const rows=definitions.map(([title,forecast,previous,actual],i)=>({id:'preview-economic-'+i,title,originalTitle:title+' · 虚构演示',forecast,previous,actual,source:'本地演示，非真实日程或经济数据',scheduledAt:new Date(now+(i+1)*86400000).toISOString()}));
 return {preview:true,calendarAvailable:true,releasedAvailable:true,upcoming:rows.map(e=>({...e,actual:null})),released:rows.map((e,i)=>({...e,id:e.id+'-released',scheduledAt:new Date(now-(i+1)*86400000).toISOString()}))};
}
