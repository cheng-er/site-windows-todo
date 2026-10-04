# P2 · 线 D2 · 问 AI · 第一阶段交付说明

日期：2026-10-04。副本：`D:\CCSwitch\claude\site-windows-todo-p2ask`；分支：`codex/p2-ask`；起点及当前 HEAD：`83b6705c26133a20a63b07b625e7708a4a3f9944`。未提交、未推送。任务来源为 `devin-jobs/p2ask.md` 与续单 `p2ask-cont.md`；设计依据为 05 稿的规则、四个例子和回答卡片，以及 v3 的整块反色。

核心两步问答、独立回答卡片、状态与操作逻辑已实现。本阶段没有接入随手记，没有增加正式 Tab、入口或主窗定位通道。初交终验不通过，按返工 r1 修正，最新证据与逐项结果见第 14 节；原终验报告保留原样。下文把实际测试、既有图片复核与静态推断分别标注，不把组件测试当作真实桌面验收。

## 1. 方法与处理流程

采用一个 `ask.run`，而非两个跨 renderer 的 RPC。参数只有 `text`、`side`、可选 `expand`、`searchOnly`，不接受 renderer 提交查询或事项集合。AI 原始查询在 core 内逐字段清洗后才交本机查找；从 fast、查库到 deep 共用一条 AbortSignal。这样可复用 C 线请求编号、窗口生命周期与 HTTP 中止，不必把未校验的第一步结果交回界面。

`ask.run` 为 `permission:'local-only'`、`kind:'read'`，没有 `ai` 标记；远程调用和携带 `__ai` 均被既有 dispatch 拒绝。`core/src/rpc.ts` 只增加 import 和 `METHODS` 中一行展开；dispatch、MethodDef、AI 许可、撤回均未改。local-only 清单只增加此方法，原 AI 标记集合快照不变。

流程为：配置不足或用户选择普通搜索 → 原话本机搜；否则 fast 翻译条件 → 校验 → 本机查库 → 0 条直接没找到／有结果才 deep → 校验依据。第一步失败用整句原话查找，保留 `queryFail` 后继续第二步；第二步失败保留查到的事项与人话原因。取消是取消，不触发这些失败退路。

## 2. 文件清单与原因

| 文件 | 改动与必要性 |
| --- | --- |
| `core/src/ask/contracts.ts`（新） | 本机输入、已校验查询、结果、实际外发类别与范围名称的共同类型。没有改既有跨端契约文件。 |
| `core/src/ask/schema.ts`（新） | 问答局部 schema 类型的字数、数量提示；不改通用 AI 原语。 |
| `core/src/ask/query.ts`（新） | fast 提示与 schema、逐字段校验、原话退路、范围与日期约束。 |
| `core/src/ask/find.ts`（新） | 调既有 service.search／list，过滤、排序、去重、最多 60 条；复用普通搜索命中。 |
| `core/src/ask/answer.ts`（新） | deep 提示与 schema、外发白名单、contentScope、实际类别、依据与字数校验。 |
| `core/src/ask/timeline.ts`（r1 新） | TimelineAction 完整映射，按原条目类别过滤，关键词／无关键词共用；照片与未知动作拒绝。 |
| `core/src/ask/run.ts`（新） | 两步协调、可用性、失败模式与取消边界。 |
| `core/src/rpc-ask.ts`（新） | 独立 RPC 注册与参数校验，读取 C 线请求信号。 |
| `core/src/rpc.ts` | 加 `ASK_METHODS` import 与一行展开，除此无改动。 |
| `core/test/ask.test.ts`（新） | 真实内存库、假网关的查询、隐私、排序、依据、取消与权限测试。 |
| `core/test/ask-contract.test.ts`（新） | 本地 HTTP 服务，两种协议、请求 schema、真实断连接和坏字段回归。 |
| `core/test/ask-r1.test.ts`（r1 新） | 19 项返工回归：类别白名单、四开关请求体、秘密片段、照片、原话退路、0 条元数据、schema 与重复事项完成。 |
| `core/test/rpc.test.ts` | local-only 显式清单加 `ask.run`，不放宽断言。 |
| `main/src/ipc.ts` | 最小例外，见第 5 节：使现有取消上下文覆盖 ask.run。 |
| `main/test/ask-ipc.test.ts`（新） | Electron 事件桩配合真实 installIpc，验证请求编号、可信来源、取消和窗口生命周期。 |
| `app/src/lib/ipc-transport.ts` | 一行扩展现有可取消方法条件；preload 与通道保持原样。 |
| `app/src/capture/ask/useAsk.ts`（新） | 注入 client、请求状态、迟到保护、输入／归属变化取消、本机广播刷新。 |
| `app/src/capture/ask/useAskActions.ts`（新） | 人工完成、带信封加进今天、toast 与真实撤回结果、点击互斥。 |
| `app/src/capture/ask/AnswerCard.tsx`（新） | 结论、依据、范围、没找到、普通搜索、失败与实际用量文字。 |
| `app/src/capture/ask/AskPanel.tsx`（新） | 独立输入面板、键盘取消、复制、toast；不接小窗。 |
| `app/src/capture/ask/ask.css`（新） | `.ask-panel` 内限定样式、主题令牌、反色、响应式与交互状态。 |
| `app/test/ask.test.tsx`（新） | 假 client 组件测试，以及真实 IPC adapter 的取消验证。 |
| `app/test/fixtures/ask-demo.tsx`（r1 删除） | 删除孤立演示夹具；没有正式入口，本阶段不重新截图。 |
| `package.json` | r1 删除 `test:ask:core`、`test:ask`，原 `npm test` 仍发现所有测试；截图启动入口已移除。最终与 HEAD 无内容差异。 |
| 本交付说明（新） | 对照任务、自检、验证、旧截图限制与第二阶段接入清单。 |

