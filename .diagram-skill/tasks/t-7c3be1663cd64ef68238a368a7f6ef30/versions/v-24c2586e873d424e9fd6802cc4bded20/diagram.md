# 剧本杀角色小程序：当前核心体验闭环

## Description

从用户进入小程序、选择剧本与角色，到完成一轮角色对话、结算点数与羁绊，再通过历史、回访留言和点数购买回到聊天。主图展示当前已实现的产品行为；购买与回访作为可见子流程展开。

## Constraints

## 方案边界

- 以当前代码、`CONTEXT.md`、`docs/api-v1.md`、角色 Agent 架构 Spec 和运行时可靠性 Spec 为准；历史 PRD 中与现行实现冲突的口径不作为本轮目标。
- 剧本模式与自由聊天必须使用独立 Chat Session、Visible History 和 Generation Context；聊天列表只按角色聚合入口，不合并两种模式历史。
- 用户消息由业务 API 持久化为消息账本；角色记忆由对应 FastClaw 角色 Agent 按用户与 scope 隔离维护。小程序不提供记忆编辑页。
- 发送必须带稳定的 Client Message ID，支持重放、在途查询和失败恢复；重复请求不得重复扣点或重复增加羁绊。
- 发送前预扣点数。输入硬安全拦截不扣点；上游失败、输出过滤、剧本越界和适配器兜底均退款。退款未知时必须进入可查询、可恢复的对账，不能直接宣称退款完成。
- 剧本或角色下架后禁止新发送；已有会话和历史仍可只读查看。
- 回访留言每角色每个 UTC+8 自然日最多 1 条、每角色最多 3 条未读；不扣点、不加羁绊、不计成功轮次，生成失败使用角色模板兜底。
- 社区当前只是占位入口；运营后台、内容发布与管理员审计属于支撑域，不进入这条核心用户旅程。

## 验收视角

1. 用户能从首页/剧本入口或聊天列表进入同一角色，并看到对应模式的独立历史。
2. 成功回合能看到角色回复、情绪、羁绊反馈和最新余额；失败路径不误导用户已扣点或已退款。
3. 点数不足时能完成额度包购买、支付确认和幂等入账，然后回到聊天继续发送。
4. 再次打开聊天列表时能看到未读回访留言，并进入该角色的自由聊天历史。

## Nodes

### 1. 用户打开小程序

- ID: start
- Type: start
- Executor: human
- Position: (676, 20)
- Expanded in editor: false

触发方：微信小程序用户。

页面入口包括首页、聊天列表、剧本目录和外部分享链接。核心判断不在启动瞬间完成，而是在用户访问需要身份的功能时继续。

- Summary: 进入月满楼，开始浏览或回到已有角色关系。
- Role: main

### 2. 是否已有有效登录态？

- ID: auth\_check
- Type: decision
- Executor: program
- Position: (676, 160)
- Expanded in editor: false

客户端从 Taro Storage 读取 JWT，并在受保护请求中携带 `Authorization: Bearer &lt;jwt&gt;`。

当前 access token 有效期为 7 天。过期或服务端拒绝时清理本地登录态，进入微信登录流程。

- Summary: 决定直接继续，还是先完成微信身份验证。
- Role: main

### 3. 完成微信登录

- ID: wechat\_login
- Type: step
- Executor: human
- Position: (970, 160)
- Expanded in editor: false

客户端调用 `Taro.login()` 获取 code，服务端通过 `POST /api/auth/wechat-login` 请求微信 code2session，创建或更新用户后签发 JWT。

小程序只保存 token 和必要的用户摘要；App Secret 与 openid 换取逻辑只存在服务端。

- Summary: 用微信 code 换取用户身份和业务 JWT。
- Role: support

### 4. 用户从哪里进入？

- ID: entry\_choice
- Type: decision
- Executor: human
- Position: (676, 300)
- Expanded in editor: false

两条入口指向同一角色模板与同一套角色 Agent，但打开的历史范围不同。

聊天列表点击角色固定先进入自由聊天；剧本页和角色详情保留用户显式选择的模式。

- Summary: 首页/剧本用于发现角色，聊天列表用于继续已有关系。
- Role: main

### 5. 浏览剧本与角色

- ID: browse\_stories
- Type: step
- Executor: program
- Position: (350, 440)
- Expanded in editor: false

