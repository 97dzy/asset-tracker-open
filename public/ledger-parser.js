// Deterministic, browser-only transaction drafts. Never fetches quotes or writes a ledger.
const NUMBER = '[+-]?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?';
const valueOf = s => Number(s.replaceAll(',', ''));
const normalize = s => String(s || '').normalize('NFKC').trim();
const dateValid = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(`${s}T12:00:00Z`)) && new Date(`${s}T12:00:00Z`).toISOString().slice(0,10) === s;
const pad = n => String(n).padStart(2,'0');
const compact = s => normalize(s).toLowerCase().replace(/\s+/g,'');

export function parseLedgerText(input, assets, today) {
  const text = normalize(input);
  const errors = [], warnings = [], occupied = [];
  const draft = {type:'', assetId:'', tradeDate:'', quantity:'', price:'', fee:'', amount:'', amountMode:'exclusive', currency:'', note:''};
  if (!text || text.length > 1000) errors.push('请输入一笔交易，最多1000字。');
  // Questions, hypotheticals and recurring instructions are not executed as trades.
  if (/(如果|假如|打算|准备|计划|想买|想加|要不要|是否|建议|每[天周月]|定投|撤销|删除|取消|没有|没买|没卖|未买|未卖|不要|不买|不卖|尚未|还没|能不能|可以吗|[?？])/.test(text.replace(/没有手续费|手续费没有/g,''))) errors.push('只支持已发生的一笔买入或卖出；计划、提问、定投和删除请使用对应页面。');
  const actions = [...text.matchAll(/加仓|补仓|买入|买了|购买|申购|卖出|卖了|减仓|赎回/g)];
  if (actions.length !== 1) errors.push('请每次只描述一笔交易，并明确写“加仓 / 买入 / 卖出”。');
  else draft.type = /卖|减|赎/.test(actions[0][0]) ? 'SELL' : 'BUY';
  if (/全仓|全部卖|清仓|一半|半仓|百分之|\d\s*%|手续费率|费率|万分之/.test(text)) errors.push('比例、清仓或费率暂不自动换算，请填写实际数量和手续费金额。');

  const dates = [...text.matchAll(/\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|(?:\d{4}年)?\d{1,2}月\d{1,2}[日号]?|今天|今日|昨天|昨日|前天/g)];
  if (dates.length > 1) errors.push('出现多个日期，请只保留实际交易日期。');
  if (dates.length === 1) {
    const token = dates[0][0];
    occupied.push([dates[0].index, dates[0].index + token.length]);
    if (/今天|今日|昨天|昨日|前天/.test(token)) {
      if (dateValid(today)) draft.tradeDate = new Date(Date.parse(`${today}T12:00:00Z`) - (/前天/.test(token) ? 2 : /昨/.test(token) ? 1 : 0) * 86400000).toISOString().slice(0,10);
    } else {
      const parts = token.match(/\d+/g);
      const [year,month,day] = parts.length === 3 ? parts : [today?.slice(0,4),...parts];
      draft.tradeDate = `${year}-${pad(month)}-${pad(day)}`;
    }
    if (!dateValid(draft.tradeDate)) errors.push('交易日期不存在，请改正原句。');
    else if (draft.tradeDate > today) errors.push('不能把未来计划记成已成交交易。');
    if (!/\d{4}/.test(token) && /月/.test(token)) warnings.push('未写年份，按北京时间当前年份识别，请核对。');
  }
  if (/\d{1,2}[:：]\d{2}|下午|上午|晚上|盘后/.test(text)) warnings.push('交易时刻未自动换算，场外基金请核对实际受理交易日（尤其15:00后提交）。');

  const normalizedText = compact(text);
  const mentions = [];
  const containsAlias = alias => {
    const key = compact(alias);
    if (!key || key.length < 2) return false;
    if (/^[a-z0-9]+$/.test(key)) return new RegExp(`(?<![a-z0-9])${key}(?![a-z0-9])`, 'i').test(text);
    return normalizedText.includes(key);
  };
  for (const a of assets || []) {
    const aliases = [a.symbol, a.name];
    if (a.market === 'CRYPTO') {
      const coin = String(a.symbol).toUpperCase().replace(/[-/]?(USD|USDT)$/,'');
      aliases.push(coin, ...({BTC:['比特币','大饼'],ETH:['以太坊','以太币'],SOL:['索拉纳'],DOGE:['狗狗币']}[coin] || []));
    }
    if (aliases.some(containsAlias)) mentions.push(a);
  }
  let candidates = mentions;
  if (mentions.length > 1) errors.push('原句明确提到了多个标的，请分成多笔记录。');
  if (!candidates.length) {
    const groups = [/纳斯达克|纳指|纳斯达斯|达纳斯克/.test(text) ? 'NASDAQ100' : /标普|S&P\s*500/i.test(text) ? 'SP500' : /红利低波/.test(text) ? 'DIVIDEND' : null];
    candidates = (assets || []).filter(a => (groups[0] && a.category === groups[0]) || (a.name && compact(a.name).slice(0,2).length === 2 && normalizedText.includes(compact(a.name).slice(0,2))));
    if (groups[0]) {
      const brand = text.match(/天弘|广发|南方|大成|摩根|招商|建信|宝盈|万家|华安|华泰柏瑞|景顺长城|国泰|嘉实|易方达|汇添富|富国/)?.[0];
      if (brand) candidates = candidates.filter(a => a.name.includes(brand));
    }
  }
  if (candidates.length === 1) draft.assetId = candidates[0].assetId ?? candidates[0].id;
  else warnings.push(candidates.length ? '匹配到多个标的，请选择实际交易的基金或币种。' : '没有唯一匹配，请在草稿中选择标的；新标的需先添加到持仓。');

  function extract(pattern, field) {
    const matches = [...text.matchAll(new RegExp(pattern,'gi'))];
    if (matches.length > 1) errors.push(`出现多个${({fee:'手续费',price:'成交价',quantity:'数量'})[field]}，请只写一笔交易。`);
    if (matches[0]) {
      const m = matches[0];
      draft[field] = valueOf(m[1] ?? m[2]);
      occupied.push([m.index,m.index+m[0].length]);
    }
  }
  extract(`(?:手续费|费用|佣金)\\s*(?:是|为|[:：=])?\\s*(${NUMBER})\\s*(?:元|美元|美金|港元|港币|USDT|USD|CNY|HKD)?`, 'fee');
  if (/无手续费|免手续费|没有手续费|手续费为零|手续费零|手续费没有/.test(text)) draft.fee = 0;
  extract(`(?:成交价(?:格)?|买入价|卖出价|单价|价格|净值)\\s*(?:是|为|[:：=]|按)?\\s*(${NUMBER})\\s*(?:元|美元|美金|港元|港币|USDT|USD|CNY|HKD)?`, 'price');
  extract(`(?:数量|份额)\\s*(?:是|为|[:：=])?\\s*(${NUMBER})|(${NUMBER})\\s*(?:份|股|枚|个币)`, 'quantity');
  // Quantity-unit alternative captures in group 2.
  if (draft.quantity === '' || !Number.isFinite(draft.quantity)) {
    const m = text.match(new RegExp(`(${NUMBER})\\s*(?:份|股|枚|个币)`,'i'));
    if (m) draft.quantity = valueOf(m[1]);
  }
  const amounts = [...text.matchAll(new RegExp(`(${NUMBER})\\s*(美元|美金|港元|港币|人民币|USDT|USD|CNY|HKD|元)`,'gi'))].filter(m => !occupied.some(([a,b])=>m.index>=a && m.index<b));
  if (amounts.length > 1) errors.push('出现多个交易金额，请只保留一笔，成交价请明确写“成交价”。');
  if (amounts[0]) {
    draft.amount = valueOf(amounts[0][1]);
    draft.currency = /美元|美金|^USD$/i.test(amounts[0][2]) ? 'USD' : /USDT/i.test(amounts[0][2]) ? 'USDT' : /港/.test(amounts[0][2]) || /HKD/i.test(amounts[0][2]) ? 'HKD' : 'CNY';
  } else {
    const currencies = [...new Set([...text.matchAll(/USDT|USD|美元|美金|HKD|港元|港币|CNY|人民币|元/gi)].map(m=>/USDT/i.test(m[0])?'USDT':/USD|美元|美金/i.test(m[0])?'USD':/HKD|港/i.test(m[0])?'HKD':'CNY'))];
    if (currencies.length === 1) draft.currency = currencies[0];
  }
  const amountWording=text.replace(/(?:不|未)(?:含|包括|包含)手续费/g,'');
  if (/含手续费|包括手续费|包含手续费|总扣款|总支出/.test(amountWording)) draft.amountMode = 'inclusive';
  else if (draft.amount !== '' && draft.fee !== '' && Number(draft.fee)>0 && !/(?:不|未)(?:含|包括|包含)手续费/.test(text)) {
    draft.amountMode=''; warnings.push('金额含不含手续费不明确，请在草稿中选择金额口径。');
  }
  if (draft.amountMode === 'inclusive' && draft.type === 'SELL') errors.push('卖出到账金额和成交金额不同，请改写为不含手续费的成交金额。');
  if (/欧元|EUR|英镑|GBP|日元|JPY|万元|万份|万股|亿元|亿份|手\b/i.test(text)) errors.push('暂不支持该币种或数量单位，请改用标的原币与实际份 / 股 / 枚数。');
  if (new RegExp(`(?:${NUMBER})\\s*(?:万|亿|千|百|手)|\\d[eE][+-]?\\d`).test(text)) errors.push('数值请写完整阿拉伯数字或小数，暂不换算万、千、手或科学计数法。');
  const statedCurrencies = new Set([...text.matchAll(/USDT|USD|美元|美金|HKD|港元|港币|CNY|人民币|元/gi)].map(m=>/USDT/i.test(m[0])?'USDT':/USD|美元|美金/i.test(m[0])?'USD':/HKD|港/i.test(m[0])?'HKD':'CNY'));
  if (statedCurrencies.size > 1) errors.push('原句包含多种币种，请用标的同一种原币填写金额、价格和手续费，不自动换汇。');
  if (/备注[:：]/.test(text)) draft.note = text.split(/备注[:：]/).slice(1).join('备注：').slice(0,500);
  for (const key of ['quantity','price','amount']) if (draft[key] !== '' && (!Number.isFinite(draft[key]) || draft[key] <= 0)) errors.push('数量、成交价和金额必须为正数。');
  if (draft.fee !== '' && (!Number.isFinite(draft.fee) || draft.fee < 0)) errors.push('手续费必须为非负数。');
  return {sourceText:text, draft, candidates:candidates.map(a=>a.assetId ?? a.id), errors:[...new Set(errors)], warnings};
}

