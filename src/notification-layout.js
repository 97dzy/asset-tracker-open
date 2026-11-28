// Telegram HTML: escape all data; only this module emits supported markup.
export const noticeEscape = value => String(value ?? '').replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
const METRIC_SYMBOLS = Object.assign(Object.create(null), {
  '当前计划':'📌', '最新额度':'🚦', '建议操作':'👉', '下期日期':'📅',
  '今日盈亏':'📊', '今日涨跌':'📊', '总资产':'💰', '当前总资产':'💰', '累计收益':'🧮',
  '已记账':'✅', '待净值确认':'⏳', '失败':'❌', '已跳过':'⏭', '待处理':'📝',
});

export function noticeDetails(title, lines) {
  if (!lines?.length) return '';
  return `<blockquote expandable>${noticeEscape(title)}\n${lines.map(noticeEscape).join('\n')}</blockquote>`;
}

export function noticeCard({ title, lead = '', metrics = [], body = [], details = [], footer = '' }) {
  return [
    `<b>${noticeEscape(title)}</b>`,
    lead ? `<b>${noticeEscape(lead)}</b>` : '',
    metrics.length ? metrics.map(([label,value])=>`<b>${METRIC_SYMBOLS[label] ? METRIC_SYMBOLS[label]+' ' : ''}${noticeEscape(label)}</b>：<b>${noticeEscape(value)}</b>`).join('\n') : '',
    body.filter(Boolean).map(noticeEscape).join('\n'),
    ...details.map(d=>noticeDetails(d.title,d.lines)),
    footer ? `<i>${noticeEscape(footer)}</i>` : '',
  ].filter(Boolean).join('\n\n');
}
