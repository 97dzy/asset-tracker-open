import {num,round} from './util.js';

export function addAwaitingAssets(ov, awaiting) {
  ov.awaitingValue = round(awaiting.reduce((a, r) => a + num(r.amountBase), 0), 2);
  ov.awaitingFees = round(awaiting.reduce((a, r) => a + num(r.feeBase), 0), 2);
  ov.unconfirmedFees = round(num(ov.pendingFees) + ov.awaitingFees, 2);
  ov.confirmValue = round(ov.pendingValue + ov.awaitingValue, 2);
  ov.confirmCount = num(ov.pendingPeriodCount ?? ov.pendingCount) + awaiting.length;
  ov.netWorth = round(ov.netWorth + ov.awaitingValue, 2);
  ov.netInvested = round(ov.netInvested + awaiting.reduce((sum,r)=>sum+num(r.grossAmountBase),0),2);
  ov.fees = round(ov.fees + ov.awaitingFees, 2);
  ov.totalRealized = round(ov.totalRealized - ov.awaitingFees, 2);
  ov.totalPnl = round(ov.totalUnrealized + ov.totalRealized, 2);
  ov.totalPnlPct = ov.netInvested > 0 ? round(ov.totalPnl / ov.netInvested * 100, 2) : 0;
  return ov;
}