首页和剧本目录通过公开只读接口获取剧本与角色摘要；角色详情需要登录，并补充 `availableModes`、`lastUsedMode`、引导问题和当前羁绊。

下架剧本和角色不再出现在新的发现列表中，但已有会话仍保留。

- Summary: 查看当前可上架剧本、角色卡片和最近常聊角色。
- Role: support

### 6. 选择角色模板

- ID: select\_character
- Type: step
- Executor: human
- Position: (350, 580)
- Expanded in editor: false

每个 Character Template 绑定一个稳定的 FastClaw 角色 Agent。用户与角色之间的历史、羁绊、解锁和会话属于 User Character Agent Instance。

角色详情不暴露系统 Prompt；角色身份由 Agent 角色卡承担，业务 API 只补充当前请求的动态上下文。

- Summary: 确认本次要对话的固定角色身份与世界观。
- Role: main

### 7. 选择剧本模式或自由聊天

- ID: choose\_mode
- Type: step
- Executor: human
- Position: (350, 720)
- Expanded in editor: false

| 模式 | `mode` | `scriptId` | 上下文 |
| --- | --- | --- | --- |
| 剧本模式 | `script` | 必填 | 共享记忆 + 当前剧本角色化上下文 |
| 自由聊天 | `free` | 必须为空 | 共享身份、关系与人格，不强制剧情推进 |

若用户上次使用某种模式，角色详情可优先沿用；聊天列表仍按入口规则进入自由聊天。

- Summary: 脚本入口选择推进剧情的模式，聊天列表默认恢复自由聊天。
- Role: main

### 8. 所选角色和剧本还能发送吗？

- ID: scope\_available
- Type: decision
- Executor: program
- Position: (350, 860)
- Expanded in editor: false

只有角色和所属剧本均为 `active` 时才能创建或继续发送。

已有会话在内容下架后返回 `canSend=false`；聊天流请求返回 `409 script_unavailable`。历史本身不删除。

- Summary: 检查角色和剧本状态，避免对已下架内容继续生成。
- Role: main

### 9. 恢复对应模式的历史

- ID: load\_scope\_history
- Type: step
- Executor: program
- Position: (676, 1000)
- Expanded in editor: false

业务 API 按用户、角色、模式和剧本查找 active Chat Session；Chat Index 进入后即加载该 scope 的历史，并支持向前分页。

模式切换只切换当前可见的 Chat Session，不合并另一模式消息。FastClaw 中的记忆与压缩历史也按 `free` / `script:&lt;id&gt;` 隔离。

- Summary: 定位这个用户、角色和 scope 的会话，只加载该会话的可见消息。
- Role: main

### 10. 只读历史：停止新发送

- ID: read\_only\_history
- Type: end
- Executor: program
- Position: (40, 860)
- Expanded in editor: false

用户仍可查看已知会话的历史消息，发送按钮和输入能力显示为不可用。

这是产品边界，不是数据删除；重新上架后的行为由内容状态和后续产品决定。

- Summary: 角色或剧本已下架时保留回忆，但关闭继续生成。
- Role: exception

### 11. 发送一条角色消息

- ID: send\_message
- Type: step
- Executor: human
- Position: (676, 1092)
- Expanded in editor: false

请求包含 `characterId`、可选的 `sessionId`、`mode`、剧本模式所需的 `scriptId`、`modelTier`、消息正文和 `clientMessageId`。

同一 Client Message ID 代表一次发送尝试。断线或超时后先按 ID 对账，不能直接创建新回合来掩盖结果未知。

- Summary: 用户输入本轮内容，客户端先生成稳定消息标识并乐观展示。
- Role: main

### 12. 输入是否命中硬安全拦截？

- ID: input\_check
- Type: decision
- Executor: program
- Position: (997.4, 1209)
- Expanded in editor: false

业务 API 在预扣点数前执行输入关键词审核。

硬安全命中时保存用户消息与安全提示消息；不调用 FastClaw、不扣点、不加羁绊，消息按现有审核语义处理。普通越界、协议试探和扮演诱导不再固定短路，由角色 Agent 在角色内回应并保留审计标记。

- Summary: 只拦截必须短路的硬安全风险，其余偏离剧情的话题交给角色化解。
- Role: main

### 13. 展示安全提示并结束本轮

- ID: blocked\_input
- Type: step
- Executor: program
- Position: (1000, 900)
- Expanded in editor: false

