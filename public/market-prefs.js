// Per-instrument display preferences. Independent from ledger/account settings.
import { periodAllowed } from './market-periods.js?v=20261101-okx';
const keyPattern = /^(INDEX|CRYPTO|US_STOCK|CN_STOCK|HK_STOCK|CN_FUND):[A-Z0-9.^=-]{1,20}$/;
export function fitChartToScreen(chart, enabled) {
  if (!chart) return;
  chart.priceScale('right').applyOptions({autoScale:enabled});
  if (enabled) chart.timeScale().fitContent();
}
export function instrumentPrefs(raw = {}, market = '') {
  const interval = periodAllowed(market,raw.interval) ? raw.interval : '1d';
  return {interval,
    emas:Array.isArray(raw.emas)?[...new Set(raw.emas.filter(p=>[20,50,100,200].includes(p)))]:[20,50,100,200],
    showVolume:typeof raw.showVolume==='boolean'?raw.showVolume:true,
    line:raw.line===true,log:raw.log===true,autoScale:raw.autoScale===true,
    mode:raw.mode==='tv'?'tv':'native',
    lines:Array.isArray(raw.lines)?[...new Set(raw.lines.filter(p=>Number.isFinite(p)&&p>0))].slice(-30):[]};
}
export function readInstrumentPrefs(raw, legacy = {}, views = {}) {
  const records = {};
  for(const [key,value]of Object.entries(raw&&typeof raw==='object'&&!Array.isArray(raw)?raw:{}).slice(-100)){
    if(keyPattern.test(key)&&value&&typeof value==='object')records[key]=instrumentPrefs(value,key.split(':')[0]);
  }
  // Old settings were global; preserve them only for the last selected instrument.
  const key=legacy.selected?`${legacy.selected.market}:${legacy.selected.symbol}`:'';
  if(keyPattern.test(key)&&!records[key])records[key]=instrumentPrefs(legacy,legacy.selected.market);
  for(const [viewKey,view]of Object.entries(views||{})){
    const assetKey=viewKey.slice(0,viewKey.lastIndexOf(':'));
    if(!keyPattern.test(assetKey)||!Array.isArray(view?.lines)||raw?.[assetKey])continue;
    const entry=records[assetKey]||instrumentPrefs({},assetKey.split(':')[0]);
    records[assetKey]=instrumentPrefs({...entry,lines:[...entry.lines,...view.lines]},assetKey.split(':')[0]);
  }
  return records;
}
