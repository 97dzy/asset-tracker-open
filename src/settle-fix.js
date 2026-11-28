// ============================================================
//  历史确认日修正
//
//  背景：早期 `addBusinessDays` 只跳周末、不跳法定节假日，于是假期前后的申购
//  会被「提前确认」——例：9月24日 申购、场外基金 T+1，算出 9月25日 确认，
//  而 9月25日 是中秋休市，实际要顺延到 9月28日。差一天看着小事，但那几天里
//  这笔钱会提前从「待确认」变成「持仓」，跟券商 / 支付宝显示的对不上。
//
//  只修正场外基金 DCA 的旧算法日期。IMPORT 没有自动填日期的来源证明，
//  即使碰巧等于旧公式也不能改；场内股票的交收不能当成份额确认。
// ============================================================

import { addBusinessDays, isWeekend, addDays } from './util.js';
import { assetRules } from './markets.js';

/** 旧口径（只跳周末）—— 专门用来识别「这个确认日是系统自动算的」 */
function legacyBusinessDays(dateStr, n = 0) {
  const step = n >= 0 ? 1 : -1;
  let left = Math.abs(Math.trunc(n));
  let cur = dateStr;
  while (left > 0) {
    cur = addDays(cur, step);
    if (!isWeekend(cur)) left -= 1;
  }
  return cur;
}

/** 待检查的买入流水（只要系统可能自动填过确认日的来源） */
export const SETTLE_FIX_SQL = `
  SELECT t.id, t.trade_date, t.settle_date, t.source,
         a.market, a.name, a.settle_days, a.price_mode
    FROM transactions t
    JOIN assets a ON a.id = t.asset_id
   WHERE t.type = 'BUY'
     AND t.settle_date IS NOT NULL
     AND t.source = 'DCA'
     AND a.market = 'CN_FUND'
`;

/**
 * 纯函数：算出哪些流水的确认日需要修正。
 * 返回 [{ id, from, to, tradeDate, name }]，不改任何数据 —— 方便单测。
 */
export function planSettleDateFix(rows) {
  const fixes = [];
  for (const r of rows) {
    if (r.source !== 'DCA' || r.market !== 'CN_FUND') continue;
    const rules = assetRules({
      market: r.market,
      name: r.name,
      settle_days: r.settle_days,
      price_mode: r.price_mode,
    });
    let correct;
    try { correct = addBusinessDays(r.trade_date, rules.settleDays,r.market,{requireKnown:true}); }
    catch { continue; } // 未公布日历不可用于重写既有记录。
    if (correct === r.settle_date) continue;                       // 本来就是对的
    if (legacyBusinessDays(r.trade_date, rules.settleDays) !== r.settle_date) continue; // 手填的，别动
    fixes.push({
      id: r.id, from: r.settle_date, to: correct, tradeDate: r.trade_date, name: r.name,
    });
  }
  return fixes;
}

/** 落到数据库：本地与云端共用（传进来的就是各自的 all/run） */
export function fixAutoSettleDates(db) {
  const fixes = planSettleDateFix(db.all(SETTLE_FIX_SQL));
  for (const f of fixes) db.run('UPDATE transactions SET settle_date = ? WHERE id = ?', f.to, f.id);
  return fixes;
}