静态复核：既有 `CaptureApp.tsx`、`capture.css`、`logic.ts`、`app/src/capture/ai.ts`、`main/src/preload.ts`、`App.tsx`、`ListPane.tsx`、`QuadView.tsx` 均无 diff；没有新增或修改 `core/src/service/assist.ts`。没有改数据库结构、`core/src/remote/`、同步或 `core/src/ai/` 的行为。`node_modules` 仍是指向主仓库的 Junction；未删除或重装。

## 3. 查询、排序与回答校验

- `keywords` 为 0～5 个非空词，每词至多 20 个 Unicode 码点；去重。r1 改为非法或缺失时用原话整句作内部搜索关键词；合法的显式空数组才走无关键词列举。只有 domain 合法不算结构合格，整份不合格也用原话；原话退路有意不截成 20 字。
- 范围由 `side` 与用户的 `expand` 决定，不采纳 AI 的越界范围。工程／日常可明确扩大至 all，原本 all 显示「全部」，主动扩大显示「日常＋工程」。
- 类型仅 SITE_ISSUE、WORK_TASK、WORK_NOTE；非法默认不限。状态仅 open／done／any；非法默认 any，FOLLOW_UP 属于 open。
- 日期字段仅安排日（myDayDate）、截止日、业务日期、更新日期。必须两端齐全、真实 YYYY-MM-DD、正序、跨度不超过 400 天；非法则三个日期条件一并清空。更新日按既有业务日期函数换算。
- sort 仅 dueAt／updatedAtMs／planDate 或 null。默认逾期 → 7 天内截止 → 重要 → 最近更新；截止／安排日升序，空值最后；更新日降序；相同值用更新时刻与 id 稳定排序。记录、已完成不作为逾期或临近截止事项。
- 有关键词直接调用 ItemService.search（即 items.search 所用服务），标题、步骤、备注、标签、时间线五处都命中；多词 OR 合并并去重片段。没有关键词用 list 后按同一条件筛选。过滤与排序后最多取 60 条。
- 结论至多 200 码点，依据最多 10 条，理由至多 40 码点；去重 id、丢掉集合外或无有效理由的依据。第 61 条即使本机存在也不在允许引用集合中。notFound 为真、无有效依据或空结论均显示没找到，清空 AI 结论。

特别处理（D220、D221 实测）：fast 的生成格式在提示与 schema 的字段描述中固定为八个字段，网关只拒绝非对象；字段级类型、枚举、数量、长度和缺失值统一由 checkedQuery 校验。若让通用网关先拒绝某个坏类型／枚举，会丢掉合法关键词。现在坏字段、缺字段、多余字段均不能抹掉其他合法条件；多余字段不进入已校验查询。没有改变通用网关校验行为。deep 仍要求结构化 answer／sources／notFound，最终业务层再限制依据与字数。

## 4. 两步各发了什么

### 第一步：fast

发送内容只有：

1. 问题原话（去首尾空白）。
2. 今天的业务日期与星期。
3. 用户当前允许的范围：工程、日常或全部。
4. 既有问题分类名：安全、质量、进度、协调。

此外是查找说明、八字段 schema。**没有任何事项、id、标题、步骤、备注、标签、时间线、照片或库路径。** D201 断言完整 user 消息；D214 在真实 HTTP 请求层再次断言。

### 第二步：deep

只发送原问题和本机实际选出的最多 60 条事项。每条显式白名单构造，不展开 Item。

| 类别 | 发送规则 |
| --- | --- |
| 结构字段（总是） | id、类型、归属、状态、重要性、是否逾期；业务日期、创建／更新／状态更新时间、安排日、截止与截止更新时间、提醒与提醒更新时间、关闭时刻。可选日期缺失发 null。 |
| 标题 | contentScope.title 开才发完整标题；关则无 title／text 字段。 |
| 有关键词：步骤 | contentScope.steps 开且有步骤命中才发 items.search 返回的步骤片段；不发完整步骤和未命中步骤。 |
| 有关键词：备注 | contentScope.note 开且有备注命中才发命中片段。 |
| 有关键词：时间线 | timeline 开且原条目所属类别也开，才发普通搜索的命中片段与时间。依据完整原文分类，不拿截断片段猜；同毫秒同片段有多个来源时全部允许才发。 |
| 无关键词 | 只可能增加允许的标题，以及通过同一类别过滤后最近三条时间线（action、content、atMs）；不发 steps／note 字段，被关闭类别也不能通过修改时间线外发。 |
| 标签 | 只参与本机匹配，不发送标签内容。 |
| 照片 | 永远不发路径、URL、数据或图片输入。 |

contentScope 在第二步前重新读取，第一步期间更改开关会生效。D206／D207／D218／D219 断言请求体，而非只断言渲染文本。usage.count 为本次实际发出的事项数；categories 在真正加入内容字段时记录，顺序稳定。第二步失败也保留此次实际内容类别及门面安全配置视图里的服务商显示名／模型；成功则采用实际返回的服务商／模型。

0 条不发送第二步，但问题已经发给 fast；r1 保留其实际服务商／模型并在底部明确说明没有发送事项。AI 没配好（任一个用途 unavailable）或 searchOnly 时两步都不调用；用户主动普通搜索后扩大范围仍 searchOnly。没有联网查资料，没有真实 AI 或找 key；接口服务均为 loopback 假服务。

