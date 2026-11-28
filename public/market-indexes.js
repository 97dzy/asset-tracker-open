// Shared identifiers: quote tiles and chart selection must describe the same asset.
export const MARKET_INDEXES = Object.freeze([
  { key:'sh000001',source:'tencent',name:'上证指数',region:'CN',currency:'CNY',terminal:{market:'INDEX',symbol:'000001.SS'},tv:'SSE:000001' },
  { key:'sh000300',source:'tencent',name:'沪深300',region:'CN',currency:'CNY',terminal:{market:'INDEX',symbol:'000300.SS'},tv:'SSE:000300' },
  { key:'dxy',source:'yahoo',name:'美元指数',region:'US',currency:'USD',terminal:{market:'INDEX',symbol:'DX-Y.NYB'},tv:'TVC:DXY' },
  { key:'us.NDX',source:'tencent',name:'纳斯达克100',region:'US',currency:'USD',tzMarket:'US_STOCK',terminal:{market:'INDEX',symbol:'^NDX'},tv:'NASDAQ:NDX' },
  { key:'us.INX',source:'tencent',name:'标普500',region:'US',currency:'USD',tzMarket:'US_STOCK',terminal:{market:'INDEX',symbol:'^GSPC'},tv:'SP:SPX' },
  { key:'govt',source:'yahoo',name:'美债ETF',region:'US',currency:'USD',terminal:{market:'US_STOCK',symbol:'GOVT'},tv:'CBOE:GOVT',description:'GOVT：跟踪 ICE 美国国债核心指数的 ETF，显示基金价格，不是国债收益率。' },
  { key:'gold',source:'yahoo',name:'黄金',region:'US',currency:'USD',terminal:{market:'INDEX',symbol:'GC=F'},description:'COMEX 黄金连续期货参考报价，美元/盎司；非现货金价。',quoteLabel:'黄金期货' },
  { key:'oil',source:'yahoo',name:'原油',region:'US',currency:'USD',terminal:{market:'INDEX',symbol:'CL=F'},description:'WTI 原油连续期货参考报价，美元/桶；非国内成品油价格。',quoteLabel:'WTI期货' },
  { key:'kospi',source:'yahoo',name:'韩国KOSPI',region:'KR',currency:'KRW',terminal:{market:'INDEX',symbol:'^KS11'},tv:'KRX:KOSPI' },
  { key:'nikkei',source:'yahoo',name:'日经225',region:'JP',currency:'JPY',terminal:{market:'INDEX',symbol:'^N225'},tv:'TVC:NI225' },
]);
export const CHART_INDEX_SYMBOLS = Object.freeze([...MARKET_INDEXES.filter(x=>x.terminal.market==='INDEX').map(x=>x.terminal.symbol),'^HSI']);
