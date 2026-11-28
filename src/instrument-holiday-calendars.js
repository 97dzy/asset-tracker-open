import {calendarMetadata} from './trading-calendar.js';
import {fundHolidayNotice} from './fund-holiday-notices.js';

export function instrumentHolidayCalendars(assets,year) {
  const inYear=date=>date.startsWith(year+'-');
  const us=calendarMetadata('US_STOCK');
  const underlyingClosures=us.holidays.filter(inYear);
  const marketCalendars={};
  for(const market of new Set(assets.map(asset=>asset.market))){
    const metadata=calendarMetadata(market);
    const verified=metadata.years.includes(year);
    marketCalendars[market]={
      verified,
      alwaysOpen:metadata.alwaysOpen,
      weekendsClosed:!metadata.alwaysOpen,
      marketClosures:metadata.holidays.filter(inYear),
      earlyCloses:metadata.earlyCloses.filter(item=>inYear(item.date)),
      marketSource:metadata.sources.find(source=>source.year===year)?.url||null,
      provisional:metadata.provisional?.year===year?metadata.provisional:null,
    };
  }
  return assets.map(asset=>{
    const notice=fundHolidayNotice(asset);
    const market=marketCalendars[asset.market];
    const usToken=asset.market==='CRYPTO'&&/^MSTRB(?:USDT)?$/i.test(asset.symbol);
    const fundClosures=notice?.dates.filter(inYear)||[];
    const fundAnnual=!!(notice?.annual&&fundClosures.length);
    return {
      ...asset,...market,fundClosures,fundAnnual,
      fundSource:fundClosures.length?notice.url:null,
      underlyingClosures:usToken||notice&&!fundAnnual?underlyingClosures:[],
      underlyingSource:usToken||notice&&!fundAnnual?us.sources.find(source=>source.year===year)?.url:null,
      usToken,
      venueSource:usToken?'https://www.binance.com/en/blog/markets/667749167038183982':null,
    };
  });
}
