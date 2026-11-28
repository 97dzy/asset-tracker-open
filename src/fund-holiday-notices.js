import {calendarStatus} from './trading-calendar.js';

const usFundDates2026 = ['01-19','04-03','05-25','07-03','09-07','11-26','12-25'];
const annual = (symbols,url,dates=usFundDates2026) => ({
  symbols,
  url,
  dates:dates.map(day=>'2026-'+day),
  annual:true,
});

const notices = [
  annual(['016452','016453','021000'],'https://pdf.dfcfw.com/pdf/H2_AN202601081816834237_1.pdf'),
  annual(['017641','019305','017642','017643'],'https://www.cifm.com/fund/017641/announce/202601/P020260108660207486120.pdf'),
  annual(['000834','008971'],'https://pdf.dfcfw.com/pdf/H2_AN202601071816490761_1.pdf'),
  annual(['019736','019737'],'https://notice.10jqka.com.cn/api/pdf/af9faeb3e38d340c.pdf'),
  annual(['018043','018044','022525'],'https://vip.stock.finance.sina.com.cn/fund/go.php/vAkFundInfo_JJGKXX/q/4973276.phtml'),
  annual(['040046','040047','014978','040048'],'https://www.huaan.com.cn/upload2010/2026/01/14/004715164_c460866e-2127-322d-a590-e9e96da24abd.pdf'),
  annual(['270042'],'https://money.finance.sina.com.cn/fund/go.php/vAkFundInfo_JJGKXX/q/4959083.phtml'),
  {
    symbols:['000043','000044'],
    dates:['2026-01-19','2026-04-03','2026-05-25','2026-07-03','2026-09-07','2026-11-26'],
    url:'https://fundsresearch.investments.hsbc.com.cn/RBWM/FundDocuments.aspx?fund=000043&query=all',
    annual:false,
  },
];

export function fundHolidayNotice(asset) {
  if(asset?.market!=='CN_FUND')return null;
  return notices.find(notice=>notice.symbols.includes(asset.symbol))||null;
}

export function fundDcaSuspension(asset,date) {
  const notice=fundHolidayNotice(asset);
  if(!notice)return null;
  if(notice.dates.includes(date))return {confirmed:true};
  // A known US full closure is a hold for future years without a fund bulletin.
  // Half days stay eligible. Route-specific fund notices can be added above.
  if((date.startsWith('2027-')||(!notice.annual&&date==='2026-12-25'))
    && calendarStatus(date,'US_STOCK').reason==='holiday')return {confirmed:false};
  return null;
}
