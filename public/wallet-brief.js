import {cashflowRatio} from './cashflow-ratio.js?v=experience-detail-20261128-1';

const fmt = new Intl.NumberFormat('zh-CN', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const money = value => {
  const amount = Number(value) || 0;
  return (amount < 0 ? '−' : '') + '¥' + fmt.format(Math.abs(amount));
};
const esc = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[char]);

export function renderWalletBrief(data) {
  const {income = 0, expense = 0, net = 0} = data.summary || {};
  const {count = 0, todayExpense = 0, categories = [], recent = []} = data.details || {};
  // The brief's daily series is ordinary expenses. Its today total also includes DCA.
  const ordinaryToday = data.daily?.at(-1)?.expense;
  const dcaToday = Math.max(0, Math.round((todayExpense - (ordinaryToday ?? todayExpense)) * 100) / 100);
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(data.month || '') ? Number(data.month.slice(5)) + ' 月' : '本月';

  return `<div class="hb-body">
    <div class="hb-summary">
      <div class="hb-today">
        <h3>今日支出</h3>
        <strong class="${todayExpense > 0 ? 'down' : ''}">${money(todayExpense)}</strong>
        ${dcaToday > 0 ? `<div class="hb-split"><span>日常 ${money(ordinaryToday)}</span><span>定投合计 ${money(dcaToday)}</span></div>` : ''}
      </div>
      <div class="hb-month">
        <div class="hb-section-head"><h3>${month}日常收支</h3><span>${Number(count) || 0} 笔</span></div>
        <dl class="hb-totals">
          <div><dt>收入</dt><dd class="${income > 0 ? 'up' : ''}">${money(income)}</dd></div>
          <div><dt>支出</dt><dd class="${expense > 0 ? 'down' : ''}">${money(expense)}</dd></div>
          <div><dt>结余</dt><dd class="${net > 0 ? 'up' : net < 0 ? 'down' : ''}">${money(net)}</dd></div>
        </dl>
        ${income > 0 || expense > 0 ? cashflowRatio(income, expense, {showValues:false}) : ''}
      </div>
    </div>
    ${categories.length || recent.length ? `<div class="hb-details">
      <section class="hb-breakdown">
        <div class="hb-section-head"><h3>主要支出</h3><span>占本月日常支出</span></div>
        ${categories.length ? `<ul class="hb-categories">${categories.map(category => {
          const share = expense > 0 ? Math.max(0, Math.min(100, Number(category.total) / expense * 100 || 0)) : 0;
          return `<li>
            <div><span class="hb-category-name" title="${esc(category.label)}">${esc(category.label)}</span><strong>${money(category.total)}</strong><small>${share.toFixed(1)}%</small></div>
            <span class="hb-category-track" aria-hidden="true"><i style="width:${share}%"></i></span>
          </li>`;
        }).join('')}</ul>` : '<p class="hb-note">本月还没有日常支出。</p>'}
      </section>
      <section class="hb-activity">
        <div class="hb-section-head"><h3>最近账单</h3></div>
        ${recent.length ? `<ul class="hb-recent">${recent.map(entry => {
          const isIncome = entry.kind === 'INCOME';
          return `<li>
            <time datetime="${esc(entry.entry_date)}">${esc(String(entry.entry_date ?? '').slice(5))}</time>
            <div><b>${esc(entry.note || entry.label)}</b>${entry.note && entry.note !== entry.label ? `<small>${esc(entry.label)}</small>` : ''}</div>
            <strong class="${isIncome ? 'up' : 'down'}">${isIncome ? '+' : '−'}${money(entry.amount)}</strong>
          </li>`;
        }).join('')}</ul>` : '<p class="hb-note">本月还没有账单。</p>'}
      </section>
    </div>` : '<p class="hb-note hb-empty">本月还没有日常账单。</p>'}
  </div>`;
}
