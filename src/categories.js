// ============================================================
//  资产类别 · 用于「资产类别分布」圆盘
//
//  两个维度别混：
//    市场 market  = 在哪儿交易（公募基金 / A股 / 港股 / 美股 / 加密货币）
//                   → 决定结算周期（T+N）与取价方式
//    类别 category = 买的是什么（纳斯达克100 / 科技 / 红利低波 / BTC …）
//                   → 决定配置结构，圆盘按这个分
//
//  一只「南方纳斯达克100指数QDII」市场是公募基金、类别是纳斯达克100。
// ============================================================

export const OTHER_KEY = 'OTHER';

/**
 * 类别表。顺序即默认展示优先级（实际圆盘按市值从大到小排）。
 * color 供前端圆盘 / 图例 / 类别色点复用，避免前后端各维护一套。
 */
export const CATEGORIES = [
  { key: 'NASDAQ100', label: '纳斯达克100', color: '#4a8fd4', short: '纳指100' },
  { key: 'SP500', label: '标普500', color: '#3f9d8f', short: '标普500' },
  { key: 'US_GROWTH', label: '美股成长', color: '#ba8fe8', short: '美股成长' },
  { key: 'TECH', label: '科技', color: '#4db6a0', short: '科技' },
  { key: 'DIVIDEND', label: '红利低波', color: '#e0a03f', short: '红利低波' },
  { key: 'CONSUMER', label: '消费', color: '#d97ba8', short: '消费' },
  { key: 'MEDICAL', label: '医药', color: '#6bbf8a', short: '医药' },
  { key: 'FINANCE', label: '金融', color: '#5f8fd0', short: '金融' },
  { key: 'BOND', label: '债券货币', color: '#8b7fd4', short: '债/货币' },
  { key: 'GOLD', label: '黄金', color: '#d4a017', short: '黄金' },
  { key: 'CN_BROAD', label: 'A股宽基', color: '#5aa9c9', short: 'A股宽基' },
  { key: 'HK', label: '港股', color: '#7a9ec4', short: '港股' },
  { key: 'BTC', label: 'BTC', color: '#f7931a', short: 'BTC' },
  { key: 'ETH', label: 'ETH', color: '#7b8cf0', short: 'ETH' },
  { key: 'CRYPTO_OTHER', label: '其他加密资产', color: '#ce9f62', short: '加密资产' },
  { key: OTHER_KEY, label: '其他', color: '#9aa8b0', short: '其他' },
];

const BY_KEY = new Map(CATEGORIES.map((c) => [c.key, c]));

export function isCategoryKey(key) {
  return BY_KEY.has(String(key ?? ''));
}

/** 取类别元信息，未知 key 回落到「其他」 */
export function categoryMeta(key) {
  return BY_KEY.get(String(key ?? '')) || BY_KEY.get(OTHER_KEY);
}

export function categoryList() {
  return CATEGORIES.map((c) => ({ ...c }));
}

/**
 * 名称关键词 → 类别。**顺序敏感**：越具体的规则越靠前，
 * 否则「中证红利低波动」会被「低波」以外的宽基规则抢走。
 */
const NAME_RULES = [
  [/(?:纳斯达克|纳指)\s*100|nasdaq[\s-]*100|\bNDX\b/i, 'NASDAQ100'],
  [/标普\s*500|s\s*&\s*p\s*500|\bsp\s*500\b/i, 'SP500'],
  [/美国成长|美股成长|美国.*成长股票/, 'US_GROWTH'],
  [/红利|低波|股息|高分红|现金分红|红利质量/, 'DIVIDEND'],
  [/债|货币基金|同业存单|短融/, 'BOND'],
  [/黄金|贵金属|金etf/i, 'GOLD'],
  [/医药|医疗|生物|健康|创新药/, 'MEDICAL'],
  [/消费|白酒|食品|饮料|家电|养殖/, 'CONSUMER'],
  [/金融|银行|保险|券商|证券|非银/, 'FINANCE'],
  [/恒生|港股|h股|中概互联|恒指/, 'HK'],
  [/沪深300|中证500|中证800|中证1000|中证a\d|创业板|上证50|上证180|科创50|科创100|msc|全指|央企|国企|深证100/, 'CN_BROAD'],
  [/科技|半导体|芯片|人工智能|计算机|软件|通信|5g|电子|信息技术|互联网|云计算|机器人|数字|智能/, 'TECH'],
];

/** 名称认不出来时，按市场兜底 */
const MARKET_FALLBACK = {
  CN_STOCK: 'CN_BROAD',
  CN_FUND: OTHER_KEY,
  HK_STOCK: 'HK',
  US_STOCK: OTHER_KEY,
  CRYPTO: OTHER_KEY,
};

/**
 * 推断类别。
 * 加密货币单独成一类（BTC / ETH），因为用户是按币种看配置的。
 */
export function inferCategory(asset = {}) {
  const market = String(asset.market || '');
  const symbol = String(asset.symbol || '').toUpperCase();

  if (market === 'CRYPTO') return symbol === 'BTC' || symbol === 'ETH' ? symbol : 'CRYPTO_OTHER';

  // Verified identities remain recognizable when imported with a code-only name.
  if (market === 'CN_FUND' && symbol === '000043') return 'US_GROWTH';
  if (market === 'CN_FUND' && symbol === '017641') return 'SP500';

  const name = String(asset.name || '');
  for (const [re, key] of NAME_RULES) {
    if (re.test(name)) return key;
  }
  return MARKET_FALLBACK[market] || OTHER_KEY;
}

/** 手动指定的类别优先，非法值自动回落到推断结果 */
export function resolveCategory(asset = {}) {
  const manual = String(asset.category ?? '').trim();
  if (manual && isCategoryKey(manual)) return manual;
  return inferCategory(asset);
}