这一轮不产生模型回复、不消耗点数、不影响羁绊。客户端不要把安全提示渲染成一次成功角色成长。

- Summary: 用户看到可理解的拦截提示，可修改表达后重新发送。
- Role: exception

### 14. 点数是否足够？

- ID: check\_balance
- Type: decision
- Executor: program
- Position: (1168.4, 1505.2)
- Expanded in editor: false

模型档位决定 `pointsPerCall`，但实际运行模型由角色 Agent 的 runtime-spec 决定；档位字段用于计费和展示，不参与请求级模型选择。

余额不足时不调用 FastClaw，返回 `402 insufficient_points`，由客户端引导购买。

- Summary: 在调用模型前确认本次档位的点数余额。
- Role: main

### 15. 提示点数不足

- ID: insufficient\_points
- Type: step
- Executor: program
- Position: (1490, 1210)
- Expanded in editor: false

用户本轮消息的失败状态和生成尝试需要可恢复，不能停留在模糊的“发送中”。

购买完成后回到聊天页重新发送；是否自动重试由客户端状态决定，不应静默重复原请求。

- Summary: 停止本轮生成，并把用户带到额度包选择。
- Role: support

### 16. 预扣点并锁定本轮生成

- ID: precharge\_points
- Type: step
- Executor: program
- Position: (1109, 1842)
- Expanded in editor: false

服务端使用数据库事务更新钱包并写余额流水，关联用户消息、生成 attempt 和 `model_usage_logs`。

扣点键由用户消息与 attempt 组成；重放同一 Client Message ID 不得重复消费。生成 lease 防止同一轮被并发执行。

- Summary: 先建立幂等的扣点与生成尝试，再开始模型调用。
- Role: main

### 17. 角色 Agent 生成并逐段展示

- ID: generate\_reply
- Type: step
- Executor: llm
- Position: (847, 2061.8)
- Expanded in editor: false

业务 API 通过 FastClaw `/v1/chat/completions` 调用绑定角色 Agent，传 `agentId`、`userId`、`sessionId`、scope 和可选的 `clientMessageId`。角色 Agent 持有该用户在该 scope 下的连续上下文与记忆。

回复采用 `incremental-buffered` NDJSON：服务端逐段清洗内部语言后下发 `delta`，生成结束后再做全文复核。生产环境不允许在 FastClaw 不可用时静默伪装成正常成功；兜底回复按失败计费边界处理。

- Summary: 以角色人格、模式边界和用户关系生成回复，边清理边下发增量。
- Role: main

### 18. 回复以哪种状态落库？

- ID: postprocess\_result
- Type: decision
- Executor: program
- Position: (505, 2061.8)
- Expanded in editor: false

生成结束后并行取得剧本范围判断，并执行内部语言净化、情绪解析和输出审核。

- 正常且范围内的回复：提交为成功回合，保留点数，增加羁绊。
- 输出过滤：以安全替换文案落库并退款。
- 剧本越界：角色 Agent 的文案保留，标记 `outOfScope`，退款但不加羁绊或成就。
- 适配器兜底：标记失败并退款，不计成功。

若落库全文与已下发增量不同，`done.content` 必须提供最终文本供客户端覆盖。

- Summary: 区分正常成功、安全替换、剧本越界和上游兜底。
- Role: main

### 19. 提交成功回合与成长效果

- ID: settle\_success
- Type: step
- Executor: program
- Position: (243, 1842)
- Expanded in editor: false

服务端保存完整 assistant message（不保存流式中间片），写 `model_usage_logs(status=success)`，并保证消息、usage 和扣费关联一致。

成功回合增加 10 点羁绊经验，重复执行由 assistant message / Client Message ID 幂等保护。成就与角色 Agent 的记忆更新属于回合后效果；异步模式允许最终一致，失败必须留可检索日志。

- Summary: 保存完整回复、记录模型用量，并更新羁绊、成就与角色记忆。
- Role: main

### 20. 退款并记录异常结局

- ID: settle\_exception
- Type: step
- Executor: program
- Position: (800, 2280)
- Expanded in editor: false

退款使用用户消息与 attempt 派生的幂等键；重复恢复只返回已有结果。会话仍保存最终可见文本，并标记 blocked、outOfScope 或 fallback。

退款未知时写入可恢复状态，由 worker 或查询接口对账。恢复完成前，客户端只能显示“处理中/稍后确认”，不能展示已退款。