## 5. 主进程取消：唯一已有禁改文件的最小例外

原任务允许「非改 ipc.ts 不可时只加最小分支并单列」。实际 IPC 测试先失败：ask.run 没有 signal，缺 requestId 也未拒绝；仅 core 或新文件不能接入现有 IPC 请求注册。

因此 `main/src/ipc.ts` 只增加一个 `cancellable` 条件（capture.recognize 或 ask.run），现有 requestId 校验及 CaptureAiRequests.run 的两处条件用它替换。没有新增通道、监听器、窗口或权限旁路。`app/src/lib/ipc-transport.ts` 同样仅扩展一行条件，继续通过 preload 已有 `cancelCaptureRecognition` 与 `capture:cancel-recognition` 发请求编号。

两步共用 `withCaptureSignal` 的异步上下文。再次 Enter、Esc、取消按钮、编辑输入、卸载或归属变化会 abort；迟到结果不回填。主进程既有 closed／导航／render-process-gone 事件同样取消。D2U08、D2M01／02 验证壳层；D215 fast／deep 使用真实本地 HTTP 服务观察连接关闭，证明传输实际断开，而非只隐藏「正在想」。

## 6. 回答卡片与用户操作

头部显示回答与范围，未扩大时可「也查另一边」。成功卡片显示结论、依据说明、类型图标、可点击标题、理由与三个动作。没找到提供换个说法、也查另一边、改用普通搜索（已是全部／已扩大时不重复提供扩大）。普通搜索与 deep 失败显示真实查到的事项，失败灰字经现有 ai-fail 转人话，不显示未经验证的结论。

| 动作 | 实际参数与反馈 |
| --- | --- |
| 完成 | r1 改调 `items.toggleDone {id}`，无 __ai，是用户操作；普通事项 toast「已完成」，重复事项按真实返回显示「已完成一次」。记录／已完成禁用。可由第二阶段注入主窗已有 undoDone；本阶段缺省没有完成撤销。 |
| 加进今天 | `items.batch {ids:[id],op:'myDay',__ai:{opId:crypto.randomUUID(),provider,model}}`，不带 date，每次点击一个新 opId。只在有真实回答来源时提供。已完成／已在今天禁用。 |
| toast 撤销 | `ai.undo {opId}`，不带信封。显示实际 undone、skipped 或 alreadyUndone；冲突保留重试，写入失败不显示成功或伪造撤销。 |
| 标题／打开 | 调注入的 onOpenItem(id)，供第二阶段接主窗定位。当前只在假 client／夹具回调中验证，未称为主窗实测。 |
| 复制 | 结论与依据标题的编号列表，纯文本；不复制 HTML、理由或附件。复制失败有明确反馈。 |

底部据 usage 生成「这次用到：{范围}这边 N 条事项的{实际类别}；不含照片 · 服务商 · 模型」。0 条显示「问题已发给 {服务商}·{模型}，没有发送任何事项」；普通搜索说明「普通搜索不会把任何内容发出本机」。用户主动选择普通搜索时不误称「AI 暂不可用」。库／参数异常显示「没查成：…」；仅第二步 AI 失败显示「AI 没用上」。广播以 allSettled 分别刷新、删除 NOT_FOUND 事项，其他失败保留原项并报告；全删显示「这些事项已经不在了」，收起旧结论和复制。等待显示「正在想…」。整个问答外壳反色，内部回答卡片使用正常主题。

## 7. 测试编号 → 测试名

初交新测试 **37** 项：core 23，renderer／main 14。r1 新增 core 19、renderer 6，并修正完成方法等原断言，共 **62** 项（core 42，renderer／main 20）；返工编号另见第 14 节。测试没有连接外部服务；HTTP 端口统一使用 safe-listen。日期排序／边界使用固定业务日期或注入 now；取消通过受控 Promise／服务器事件推进，不用真实延时与加长等待。React 清理先 cleanup，再 restoreAllMocks。

D214 的 OpenAI 断言两步 response_format schema；Anthropic 使用原生 tool_use.input 回复，断言两步 tools.input_schema 与强制 tool_choice，实际经各自 adapter 解析出问答结果，没有用纯文本回复替代其原生结构化路径。

