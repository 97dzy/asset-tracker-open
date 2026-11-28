// Public forward calendar only. No ledger data, notifications or generated forecasts.
import {fetchJson,fetchText} from './util.js';
const FED='https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm';
const FEED='https://nfs.faireconomy.media/ff_calendar_thisweek.json';
const labels=[[/ISM.*(?:Services|Non.Manufacturing)/i,'ISM服务业PMI'],[/ISM.*Manufacturing/i,'ISM制造业PMI'],[/Manufacturing PMI/i,'制造业PMI'],[/Services PMI/i,'服务业PMI'],[/Unemployment Claims|Initial Jobless Claims/i,'初请失业金'],[/FOMC Meeting Minutes/i,'美联储会议纪要'],[/Average Hourly Earnings/i,'平均时薪'],[/^ADP /i,'ADP私人就业'],[/Core PPI/i,'核心PPI'],[/PPI|Producer Price Index/i,'PPI'],[/Core CPI/i,'核心CPI'],[/CPI/i,'CPI'],[/Core PCE/i,'核心PCE'],[/PCE/i,'PCE物价指数'],[/Non.?Farm/i,'非农就业'],[/Unemployment Rate/i,'失业率'],[/GDP/i,'GDP'],[/Retail Sales/i,'零售销售'],[/Federal Funds Rate|FOMC Statement/i,'美联储利率决议'],[/Monetary Policy|Rate Statement|Cash Rate|Interest Rate|Main Refinancing Rate/i,'央行利率决议']];
const countries={USD:'美国',EUR:'欧元区',JPY:'日本',CNY:'中国',GBP:'英国'};
export function normalizeCalendarEvents(rows,now=Date.now()) {
  if(!Array.isArray(rows))return [];
  const events=[];
  for(const row of rows){
    const name=labels.find(([pattern])=>pattern.test(String(row.title||'')))?.[1];
    const time=Date.parse(row.date);
    if(row.impact!=='High'||!countries[row.country]||!name||!Number.isFinite(time)||time<=now||time>now+14*86400000)continue;
    const forecast=String(row.forecast??'').trim().slice(0,40),previous=String(row.previous??'').trim().slice(0,40);
    events.push({id:'calendar:'+row.country+':'+row.title+':'+time,title:(name.startsWith('美联储')?name:countries[row.country]+name)+(/m\/m/i.test(row.title)?'月率':/y\/y/i.test(row.title)?'年率':/q\/q/i.test(row.title)?'季率':''),originalTitle:String(row.title).slice(0,100),scheduledAt:new Date(time).toISOString(),forecast:forecast||null,previous:previous||null,actual:null,status:'scheduled',source:'Forex Factory',url:'https://www.forexfactory.com/calendar'});
  }
  return [...new Map(events.map(x=>[x.id,x])).values()].sort((a,b)=>a.scheduledAt.localeCompare(b.scheduledAt));
}
export function parseFedMeetings(html,now=Date.now()) {
  const months={Jan:1,Feb:2,Mar:3,Apr:4,May:5,Jun:6,Jul:7,Aug:8,Sep:9,Oct:10,Nov:11,Dec:12};
  const headings=[...String(html).matchAll(/(20\d{2}) FOMC Meetings/g)],events=[];
  const day=(year,month,date)=>`${year}-${String(month).padStart(2,'0')}-${String(date).padStart(2,'0')}`;
  for(let i=0;i<headings.length;i++){
    const year=Number(headings[i][1]);
    const section=html.slice(headings[i].index,headings[i+1]?.index??html.length);
    const pattern=/fomc-meeting__month[^>]*>\s*<strong>([A-Za-z/]+)<\/strong>[\s\S]*?fomc-meeting__date[^>]*>\s*(\d{1,2})(?:\s*-\s*(\d{1,2}))?/g;
    for(const match of section.matchAll(pattern)){
      const parts=match[1].split('/'),first=months[parts[0].slice(0,3)],last=months[parts.at(-1).slice(0,3)],endDay=Number(match[3]||match[2]);
      if(!first||!last)continue;
      const startDate=day(year,first,match[2]),endDate=day(year,last,endDay),end=Date.parse(endDate+'T23:59:59Z');
      const todayET=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now));
      if(!Number.isFinite(end)||endDate<todayET||end>now+100*86400000)continue;
      events.push({id:'fed:'+endDate,title:'美联储议息会议',startDate,endDate,dayOnly:true,dateLabel:startDate.slice(5).replace('-','/')+'–'+endDate.slice(5).replace('-','/')+' 美东',forecast:null,previous:null,actual:null,status:'scheduled',source:'美联储官网',url:FED});
    }
  }
  return events.sort((a,b)=>a.endDate.localeCompare(b.endDate)).slice(0,1);
}