- Summary: 处理过滤、越界或兜底，确保用户净支出与状态一致。
- Role: exception

### 21. 展示回复与关系反馈

- ID: render\_result
- Type: step
- Executor: program
- Position: (183.6, 1505.2)
- Expanded in editor: false

客户端优先使用 `done.content` 覆盖已显示气泡；显示 `mood`、`bondDelta`/`bondExp`、`balanceAfter` 和必要的成就提示。

失败与退款信息必须明确，不把安全替换文案或越界标记显示成正常羁绊增长。

- Summary: 用服务端最终文本更新气泡，并同步情绪、羁绊和余额。
- Role: main

### 22. 用户继续聊还是离开？

- ID: continue\_chat
- Type: decision
- Executor: human
- Position: (354.6, 1209)
- Expanded in editor: false

继续聊天时生成新的 Client Message ID；页面刷新或重新进入后，根据模式重新加载对应 Visible History。

离开不是数据终点：消息、共享关系、角色 Agent 记忆和未读回访状态继续存在，供后续进入时恢复。

- Summary: 继续则在同一模式会话里开启下一轮，离开则保留历史与关系。
- Role: main

### 23. 离开并保留关系状态

- ID: leave\_app
- Type: end
- Executor: program
- Position: (40, 1000)
- Expanded in editor: false

离开不触发回访留言；当日留言由聊天列表检查或后台清扫按规则补齐。两种模式的可见历史和生成上下文仍不会混合。

- Summary: 本轮结束，角色关系与会话状态留待下次恢复。
- Role: main

### 24. 选择额度包

- ID: choose\_package
- Type: step
- Executor: human
- Position: (1560, 1320)
- Expanded in editor: false

额度包展示价格、获得点数、文案、推荐状态和上下架状态。用户侧统一使用“点数”，不用 token 或人民币逐字计费。

- Summary: 用户从当前上架的固定额度包中选择充值方案。
- Role: support

### 25. 创建点数订单

- ID: create\_order
- Type: step
- Executor: program
- Position: (1840, 1320)
- Expanded in editor: false

订单创建后进入明确的待支付状态。金额使用整数分或 decimal，订单号全局唯一；后续入账以订单为幂等边界。

- Summary: 冻结本次额度包的价格与点数，生成唯一商户订单号。
- Role: support

### 26. 创建预支付参数

- ID: request\_payment
- Type: step
- Executor: program
- Position: (2120, 1320)
- Expanded in editor: false

业务层依赖 Payment Provider 抽象；生产环境使用真实聚合支付，不把 mock 成功当成交付。预支付请求也要有 provider 级幂等保护。

- Summary: 通过支付 Provider 发起下单，并把参数交给微信支付。
- Role: support

### 27. 用户完成微信支付

- ID: confirm\_payment
- Type: step
- Executor: human
- Position: (2120, 1480)
- Expanded in editor: false

小程序只负责拉起支付并进入结果页。支付界面返回不等同于服务端已确认到账。

- Summary: 用户在微信支付界面完成或取消本次付款。
- Role: support

### 28. 支付结果是否已确认？

- ID: verify\_payment
- Type: decision
- Executor: program
- Position: (2120, 1640)
- Expanded in editor: false

服务端验签第三方通知，校验订单号、商户、金额和 Provider 交易号。

成功、失败、mock confirm 和管理员补发必须复用同一订单级幂等入账边界。状态未知时不能当作成功或失败，也不能创建新的预支付来绕过原订单。

- Summary: 以验签后的回调或可信查询结果决定入账、失败或继续对账。
- Role: support

### 29. 幂等增加点数并写流水

- ID: credit\_points
- Type: step
- Executor: program
- Position: (1840, 1780)
- Expanded in editor: false

入账幂等键绑定订单，重复回调或补发只返回首次结果。钱包余额、累计充值、订单状态和流水必须一致提交。

- Summary: 在同一事务中更新订单、钱包余额和余额流水。
- Role: support

### 30. 返回聊天页

- ID: return\_to\_chat
- Type: step
- Executor: human
- Position: (1560, 1940)
- Expanded in editor: false

原发送尝试是否重试由用户确认；系统不能因为充值成功就静默重放旧 Client Message ID。

- Summary: 用户看到最新余额，并决定是否重新发送原来的问题。
- Role: support

### 31. 支付状态暂未确认