| 编号 | 测试名（文件组） |
| --- | --- |
| D201 | 两步 fast 请求没有事项，只发原话、业务日期星期、当前边和分类（ask.test.ts） |
| D202 | 查询逐字段校验，非法字段默认，整结构非法用原话 |
| D203 | 范围只由用户决定，AI 不能越界，只有明确扩大允许 all |
| D204 | 日期必须真实、齐全、正向且跨度至多400天；合法字段独立保留 |
| D205 | 没找到不发第二步；范围约束真实查库 |
| D206 | 第二步仅发允许字段和命中片段，标题关闭、照片和无关内容绝不发 |
| D207 | 无关键词只发标题与最近三条时间线；有关键词仅标题命中时全关只剩结构。此测试没有逐个证明其他类别的开关；r1 R102／R103 补齐。 |
| D208 | 依据限定发出集合，去重且最多10条，理由40码点、结论200码点；空依据和notFound丢结论 |
| D209 | 上限60，默认逾期→7天内→重要→更新；显式排序和日期类型状态筛选 |
| D210 | 共用普通搜索同一命中函数，五处命中且多关键词合并（引用相等＋真实搜索结果相等） |
| D211 | 没配好与手动普通搜索不发请求，第一步失败原话查库后续回答，第二步失败保留事项 |
| D212 | 取消早于或介于两步，不能回退并发第二步 |
| D213 | ask.run仅local-only read，无AI标记，远程与AI信封均拒绝 |
| D214 ×2 | openai／anthropic 真实接口层两步schema与隐私请求体，RPC只读（ask-contract.test.ts） |
| D215 ×2 | fast／deep IPC上下文经RPC与真实接口层断开HTTP连接，取消不走失败退路 |
| D216 | 依据最多10条，集合外包含查到却未发的第61条也拒绝（ask.test.ts） |
| D217 | 更新日按业务时区，安排日排序空值最后，FOLLOW_UP属于open |
| D218 | 任一个用途没配好都普通搜索；第二步读取当下contentScope |
| D219 | 标题关闭后创建时间线不能旁路泄露标题，仍保留真正命中的备注时间线 |
| D220 | 真实接口层保留合法关键词、坏枚举交业务层逐字段默认，而非整问丢弃（ask-contract.test.ts） |
| D221 | 真实接口层坏字段类型、缺失字段和多余字段不抹掉其余合法条件 |
| D2U01 | 结论、依据、范围、底部实际内容及纯文本复制（app/test/ask.test.tsx） |
| D2U02 | 没找到三条路，扩大范围重问并显示日常＋工程 |
| D2U03 | 完成是用户操作不带信封，不伪造完成撤销；加进今天每次UUID信封、toast撤销ai.undo |
| D2U04 | 标题及打开按钮调用注入的主窗定位回调，记录与已完成禁用完成 |
| D2U05 | 普通搜索退路说明不外发；手动改用普通搜索传searchOnly |
| D2U06 | 第二步失败显示查到事项和ai-fail人话，底部无未发类别 |
| D2U07 | 再回车、Esc、关窗/卸载、归属改变取消且迟到结果不能盖回来 |
| D2U08 | 真实IPC适配器取消ask.run发通道，预先取消不发请求 |
| D2U09 | 批量失败不能显示成功撤销；写入异常与撤销跳过必须明确报告 |
| D2U10 | 同实例归属改变取消；广播刷新标题不重问AI |
| D2U11 | 输入法Enter和Shift+Enter不提交；编辑取消在途 |
| D2U12 | 撤销冲突保留重试，写入异常不显示成功；一次点击只一个opId |
| D2M01 | ask.run经真实IPC取消通道中止同一信号，窗口关闭也中止（main/test/ask-ipc.test.ts） |
| D2M02 | ask.run缺少请求ID拒绝，非可信取消不能中止 |

