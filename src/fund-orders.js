// Manual amount-only applications for off-exchange Chinese funds.
// Shares enter accounting only after the broker supplies actual confirmed values.
import { all, get, run, tx } from './db.js';
import {removeMovement,requireAccount} from './wallet-finance.js';
import {attachInvestmentMovement,debitInvestment,investmentMovement} from './investment-funding.js';
import { nowIso, toBeijingDateStr, isValidDateStr, round } from './util.js';

const STATUSES = new Set(['APPLIED', 'DEDUCTED', 'CONFIRMED', 'CANCELLED']);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

function validateFee(fee, grossAmount) {
  if (fee == null) return null;
  if (!finite(fee) || fee < 0 || fee >= grossAmount) throw new Error('手续费必须为非负数且小于申购金额');
  return fee;
}

function requireOrder(id) {
  const order = get('SELECT * FROM manual_fund_orders WHERE id = ?', Number(id));
  if (!order) throw new Error('申购记录不存在');
  if (order.status === 'CONFIRMED') {
    if (order.transaction_id == null || !get('SELECT id FROM transactions WHERE id = ?', order.transaction_id)) {
      throw new Error('已确认申购关联的交易流水已删除，不能重复确认');
    }
  }
  return order;
}

export function listFundOrders({ activeOnly = true } = {}) {
  const where = activeOnly ? "WHERE o.status IN ('APPLIED','DEDUCTED')" : '';
  return all(`SELECT o.*, a.name AS assetName, a.symbol, a.currency, a.market
    FROM manual_fund_orders o JOIN assets a ON a.id = o.asset_id
    ${where} ORDER BY o.application_date DESC, o.application_time DESC, o.id DESC`);
}

