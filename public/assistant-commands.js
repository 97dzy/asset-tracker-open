// Explicit local command catalog. Never turn user text into an action name, URL or code.
export const COMMAND_HELP = [
  {name:'资产与收益',examples:['打开总览','查看今日收益','查看累计收益','查看我的待确认','查看收益日历','查看BTC持仓详情','持仓按市值从高到低排序','资产占比按具体持仓显示','收起资产走势']},
  {name:'交易与标的',examples:['记录一笔买入','记录一笔卖出','新增标的','编辑BTC标的','校正BTC持仓','删除BTC标的','撤销交易编号123','只看卖出交易','搜索交易 2026-10-01','加载更多交易']},
  {name:'定投管理',examples:['新建定投','编辑天弘定投','天弘定投从明天起改为每天2元','暂停天弘定投','恢复广发定投','查看天弘定投执行历史','补录天弘定投缺期','立即执行天弘定投','删除天弘定投','匹配一个定投额度','把华安定投匹配最新额度','匹配定投编号12的额度','按最新额度调整我的纳指定投']},
  {name:'通知与外观',examples:['查看通知','纳指额度日报改为7:30','每日收益通知改为20:30','关闭个人持仓异动通知','个人持仓异动阈值改为5%','开启加密货币加仓通知','测试Telegram通知','切换深色','跟随系统主题','打开设置','查看更新日志']},
  {name:'行情与自选',examples:['刷新行情','查看BTC的1小时K线','添加美股AAPL到自选','删除BTC自选','把BTC自选上移','恢复默认自选','K线显示EMA200','K线隐藏成交量','K线显示5年','K线网页全屏','打开TradingView看盘']},
  {name:'导入与备份',examples:['下载完整备份','导入持仓','导入定投','恢复备份','修改密码','退出登录','助手能做什么']},
];
const clean=s=>String(s||'').normalize('NFKC').trim();
const escape=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const brand=/天弘|广发|南方|大成|摩根|招商|建信|宝盈|万家|华安|华泰柏瑞|景顺长城|国泰|嘉实|易方达|汇添富|富国/;
const idOf=(r,scope)=>Number(scope==='asset'?(r.assetId??r.id):r.id);
export function commandCandidates(text,rows,scope) {
  const id=text.match(scope==='plan'?/(?:计划|定投)(?:编号|ID|id)\s*[:#]?\s*(\d+)(?![\d.A-Za-z])/:/(?:标的|资产)(?:编号|ID|id)\s*[:#]?\s*(\d+)(?![\d.A-Za-z])/);
  if(id)return rows.filter(r=>idOf(r,scope)===Number(id[1]));
  const codes=text.match(/(?<!\d)\d{6}(?!\d)/g);
  if(codes)return rows.filter(r=>codes.includes(r.symbol??r.asset?.symbol));
  const t=text.toLowerCase().replace(/\s/g,''), b=text.match(brand)?.[0];
  let found=rows.filter(r=>[r.name,r.symbol,r.asset?.name,r.asset?.symbol].some(v=>{
    if(!v||String(v).length<2)return false;
    return /^[\w.^-]+$/.test(v)?new RegExp(`(?<![a-z0-9])${escape(String(v))}(?![a-z0-9])`,'i').test(text):t.includes(clean(v).toLowerCase().replace(/\s/g,''));
  }));
  if(found.length)return b?found.filter(r=>(r.name+' '+(r.asset?.name||'')).includes(b)):found;
  const nas=/纳斯达克|纳指|达纳斯克/.test(text),sp=/标普|s&p500/i.test(text),btc=/比特币/i.test(text),eth=/以太坊/.test(text);
  if(!b&&!nas&&!sp&&!btc&&!eth)return [];
  return rows.filter(r=>{const n=r.name+' '+(r.asset?.name||''),s=r.symbol??r.asset?.symbol;return (!b||n.includes(b))&&(!nas||/纳斯达克|纳指/.test(n))&&(!sp||/标普/.test(n))&&(!btc||s==='BTC')&&(!eth||s==='ETH');});
}
export function parseWebsiteCommand(input,{assets=[],plans=[]}={}) {
  const text=clean(input);
  const result={sourceText:text,kind:'command',errors:[],warnings:[],candidates:[],draft:{id:''}};
  const done=(type,label,extra={})=>{result.command={type,label,...extra};return result;};
  const entity=(type,label,scope)=>{
    const rows=scope==='plan'?plans:assets,matches=commandCandidates(text,rows,scope);
    result.candidates=matches.map(r=>idOf(r,scope));result.draft.id=matches.length===1?idOf(matches[0],scope):'';
    if(matches.length!==1)result.warnings.push(matches.length?'匹配到多个，请选择具体对象。':'没有唯一匹配，请在下方明确选择对象；不会猜测。');
    if(!matches.length&&!/^(?:查看|打开|新增|新建|创建|添加|删除|撤销|编辑|校正)(?:一个|我的)?(?:标的|持仓|定投(?:计划|执行历史)?)$/.test(text))result.errors.push('指定的名称、代码或编号未找到，请检查后重新生成。');
    return done(type,label,{scope});
  };
  // Negative, hypothetical and compound writes must not fall through to another intent.
  if(/不要|不想|不用|别|勿|不(?:删除|撤销|开启|关闭|修改|调整|暂停|恢复|执行|补录|添加|设置)|如果|假如|是否|要不要|能不能|[?？]/.test(text)&&/删除|撤销|开启|关闭|修改|改为|改成|设置|切换|暂停|恢复|执行|补录|添加|新增|校正/.test(text)){
    result.errors.push('请说一项明确操作，不执行否定或条件指令。');return done('help','核对指令');
  }
  if(/(?:然后|并且|顺便|同时|再帮我|[；;]|(?:并|和|再)(?:删除|修改|添加|开启|关闭|执行|补录))/.test(text)&&/删除|修改|添加|开启|关闭|执行|补录|切换/.test(text)){result.errors.push('请每次处理一项操作，避免串改。');return done('help','核对指令');}
  if(/清空|覆盖|重置全部|关闭密码|禁用密码|取消密码/.test(text))return done('settings','打开设置核对高风险操作',{notice:'清空账本、覆盖恢复和关闭登录保护仅能在专用页面核对后操作，助手不自动执行。'});
  if(/密码|token|密钥|chat\s*id/i.test(text))return done('settings','打开账户与渠道设置',{notice:'密码和机器人密钥请只填写在专用表单，不要写进助手。'});
  if(/助手.*(?:帮助|功能|能做|指令)|使用说明|指令大全|^帮助$/.test(text))return done('help','助手操作指南');
  if(/退出登录|登出/.test(text))return done('logout','退出登录');
  if(/深色|暗色|黑色模式/.test(text))return done('theme','切换深色',{value:'dark'});
  if(/浅色|亮色|白色模式/.test(text))return done('theme','切换浅色',{value:'light'});
  if(/跟随系统/.test(text))return done('theme','主题跟随系统',{value:'auto'});
  if(/刷新行情|更新行情/.test(text))return done('refresh','刷新行情');
  if(/刷新账本|重新加载账本/.test(text))return done('reload','刷新账本');
  if(/收益日历/.test(text))return done('calendar','打开收益日历');
  if(/更新日志|版本记录/.test(text))return done('changelog','查看更新日志');
  if(/下载.*备份|导出.*备份|完整备份/.test(text))return done('backup','下载完整账本备份');
  if(/恢复.*备份|导入.*备份/.test(text))return done('import','打开备份恢复',{notice:'请选择备份文件并核对覆盖范围；助手不自动恢复。'});
  if(/导入.*定投/.test(text))return done('import','导入定投',{value:'dca'});
  if(/导入|导出/.test(text))return done('import','打开导入导出',{value:'positions'});
  if(/打开设置|进入设置|查看设置/.test(text))return done('settings','打开设置');
  if(/默认.*(?:费率|手续费)|行情刷新间隔/.test(text)&&/改为|改成|设置为|调整为/.test(text)){
    const fee=/费率|手续费/.test(text),values=[...text.matchAll(fee?/(?<![\w.+-])(\d+(?:\.\d+)?)\s*%/g:/(?<![\w.+-])(\d+)\s*秒/g)],value=Number(values[0]?.[1]);
    if(values.length!==1||(fee?value<0||value>10:![15,30,60,300].includes(value)))result.errors.push(fee?'默认费率需明确为0%至10%的一个百分比。':'刷新间隔只支持15、30、60或300秒。');
    return done('settingPatch',fee?'修改默认定投申购费率':'修改行情刷新间隔',{value:fee?'dca_default_fee_rate':'quote_refresh_ms',amount:fee?value:value*1000});
  }
  if(/^(?:打开|进入|返回|查看)?(?:首页|总览)$/.test(text))return done('overview','打开总览');
  if(/^(?:记录一笔|记一笔|打开)(?:买入|加仓)(?:表单)?$/.test(text))return done('tradeForm','打开买入记账表单',{value:'BUY'});
  if(/^(?:记录一笔|记一笔|打开)(?:卖出|减仓)(?:表单)?$/.test(text))return done('tradeForm','打开卖出记账表单',{value:'SELL'});
  if(/新增标的|添加标的|新建标的/.test(text))return done('newAsset','添加新标的');
  if(/(?:新增|新建|创建|添加).*定投/.test(text))return entity('newPlan','新建定投','asset');
  if(/定投/.test(text)){
    if(/删除|撤销/.test(text))return entity('deletePlan','删除定投计划（仍需确认）','plan');
    if(/补录|补投|补齐/.test(text))return entity('backfillPlan','补录定投缺期（仍需确认）','plan');
    if(/立即执行|执行一[次期]|执行定投/.test(text))return entity('runPlan','执行一次定投（仍需确认）','plan');
    if(/历史|明细|执行记录/.test(text))return entity('planHistory','查看定投执行历史','plan');
    if(/编辑|修改.*(?:周期|频率|日期|名称|手续费)|调整.*(?:周期|频率)/.test(text))return entity('editPlan','编辑定投完整设置','plan');
  }
  if(/(?:删除|撤销).*?(?:交易|流水)/.test(text)){
    const id=text.match(/(?:交易|流水)\s*(?:编号|ID|id|#)?\s*[:#]?\s*(\d+)(?![\d.A-Za-z])/)?.[1];
    if(!id||(text.match(/\d+/g)||[]).length!==1)result.errors.push('撤销流水必须只提供一个整数交易编号，例如“撤销交易编号123”；不会按金额或最近一笔猜测。');
    return done('deleteTransaction','撤销指定交易（仍需确认）',{id:Number(id)||0});
  }
  if(/只看.*(?:买入|加仓|卖出|减仓|分红|校正|全部).*交易|交易.*只看/.test(text))return done('filterTrades','筛选已加载交易',{value:/买入|加仓/.test(text)?'BUY':/卖出|减仓/.test(text)?'SELL':/分红/.test(text)?'DIVIDEND':/校正/.test(text)?'ADJUST':''});
  if(/搜索交易/.test(text))return done('searchTrades','搜索已加载交易',{value:text.replace(/^.*?搜索交易\s*/,'').trim().slice(0,100)});
  if(/加载更多交易|更多流水/.test(text))return done('moreTrades','加载更早的交易');
  if(/持仓.*排序|持仓按/.test(text)){
    const key=/今日收益/.test(text)?'dayChangeBase':/累计收益/.test(text)?'totalPnlBase':/成本/.test(text)?'costBase':/份额|数量/.test(text)?'quantity':/价格|现价/.test(text)?'price':/名称/.test(text)?'name':/市值|金额/.test(text)?'marketValueBase':null;
    if(!key)result.errors.push('请说明排序字段：市值、今日收益、累计收益、成本、份额、现价或名称。');
    return done('sortPositions','调整持仓排序',{value:key,dir:/从低到高|升序|从小到大/.test(text)?1:-1});
  }
  if(/资产占比.*(?:具体|持仓|分类|类别)/.test(text))return done('allocation','切换资产占比口径',{value:/具体|持仓/.test(text)?'holdings':'categories'});
  if(/收起|展开/.test(text)&&/资产走势|资产占比|持仓异动|定投规则|开市.*安排|我的定投/.test(text))return done('collapse','调整面板展开状态',{value:/资产走势/.test(text)?'curve':/资产占比/.test(text)?'allocation':/持仓异动/.test(text)?'movers':/定投规则/.test(text)?'plan-guide':/开市/.test(text)?'trading-calendar':'plans',closed:/收起/.test(text)});
  if(/通知|提醒|日报|异动阈值/.test(text)&&/开启|启用|关闭|停用|改为|改成|调整为|设置为|阈值/.test(text)){
    const type=/额度/.test(text)?'nasdaq_quota':/每日.*(?:收益|汇总)|每日持仓/.test(text)?'daily_digest':/(?:加密|数字货币|BTC|ETH|比特币|以太坊).*加仓/i.test(text)?'advice_crypto':/加仓/.test(text)?'advice_daily':/个人持仓|持仓异动/.test(text)?'position_move':/组合.*异动/.test(text)?'portfolio_move':/定投.*结果/.test(text)?'dca_result':/定投.*确认/.test(text)?'dca_confirm':/份额.*到账/.test(text)?'settle_done':/行情.*异常/.test(text)?'quote_error':/登录.*告警/.test(text)?'auth_alert':null;
    if(!type)result.errors.push('请明确通知项目，例如纳指额度日报、每日收益、个人持仓异动或加密货币加仓。');
    if(/明天|后天|下周|下月|\d{4}[-年/.]\d/.test(text))result.errors.push('通知设置确认后立即生效，不支持预约未来修改。');
    const patch={};const enable=/开启|启用/.test(text),disable=/关闭|停用/.test(text);
    if(enable&&disable)result.errors.push('开启和关闭不能同时执行。');else if(enable||disable)patch.enabled=enable;
    if(/阈值/.test(text)){
      const values=[...text.matchAll(/(?<![\w.+-])(\d+(?:\.\d+)?)\s*%/g)];const v=Number(values[0]?.[1]);
      if(!['position_move','portfolio_move'].includes(type)||values.length!==1||v<0.5||v>50)result.errors.push('异动阈值需为0.5%至50%的一个明确百分比。');else patch.thresholdPct=v;
    }else if(/改为|改成|调整为|设置为/.test(text)){
      const times=[...text.matchAll(/(?<![\d.+-])(\d{1,2})[:.](\d{2})(?!\d)/g)];
      if(!['daily_digest','nasdaq_quota'].includes(type)||times.length!==1||+times[0]?.[1]>23||+times[0]?.[2]>59)result.errors.push('此项目不支持改推送时间，或时间不明确。日报请写北京时间HH:mm。');
      else {
        let hour=+times[0][1];const am=/早上|上午|凌晨/.test(text),pm=/下午|晚上|傍晚/.test(text);
        if(am&&pm||am&&hour>12)result.errors.push('时段和小时不一致，请用北京时间24小时制HH:mm。');
        else {if(pm&&hour<12)hour+=12;else if((am||/晚上/.test(text))&&hour===12)hour=0;patch.time=String(hour).padStart(2,'0')+':'+times[0][2];}
      }
    }
    if(!Object.keys(patch).length&&!result.errors.length)result.errors.push('请明确开启、关闭、推送时间或异动阈值。');
    return done('notifyPatch','核对通知设置',{value:type,patch});
  }
  if(/测试.*(?:Telegram|通知)|发送.*测试消息/i.test(text))return done('notifyTest','发送Telegram测试通知（仍需确认）');
  // Only local chart controls; the embedded TradingView UI is not changed.
  if(/K线|看盘|自选|EMA|成交量|TradingView/i.test(text)){
    if(/对数|价格线|自动适配|复位|清除.*水平线/.test(text))return done('chart','调整本地K线显示',{chart:{action:'tool',value:/对数/.test(text)?'log':/价格线/.test(text)?'line':/自动适配/.test(text)?'auto':/复位/.test(text)?'reset':'clear',enabled:!/关闭|隐藏|取消/.test(text)}});
    if(/恢复.*自选/.test(text))return done('chart','恢复默认与持仓自选',{chart:{action:'restore'}});
    if(/全屏/.test(text))return done('chart','设置网页全屏',{chart:{action:'fullscreen',enabled:!/退出|取消/.test(text)}});
    if(/EMA/i.test(text)){
      const n=Number(text.match(/EMA\s*(\d+)/i)?.[1]);if(![20,50,100,200].includes(n))result.errors.push('EMA只支持20、50、100、200。');
      return done('chart','设置本地K线均线',{chart:{action:'ema',period:n,enabled:!/隐藏|关闭/.test(text)}});
    }
    if(/成交量/.test(text))return done('chart','设置本地K线成交量',{chart:{action:'volume',enabled:!/隐藏|关闭/.test(text)}});
    if(/K线显示(?:5年|1年|一年|全部|成立以来|3个月|1个月)/.test(text))return done('chart','调整K线历史范围',{chart:{action:'range',value:/5年/.test(text)?'5y':/1年|一年/.test(text)?'1y':/3个月/.test(text)?'3m':/1个月/.test(text)?'1m':'all'}});
    if(/TradingView/i.test(text))return done('chart','打开TradingView高级看盘',{chart:{action:'mode',value:'tv'}});
    if(/轻量看盘|本地看盘/.test(text))return done('chart','打开本地轻量看盘',{chart:{action:'mode',value:'native'}});
    const symbol=text.match(/(?<![a-z0-9])(?:BTC|ETH|SOL|XRP|BNB|DOGE|AAPL|TSLA|NVDA|\^NDX|\^GSPC)(?![a-z0-9])/i)?.[0]?.toUpperCase()||text.match(/(?<!\d)\d{6}(?!\d)/)?.[0]||(/纳斯达克|纳指/.test(text)?'^NDX':/标普/.test(text)?'^GSPC':/比特币/.test(text)?'BTC':/以太坊/.test(text)?'ETH':null);
    const explicit=text.match(/(?:美股|加密货币|A股|港股|基金|指数)\s*([A-Za-z0-9.^-]{1,20})(?![A-Za-z0-9.^-])/i)?.[1]?.toUpperCase();
    const sym=explicit||symbol, market=/美股/.test(text)?'US_STOCK':/A股/.test(text)?'CN_STOCK':/港股/.test(text)?'HK_STOCK':/基金/.test(text)?'CN_FUND':sym?.startsWith('^')?'INDEX':/^(BTC|ETH|SOL|XRP|BNB|DOGE)$/.test(sym||'')?'CRYPTO':/^(AAPL|TSLA|NVDA)$/.test(sym||'')?'US_STOCK':null;
    const period=/15分钟/.test(text)?'15m':/4小时/.test(text)?'4h':/1小时/.test(text)?'1h':/一周|1周|周线/.test(text)?'1wk':/一月|1月|月线/.test(text)?'1mo':/一天|1天|日线/.test(text)?'1d':null;
    const action=/删除|移除/.test(text)&&/自选/.test(text)?'remove':/上移|下移|置顶/.test(text)&&/自选/.test(text)?'move':/添加|加入/.test(text)&&/自选/.test(text)?'add':'select';
    if(!sym&&action!=='select')result.errors.push('请指定自选代码及市场，例如“添加美股AAPL到自选”。');
    if(sym&&!market){const matched=assets.filter(a=>a.symbol===sym);if(matched.length===1){}else result.errors.push('请明确市场，如“查看基金016452日线”或“添加A股600519到自选”。');}
    return done('chart',action==='remove'?'移除本设备自选（不删除持仓）':action==='add'?'加入本设备自选':action==='move'?'调整自选顺序':'打开指定行情图表',{chart:{action,symbol:sym,market:market||assets.find(a=>a.symbol===sym)?.market,interval:period,direction:/置顶/.test(text)?'top':/上移/.test(text)?-1:1}});
  }
  if(/校正|修正.*(?:成本|份额|持仓)/.test(text))return entity('correct','打开持仓校正表单','asset');
  if(/(?:编辑|修改).*?(?:标的|名称|类别|币种)/.test(text))return entity('editAsset','编辑标的设置','asset');
  if(/(?:删除|移除).*?(?:标的|持仓)|(?:标的|持仓).*删除/.test(text))return entity('deleteAsset','删除标的及关联记录（仍需确认）','asset');
  if(/查看|打开/.test(text)&&/详情|成本|份额/.test(text)&&commandCandidates(text,assets,'asset').length)return entity('assetDetail','查看标的持仓详情','asset');
  return null;
}