- ID: payment\_pending
- Type: step
- Executor: program
- Position: (2420, 1640)
- Expanded in editor: false

不把网络超时、用户取消或未知 Provider 响应解释成支付失败或成功。结果页允许用户稍后查询同一订单。

- Summary: 先展示处理中，并通过可信查询或恢复流程继续核对。
- Role: support

### 32. 查询并恢复订单状态

- ID: query\_order\_status
- Type: step
- Executor: program
- Position: (2420, 1800)
- Expanded in editor: false

恢复流程必须可重试且保持订单级幂等。对账完成前不增加点数，不向用户或后台宣称已到账。

- Summary: 从业务记录或 Provider 对账，把未知结果收敛到唯一状态。
- Role: support

### 33. 支付失败或验签不通过

- ID: payment\_failed
- Type: step
- Executor: program
- Position: (2420, 1960)
- Expanded in editor: false

验签失败和金额不一致属于不可信通知，不进入入账事务。用户可重新选择额度包，但不能复用另一订单的支付结果。

- Summary: 保留失败订单，不增加点数，并允许用户选择重新购买。
- Role: exception

### 34. 检查角色回访留言

- ID: check\_return\_messages
- Type: step
- Executor: program
- Position: (980, 440)
- Expanded in editor: false

客户端调用 `POST /api/return-messages/check`。服务端为最近成功聊过或羁绊最高的 active 角色补齐当前 UTC+8 自然日窗口的留言，并返回未读正文与各角色未读数。

回访只写入自由聊天会话，目的不是发通知，而是让用户重新进入角色关系。

- Summary: 用户打开聊天列表时，补齐并展示角色主动发来的未读消息。
- Role: support

### 35. 从聊天列表选择角色

- ID: select\_return\_character
- Type: step
- Executor: human
- Position: (1280, 440)
- Expanded in editor: false

聊天列表按角色聚合，不把同一角色的免费和剧本会话拆成多行。点击后固定进入自由聊天，以确保回访正文可见。

- Summary: 每个角色只显示一个聊天入口，未读回访通过红点和预览提示。
- Role: support

### 36. 该角色还需要补发留言吗？

- ID: check\_return\_eligibility
- Type: decision
- Executor: program
- Position: (1560, 440)
- Expanded in editor: false

同一用户、角色和 UTC+8 自然日最多一条；未读达到 3 条时停止生成，直到用户已读。

并发投递通过事务锁与窗口唯一索引保证只落一条，重复检查是幂等的。

- Summary: 按当日是否已有留言和未读上限决定是否生成新回访。
- Role: support

### 37. 以角色口吻生成回访

- ID: generate\_return\_message
- Type: step
- Executor: llm
- Position: (1840, 440)
- Expanded in editor: false

复用绑定角色 Agent，传 `scope=free` 与 `x-fastclaw-no-persist: true`。专用超时为 15 秒，生成内容截断到 200 个 Unicode 字符。

生成本身不落库、不扣点、不加羁绊、不触发记忆或成功轮次；由业务 API 在支付之外单独投递。

- Summary: 让角色表达惦记和邀请回来，同时不剧透、不破坏聊天语义。
- Role: support

### 38. 角色化留言生成成功吗？

- ID: return\_generation\_ok
- Type: decision
- Executor: program
- Position: (2120, 440)
- Expanded in editor: false

超时、空内容、上游错误或适配器通用兜底都视为生成失败。角色缺 Agent ID 属于数据完整性问题，必须 fail closed，不能回退默认 Agent 导致角色错乱。

- Summary: 有效角色文本进入投递，失败或兜底流改用运营模板。
- Role: support

### 39. 使用角色回访模板

- ID: fallback\_return\_template
- Type: step
- Executor: program
- Position: (2380, 440)
- Expanded in editor: false

优先使用该角色的运营模板，没有角色模板时使用通用兜底。模板同样受每日一次和未读上限约束。

- Summary: 模型不可用时仍给用户一条符合角色语气、但不剧透的短留言。
- Role: support

### 40. 投递到自由聊天历史

- ID: deliver\_return\_message
- Type: step
- Executor: program
- Position: (2120, 600)
- Expanded in editor: false

业务 API 在单一事务中处理投递元数据、查找或创建自由 Chat Session、写入消息并回填 messageId。消息标记 `excludedFromContext` 作为 UI/审计标记，但经 FastClaw F8 append 进入后续生成上下文，由角色吸收。

