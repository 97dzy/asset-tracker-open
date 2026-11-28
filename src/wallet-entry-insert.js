import {run} from './db.js';
import {nowIso} from './util.js';
import {assertAccountChoice,requireAccount,postMovement,entryAccount,cents} from './wallet-finance.js';
import {linkWalletPurchase} from './wallet-purchase-links.js';

// Call within a wallet mutation so the entry, account movement and link commit together.
export function insertWalletEntry(entry, subscriptionId = null) {
  const pending = entry.accountId === 'pending';
  const account = pending ? 'unlinked' : entry.accountId;
  assertAccountChoice(account);
  requireAccount(account, entry.date);
  const info = run('INSERT INTO wallet_entries(kind,category,amount,entry_date,note,created_at,account_pending) VALUES(?,?,?,?,?,?,?)',
    entry.kind, entry.category, entry.amount, entry.date, entry.note, nowIso(), pending ? 1 : 0);
  const id = Number(info.lastInsertRowid);
  postMovement(account, (entry.kind === 'INCOME' ? 1 : -1) * cents(entry.amount), entry.date, 'entry', id, entry.note);
  const linkedPurchase = subscriptionId === null ? linkWalletPurchase(entry,id) : {type:'subscriptions',id:subscriptionId};
  if (subscriptionId !== null) run('INSERT INTO wallet_purchase_links(entry_id,subscription_id) VALUES(?,?)',id,subscriptionId);
  return {...entry,id,accountId:entryAccount(id),accountPending:pending,linkedPurchase};
}