export function validateLedgerDraft(draft, assets, today) {
  const errors = [];
  const asset = assets.find(a=>Number(a.assetId ?? a.id) === Number(draft.assetId));
  const numeric = key => draft[key] !== '' && draft[key] != null && Number.isFinite(Number(draft[key]));
  if (!asset) errors.push('请选择具体标的。');
  if (!['BUY','SELL'].includes(draft.type)) errors.push('请选择买入或卖出。');
  if (!dateValid(draft.tradeDate) || draft.tradeDate > today) errors.push('请填写真实、非未来的交易日期。');
  if (!numeric('fee') || Number(draft.fee) < 0) errors.push('请填写实际手续费，没有则填0。');
  if (asset && draft.currency && draft.currency !== asset.currency) errors.push(`原句为${draft.currency}，标的以${asset.currency}记账；请先在成交记录中核对币种，不自动换汇。`);
  let quantity = numeric('quantity') ? Number(draft.quantity) : NaN;
  const price = numeric('price') ? Number(draft.price) : NaN;
  const amount = numeric('amount') ? Number(draft.amount) : NaN;
  const fee = Number(draft.fee);
  if (draft.amount !== '' && !(amount > 0)) errors.push('成交金额必须为正数。');
  if (!(price > 0)) errors.push('请补充实际成交价 / 确认净值，不使用当前行情代填。');
  const net = draft.amountMode === 'inclusive' ? amount - fee : amount;
  if (Number.isFinite(amount) && !['inclusive','exclusive'].includes(draft.amountMode)) errors.push('请选择成交金额是否包含手续费。');
  if (draft.amountMode === 'inclusive' && draft.type !== 'BUY') errors.push('卖出请填写不含手续费的成交金额。');
  if (draft.quantity === '' && price > 0 && net > 0) quantity = net / price;
  if (!(quantity > 0)) errors.push('请补充实际数量，或提供成交金额与实际价格计算数量。');
  if (Number.isFinite(amount) && price > 0 && quantity > 0 && Math.abs(quantity * price - net) > Math.max(0.01, Math.abs(net)*0.0001)) errors.push('金额、数量、成交价不一致，请核对是否含手续费。');
  if (draft.type === 'SELL' && asset && quantity - Number(asset.quantity || 0) > 1e-8) errors.push('卖出数量超过当前持仓。');
  return {errors, body:{assetId:Number(draft.assetId), type:draft.type, quantity, price, fee, tradeDate:draft.tradeDate, note:String(draft.note || '').slice(0,500)}};
}
