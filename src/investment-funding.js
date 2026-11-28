import {get,run} from './db.js';
import {accountBalance,cents,postMovement,requireAccount} from './wallet-finance.js';

function exchangeRate(from,to) {
  const find = (base,quote) => Number(get('SELECT rate FROM fx_rates WHERE base=? AND quote=?',base,quote)?.rate);
  const direct = find(from,to);
  if (direct > 0 && Number.isFinite(direct)) return direct;
  const inverse = find(to,from);
  return inverse > 0 && Number.isFinite(inverse) ? 1/inverse : null;
}

export function investmentDebit(accountId, amount, currency, date) {
  const account = requireAccount(accountId,date);
  if (!account) return null;
  const rate = investmentRate(currency);
  if (!rate) throw Error('暂无可用人民币汇率，无法扣款；请先更新汇率或选择仅记录交易');
  const amountCents = cents(amount*rate);
  if (accountBalance(account.id) < amountCents) throw Error(account.name+'余额不足，请核对余额或更换账户');
  return { accountId:account.id, name:account.name, amountCents, amount:amountCents/100, rate };
}

export function investmentRate(currency) {
  let rate = currency === 'CNY' ? 1 : exchangeRate(currency,'CNY');
  if (!rate && currency!=='USD') {
    const usd = exchangeRate(currency,'USD');
    const usdCny = exchangeRate('USD','CNY');
    if (usd && usdCny) rate = usd*usdCny;
  }
  return rate;
}

export function debitInvestment(accountId, amount, currency, date, type, id, note) {
  if (!accountId || accountId==='unlinked') return null;
  const debit=investmentDebit(accountId,amount,currency,date);
  postMovement(debit.accountId,-debit.amountCents,date,type,id,note);
  return debit;
}

export function investmentMovement(type,id) {
  return get('SELECT * FROM wallet_movements WHERE reference_type=? AND reference_id=?',type,String(id));
}

export function attachInvestmentMovement(type,id,transactionId) {
  run("UPDATE wallet_movements SET reference_type='investment',reference_id=? WHERE reference_type=? AND reference_id=?",String(transactionId),type,String(id));
}