export function createFundOrder(input = {}) {
  if(input.autoConfirm!==undefined&&typeof input.autoConfirm!=='boolean')throw new Error('自动核算设置无效');
  const assetId = Number(input.assetId);
  const asset = get('SELECT * FROM assets WHERE id = ?', assetId);
  if (!asset || asset.market !== 'CN_FUND') throw new Error('手动申购仅支持已存在的 CN_FUND 标的');
  const grossAmount = input.grossAmount;
  if (!finite(grossAmount) || grossAmount <= 0) throw new Error('申购金额必须为正数');
  const feeRate=input.feeRate==null||input.feeRate===''?null:input.feeRate;
  if(feeRate!=null&&(!finite(feeRate)||feeRate<0||feeRate>10))throw new Error('申购费率须为0至10之间的百分数，0表示免费');
  const fee = validateFee(input.fee ?? (feeRate==null?null:round(grossAmount-grossAmount/(1+feeRate/100),2)), grossAmount);
  const autoConfirm=input.autoConfirm!==false;
  const applicationDate = String(input.applicationDate || '');
  const applicationTime = String(input.applicationTime || '');
  if (!isValidDateStr(applicationDate)) throw new Error('申购日期必须是有效的 YYYY-MM-DD');
  if (applicationDate > toBeijingDateStr()) throw new Error('申购日期不能晚于今天');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(applicationTime)) throw new Error('申购时间格式应为 HH:mm');
  const note = input.note == null ? null : String(input.note);
  const requestId = input.requestId == null || input.requestId === '' ? null : String(input.requestId);
  const status = input.deducted === true ? 'DEDUCTED' : 'APPLIED';
  const walletAccountId = input.walletAccountId && input.walletAccountId!=='unlinked' ? String(input.walletAccountId) : null;
  const payload = JSON.stringify({ assetId, grossAmount, fee, deducted: input.deducted === true, applicationDate, applicationTime, note,
    ...(input.autoConfirm===undefined&&input.feeRate===undefined?{}:{autoConfirm,feeRate}), ...(walletAccountId?{walletAccountId}:{}) });

  return tx(() => {
    if (requestId) {
      const existing = get('SELECT * FROM manual_fund_orders WHERE request_id = ?', requestId);
      if (existing) {
        if (existing.request_payload !== payload) throw new Error('requestId 已用于不同的申购内容');
        return Number(existing.id);
      }
    }
    requireAccount(walletAccountId,applicationDate);
    const at = nowIso();
    const result = run(`INSERT INTO manual_fund_orders
      (asset_id, application_date, application_time, gross_amount, fee, status, request_id, request_payload, note, created_at, updated_at,auto_confirm,fee_rate,wallet_account_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, assetId, applicationDate, applicationTime, grossAmount, fee, status, requestId, payload, note, at, at,autoConfirm?1:0,input.fee!=null?null:feeRate,walletAccountId);
    const id=Number(result.lastInsertRowid);
    if (status==='DEDUCTED') debitInvestment(walletAccountId,grossAmount,asset.currency,applicationDate,'investment_order',id,asset.name+' · 申购');
    return id;
  });
}

export function markFundOrderDeducted(id, { fee,feeRate,walletAccountId } = {}) {
  return tx(() => {
    const order = requireOrder(id);
    if (!['APPLIED', 'DEDUCTED'].includes(order.status)) throw new Error('只有未确认的申购记录可以登记扣款');
    if(feeRate!=null&&(!finite(feeRate)||feeRate<0||feeRate>10))throw new Error('请核对申购费率');
    const nextFee = fee!==undefined?validateFee(fee,order.gross_amount):feeRate!=null?validateFee(round(order.gross_amount-order.gross_amount/(1+feeRate/100),2),order.gross_amount):order.fee;
    const movement=investmentMovement('investment_order',order.id);
    const accountId=walletAccountId===undefined?order.wallet_account_id:requireAccount(walletAccountId,order.application_date)?.id||null;
    if (movement && accountId!==movement.account_id) throw Error('这笔申购已扣款，不能更换扣款账户');
    if (!movement && accountId) {
      const asset=get('SELECT name,currency FROM assets WHERE id=?',order.asset_id);
      debitInvestment(accountId,order.gross_amount,asset.currency,order.application_date,'investment_order',order.id,asset.name+' · 申购');
    }
    run("UPDATE manual_fund_orders SET status='DEDUCTED', fee=?,fee_rate=?,wallet_account_id=?, updated_at=? WHERE id=?", nextFee,fee!==undefined?null:feeRate??order.fee_rate,accountId,nowIso(),order.id);
    return get('SELECT * FROM manual_fund_orders WHERE id = ?', order.id);
  });
}

export function updateFundOrderInTransaction(id, { fee, autoConfirm, feeRate } = {}) {
  if (fee === undefined && autoConfirm===undefined && feeRate===undefined) throw new Error('请提供手续费、费率或自动核算设置');
  {
    const order = requireOrder(id);
    if (!['APPLIED', 'DEDUCTED'].includes(order.status)) throw new Error('只有未确认的申购记录可以修改手续费');
    if(autoConfirm!==undefined&&typeof autoConfirm!=='boolean')throw new Error('自动核算设置无效');
    if(feeRate!==undefined&&feeRate!==null&&(!finite(feeRate)||feeRate<0||feeRate>10))throw new Error('申购费率须为0至10之间的百分数');
    const nextFee = fee!==undefined?validateFee(fee,order.gross_amount):feeRate!=null?validateFee(round(order.gross_amount-order.gross_amount/(1+feeRate/100),2),order.gross_amount):order.fee;
    run('UPDATE manual_fund_orders SET fee=?,fee_rate=?,auto_confirm=?,auto_message=NULL,updated_at=? WHERE id=?', nextFee,fee!==undefined?null:feeRate??order.fee_rate,autoConfirm===undefined?order.auto_confirm:autoConfirm?1:0,nowIso(),order.id);
    return get('SELECT * FROM manual_fund_orders WHERE id = ?', order.id);
  }
}
export function updateFundOrder(id,options={}){return tx(()=>updateFundOrderInTransaction(id,options));}

export function cancelFundOrderInTransaction(id, { refundConfirmed = false } = {}) {
  {
    const order = requireOrder(id);
    if (order.status === 'CONFIRMED') throw new Error('已确认申购必须通过原交易流水撤销');
    if (order.status === 'CANCELLED') return order;
    if (order.status === 'DEDUCTED' && refundConfirmed !== true) throw new Error('已扣款申购须确认退款后才能取消');
    removeMovement('investment_order',order.id);
    run("UPDATE manual_fund_orders SET status='CANCELLED', updated_at=? WHERE id=?", nowIso(), order.id);
    return get('SELECT * FROM manual_fund_orders WHERE id = ?', order.id);
  }
}
export function cancelFundOrder(id,options={}){return tx(()=>cancelFundOrderInTransaction(id,options));}

export async function confirmFundOrder(id, options = {}) {
  const {addTransaction}=await import('./accounting.js');
  return confirmFundOrderWithLedger(id,options,addTransaction);
}

export function confirmFundOrderWithLedger(id, {quantity, price, fee, tradeDate, settleDate,automatic=false,expectedUpdatedAt} = {}, addTransaction) {
  return tx(() => {
    const order = requireOrder(id);
    if (order.status === 'CONFIRMED') return get('SELECT * FROM transactions WHERE id = ?', order.transaction_id);
    if(automatic&&(order.auto_confirm!==1||expectedUpdatedAt!==order.updated_at||fee!==order.fee))throw new Error('申购设置已变化，稍后按最新设置重新核算');
    if (order.status !== 'DEDUCTED') throw new Error('申购扣款后才能确认份额');
    const actualFee = fee === undefined ? order.fee : validateFee(fee, order.gross_amount);
    if (actualFee == null) throw new Error('确认份额时必须填写平台实际手续费');
    if (![quantity, price].every(finite) || quantity <= 0 || price <= 0) throw new Error('确认份额和净值必须为正数');
    const actualTotal = quantity * price + actualFee;
    // Broker rounding can differ by a few cents; allowance scales modestly with units and NAV precision.
    const tolerance = Math.max(0.03, quantity * 0.00005 + price * 0.005);
    if (Math.abs(actualTotal - order.gross_amount) > tolerance) {
      throw new Error(`份额×净值+手续费与申购金额不符（差额 ${Math.abs(actualTotal - order.gross_amount).toFixed(4)} 元，允许误差 ${tolerance.toFixed(4)} 元）`);
    }
    const today = toBeijingDateStr();
    if (!isValidDateStr(tradeDate) || !isValidDateStr(settleDate)) throw new Error('交易日期和确认日期必须是有效的 YYYY-MM-DD');
    if (tradeDate > today || settleDate > today) throw new Error('只能填写平台已实际发生的日期');
    if (tradeDate < order.application_date || settleDate < tradeDate) throw new Error('日期必须满足申购日期 ≤ 交易日期 ≤ 确认日期');
    if(automatic&&get(`SELECT t.id FROM transactions t WHERE t.asset_id=? AND t.type='BUY' AND t.trade_date=?
      AND t.source IN ('MANUAL','IMPORT') AND ABS(t.quantity-?)<0.000001 AND ABS(t.price-?)<0.00000001 AND ABS(t.fee-?)<0.000001
      AND NOT EXISTS(SELECT 1 FROM manual_fund_orders o WHERE o.transaction_id=t.id) LIMIT 1`,order.asset_id,tradeDate,quantity,price,actualFee)) {
      throw new Error('发现同日相同成交记录，可能已手动入账；暂不自动重复入仓，请核对平台记录');
    }

    const created = addTransaction({
      assetId: order.asset_id, type: 'BUY', quantity, price, fee: actualFee,
      tradeDate, settleDate, source: 'MANUAL', note: `${automatic?'自动核算（非平台回执）：按'+tradeDate+'官方净值、已登记费用及0.01份精度，按预计确认日入仓；实际差异可校正':'手动申购确认'}${order.note ? `：${order.note}` : ''}`,
    }, {fundGrossAmount:order.gross_amount});
    attachInvestmentMovement('investment_order',order.id,created.id);
    run("UPDATE manual_fund_orders SET status='CONFIRMED', fee=?, trade_date=?, settle_date=?, transaction_id=?, updated_at=? WHERE id=? AND status='DEDUCTED'",
      actualFee, tradeDate, settleDate, created.id, nowIso(), order.id);
    return created;
  });
}
