# 私人资产终端 MCP 插件

## 1.2版：网站业务表单

请重新下载 `private-ledger.mjs` 覆盖旧文件，重启 MCP 连接。原授权文件保留；旧插件不会自动出现新工具。

- `ledger_forms`：获取网站实时表单目录；传 `form` 获取字段、必填项、当前数据与影响说明。
- `ledger_form`：按目录填写，返回保存前后及资金影响；确认后仍用 `ledger_commit`。
- 新增医保、养老保险、公积金、企业年金的计划、补记实际历史缴费、暂停/恢复、修改金额、到期记录、失败重试及撤销。
- 新增资金账户余额、本人账户转账、借入借出和分期还款、待核对支付账户、三级自定义分类、通知时间/开关、全局AI模型及常规设置、标的资料表单。
- `benefits.contribution` 只补记一笔实际缴费，不创建未来自动扣款。`PAYROLL` 表示工资已扣，只累计；`ACCOUNT` 才扣钱包个人部分。缴费累计不等于医保可用余额或公积金账户余额。
- 例：“补记10月1日公积金，个人300、单位400，工资已经扣过”“把公积金计划从下期改成个人500、单位500”“将农业银行卡余额校准为5000”“创建数码→手机配件→钢化膜分类”“把通知时间调整为晚上9点”。先查询、核对草稿，再保存。

字段目录在网站端实时维护，今后扩展表单不必重新安装插件。密码、模型Key、设备授权仍由本人在网站处理；插件不会绕过数据管理授权、执行真实银行转账、发送试验推送或覆盖全库。

支持 Node.js 20+ 以及 MCP stdio 客户端，包括 WorkBuddy、Codex、Claude Code。网站 AI Key 与本插件授权独立；插件直接调用网站账本，不调用付费模型。

下载本目录的 `private-ledger.mjs` 单文件插件。

## Codex

在 Codex 的 MCP 配置添加（路径替换为你的绝对路径）：

```toml
[mcp_servers.private_ledger]
command = "node"
args = ["C:/你的目录/private-ledger/private-ledger.mjs"]
env = { LEDGER_AGENT_NAME = "Codex" }
```

## Claude Code / 其他 MCP 客户端

```json
{"mcpServers":{"private-ledger":{"command":"node","args":["C:/你的目录/private-ledger/private-ledger.mjs"],"env":{"LEDGER_AGENT_NAME":"Claude Code"}}}}
```

不同 Agent 使用不同 LEDGER_AGENT_NAME，便于单独授权及撤销。默认网站为 http://127.0.0.1:8787，可用 LEDGER_URL 配置你的部署。

## 登录和使用

1. 在 Agent 中说“使用 private-ledger 登录我的资产终端”，调用 `ledger_login`。
2. 打开返回的完整授权链接，在网站登录；核对Agent名称和授权码，选择只读或数据管理（新增、修改、删除）权限，再批准。若直接打开了网站，请进入“设置 → Agent登录授权”，输入8位授权码并点击“核对授权码”，即可看到批准按钮。授权码10分钟内有效，过期后重新调用 `ledger_login`。
3. 告诉 Agent “已授权”，调用 `ledger_finish_login`。
4. 直接说“今天收益怎么样”“记录午餐微信花18元”“把某定投从下周一起改成每天10元”。Agent 先查询编号，再给你操作草稿，确认后保存。

资产收支、已成交交易、金额申购和定投创建/金额/暂停/恢复均受支持。

## 每日填写模板和我的物品

直接对 Agent 说“给我今天的填写模板”，Agent 应调用 `ledger_forms` 查询 `daily.record`，把 `current.template.text` 发给你。在模板里填时间、数字和内容，留空的项目跳过；填好后发回 Agent，先核对草稿，再确认一次保存。

`daily.record` 支持收入支出、实际到账缴费和新购物品；账户未知用 `pending`。相同内容重复提交不重复记账，一项失败整批回滚。不要把计划中的事项当作已经发生。

物品使用 `belongings.create` / `belongings.update` / `belongings.delete`。先查询真实编号和 `updatedAt`；图片在网站上传。登记物品不扣钱包，不是投资持仓。

这些表单由网站动态提供，1.2 插件不需重新下载。密码、API Key和授权仍由本人操作。

## 1.1版：修改与删除

已有用户请重新下载 private-ledger.mjs 覆盖旧文件，再重启 MCP 连接／Agent。原来的本地授权文件保留，不必重新登录；只读授权仍不能修改或删除，需在网站重新授权数据管理权限。

- ledger_update：entity=wallet/transaction/plan/fund_order，id为真实编号，changes只传要修改的字段。
- ledger_delete：相同entity/id；已扣款申购必须用户实际确认退款后refundConfirmed=true。
- 两个工具都只生成草稿，返回before、after、effects。确认后使用原actionId调用ledger_commit。
- ledger_query新增view=record，配合entity/id查询单条；view=fund_orders查询待处理申购。wallet可用offset/limit翻页。

例如：“把昨天午餐的18元改成25元”“删除这条定投计划，保留历史持仓”。Agent先查编号，展示将改什么、是否增减账户余额，再等待确认。

修改账单保留原编号，并按资金差额调整余额；关联分期还款或福利缴费生成的账单从原业务处理。已包含在起始余额中的账单可在原账户按差额修改，跨账户调整需要先在网页核对余额。

手动交易支持修正数量、成交价、手续费、日期与说明；删除/修改不能造成后续超卖。定投或金额申购生成的成交、持仓校正流水受保护，不能直接改写来源记录。定投金额仍用plan_amount指定生效日，避免改动历史。未确认申购支持改手续费、费率、自动核算或撤销，不能冒充真实退款。
`ledger_help` 提供字段约定；未授权、不支持、未知数据会明确报错。不会替你在交易平台下单，也不开放删除全库或读出模型密钥。

授权最多90天，改网站密码会作废全部Agent授权。可在网站设置中逐个撤销，或调用 `ledger_logout`。令牌保存在当前用户的 `~/.private-ledger`，不会出现在聊天结果或MCP配置中；共享电脑请在使用后退出，不要分享这个目录。