留言不扣点、不加羁绊、不计成功轮次和不触发记忆/成就。

- Summary: 写入可读 assistant 消息和未读元数据，并同步给角色 Agent。
- Role: support

### 41. 打开自由聊天并标记已读

- ID: open\_return\_chat
- Type: step
- Executor: program
- Position: (1560, 600)
- Expanded in editor: false

只有从聊天列表点击角色并进入自由会话时，才调用 `POST /api/return-messages/read` 标记该角色全部未读为已读；首页和角色详情的其它入口不触发。

之后加载该角色的 free Chat Session；若还没有消息，则显示空态与引导问题。

- Summary: 用户点击角色后进入自由历史，回访正文与连续性一起出现。
- Role: support

## Edges

| ID | Source | Target | Condition / label | Source handle | Target handle |
| --- | --- | --- | --- | --- | --- |
| start\-to\-auth | start | auth\_check | 进入受保护功能 | bottom | top |
| auth\-valid | auth\_check | entry\_choice | 有效 | bottom | top |
| auth\-invalid | auth\_check | wechat\_login | 缺失或过期 | bottom | top |
| login\-to\-entry | wechat\_login | entry\_choice | 登录成功 | bottom | top |
| entry\-discovery | entry\_choice | browse\_stories | 首页或剧本 | bottom | top |
| entry\-chat\-list | entry\_choice | check\_return\_messages | 聊天列表 | bottom | top |
| browse\-to\-select | browse\_stories | select\_character | 打开角色 | bottom | top |
| select\-to\-mode | select\_character | choose\_mode | 确认角色 | bottom | top |
| mode\-to\-availability | choose\_mode | scope\_available | 进入聊天 | bottom | top |
| scope\-can\-send | scope\_available | load\_scope\_history | 可发送 | bottom | top |
| scope\-read\-only | scope\_available | read\_only\_history | 角色或剧本下架 | bottom | top |
| history\-to\-send | load\_scope\_history | send\_message | 历史已恢复 | bottom | top |
| send\-to\-input\-check | send\_message | input\_check | 提交本轮 | bottom | top |
| input\-safe | input\_check | check\_balance | 未命中硬安全规则 | bottom | top |
| input\-blocked | input\_check | blocked\_input | 命中硬安全规则 | bottom | top |
| blocked\-retry | blocked\_input | send\_message | 修改表达后重试 | bottom | top |
| balance\-enough | check\_balance | precharge\_points | 余额足够 | bottom | top |
| balance\-insufficient | check\_balance | insufficient\_points | 余额不足 | bottom | top |
| insufficient\-to\-buy | insufficient\_points | choose\_package | 前往购买 | bottom | top |
| precharge\-to\-generate | precharge\_points | generate\_reply | 扣点与生成尝试已建立 | bottom | top |
| generate\-to\-classify | generate\_reply | postprocess\_result | 生成结束 | bottom | top |
| result\-success | postprocess\_result | settle\_success | 正常且范围内 | bottom | top |
| result\-exception | postprocess\_result | settle\_exception | 过滤、越界或兜底 | bottom | top |
| success\-to\-render | settle\_success | render\_result | 回合已提交 | bottom | top |
| exception\-to\-render | settle\_exception | render\_result | 退款与异常状态已写入 | bottom | top |
| render\-to\-continue | render\_result | continue\_chat | 展示完成 | bottom | top |
| continue\-yes | continue\_chat | send\_message | 继续聊天 | bottom | top |
| continue\-no | continue\_chat | leave\_app | 离开 | bottom | top |
| package\-to\-order | choose\_package | create\_order | 确认额度包 | bottom | top |
| order\-to\-prepay | create\_order | request\_payment | 订单已创建 | bottom | top |
| prepay\-to\-pay | request\_payment | confirm\_payment | 拉起微信支付 | bottom | top |
| pay\-to\-verify | confirm\_payment | verify\_payment | 支付界面返回 | bottom | top |
| verify\-success | verify\_payment | credit\_points | 验签成功并确认支付 | bottom | top |
| verify\-pending | verify\_payment | payment\_pending | 结果暂未确认 | bottom | top |
| verify\-failed | verify\_payment | payment\_failed | 失败或验签不通过 | bottom | top |
| pending\-to\-query | payment\_pending | query\_order\_status | 稍后查询或恢复 | bottom | top |
| query\-to\-verify | query\_order\_status | verify\_payment | 状态更新后复核 | bottom | top |
| credit\-to\-return | credit\_points | return\_to\_chat | 点数已到账 | bottom | top |
| return\-to\-send | return\_to\_chat | send\_message | 重新发送 | bottom | top |
| payment\-failed\-retry | payment\_failed | choose\_package | 重新选择 | bottom | top |
| returns\-to\-character | check\_return\_messages | select\_return\_character | 展示未读与候选 | bottom | top |
| return\-character\-to\-eligibility | select\_return\_character | check\_return\_eligibility | 打开角色 | bottom | top |
| return\-eligible | check\_return\_eligibility | generate\_return\_message | 满足当日与未读规则 | bottom | top |
| return\-not\-eligible | check\_return\_eligibility | open\_return\_chat | 无需补发 | bottom | top |
| return\-generate\-to\-check | generate\_return\_message | return\_generation\_ok | 生成结束 | bottom | top |
| return\-generated | return\_generation\_ok | deliver\_return\_message | 有效角色文本 | bottom | top |
| return\-fallback | return\_generation\_ok | fallback\_return\_template | 失败、超时或兜底流 | bottom | top |
| return\-template\-to\-deliver | fallback\_return\_template | deliver\_return\_message | 获得可用模板 | bottom | top |
| return\-delivered\-to\-open | deliver\_return\_message | open\_return\_chat | 留言已投递 | bottom | top |
| return\-open\-to\-history | open\_return\_chat | load\_scope\_history | 进入自由模式 | bottom | top |