先失败后实现的证据（日志根均为 `D:\CCSwitch\claude\agent-tmp\p2ask\`）：

- `red-core.log`：实现前新模块不存在，测试入口失败。这只证明测试先写，不冒充业务断言已测失败。
- `red-renderer.log`：组件尚无实现、D2M01 signal 为 undefined、D2M02 缺 requestId 未及时拒绝；补组件与 IPC 后变绿。
- `red-query-fields.log`：D220 实际收到 not-found 而应 answer，说明坏枚举使网关抹掉合法关键词；改为字段校验后变绿。
- `red-query-field-types.log`：D221 的 status:3 同样实际 not-found；放宽网关接收对象的字段形状、保留业务严格校验后，坏类型、缺字段、多余字段均通过。
- `green-final-ask.log`：最终 23＋14 全通过。D219 是补充隐私回归，首次直接通过；尽管历史日志叫 red-title-timeline.log，不把它列作失败证据。

## 8. 初交门槛结果（历史实测；r1 结果见第 14 节）

命令的外层进程 cwd 使用 `D:\CCSwitch\claude\agent-tmp\p2ask\cwd`，通过 `npm --prefix D:\CCSwitch\claude\site-windows-todo-p2ask ...` 调脚本。输出重定向到证据目录，只读取结尾／失败或汇总。结果如下：

| 门槛 | 实测结果 | 日志 |
| --- | --- | --- |
| npm run typecheck | 退出码 0，边界检查及四份 tsconfig 均通过 | typecheck-final.log |
| npm test | 退出码 0；core 1102／1102，renderer／main 1220／1220、70 文件通过 | test-final.log |
| npm run lint | 退出码 0；0 错误、63 警告，低于 65；新增文件无警告 | lint-final.log、lint-counts.json |
| npm run build 连续 2 次 | 两次退出码均 0，均含 typecheck、全量 test、esbuild、vite | build-final-1.log、build-final-2.log、build-final-summary.json |
| 新测试连续 30 次 | 最终 37 项 ×30，共 1110 次测试通过，无失败／取消／跳过 | repeat-final-01.log～30.log、repeat-final-summary.json |
| npm run docs:check | 退出码 0；215 份 Markdown、825 本地链接、断链 0 | docs-final.log |
| git diff --check | 退出码 0；受保护路径 diff 同为 0；新增文件另做空白检查 | diff-check-final.log、scope-audit-final.json |

先前构建汇总脚本把两轮日志写成同名，虽然退出码都 0，不能保留两份独立证据；因此又明确按编号连续跑两遍，以上只采用编号正确的最终日志。原 npm 的 electron_mirror 配置提示与既有 lint 警告未通过修改旧配置掩盖。

最终复测中曾同时跑新测试连跑与全量测试，原有 `page-navigation.test.tsx` 的「all 的 1000 普通行按可视区 900 高翻页，而不是全列表高度」一次触发 Vitest 5 秒超时（其余 core 1102、renderer 1219 通过）。失败保存在 `test-concurrent-timeout.log`，未覆盖或隐瞒。结束连跑后单独复测该文件 12／12 通过（`page-navigation-isolated.log`），随后门槛改为串行执行。并发资源争用是根据运行差异提出的推断，不宣称已经定位或修复原测试；没有改其断言、超时、ListPane 或产品行为。上表采用最终串行结果，独立方应留意负载下的这一历史超时。

既有 `ai-guard.test.ts` 及其快照未改，全量测试中「AI 读写标记集合等于显式清单，撤回与操作列表不开放」通过；AI 写许可仍只有原四种，完成未开放给 AI。rpc.test 的 remote-allowed 和 local-only 显式清单测试均通过。

## 9. 实验窗口叫停、隔离与已有图片

**此前实验和截图显示了全屏、置顶测试窗口，影响用户真实桌面，并违反原任务不得运行裸 Electron 的禁令。续做按设计方叫停处理，未再次启动窗口、截真实屏幕或模拟键鼠。** 已删除此前新建的 `build/capture-p2ask.mjs`、`build/fixtures/ask-window.cjs`、`build/fixtures/ask-preload.cjs` 及 `ask:shots` npm 入口；r1 又删除孤立 `ask-demo.tsx`。叫停前图片保留；全部早于最终源码，只能参考，不能作为 r1 界面验收证据。

续做开始检查未发现本任务残留进程；`process-audit-final.json` 记录任务匹配进程 0、三个隔离库文件已清理、启动脚本已移除。最终再次进程复核 `process-audit-delivery.json` 记录匹配进程 0、匹配窗口句柄 0、隔离库文件剩余 0、叫停后新启动窗口 0。没有停止用户自己的进程。

所留隔离记录是末轮临时目录，不代表该轮重拍全部完成：

```text
appData: D:\CCSwitch\claude\agent-tmp\p2ask\runtime-1791120195517\app-data
userData: D:\CCSwitch\claude\agent-tmp\p2ask\runtime-1791120195517\user-data
dbPath: D:\CCSwitch\claude\agent-tmp\p2ask\runtime-1791120195517\user-data\tasks.db
existsBefore: false
productMainLoaded: false
```

`db-path-before-open.json` 与 `isolation.json` 保存核实证据。仅使用新建隔离库与本地假 AI，未打开或复制 `%APPDATA%\工程记录\` 或 `%APPDATA%\工程记录-dev\`。清理 tasks.db／wal／shm 前核实绝对路径位于 agent-tmp/p2ask 内，逐文件删除；没有递归操作 node_modules 或正式数据目录。

现有 PNG 位于 `D:\CCSwitch\claude\agent-tmp\p2ask\shots\`，保留 **28 张**，已逐张用 view_image 查看；`shots-review.json` 逐张记录文件名、SHA256 与复核限制。下表每格列两个主题，均有对应原图：

| 状态 | 1440×900（纸色／暖墨） | 1024×640（纸色／暖墨） |
| --- | --- | --- |
| 输入前对照 | 1440-light-before.png／1440-dark-before.png | 1024-light-before.png／1024-dark-before.png |
| 结论和依据 | 1440-light-answer.png／1440-dark-answer.png | 1024-light-answer.png／1024-dark-answer.png |
| 没找到 | 1440-light-not-found.png／1440-dark-not-found.png | 1024-light-not-found.png／1024-dark-not-found.png |
| 也查之后 | 1440-light-expanded.png／1440-dark-expanded.png | 1024-light-expanded.png／1024-dark-expanded.png |
| 普通搜索 | 1440-light-search.png／1440-dark-search.png | 1024-light-search.png／1024-dark-search.png |
| 失败灰字 | 1440-light-failure.png／1440-dark-failure.png | 1024-light-failure.png／1024-dark-failure.png |
| 正在想 | 1440-light-thinking.png／1440-dark-thinking.png | 1024-light-thinking.png／1024-dark-thinking.png |

图片复核：两主题均是外壳整块反色、内部卡片正常色；结论、依据、动作与灰字可辨，无横向溢出。当前保留的 1024-expanded 图能看到底注和三条依据，但页面有纵向滚动条；旧 visual-measurements.json 曾记录底部 659 超出 640。中途重拍导致部分 PNG 与测量轮次不一致，所以不据旧测量宣称最终高度通过或已修复；最后源码也未重拍。这项明确列入待验证。

这些是旧渲染页图片，**不能证明**真实透明／无边框小窗圆角外无底色，也不能证明真实桌面鼠标焦点、窗口定位或最终集成高度。续单禁止真实桌面截图，优先于标准自检清单中透明窗口的桌面截图办法。本阶段没有再增加隐藏窗口启动器；缺证据留待验证，不重新运行旧脚本。

## 10. 第二阶段接进小窗需要改的地方

等线 E 合并后，按合并后的实际文件组织接入：

1. `app/src/capture/CaptureApp.tsx`：增加「写／问」模式，挂 AskPanel；给 clientFor、当前归属、业务 today、onClose、onOpenItem。模式切换／关闭必须卸载或取消在途问答；不要将问题误送入识别／保存逻辑。
2. `app/src/capture/logic.ts` 与 `capture.css`：统一两种模式的输入、键盘优先级、反色容器、窗口高度上报和滚动。重点实测最多 10 条依据／60 条退路列表、窄窗口、长标题、focus-visible 不裁切及窗口高度上限。不得直接复用本次演示页的高度当作小窗高度。
3. 合并后的 `app/src/capture/ai.ts` 或小窗 client 装配处：统一复用 createIpcTransport(signal)，文案按方法区分（m3）；「问」只调用 ask.run，不发送 AI 原始查询。`main/src/capture-ai-requests.ts`／`main/src/ipc.ts` 按「窗口＋方法」登记识别／问答（D3、m2），同方法替换才取消，关闭仍取消该窗全部请求；补联合在途回归。本轮这些文件未改。
4. 主窗打开：优先复用已有事项定位与开窗通道，给 onOpenItem(id) 接真实主窗。若合并后仍需新增窄通道，再修改 `main/src/ipc.ts`／`main/src/preload.ts`；本阶段未添加或假装实现。也要把窗口关闭和隐藏统一到现有取消生命周期。
5. 完成撤销：如主窗有原有完成撤销，注入 undoDone；否则继续不给。AI 加进今天仍只用当前已实现的 batch 信封与 ai.undo，不改 B 线许可。
6. D1 合并后检查其排序公共实现；若已有公共排序函数，改为共用，保持本次已测的逾期／7天内／重要／更新规则。本阶段未碰 D1 文件。
7. 追加 E/C/D2 联合测试、归属／日期／主题更新与真实开项验证。界面证据只能使用 show:false＋capturePage 或 offscreen，无桌面窗口；无法验证的透明外沿、系统焦点与窗口行为继续列待验证。

## 11. 待验证与交付边界

- [ ] 独立方终验，本说明是实施方自测，不代替独立验收。
- [ ] 第二阶段 Tab、共用输入、小窗高度、真实主窗开项与完成撤销的接入。
- [ ] 最终源码对应的新图、1024-expanded 的高度／滚动与真实小窗最大列表容纳。旧 PNG 已保留并逐张查看，测量轮次不一致已说明。
- [ ] 真实小窗透明圆角外沿、系统焦点及鼠标状态的最终集成证据；本阶段不触碰真实桌面。CSS 状态与单元测试是静态／组件证据，不标为实机通过。

## 12. 标准自检清单逐项核对

### 范围与输出

- [x] 只改任务范围；ipc.ts 的必要例外独立列明。status 与 diff stat 见第 13 节；所有新增文件逐项解释。
- [x] 未碰 schema、同步、remote、既有契约、其他线成果、任务单和既有文档；只新增本说明。
- [x] 未 commit／push／reset／stash／clean／checkout，未装依赖，未用 npx；node_modules 联接保留。
- [x] 构建／测试／lint 日志重定向，只看结尾、错误或汇总；未整读大日志或打包产物。
- [x] 大源文件按相关段落读取；外发规则单一白名单、普通搜索共用命中、错误共用 ai-fail、范围共用 askScopeName。
- [x] 不因低风险细节停等确认；任务已明确允许选单 RPC、最小 IPC 例外与删除旧截图脚本，本次按授权执行。此项依据用户「一路做完」优先于通用清单的停问条款。

### 规格、交互与数据更新

- [x] 1440×900、1024×640，纸色／暖墨既有图片均逐张查看，范围限于第 9 节。
- [x] 静态与组件实测：语义 button、可键盘触达、可见 focus 样式、disabled 原生禁用；hover／active／范围强调整体状态有样式；Enter／Esc／IME／Shift+Enter 有测试。
- [ ] 真实桌面 Tab 焦点顺序、鼠标四状态与圆角外沿未重新实测；遵守续单不显示窗口／不模拟键鼠，留待安全集成验收。
- [x] 事项广播本机刷新不重问 AI，归属变化清旧结果并取消；主题变量即时继承，宽度用 CSS 响应。前两项实测，主题／宽度最终集成属静态推断＋旧图证据。

### 测试与门槛

- [x] 先写失败测试再实现，红／绿证据与编号映射见第 7 节；补充直接通过的回归如实区分。
- [x] 计时相关用受控信号／Promise，不靠真实延时；日期边界与排序固定业务日期。
- [x] 本地 HTTP 端口统一 safe-listen；没有真实 AI／同步／WebDAV。
- [x] React 卸载清理后恢复 mock；内存库与本地服务器注册清理。
- [x] 最终新测试连跑 30 次、完整 build 连跑 2 次通过；另跑 typecheck／test／lint／docs:check／git diff --check。
- [x] 原测试只增加 local-only 清单，没有放宽断言；AI 权限快照及原各线测试仍通过。
- [x] lint 0 错误、63 警告，新文件零警告；没有为减警告修改原线代码。

### 实机与启动

- [x] 旧实验使用新的隔离 appData／userData，先核实 dbPath，无正式／开发库、系统设置或注册表修改。
- [x] 旧 PNG 有输入前对照且留存路径；本任务残留进程复核为 0，隔离库三文件已清理。
- [ ] 旧实验启动与显示窗口曾违规；不能把此项勾成全程遵守。已按续单删启动脚本和 npm 入口，续做没有启动 Electron／dev／安装包或窗口。
- [ ] 透明无边框的真实桌面截图条款受新硬性规定覆盖，本阶段无法按原办法验证，已列第 11 节；没有伪造通过。

## 13. 最终工作树（未提交）

`git -c core.quotePath=false status --short`（只影响此命令的中文路径显示，不改 Git 配置）：

```text
 M app/src/lib/ipc-transport.ts
 M core/src/rpc.ts
 M core/test/rpc.test.ts
 M main/src/ipc.ts
 M package.json
