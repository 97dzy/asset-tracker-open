import assert from 'node:assert/strict';
import {parseAssistantText as parse,COMMAND_HELP} from '../public/assistant-parser.js';
const assets=[{assetId:1,name:'天弘纳斯达克100',symbol:'018043',market:'CN_FUND'},{assetId:2,name:'广发纳斯达克100',symbol:'270042',market:'CN_FUND'},{assetId:3,name:'比特币',symbol:'BTC',market:'CRYPTO'},{assetId:4,name:'Wrapped BTC',symbol:'WBTC',market:'CRYPTO'}];
const plans=assets.slice(0,2).map((a,i)=>({id:11+i,name:a.name+'定投',asset:a,status:'ACTIVE',frequency:'DAILY'}));
const p=text=>parse(text,{assets,plans},'2026-10-03');
let checks=0;
function expect(text,type){const r=p(text);assert.equal(r.command?.type,type,text);assert.deepEqual(r.errors,[],text);checks++;return r;}
for(const [text,type] of [
 ['助手能做什么','help'],['打开总览','overview'],['查看收益日历','calendar'],['查看更新日志','changelog'],
 ['切换深色','theme'],['切换浅色','theme'],['跟随系统主题','theme'],['刷新行情','refresh'],['刷新账本','reload'],
 ['下载完整备份','backup'],['导入持仓','import'],['导入定投','import'],['恢复备份','import'],['打开设置','settings'],['修改密码','settings'],['退出登录','logout'],
 ['新增标的','newAsset'],['新建定投','newPlan'],['新建BTC定投','newPlan'],['编辑BTC标的','editAsset'],['校正BTC持仓','correct'],['删除BTC标的','deleteAsset'],['查看BTC持仓详情','assetDetail'],
 ['记录一笔买入','tradeForm'],['记录一笔卖出','tradeForm'],['撤销交易编号123','deleteTransaction'],
 ['编辑天弘定投','editPlan'],['删除天弘定投','deletePlan'],['立即执行天弘定投','runPlan'],['补录天弘定投缺期','backfillPlan'],['查看天弘定投执行历史','planHistory'],
 ['只看卖出交易','filterTrades'],['搜索交易 2026-10-01','searchTrades'],['加载更多交易','moreTrades'],
 ['持仓按市值从高到低排序','sortPositions'],['资产占比按具体持仓显示','allocation'],['收起资产走势','collapse'],
 ['测试Telegram通知','notifyTest'],['纳指额度日报改为7:30','notifyPatch'],['每日收益通知改为20:30','notifyPatch'],['关闭个人持仓异动通知','notifyPatch'],['开启加密货币加仓通知','notifyPatch'],['个人持仓异动阈值改为5%','notifyPatch'],
 ['默认申购费率改为0.1%','settingPatch'],['行情刷新间隔改为60秒','settingPatch'],
 ['查看BTC的1小时K线','chart'],['添加美股MSFT到自选','chart'],['删除BTC自选','chart'],['把BTC自选上移','chart'],['恢复默认自选','chart'],['K线显示EMA200','chart'],['K线隐藏成交量','chart'],['K线显示5年','chart'],['K线网页全屏','chart'],['打开TradingView看盘','chart'],
])expect(text,type);
assert.equal(expect('纳指额度日报改为7.30','notifyPatch').command.patch.time,'07:30');
assert.equal(expect('每日收益通知改为晚上7:30','notifyPatch').command.patch.time,'19:30');
assert.equal(expect('开启BTC加仓通知','notifyPatch').command.value,'advice_crypto');
assert.ok(p('明天关闭个人持仓异动通知').errors.length);
assert.ok(p('每日收益通知改为上午19:30').errors.length);
assert.equal(expect('个人持仓异动阈值改为5%','notifyPatch').command.patch.thresholdPct,5);
assert.equal(expect('关闭个人持仓异动通知','notifyPatch').command.patch.enabled,false);
assert.deepEqual(expect('删除BTC标的','deleteAsset').candidates,[3],'BTC must not match WBTC');
assert.deepEqual(expect('删除计划编号12定投','deletePlan').candidates,[12]);
assert.equal(expect('持仓按今日收益升序排序','sortPositions').command.value,'dayChangeBase');
assert.equal(expect('持仓按市值从高到低排序','sortPositions').command.value,'marketValueBase');
assert.equal(expect('添加美股MSFT到自选','chart').command.chart.symbol,'MSFT');
assert.equal(expect('添加A股600519到自选','chart').command.chart.market,'CN_STOCK');
assert.equal(expect('查看纳指1小时K线','chart').command.chart.symbol,'^NDX');
assert.equal(expect('K线隐藏EMA100','chart').command.chart.enabled,false);
assert.equal(expect('K线开启对数坐标','chart').command.chart.value,'log');
assert.equal(expect('K线清除水平线','chart').command.chart.value,'clear');
for(const text of ['删除018099标的','删除DOGE标的','删除招商定投','撤销交易','如果删除BTC标的','不要改为深色','不要切换深色','删除BTC标的并删除ETH标的','开启和关闭持仓异动通知','纳指额度日报改为25:30','纳指额度日报改为7:30和8:00','个人持仓异动阈值改为0.1%','加仓通知改为8:00','默认申购费率改为50%','行情刷新间隔改为10秒','K线显示EMA300','添加XYZ到自选']){assert.ok(p(text).errors.length,text);checks++;}
const ambiguous=expect('删除纳指定投','deletePlan');assert.equal(ambiguous.draft.id,'');assert.equal(ambiguous.candidates.length,2);
for(const text of ['我不想删除BTC标的','先不要切换深色','能不能删除BTC标的？','撤销交易编号1.5','撤销交易编号1和2','撤销交易编号1e2','个人持仓异动阈值改为-5%','默认申购费率改为-1%','行情刷新间隔改为-30秒']){assert.ok(p(text).errors.length,text);checks++;}
assert.equal(p('天弘定投明天改为每天2元').kind,'plan_amount');
assert.equal(p('今天BTC买入0.001枚，成交价65000美元，手续费0美元').kind,'trade');
assert.equal(p('删除自选BTC').command.type,'chart');assert.equal(p('清空全部账本').command.type,'settings');
assert.equal(COMMAND_HELP.length,6);assert.ok(COMMAND_HELP.reduce((n,g)=>n+g.examples.length,0)>50);
console.log(`Assistant commands: ${checks} intent/safety checks passed`);