## Presentation groups

### 单轮对话循环

- ID: conversation\-loop
- Kind: loop
- Parent: root
- Members: send\_message, input\_check, check\_balance, precharge\_points, generate\_reply, postprocess\_result, settle\_success, render\_result, continue\_chat
- Circular order: send\_message, input\_check, check\_balance, precharge\_points, generate\_reply, postprocess\_result, settle\_success, render\_result, continue\_chat
发送、校验、扣点、生成、结算、展示，直到用户离开。

- Circle: x=800, y=1650, radius=500

### 点数购买闭环

- ID: purchase\-flow
- Kind: subflow
- Parent: root
- Members: choose\_package, create\_order, request\_payment, confirm\_payment, verify\_payment, credit\_points, return\_to\_chat, payment\_pending, query\_order\_status, payment\_failed
- Circular order: 
从额度包订单到支付确认、幂等入账，再回到聊天。

### 角色回访与继续聊天

- ID: return\-message\-flow
- Kind: branch
- Parent: root
- Members: check\_return\_messages, select\_return\_character, check\_return\_eligibility, generate\_return\_message, return\_generation\_ok, fallback\_return\_template, deliver\_return\_message, open\_return\_chat
- Circular order: 
聊天列表检查未读回访，进入自由历史并恢复角色关系。

## Edge roles

- start\-to\-auth: main
- auth\-valid: main
- auth\-invalid: support
- login\-to\-entry: support
- entry\-discovery: main
- entry\-chat\-list: support
- browse\-to\-select: main
- select\-to\-mode: main
- mode\-to\-availability: main
- scope\-can\-send: main
- scope\-read\-only: exception
- history\-to\-send: main
- send\-to\-input\-check: main
- input\-safe: main
- input\-blocked: exception
- blocked\-retry: exception
- balance\-enough: main
- balance\-insufficient: support
- insufficient\-to\-buy: support
- precharge\-to\-generate: main
- generate\-to\-classify: main
- result\-success: main
- result\-exception: exception
- success\-to\-render: main
- exception\-to\-render: exception
- render\-to\-continue: main
- continue\-yes: main
- continue\-no: main
- package\-to\-order: support
- order\-to\-prepay: support
- prepay\-to\-pay: support
- pay\-to\-verify: support
- verify\-success: support
- verify\-pending: support
- verify\-failed: exception
- pending\-to\-query: support
- query\-to\-verify: support
- credit\-to\-return: support
- return\-to\-send: support
- payment\-failed\-retry: exception
- returns\-to\-character: support
- return\-character\-to\-eligibility: support
- return\-eligible: support
- return\-not\-eligible: support
- return\-generate\-to\-check: support
- return\-generated: support
- return\-fallback: support
- return\-template\-to\-deliver: support
- return\-delivered\-to\-open: support
- return\-open\-to\-history: support

## Feedback

_None._