?? app/src/capture/ask/
?? app/test/ask.test.tsx
?? core/src/ask/
?? core/src/rpc-ask.ts
?? core/test/ask-contract.test.ts
?? core/test/ask-r1.test.ts
?? core/test/ask.test.ts
?? docs/history/p2/P2-线D2-问AI-交付说明.md
?? docs/history/p2/P2-线D2-问AI-终验报告.md
?? main/test/ask-ipc.test.ts
```

`git diff --stat`（默认不包含未跟踪的新文件；新增文件清单见第 2 节）：

```text
 app/src/lib/ipc-transport.ts | 2 +-
 core/src/rpc.ts              | 2 ++
 core/test/rpc.test.ts        | 1 +
 main/src/ipc.ts              | 5 +++--
 4 files changed, 7 insertions(+), 3 deletions(-)
```

最终 diff 已逐文件复核。没有数据库／权限／撤回改动，没有正式演示入口，没有截图启动脚本。package.json 在 status 中仍标 M，但 git diff 无内容差异；两个专用测试脚本已删。未跟踪的终验报告是设计方提供的原报告，不属于本轮改写。新增内容均留在本副本，交独立方查看。

## 14. 返工 r1

依据：`P2-线D2-问AI-终验报告.md`、返工 r1 任务单及 Opus 探针。2026-10-04 在原副本继续，未修改终验报告、main/src/ipc.ts、在途登记、AI 权限或撤回规则。全部命令外层 cwd 为 `D:\CCSwitch\claude\agent-tmp\p2ask\r1\cwd`，用 `npm --prefix <副本>` 调用；证据根为 `D:\CCSwitch\claude\agent-tmp\p2ask\r1\`。没有启动任何桌面窗口、Electron、浏览器、安装包或 dev；没有截图、模拟键鼠、访问正式／开发库或真实 AI。

### 14.1 逐项修改与测试（组件／core 实测）

| 问题／拍板 | 改动 | 对应测试 |
| --- | --- | --- |
| B1、I2、D1 | 常量白名单覆盖全部 TimelineAction，所有时间线路径共用 allowedAskTimeline。按完整条目识别修改类别，关闭类别整条不发；append_photo、未知动作拒绝。 | R101；R104-true/false；R105-true/false；R106-title/steps-true/false；R107 |
| B2 | 同一事项五处命中，各处同时有未命中的秘密；逐一关闭四开关，断言键、该类命中与秘密不发，允许类别只发规定片段。无关键词有真实时间线仍验证关闭时键消失。标题允许时按规格发完整标题。 | R102-title/steps/note/timeline；R103；M03、M04 |
| I1 | 人工完成用 items.toggleDone {id}，无信封；记录／已完成禁用；按真实返回区分完成／完成一次，重复系列不关闭。 | D2U03、D2U04；R111 真服务推进下次截止日 |
| I3、D6 | 用户主动普通搜索后，扩大范围与再次 Enter 都保留 searchOnly:true。 | R1U01；D2U05；D211 |
| I4、D4 | 删除 ask-demo.tsx；本轮没有重新截图。旧图仅供参考。 | 文件与 npm 入口静态核对；本阶段不声称有新截图测试 |
| m1、D2 | 坏／缺失 keywords 用原话，只有 domain 合法也退原话；合法 [] 仍可列举。70 条无关事项不得因此触发 deep。 | R108；D202；D221 两种接口字段校验 |
| m4、D5 | 0 条保留 fast 实际服务商／模型；底注明确问题已发、没有发事项。 | R109；R1U02 |
| m5 | 库／参数等 RPC 异常显示「没查成」；只有返回的 deep AI 失败结果显示「AI 没用上」。 | R1U03；D2U06；R1U05 |
| m6 | 广播 allSettled 分别刷新；NOT_FOUND 移除，其他错误保留并报告；全删显示「这些事项已经不在了」，不显示旧结论、复制或处理按钮，不重问 AI。 | R1U04；R1U05；D2U10 |
| m7 | resize:none，提示行随真实范围及普通搜索模式变化；面板限制可用高度，依据区内部滚动。 | R1U01、R1U06；1024 实际几何／滚动仍待验 |
| m8 | 删除 test:ask、test:ask:core；core 通配与 Vitest include 仍覆盖全部 62 项。 | npm test 全量实测；package.json 静态核对 |
| m9 | ANSWER_SCHEMA 删除 maxLength／maxItems，业务本地仍截 200／40 码点及最多 10 条依据。 | R110；D208、D216；D214 两种接口 schema |

没有放宽旧断言。D202、D221 根据设计方新关键词退路更新预期；D2U03 锁定正确方法及精确 {id}，D2U04 补已完成禁用；D2U10 仅收窄范围文字选择器，避免新增提示行造成多匹配。第 7 节 D207 已改为它实际覆盖的场景，独立开关证据来自 R102／R103。

### 14.2 时间线白名单与两步内容（实测＋源码复核）

`ASK_TIMELINE_ACTION_CATEGORY` 对照现有全部动作；satisfies Record<TimelineAction,...> 加 R101 读取真实类型声明，未来新增动作未分类会使检查失败。

| 动作 | 基础类别／规则 |
| --- | --- |
| create | 时间线（创建） |
| status | 时间线（状态、完成、闭环、重复完成一次） |
| note | 时间线基础类别；对字段修改按下表再检查所属内容类别 |
| due | 时间线（截止变化） |
| remind | 时间线（提醒变化） |
| delay | 时间线（延期） |
| append_photo | 永不外发 |
| 表外动作 | 永不外发 |

note 是现有系统的复合动作，不能把它全部归为备注：安排日、归属、我的一天、删除以及追加的普通时间线文字属于时间线。完整原文中的「改标题／清除标题／标题改为」属于标题；「改步骤／清除步骤／步骤改为」属于步骤；「改备注／清除备注／备注改为」属于备注。时间线总开关必须开，同时所有涉及的内容类别也必须开；混合修改只要一个类别关闭，就整条不发。照片字段修改文字也拒绝。

有关键词时，SearchHit 没有动作／id，所以以 atMs 与同一个 itemHits 函数匹配原条目；先按完整原文过滤，再保留普通搜索给出的片段。相同毫秒、相同片段有多个来源时，全部允许才发；无法对应原条目就不发。无关键词先过滤，再取最近三条，使用同一个 allowedAskTimeline。

两步清单仍以第 4 节为准：fast 只发问题、业务日期星期、范围、分类名与查询说明/schema，零事项；deep 才发最多 60 条的结构字段及实际允许的标题／命中步骤／命中备注／过滤后的命中时间线，或无关键词时允许的标题／最近三条过滤后时间线。照片与标签不发，关闭类别不能借修改时间线外发。0 条仅发生 fast；普通搜索两步都不发生。

### 14.3 红绿与变异证据

- `red-core.log`：42 项中 15 失败，包含新模块未实现和关键词、原文串带、照片、元数据、schema 的业务断言失败；27 项原本通过，不能冒称所有新增回归都经历红灯。
- `red-ui.log`：20 项中 7 失败，完成方法、搜索扩围、0 条底注、非 AI 错误、删除刷新等在实现前失败。R1U06 此轮先暴露 CSS 读取夹具问题，不能单独拿它证明 resize 旧行为。
- CSS 夹具改为与既有测试相同的 readFileSync 后，`mutation-runs/resize-red.log` 恢复旧 resize:vertical，R1U06 明确失败；修复状态在 `green-ui.log` 20／20 通过。R110 也修正夹具漏传 sentIds，本地限制断言实际执行。
- `green-core.log` 42／42、`green-ui.log` 20／20：最终定向绿灯。
- `mutation-runs/M03.log`：有关键词时强制开启 steps／note／timeline；R102-steps/note/timeline 等失败，退出码 1。新版已经抽出公共时间线过滤，因此按原探针的语义改写变异位置，而非照搬失效的字符串替换。
- `mutation-runs/M04.log`：无关键词调用公共过滤时强制 timeline:true；R103 失败，退出码 1。两次均为断言失败，不是编译／导入错误；`mutation-summary.json` 记录 caught:true、restored:true 和源码 SHA256。变异脚本与备份只放证据目录，不留产品开关。

### 14.4 最新门槛（实际运行）

| 检查 | r1 结果 | r1 证据 |
| --- | --- | --- |
| typecheck | 退出码 0，四份配置与边界检查通过 | typecheck.log |
| npm test | 退出码 0；core 1121／1121，renderer／main 1226／1226，70 文件 | test.log |
| lint | 退出码 0；0 错误、63 警告，新文件零警告 | lint.log、lint-counts.json |
| 完整 build 连续两次 | 两次退出码 0；含全量类型、测试、esbuild、Vite | build-1.log、build-2.log |
| 新测试连续 30 次 | 30 轮全过，每轮 42＋20 项，累计 1860 次，无失败／取消／跳过 | repeat.log、repeat-summary.json、repeat-01.log～30.log |
| docs:check | 退出码 0；216 份 Markdown、825 本地链接、断链 0 | docs.log |
| git diff --check／新增文件空白检查 | 退出码 0；新增文件空白问题 0；9 个 r1 受保护文件 SHA256 未变 | diff-check.log、scope-audit.json |

### 14.5 隔离、静态推断与第二阶段待验

r1 开始的进程核查未发现遗留测试进程；收尾 `process-audit-final.json` 记录本任务匹配进程 0、匹配窗口 0。本轮只有 Node 测试／构建，AI 仅假网关或 loopback 假服务。`scope-audit.json` 复核 9 个受保护文件与 r1 开始的哈希相同，包括 main/src/ipc.ts、preload、IPC transport、rpc.ts、ai-guard 和四个小窗文件；禁改目录无 diff，演示与截图启动文件均不存在。node_modules 仍为主仓库目录联接。既有截图没有重拍，全部早于 r1 最终源码，不能当最终 UI 证据。R1U06 只证明 resize 与高度约束样式生效，jsdom 不计算真实布局，**1024×640 没有纵向滚动条尚未实测**；不能把静态 flex／内部滚动方案当成通过。第二阶段接入后统一用隐藏窗口 show:false＋webContents.capturePage() 或 offscreen 验证两尺寸、两主题与六状态，始终不显示窗口。

- [ ] m2／D3：main/src/capture-ai-requests.ts、main/src/ipc.ts 按「窗口＋方法」分开登记识别与问答；同窗不同方法不能互相取消。这是已知缺陷，按拍板留第二阶段，r1 未修。
- [ ] m3：统一 createIpcTransport(signal)，取消／失败文案按方法区分；合并 E 后再改 IPC 相关接线。
- [ ] 第 10 节接入、主窗打开／完成撤销、最终隐藏窗口图、1024 滚动与真实透明圆角等集成验证。
- [ ] 独立方对 r1 再次终验；实施方自测通过不等于终验通过。