const cleanValue=v=>{const text=String(v??'').replace(/&nbsp;|&#160;/g,' ').trim();return !text||/^(?:[-—–]|N\/A|null)$/i.test(text)?null:text.slice(0,40);};
export function normalizeReleasedEvents(payload,date){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Array.isArray(payload?.data?.rows))return [];
  const names=[[/ISM.*(?:Services|Non.Manufacturing)/i,'ISM服务业PMI'],[/ISM.*Manufacturing/i,'ISM制造业PMI'],[/Manufacturing PMI/i,'制造业PMI'],[/Services PMI/i,'服务业PMI'],[/Initial Jobless Claims/i,'初请失业金'],[/Average Hourly Earnings/i,'平均时薪'],[/Non.?farm Payrolls|Non.?Farm Employment Change/i,'非农就业'],[/Unemployment Rate/i,'失业率'],[/Core (?:CPI|Consumer Price Index)/i,'核心CPI'],[/CPI|Consumer Price Index/i,'CPI'],[/Core (?:PPI|Producer Price Index)/i,'核心PPI'],[/PPI|Producer Price Index/i,'PPI'],[/Core PCE|Core Personal Consumption Expenditure/i,'核心PCE'],[/PCE Price|Personal Consumption Expenditures Price/i,'PCE物价指数'],[/^GDP$|Gross Domestic Product/i,'GDP'],[/^Retail Sales$|Core Retail Sales/i,'零售销售'],[/Fed Interest Rate Decision|Federal Funds Rate/i,'美联储利率决议']];
  const result=[];
  for(const [index,row] of payload.data.rows.entries()){
    const title=names.find(([pattern])=>pattern.test(String(row.eventName||'')))?.[1];
    const actual=cleanValue(row.actual);
    if(row.country!=='United States'||!title||actual===null)continue;
    // Nasdaq's time column has no documented zone in this API. Keep its source
    // calendar date; never silently reinterpret it as UTC/Beijing release time.
    result.push({id:'nasdaq:'+date+':'+index,title:'美国'+title,originalTitle:String(row.eventName).slice(0,100),sourceDate:date,dayOnly:true,dateLabel:date.slice(5).replace('-','/')+' 来源日历',forecast:cleanValue(row.consensus),previous:cleanValue(row.previous),actual,status:'released',source:'Nasdaq经济日历',url:'https://www.nasdaq.com/market-activity/economic-calendar'});
  }
  return result;
}
async function recentReleases(now){
  const day=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now));
  const dates=[];let d=new Date(day+'T12:00:00Z');
  while(dates.length<3){if(![0,6].includes(d.getUTCDay()))dates.push(d.toISOString().slice(0,10));d.setUTCDate(d.getUTCDate()-1);}
  const results=await Promise.allSettled(dates.map(date=>fetchJson('https://api.nasdaq.com/api/calendar/economicevents?date='+date,{timeout:3500,retry:0}).then(data=>normalizeReleasedEvents(data,date))));
  return {events:results.flatMap(r=>r.status==='fulfilled'?r.value:[]).sort((a,b)=>b.sourceDate.localeCompare(a.sourceDate)),available:results.some(r=>r.status==='fulfilled')};
}

let snapshot=null,task=null;
export async function upcomingMarketEvents() {
  const now=Date.now();
  if(snapshot&&now-snapshot.at<(snapshot.failed?300000:1800000)){
    const todayET=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now));
    return {...snapshot.data,events:snapshot.data.events.filter(e=>e.dayOnly?e.endDate>=todayET:Date.parse(e.scheduledAt)>now)};
  }
  if(task)return task;
  task=(async()=>{
    const results=await Promise.allSettled([
      fetchJson(FEED,{timeout:3500,retry:0}),
      fetchText(FED,{timeout:3500,retry:0}),
      recentReleases(now),
    ]);
    const timed=results[0].status==='fulfilled'?normalizeCalendarEvents(results[0].value):[];
    const official=results[1].status==='fulfilled'?parseFedMeetings(results[1].value):[];
    const fallback=official.filter(f=>!timed.some(e=>e.title==='美联储利率决议'&&e.scheduledAt.slice(0,10)>=f.startDate&&e.scheduledAt.slice(0,10)<=new Date(Date.parse(f.endDate)+2*86400000).toISOString().slice(0,10)));
    const failed=results.slice(0,2).every(r=>r.status==='rejected');
    const released=results[2].status==='fulfilled'?results[2].value:{events:[],available:false};
    const data={released:released.events.slice(0,12),releasedAvailable:released.available,events:[...timed,...fallback].sort((a,b)=>(a.scheduledAt||a.endDate).localeCompare(b.scheduledAt||b.endDate)).slice(0,6),available:!failed,updatedAt:new Date().toISOString()};
    snapshot={at:Date.now(),failed,data};return data;
  })().finally(()=>{task=null;});
  return task;
}
