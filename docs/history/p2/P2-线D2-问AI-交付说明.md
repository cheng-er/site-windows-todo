# P2 · 线 D2 · 问 AI · 第一阶段交付说明

> 1.6 起已移除电脑端随手记、我的一天、主窗口四象限/日历/统计、有截止视图、清单与模板界面及内置 AI；本文相关内容仅为旧版本记录，桌面组件、历史数据及 AI 改动记录/撤销继续保留。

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

## 15. 第二阶段 2a

2026-10-04，工作副本 `D:\CCSwitch\claude\site-windows-todo-p2ask2`，分支 `codex/p2-ask2`，起点 `c15fc47`。本节记录加固后的状态，覆盖第 10 节、第 14.5 节中 m2／D3 仍未实现的历史说明；小窗接入及 m3 继续留到线 E 合并后的 2b。证据根目录与所有命令的外层 cwd 均为 `D:\CCSwitch\claude\agent-tmp\p2ask2\`，测试、类型、lint、文档和构建统一通过 `npm --prefix <副本>` 调用。

### 15.1 改动与测试（实测）

| 问题 | 最终行为／位置 | 对应测试 |
| --- | --- | --- |
| N-I1 | `core/src/ask/timeline.ts` 按完整 note 内容中任意位置的「标题／步骤／备注」分类，不依赖固定动词、锚点、分隔符或前后空白；涉及的类别必须全部开启。任意位置出现「照片」拒绝，旧 `photos改为` 文案也继续拒绝。两条查询路径仍共用一个过滤函数。 | `A2C01-L7-1～7-true/false`：复验 L7 七种写法，分别在有／无关键词路径检查实际 deep 请求；`A2C02`：各类别、混合类别、分隔符和照片；`A2C03`：现行结构及类别文案正常放行、时间线总开关。既有 R104～R107 仍通过。 |
| N-m1 | `useAskActions.ts` 在完成人工操作前先 `items.get {id}`；读取确认 DONE 时刷新该卡片并提示「这件事已经完成了」，不写入。确认未完成才调用无信封的 `items.toggleDone {id}`，读取失败也不写入。完成撤销仍仅使用注入的已有机制，传入即时读取的事项。 | `A2U01`：过期卡片／已完成事项；`A2U02`：受控 Promise 保证先读后写及读取失败；既有 D2U03／D2U04、R111 继续锁住人工写入、禁用与重复系列。 |
| N-m2 | `useAsk.ts` 给广播刷新递增序号，只应用最新一轮的事项、删除和错误结果；先返回的旧轮次不能改变快照来挡住新轮次。新提问、编辑、归属变化及本机操作更新也会使旧刷新失效；广播仍只读取本机、不重问 AI。 | `A2U03-false/true`：两种返回顺序；`A2U03-error`：旧错误先返回；`A2U04`：旧广播不覆盖新问题或完成动作。 |
| N-m3 | 回答模式按剩余 sources 判断依据是否全部消失，即使仍有非依据事项，也置 `itemsGone`；`AnswerCard.tsx` 显示「依据的事项已经不在了」，隐藏结论、复制和处理行。搜索／失败列表的全删提示保持「这些事项已经不在了」。 | `A2U05`：非依据事项仍存在；`A2U06`：部分依据保留及全部依据删除。R1U04 的文案断言按本阶段规格更新，原有隐藏结论／复制／操作的断言保留。 |
| n4 | 不修改已经正确的回查逻辑，新增直接调用 `askTimelineHits` 的防御性测试：找不到原条目、时间戳不符或片段不符均不发，正常匹配仍发。 | `A2C04`，直接抓住复验中存活的 N3。 |
| m2／D3 | `CaptureAiRequests` 改为窗口 → 方法 → 请求 ID／controller；同方法替换才中止旧请求，异方法互不影响，迟到的旧 finally 不删除新登记。按 ID 的取消仍隔离窗口，关窗取消该窗所有方法。`main/src/ipc.ts` 仅修改调用它的一行，传入已验证为可取消方法的 `payload.method`。 | `A2M01-capture.recognize/ask.run`：双向互不取消、按 ID 取消；`A2M02` 两方法分别替换及迟到清理；`A2M03`：整窗取消、另一窗口与结束清理；`A2I01` 两种顺序通过真实 IPC handler 逻辑验证传方法和关窗（Electron 使用假对象，无窗口）。M01／M02、Q3、D2M01／D2M02 仍通过。 |

新增测试共 32 项：core 17、组件 8、主进程 7，全部由正常 `npm test` 覆盖，没有新增 npm 测试入口。仅为新方法参数调整现有 CaptureAiRequests 测试；没有放宽已有数据安全、取消或隐藏控件的断言。

### 15.2 红、绿与变异证据

- `red-core.log`：初始 17 项中 15 项在实现前因外发／类别业务断言失败，2 项原本通过；`red-ui-main.log`：初始组件及主进程 20 项中 10 失败、10 通过，涵盖过期完成、刷新乱序、依据全删、双方法互相取消。正常放行、防御性 n4、同方法替换等原有正确行为不冒称经历红灯。
- `green-core.log`：受影响的 core 定向套件 53／53；`green-ui-main.log`：最终组件及主进程定向套件 39／39。后补的旧错误回归也纳入最终绿灯、变异和 30 连跑。
- `mutate.mjs` 每次只改一处行为，运行测试后在 finally 恢复原始字节；`mutation-summary.json` 记录退出码、caught、restored 和源码 SHA256。以下 10 个变异全部因对应业务断言失败被抓到，退出码均为 1，恢复哈希均一致；没有用编译／导入失败充当捕获。

| 对应问题／变异 | 临时回退或破坏 | 捕获测试 | 日志（证据根下） |
| --- | --- | --- | --- |
| N-I1-anchors | 类别词重新要求行首／「、」和固定措辞 | A2C01-L7、A2C02 | `mutation-runs/N-I1-anchors.log` |
| N-I1-photo | 去掉任意位置的「照片」拒绝 | A2C02 | `mutation-runs/N-I1-photo.log` |
| N-m1 | 已 DONE 也继续 toggle | A2U01 | `mutation-runs/N-m1.log` |
| N-m2 | 去掉刷新序号校验，恢复旧快照判定 | A2U03-false、A2U03-error | `mutation-runs/N-m2.log` |
| N-m3 | 只在全部 items 删除时隐藏结论 | A2U05 | `mutation-runs/N-m3.log` |
| n4-N3 | 去掉 `origins.length > 0` | A2C04 | `mutation-runs/n4-N3.log` |
| D3-cross-method | 新请求中止窗口所有方法 | A2M01、A2I01 | `mutation-runs/D3-cross-method.log` |
| D3-same-method | 同方法新请求不取消旧请求 | A2M02 | `mutation-runs/D3-same-method.log` |
| D3-close | 无 requestId 时不取消整窗 | A2M03、A2I01 | `mutation-runs/D3-close.log` |
| D3-ipc | IPC 永远登记为 capture.recognize | A2I01 | `mutation-runs/D3-ipc.log` |

### 15.3 最终门槛

| 检查 | 结果 | 证据根下日志 |
| --- | --- | --- |
| typecheck | 退出码 0；边界及四份 tsconfig 通过 | `typecheck.log` |
| test | 退出码 0；core 1172／1172，renderer／main 1299／1299，74 文件 | `test.log` |
| lint | 退出码 0；错误 0、警告 63（上限 65）；本轮改动文件零 lint 警告 | `lint.log`、`lint-counts.json` |
| docs:check | 退出码 0；218 份 Markdown、825 本地链接、断链 0 | `docs.log` |
| git diff --check／新增文件空白／范围 | 退出码 0；新增文件空白问题 0；1521 个已跟踪文件哈希复核，无越界改动；ipc.ts 仅调用一行改变 | `diff-check.log`、`scope-audit.json` |
| 新测试连续 30 轮 | 30 轮全部通过；每轮 17＋15 项，累计 960 次成功 | `repeat.log`、`repeat-summary.json`、`repeat-01.log`～`repeat-30.log` |
| 标准清单要求的完整 build 连续两次 | 两次退出码 0，均包含全量类型、测试、esbuild 和 Vite；没有启动产物 | `build-1.log`、`build-2.log` |

### 15.4 工作树与标准自检

最终修改共 12 个文件：时间线分类 1 个、独立问答组件／hooks 3 个、主进程 2 个、已有测试 3 个、新测试 2 个，以及本交付说明。各路径原因见第 15.1 节；新增测试分别为 `core/test/ask-2a.test.ts` 与 `app/test/ask-2a.test.tsx`。日志、运行器、变异脚本及审计脚本全部在指定临时目录，未加入产品。

```text
 M app/src/capture/ask/AnswerCard.tsx
 M app/src/capture/ask/useAsk.ts
 M app/src/capture/ask/useAskActions.ts
 M app/test/ask.test.tsx
 M core/src/ask/timeline.ts
 M docs/history/p2/P2-线D2-问AI-交付说明.md
 M main/src/capture-ai-requests.ts
 M main/src/ipc.ts
 M main/test/ask-ipc.test.ts
 M main/test/capture-ai-requests.test.ts
?? app/test/ask-2a.test.tsx
?? core/test/ask-2a.test.ts
```

代码与已有测试的 `git diff --stat`（不含本说明及两份未跟踪的新测试）：

```text
 app/src/capture/ask/AnswerCard.tsx    |  2 +-
 app/src/capture/ask/useAsk.ts         | 23 ++++++++++-----
 app/src/capture/ask/useAskActions.ts  |  7 ++++-
 app/test/ask.test.tsx                 |  4 +--
 core/src/ask/timeline.ts              | 14 ++++-----
 main/src/capture-ai-requests.ts       | 20 ++++++-------
 main/src/ipc.ts                       |  2 +-
 main/test/ask-ipc.test.ts             | 14 +++++++--
 main/test/capture-ai-requests.test.ts | 54 ++++++++++++++++++++++++++++-------
 9 files changed, 99 insertions(+), 41 deletions(-)
```

- [x] 只实现六项加固；`ipc.ts` 只改上述调用一行。最终 diff 已逐文件检查，没有重复过滤、隐藏失败、权限或数据库契约变化。
- [x] 内容过滤仍单一来源，双路径复用；完成前校验明确失败则不写入；广播序号测试使用受控 Promise，无真实延时；日期固定。
- [x] 红、绿、每项至少一个变异、30 连跑、全量类型／测试／lint／两次 build 已实测；大日志只读取结尾、错误与汇总。
- [x] 文档链接、git diff --check、新测试空白与禁改文件哈希均通过；本任务测试／构建进程残留为 0，见 `process-audit-final.json`。
- [x] 没有改 CaptureApp、IPC transport、其他 capture 主进程文件、schema、同步、remote、rpc dispatch、线 B 权限或撤回。node_modules 联接保留；完整哈希范围检查见 `scope-audit.json`。
- [x] 未 commit、push、reset、stash、clean、checkout、装依赖或使用 npx；没有显示任何窗口，没有启动 Electron、dev、打包产物、浏览器，没有截图或模拟键鼠。
- [x] 测试只使用独立内存库、假客户端／网关及既有 loopback 假服务；未打开／复制正式或开发库，未访问真实 AI、同步或 WebDAV，未找 key。
- [ ] 2b：等线 E 合并后接入 Tab／小窗，实施 m3 的 createIpcTransport(signal) 与按方法文案；真实小窗布局、两尺寸两主题及集成截图仍待验，本阶段不作实机通过声明。
- [ ] 独立终验；以上是本阶段实施方实测，不代替独立验收。

## 16. 2a 返工 r1

日期：2026-10-04。根据终验报告「第二阶段 2a 验收」及设计方新口径，把时间线外发收紧为结构模板白名单，并修复请求撞号和取消登记残留。本节替代第 15 节关于部分关闭时允许未知／普通追加时间线的说明；原有完成校验、刷新顺序、依据全删、原条目回查及双方法隔离继续保留。不接入随手记小窗，2b 仍待线 E 合并。

本轮证据目录：`D:\CCSwitch\claude\agent-tmp\p2ask2\r1\`。所有命令从该临时目录发起，用 `npm --prefix D:\CCSwitch\claude\site-windows-todo-p2ask2` 调用既有依赖；大日志只读结尾与汇总。

### 16.1 时间线白名单清单

实现位于 `core/src/ask/timeline.ts`，两条外发路径继续共用 `allowedAskTimeline`。只要标题、步骤、备注中任一个关闭，动作和完整原文都必须匹配下列现行模板；未知动作、英文／旧库／未知文案、混入正文的结构动作、首尾额外字符全部拒绝。三个开关全开时保留已知动作的原有自由文字外发行为，照片过滤始终优先。

每个动作的模板均锚定 `^` 和 `$`，且再核对匹配结果等于完整原文，防止 JS `$` 接受末尾换行。结构模板没有自由文字通配槽位。

| 动作／模板组 | 允许的完整文案 | 当前写入来源／正向回归 |
| --- | --- | --- |
| create | `创建` | `newItem`；R2C06-writer-create |
| status | `闭环`、`撤销闭环`、`状态改为OPEN`、`状态改为FOLLOW_UP` | `toggleDone`、`setStatus`；writer-close、reopen、status-open、status-follow |
| status 归档留痕 | `切换归档：自动闭环（原状态：未处理 OPEN）`、`切换归档：自动闭环（原状态：跟进中 FOLLOW_UP）` | 导入规则纯函数 `archiveTraceText`；writer-archive-OPEN、archive-FOLLOW_UP；测试未运行导入器 |
| due | `完成一次，下次 D`；也识别下述截止模板 | 重复事项 `toggleDone`；writer-repeat-due |
| note 独立结构 | `加入我的一天`、`移出我的一天`、`安排日改为 D`、`改为不安排`、`归属改为工程`、`归属改为日常`、`删除` | `toggleMyDay`、`setPlanDate`、`setDomain`、`deleteItem`；对应 writer-myday、plan、domain、delete |
| note 分类 | `分类改为 安全`、`分类改为 质量`、`分类改为 进度`、`分类改为 协调` | `patchItem`；writer-category 四个枚举 |
| note 严重度／优先级 | `严重度改为 high/mid/low`、`优先级改为 high/normal`（斜线表示分别枚举）；`清除严重度`、`清除优先级` | `patchItem`；writer-severity、priority 及两个 clear |
| note 截止；due 同模板 | `截止改为 D`、`清除截止` | `patchItem`；writer-due-set、due-clear |
| note 提醒；remind 同模板 | `提醒改为 I`、`清除提醒` | `patchItem` 规范化提醒后写入；writer-remind-set、remind-clear |
| note 重复 | `重复改为每天`、`重复改为每周`、`重复改为每月`、`重复改为每年`、`重复改为每 N 天`、`清除重复` | `patchItem`、`repeatLabel`；writer-repeat 四种及 custom 两个边界、repeat-clear |
| note 业务日／标签 | `业务日改为 D`、`清除业务日`、`改标签`、`清除标签` | `patchItem`；writer-business-date、business-clear、tags-set、tags-clear |
| note 多字段编辑 | 上述 `patchItem` 结构字段文案按现行分隔符 `、` 连接，逐段必须完整匹配；独立结构文案不参与拼接 | writer-combined；夹备注、换分隔符、额外前后文字均拒绝 |
| delay | 现行 `JSON.stringify` 的固定字段顺序 `fromDue,toDue,reason,note,trigger`；`fromDue` 为 D，`toDue` 为 D 或 null；reason 仅五个快捷原因，note 必须为空串，trigger 必须为 due，无额外字段或空白 | `delay`；writer-delay 五原因 × 两种目标日 |

槽位约束：D 为四位年份的 `YYYY-MM-DD`，正则限制月 01～12、日 01～31，再用 `isDateKey` 检查真实日历，拒绝 2 月 30 日。I 为规范 UTC `YYYY-MM-DDTHH:mm:ss.SSSZ`，时 00～23、分秒 00～59、毫秒三位，日期同样校验。N 只允许 1～3650 的整数，无正负号或前导零。延期 reason 枚举为「等材料、等别人回复、天气、图纸变更、插了急事」；「其他」、未知原因、非空自由说明在部分关闭时均不发送。全开时仍保留普通延期说明，包括 JSON 的换行转义。

`改标题`、`改步骤`、`清除备注` 等正文编辑留痕不属于纯结构白名单，部分关闭时一律不发送。分类、严重度、优先级采用领域实际写出的原始枚举，不接受「严重」「重要」等界面标签或旧写法。

照片按完整原文在所有动作下检查：出现「照片」「图片」或大小写任意的 photo，出现 jpg/jpeg/png/heic/webp/gif 扩展名或格式词，出现盘符冒号、UNC 双反斜线、带扩展名的反斜线或 `/` 路径，都拒绝；`append_photo` 仍直接拒绝。检查不依赖搜索片段，避免截断后隐藏路径。

### 16.2 请求登记与回归测试

- `main/src/capture-ai-requests.ts` 在中止旧请求／建立新登记之前检查同窗跨方法 requestId 冲突，后来者拒绝为 `RpcError('BAD_PARAMS')`，不执行其 action，也不中止两种方法原来的任务。同方法同编号仍允许替换，不同窗口仍允许相同编号。`ipc.ts` 本轮没有再次修改，沿用 2a 已加入的方法参数；真实 IPC 信封回归确认稳定返回 BAD_PARAMS。
- `cancel` 先删除选中方法登记，空表时同时删除窗口登记，再触发 abort。永不结束的任务也释放编号；abort 回调重入可立即复用；旧 finally 通过表与控制器身份校验，不能删除新任务。关窗仍取消整窗，两方法和其他窗口的隔离保持。

新增 `core/test/ask-2a-r1.test.ts` 79 项，`main/test/capture-ai-requests-r1.test.ts` 9 项及 `main/test/ask-ipc-r1.test.ts` 4 项，共 92 项：

| 回归 | 覆盖 |
| --- | --- |
| R2C01-ADV-permissions | 验收方全部 30 种原文 × 三开关 8 组合 × 两路径，共 480 次；七种关闭组合均断言秘密原文和 timeline 键不外发，全开保留原行为 |
| R2C02 | 时间线总开关关闭时全部 30 种原文 × 两路径不发 |
| R2C03-ADV-photo | F01～F12 全部转为回归，包含 F06～F12 及 status、due、remind、create 中的照片，两路径均不发 |
| R2C04 | 图片／大小写 photo、六种扩展名、格式词、盘符、UNC、单反斜线、带空格和非图片扩展名的路径 × 六动作 × 两路径 |
| R2C05、R2C07 | 结构文案前后夹秘密、英文和未知写法、错误枚举／日期／自定义周期、伪造延期 JSON、首尾空白／换行均拒绝；秘密类用例覆盖七种关闭组合和两路径 |
| R2C06-writer | 52 个正向写入场景，直接调用现行领域函数及纯归档规则产生原文；每个场景均跑七种关闭组合和两路径，共 728 次。提醒先规范化、延期快捷原因从现行 UI 源码 AST 读取，文案或枚举漂移会要求同步白名单 |
| R2C08 | 全开时普通延期自由说明及转义换行仍能外发，两路径覆盖 |
| R2M01～R2M03 | 双方法启动顺序、同窗撞号拒绝、原方法任务不中止、同方法替换及跨窗同编号 |
| R2M04～R2M08 | 定向／整窗取消即释放、十个不结束请求、重入、迟到 finally；只观察表引用验证窗口和方法登记归零，无生产测试接口 |
| R2I01-IPC-R06/R09 | 两种方法先后顺序通过真实 IPC 安装函数验证同窗冲突拒绝及跨窗隔离；Electron 为假事件壳 |
| R2I02、R2I03-IPC-R11 | 真实取消通道释放编号；调用现行 `createIpcTransport`，确认相同调用方编号变成不同 UUID，取消只影响自己；未修改 transport |

已有 `ask-2a.test.ts` 的伪结构标签与普通追加文字正向断言改为按新口径拒绝，保留全开兼容断言；`ask-r1.test.ts` R102 和 `ask.test.ts` D206/D219 的部分关闭未知时间线断言同步收紧。标题／步骤／备注本身的允许字段断言没有放宽。最终 core 问答定向套件 138 项通过，主进程新套件 13 项通过。

### 16.3 红绿与变异

初始红测复现了外泄和撞号；随后修复正向延期测试的查找词，使它命中真实可搜索的 reason，而非 JSON 键。为保留最终测试版本的可复现红灯，`red-replay.mjs` 只读取验收备份中的这两份源文件，先核对其 SHA256 与本轮起始快照一致，再临时运行旧实现，finally 恢复当前源码原始字节。没有复制数据库或回退工作树。

- `red-core.log`：79 项中 21 项因对应外泄／错误放行业务断言失败，58 项正确行为原本通过。
- `red-main.log`：撞号和登记归零的 6 项全部业务断言失败；其余 7 项未选中。
- `cancel-red.log`：仅加入撞号校验、尚未实现立即清理时，取消复用／整窗／重入／IPC 的 4 项业务断言全部失败。
- `green-new-core.log`：79／79；`green-main.log`：13／13。全量和 30 轮也使用最终测试版本。

`mutate.mjs` 共 18 个变异，每次运行后 finally 恢复源码；`mutation-summary.json` 的 caught、restored 全部为 true，退出码均为 1。按对应业务失败识别捕获，排除编译、导入和未处理拒绝造成的假捕获。

| 变异日志名（`mutation-runs/` 下） | 临时破坏 | 捕获回归 |
| --- | --- | --- |
| R2-permissions | 只判断备注开关，全开条件漏掉标题／步骤 | R2C01 |
| R2-unknown-template | 匹配不上仍发送 | R2C01 |
| R2-full-match | 创建模板及匹配检查不再要求完整原文 | R2C05、R2C07 |
| R2-enum-slot | 严重度槽位放开为任意文字 | R2C05 |
| R2-date-slot | 删除真实日历校验 | R2C07 |
| R2-all-open | 三开关全开仍强制套模板 | R2C01、R2C08 |
| R2-photo-all-actions | 照片检查只用于 note | R2C03、R2C04 |
| R2-photo-words | 删除照片／图片／photo 检查 | R2C04 |
| R2-photo-extensions | 删除图片扩展名检查 | R2C04 |
| R2-drive-path | 删除盘符检查 | R2C04 |
| R2-file-paths | 删除 UNC 和带扩展名路径检查 | R2C04 |
| R2-delay-no-free-note | 延期说明槽位允许自由文字 | R2C05、R2C07 |
| R2-m1-collision | 不拒绝跨方法同编号 | R2M01、R2M02、R2I01 |
| R2-m1-same-method | 错误拒绝同方法同编号替换 | R2M03 |
| R2-m2-immediate-delete | cancel 仍把方法登记留给 finally | R2M04、R2M05、R2M07、R2I02 |
| R2-m2-empty-window | 方法表空了也保留窗口登记 | R2M08 |
| R2-m2-delete-before-abort | 先 abort 再删除登记 | R2M07 |
| R2-m2-late-finally | 旧表 finally 不校验当前表身份 | R2M06 |

### 16.4 最终门槛与范围

| 检查 | 结果 | 本轮证据目录下日志 |
| --- | --- | --- |
| typecheck | 退出码 0，边界及四份 tsconfig 通过 | `typecheck.log` |
| test | 退出码 0；core 1251／1251，renderer／main 1312／1312，76 文件 | `test.log` |
| lint | 退出码 0；错误 0、警告 63 ≤ 65，本轮源代码与新测试零警告 | `lint.log`、`lint-counts.json` |
| 新测试连续 30 轮 | 30／30 全绿；每轮 79＋13 项，累计 2760 次成功 | `repeat.log`、`repeat-summary.json`、`repeat-01.log`～`repeat-30.log` |
| 标准清单的完整 build 两次 | 两次退出码 0，包含全量类型／测试、esbuild、Vite；未启动产物 | `build-1.log`、`build-2.log` |

本轮新增／修改九个文件：两份生产源码、三份新测试、三份已有 core 测试及本交付说明。未改终验报告；验收方已存在的报告改动及上一轮改动均保留。最终文档检查、diff 空白、范围哈希及进程检查结果见下方补记。

没有显示窗口或启动 Electron／dev／打包产物；没有截图或模拟键鼠。测试使用内存库、假 AI 网关、假 Electron 事件及既有测试服务，没有打开或复制正式／开发库，没有访问真实 AI、同步或 WebDAV，没有找 key。未改 CaptureApp、IPC transport、其他 capture 主进程文件、数据库／同步／remote／rpc dispatch／线 B 权限和撤回。未 commit、push、reset、stash、clean、checkout、安装依赖或使用 npx。2b 接入及真实小窗实机终验仍未执行。

最终补记：`docs.log` 退出码 0，218 份 Markdown、825 本地链接、断链 0；`diff-check.log`／`diff-check-result.json` 退出码 0。`scope-audit.json` 核对 1523 个本轮起始文件哈希，仅上述九个文件新增或变化，无删除、越界或空白问题，node_modules 联接保留；因此终验报告及禁改文件均保持起始状态。最终 diff 已检查，没有新增隐藏失败或协议变化。`process-audit-final.json` 的本任务测试／构建残留进程数为 0。

## 17. 2a 返工 r2

日期：2026-10-04。根据终验报告「2a 复验 1」修复 R3-I1 的同步重入登记完整性及 R3-m1 的固定留痕遗漏。本节更新第 16 节把固定正文编辑标记一律排除的口径：六种不带正文的精确短句改为按自身类别授权，正文、未知文案、照片、日期及枚举槽位限制继续保留。仍未接入随手记小窗，2b 不在本轮范围。

证据根：`D:\CCSwitch\claude\agent-tmp\p2ask2\r2\`。命令进程 cwd 为该临时目录，通过 `npm --prefix D:\CCSwitch\claude\site-windows-todo-p2ask2` 调用既有脚本／测试；没有安装依赖。日志全部外置，仅读取结尾和汇总。

### 17.1 修复与测试对应

| 问题／位置 | 最终行为 | 新回归 |
| --- | --- | --- |
| R3-I1；`main/src/capture-ai-requests.ts` | 捕获旧控制器，先发布新方法登记及窗口表、占住 requestId，再 abort 旧控制器。abort 返回后不再次写表；既有控制器／表身份保护继续用于 finally | R3M01-IPC-X、R3M02-IPC-X2，均覆盖两种方法启动顺序 |
| 旧 abort 回调清理旧编号 | 清理 old 不会让 new 脱离窗口表；随后整窗 cancel 仍能中止 new | R3M01 |
| 旧 abort 回调跨方法占相同编号 | 新编号已经占用，重入者 BAD_PARAMS，action 不执行；只启动 old 与合法 replacement 两个任务 | R3M02 |
| 旧 abort 回调整窗取消或再次替换 | 整窗取消可看到已发布的新控制器；再次替换只留下最新控制器，外层不覆盖它，旧 finally 不删除它 | R3M03、R3M04 |
| 整窗取消的 abort 回调中新发请求 | 取消同步调用栈内以窗口为单位标记取消状态；重入的新任务立即收到已取消信号并释放登记，另一窗口继续。标记在 finally 释放，不阻止后续普通请求 | R3M05 两顺序；R3M06 验证定向取消仍允许另一方法新任务正常登记 |
| R3-m1；`core/src/ask/timeline.ts` | 六固定短句由一张「精确短句 → 类别」表生成白名单，并在完整模板匹配后逐段检查自己的开关；混合字段仍按现行 `、` 组合规则处理 | R3C01-NEW-OMIT、R3C02、R3C03、R3C04、R3C05，全部覆盖有／无关键词两路径 |

新增固定模板及类别：

| 类别开关 | 精确模板 | 当前 describe 写入与兼容范围 |
| --- | --- | --- |
| title | `改标题`、`清除标题` | text 分支实际写 `改标题`，包括直接领域调用的空 text；`清除标题` 为本任务明确要求纳入的固定兼容短句 |
| steps | `改步骤`、`清除步骤` | 普通编辑／空数组写 `改步骤`；直接领域调用 steps undefined 写 `清除步骤` |
| note | `改备注`、`清除备注` | 空串／undefined 写 `清除备注`；非空备注仍是含正文的 `备注改为 …`，部分关闭时拒绝；`改备注` 是本任务明确要求的固定兼容短句 |

例如 title 开、note 关时，`改标题` 与 `改标题、截止改为 2026-10-08` 可发；title 关时两条均不发。`改标题、改步骤、清除备注、优先级改为 normal` 需要三类全部许可。新增模板没有自由文字槽位，`清除备注 私密正文`、额外未知段、`备注改为 <正文>`、换行夹正文在七种关闭组合下仍不发。时间线总开关和照片过滤仍优先。这里的拼接沿用 describe 的 PATCH 规则，不扩展独立安排日／归属等文案的组合形式。

新增 `core/test/ask-2a-r2.test.ts` 26 项，`main/test/capture-ai-requests-r2.test.ts` 11 项，共 37 项。核心覆盖量：NEW-OMIT 四种真实领域文案 × 两路径共 8 项；六固定短句 × 八正文开关组合 × 时间线总开关两情形 × 两路径共 192 次；describe 六写入场景 × 七关闭组合 × 两路径共 84 次；五种合法组合 × 八开关组合 × 两路径共 80 次；六短句 × 四种正文／未知段攻击 × 七关闭组合 × 两路径共 336 次。

已有 `core/test/ask-2a-r1.test.ts` 仅同步一处新规格：title 关闭、note 开时，不再要求合法的 `清除备注` 被拦，改为断言 `清除备注 私密正文` 仍被拦。没有删掉数据安全断言，其余已有测试不改。最终问答 core 定向套件 164／164，主进程／IPC 五文件定向套件 37／37。

### 17.2 红绿、原探针与变异

- `red-core.log`：26 项中 24 项因遗漏固定文案／合法组合的业务断言失败，两个正文拒绝测试原本通过。首轮绿测发现无关键词载荷还包含 action，修正测试对这项既有元数据的预期；`red-core-replay.mjs` 用已核对起始 SHA256 的外置源码备份复跑最终测试版红灯，finally 恢复原始字节，保留可复现证据。
- `red-main.log`：11 项中 10 项因登记／编号／取消信号业务断言失败，定向取消正常新发请求原本通过。没有未处理拒绝、编译或导入失败。
- `green-new-core.log` 26／26；`green-new-main.log` 11／11；受影响的既有套件也通过，见 `green-core.log`、`green-main.log`。
- 复验 `ipc-extra.sh` 与 `omissions.sh` 对应的原探针断言均通过：IPC-X／IPC-X2 为 2／2；NEW-OMIT 为一个包含 8 用例的测试通过。复跑入口 `probes.mjs` 使用等价的外置副本，仅调整输出目录、依赖路径和测试配置，生产类、领域函数及业务断言原样保留，用 npm --prefix 调用。`ipc-extra.log`、`omissions.log` 均退出 0，`probe-summary.json` 和 `probe-origins.json` 记录结果及原件哈希；原复验日志与探针没有覆盖。

`mutate.mjs` 共 8 个变异，全部退出 1，caught/restored 均 true，按对应业务断言识别捕获，排除编译／导入及未处理拒绝造成的假红灯；每次在 finally 恢复源码并核对 SHA256。

| `mutation-runs/` 下日志名 | 临时破坏 | 捕获回归 |
| --- | --- | --- |
| R3-I1-abort-before-register | 恢复先 abort、后登记，窗口表也按旧顺序发布 | R3M01～04，两种方法共 8 项失败 |
| R3-I1-window-reentry | 去掉整窗取消中重入的新任务处理 | R3M05，两顺序失败 |
| R3-I1-controller-identity | finally 不判断控制器身份直接删方法 | R3M04，两顺序失败 |
| R3-I1-selective-cancel | 定向取消也错误启用整窗取消标记 | R3M06 |
| R3-m1-omitted-markers | 白名单再次漏掉六固定句 | R3C01、R3C02、R3C03 |
| R3-m1-own-permission | 固定句不检查自身类别开关 | R3C02、R3C03、R3C04 |
| R3-m1-wrong-category | 改步骤错误关联 title 开关 | R3C02、R3C03、R3C04 |
| R3-m1-free-body | 固定句允许吞掉后续任意正文 | R3C05，两路径失败 |

### 17.3 门槛

| 检查 | 实测结果 | 证据根下日志 |
| --- | --- | --- |
| typecheck | 退出 0；边界及四份 tsconfig 通过 | `typecheck.log` |
| test | 退出 0；core 1277／1277，renderer／main 1323／1323，77 文件 | `test.log` |
| lint | 退出 0；错误 0、警告 63 ≤ 65；本轮源文件和新测试零警告 | `lint.log`、`lint-counts.json` |
| 新测试连续 30 轮 | 30／30；每轮 26＋11 项，累计 1110 次成功 | `repeat.log`、`repeat-summary.json`、`repeat-01.log`～`repeat-30.log` |
| 标准清单的完整 build 两次 | 两次退出 0，包含全量类型／测试、esbuild 和 Vite，没有启动产物 | `build-1.log`、`build-2.log` |

文档、diff、范围哈希及进程检查在追加本节后完成，结果见末尾补记。

### 17.4 范围与标准自检

本轮只改六个文件，相对本轮起始 1526 文件快照审计，保留此前实施和验收方的全部未提交改动：

| 文件 | 本轮原因 |
| --- | --- |
| `main/src/capture-ai-requests.ts` | 发布顺序、重入保护、整窗取消同步范围 |
| `core/src/ask/timeline.ts` | 六固定模板及逐类别权限 |
| `main/test/capture-ai-requests-r2.test.ts` | IPC-X／X2 及相邻生命周期回归 |
| `core/test/ask-2a-r2.test.ts` | NEW-OMIT、全开关组合、真实 describe、混合和拒绝用例 |
| `core/test/ask-2a-r1.test.ts` | 一处旧口径负例同步成带正文的真正非法文案 |
| 本交付说明 | 追加本节，记录修复、证据及限制 |

本节追加前的工作树快照（包含此前实施与验收方改动，非本轮改动清单；原输出见 `status-before-doc.log`、`stat-before-doc.log`）：

```text
 M app/src/capture/ask/AnswerCard.tsx
 M app/src/capture/ask/useAsk.ts
 M app/src/capture/ask/useAskActions.ts
 M app/test/ask.test.tsx
 M core/src/ask/timeline.ts
 M core/test/ask-r1.test.ts
 M core/test/ask.test.ts
 M docs/history/p2/P2-线D2-问AI-交付说明.md
 M docs/history/p2/P2-线D2-问AI-终验报告.md
 M main/src/capture-ai-requests.ts
 M main/src/ipc.ts
 M main/test/ask-ipc.test.ts
 M main/test/capture-ai-requests.test.ts
?? app/test/ask-2a.test.tsx
?? core/test/ask-2a-r1.test.ts
?? core/test/ask-2a-r2.test.ts
?? core/test/ask-2a.test.ts
?? main/test/ask-ipc-r1.test.ts
?? main/test/capture-ai-requests-r1.test.ts
?? main/test/capture-ai-requests-r2.test.ts
```

```text
 app/src/capture/ask/AnswerCard.tsx       |   2 +-
 app/src/capture/ask/useAsk.ts            |  23 +++-
 app/src/capture/ask/useAskActions.ts     |   7 +-
 app/test/ask.test.tsx                    |   4 +-
 core/src/ask/timeline.ts                 |  53 ++++++--
 core/test/ask-r1.test.ts                 |   3 +-
 core/test/ask.test.ts                    |   9 +-
 docs/history/p2/P2-线D2-问AI-交付说明.md | 197 ++++++++++++++++++++++++++++
 docs/history/p2/P2-线D2-问AI-终验报告.md | 497 +++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++
 main/src/capture-ai-requests.ts          |  44 +++++--
 main/src/ipc.ts                          |   2 +-
 main/test/ask-ipc.test.ts                |  14 +-
 main/test/capture-ai-requests.test.ts    |  54 ++++++--
 13 files changed, 856 insertions(+), 53 deletions(-)
```

- [x] 两条外发路径继续共用一个过滤函数，固定句表同时生成模板和类别权限；未增加自由正文槽位。
- [x] 登记先于同步通知，控制器与表身份保护保留；重入、整窗与定向取消均有业务证据。最终 diff 已逐处复核，没有隐藏失败或协议变化。
- [x] 红灯先于实现，绿灯、每项变异、30 连跑、全量门槛及两次 build 均实测；日期固定、Promise 受控，无真实等待。
- [x] 未改终验报告、CaptureApp、IPC transport、其他 capture 主进程文件、schema、同步、remote、rpc dispatch、线 B 权限或撤回；node_modules 联接保留。
- [x] 测试仅内存库、假网关和既有假服务；未打开或复制正式／开发库，未访问真实 AI、同步、WebDAV，未找 key。
- [x] 未显示任何窗口、启动 Electron／dev／打包产物、截图或模拟键鼠；未 commit、push、reset、stash、clean、checkout、安装依赖或使用 npx。
- [ ] 真实小窗两尺寸／两主题、键鼠及集成实机验证仍属 2b；本轮没有作实机通过声明。
- [ ] 独立复验待验；本节为实施方实测，不代替独立验收。

最终补记：`docs.log` 退出 0，218 份 Markdown、825 本地链接、断链 0；`diff-check.log`／`diff-check-result.json` 退出 0。`scope-audit.json` 以起始 1526 文件哈希为准，只变化上述六文件，无删除／越界／新增文件空白问题；终验报告及禁改文件哈希未变，node_modules 联接保留。`process-audit-final.json` 本任务测试／构建残留进程为 0。`final-evidence.json` 汇总全部门槛、两份复验探针、30 连跑及 8 个变异，passed 为 true。

## 18. 第二阶段 2b（接进随手记小窗）

日期：2026-10-05。副本 `D:\CCSwitch\claude\site-windows-todo-p2ask2b`，分支 `codex/p2-ask2b`，起点 `2910e59`（`codex/p2` 合入线 E 之后）。未提交、未推送。证据根 `D:\CCSwitch\claude\agent-tmp\p2ask2b\`。命令进程的工作目录是该目录下的 `cwd`，PATH 先加上 `C:\Program Files\nodejs` 和 `C:\Program Files\nodejs\node_global`，再用 `npm --prefix` 指向副本。日志只看结尾。

本节对照第 10 节接入。第 10 节到第 17 节的历史口径不改。终验报告和线 E 文档不改。

### 18.1 文件

| 文件 | 原因 |
| --- | --- |
| `app/src/capture/CaptureApp.tsx` | 写／问切换、共用一个输入框、挂 AskPanel、取消问答、截图按钮按模式隐藏 |
| `app/src/capture/logic.ts` | Tab、Enter、截图是否给出、读取中能否切到问。这些判断不进可恢复状态 |
| `app/src/capture/capture.css` | 问模式整条反色，高度封顶 720px，内部滚动 |
| `app/src/capture/ask/AskPanel.tsx` | 可隐藏自己的输入框；小窗收起时仍挂着，以便显式取消；把句柄交回小窗 |
| `app/src/capture/ask/ask.css` | 依据列表限高 360px、长标题换行、焦点环留在内边距里。接入小窗后这张表被窗口入口加载，11.5px 改为 12px、15px 改为 14px，以落进 v4 字号档 |
| `app/src/capture/ask/useAsk.ts` | 问答失败文案在人话转换之前按方法改写；可选把问题文字同步给小窗 |
| `app/src/capture/ask/useAskActions.ts` | 只有完成后状态为已完成才给撤销 |
| `app/src/lib/ipc-transport.ts` | 识别和问答共用 `createIpcTransport(signal)`；取消文案按方法区分；导出 `openCaptureItem` |
| `main/src/ipc.ts` | 缺请求编号时按方法说「问答」或「识别」；新通道 `capture:open-item` 只收 id |
| `main/src/preload.ts` | `openCaptureItem` 先在桥上丢掉非法 id |
| `main/src/main.ts` | 只在现有 `installIpc` 上增加 `focusCapturedItem`：主窗在则发送 `app:focus-item` |
| `main/src/main-raise.ts` | 追加 `openItemGuarded`。原有守卫行为不改 |
| `core/src/ask/timeline.ts` | 照片扫描先做 NFKC 并去掉零宽。结构模板和全开短路不改 |
| `app/test/ask-2b.test.tsx`、`app/test/ask-2b-logic.test.ts`、`main/test/ask-2b-ipc.test.ts`、`core/test/ask-2b.test.ts` | 本轮回归 |

没有改数据库结构、同步协议、`core/src/remote/`、线 B 的权限和撤回、`parse.ts`、提醒服务、调度和窗口源文件、`capture-service.ts`、`capture-ai-requests.ts`。没有改线 E 截图会话和 `interceptMainRaise` 的行为。

### 18.2 写／问

模式和问题文字只在小窗的 React 状态里。`s.text` 始终是写的原话，会按原来的路径保存。切到问时不复制原话，不调用识别取消，也不把问题送去 `capture.recognize`、`capture.saveState` 或 `items.createDrafts`。问只调用 `ask.run`。

只有一个 textarea。问的时候标签是「问 AI」，占位是「问点什么…」。AskPanel 在有桥时一直挂着；`visible` 为假时钩子照常跑，然后不画出自己的输入框。这样取消不依赖卸载。没有桥时不挂面板，渲染期也不抛错。

键盘。组词指 `isComposing`：输入法正在组词，或 keyCode 为 229。组件把这个结果传进下面两个函数，自己不再包一层。

| 焦点 | 按键 | 行为 |
| --- | --- | --- |
| 输入框，未组词 | Tab（无 Shift／Alt／Ctrl／Meta） | 在写和问之间切换，并阻止默认换焦。焦点留在框内，光标在当前模式文字末尾 |
| 输入框 | Shift+Tab | 不切换模式，向后走正常焦点顺序 |
| 输入框，未组词 | Enter | 写：识别。问：提交 `ask.run` |
| 输入框 | Shift+Enter | 两种模式都换行 |
| 输入框，组词中 | Tab、Enter | 不切换、不提交、不阻止默认 |
| 按钮或其他控件 | Tab | 走正常焦点顺序，不切换模式 |
| 按钮 | Enter | 激活该控件，不识别、不提交 |
| 任意，截图读取中 | Tab | 不切到问。问这个标签本身是禁用的 |
| 任意，截图读取中 | Enter、Alt | 沿用线 E：阻止默认后返回，不识别、不提交 |
| 任意 | Alt+1～3 | 只在写模式、还在输入阶段时选类型 |
| 任意，组词中 | Esc | 留给输入法取消组词。面板不拦截这一下 |
| 问，正在想 | Esc | 只取消问答，留在问，不收起小窗 |
| 问，不在想 | Esc 或面板关闭 | 收起小窗，并取消问答 |
| 写 | Esc | 读取中取消截图；草稿返回修改；否则收起，字留着 |

切换离开问、收起、关闭面板、小窗失焦，都只取消在途问答，不取消在途识别。识别仍由原来的组词和改字路径取消。窗口销毁、导航、渲染进程消失仍由既有可信窗口逻辑取消该窗的全部方法；这一条没有改。`capture.hide` 本身仍然不取消识别。

截图按钮在问模式、问答进行中、或截图能力不可用时隐藏，不是禁用。理由：截图读出的字会写进写的输入框并开始识别，禁用的按钮仍像是可以捕获。点击入口再挡一次非写模式和正在想。截图读取中不能切到问。读取阶段的焦点归还和 `setFocusSeq` 不改。

窗口高度不改 `capture-service` 的工作区封顶，也不用视口高度把观察器锁死。`.qc.mode-ask` 最高 720px，超出部分在内部滚。整条用按钮色反色；选中的「问」用对比色块。回答卡片保持普通主题。`.ask-sources` 最高 360px，10 条依据和 60 行退路在里面滚。长标题换行，不用省略号。依据里的焦点环内缩 1px，避免被裁切。窄窗口仍允许行内换行。这些是样式和源码断言，不是桌面上量过的小窗高度。

### 18.3 传输

识别和问答都走 `createIpcTransport(signal)`。缺请求编号时，`ask.run` 说「问答请求编号不合格」，其他方法仍说「识别请求编号不合格」。传输层取消同样按方法说「问答已取消」或「识别已取消」。界面上的 `askFailureText` 在通用「不合格」人话之前，把这两种识别用语收成问答用语，所以问答失败不会再出现「识别请求编号不合格」。按窗口加方法登记在途请求的 2a 行为没有改。2bM1 覆盖识别和问答同时在途、取消一个不影响另一个。

### 18.4 打开事项

主窗已经听 `app:focus-item`。提醒用的定位没有截图守卫，测试锁着那条路径，所以没有复用它。新增窄通道 `capture:open-item`，参数只有 id。桥和主进程都要求字符串、长度 1～128，并拒绝空白和控制字符；对象载荷在主进程直接丢掉。合法 id 才调用 `openItemGuarded`：先走 `showMainWindow()`，框选中不唤起主窗、不发送定位，只把焦点还给框选窗。主进程回调把 id 发给主窗。小窗收起和关闭走上面的取消流程。

### 18.5 完成和撤销

主窗已有的完成撤销是再调一次 `items.toggleDone`，不带 AI 信封。小窗在有桥时注入这个 `undoDone`。只有结果状态为已完成才出现撤销；重复事项的「已完成一次」不再切一次，也不给撤销。没注入 `undoDone` 的面板仍然没有撤销按钮。加进今天仍是 `items.batch` 的 myDay 操作加 AI 信封，撤销走 `ai.undo`。线 B 的权限和撤回不改。

### 18.6 排序

D1 的建议池排序在 `capPool`，是私有函数，最多 60 条，并列用原来的序号。问答排序是 `askComparator`，最多 60 条，并列用 id，逾期和 7 天内都不含记录和已完成。两套并列规则已经分别测过。导出或合成一个函数会改掉其中一边，所以继续各用各的，保持逾期、7 天内、重要、最近更新这套规则。

### 18.7 N-I1 残留

能收紧的已经收紧，方向是少发。照片扫描先 NFKC，再去掉 U+200B、U+200C、U+200D、U+FEFF、U+2060，然后用原来的照片和路径规则。全开也拒绝全角 `photo`、夹零宽的 `photo`、夹零宽的「照片」加全角盘符，以及全角盘符路径。全角冒号的「见 C：」经 NFKC 会变成半角盘符形式，全开时也会被丢掉；这是可接受的少发，由 2bC1 锁住。

交给设计方、本轮不改的：

- 标题、步骤、备注三个开关都开时，认不出的自由正文仍然放行。这是现有测试要求的行为。任一正文开关关闭时，对不上结构模板的内容已经不发。
- 没有扩展名的 `/vault/S`、`//nas/share/S` 不当照片。若把斜杠路径一律当照片，「3/4」这类普通分数会被误杀。
- 不另加 heif、bmp 等扩展名。
- abort 监听器自己抛错仍按 Node 的未捕获异常传播。取消一个还不存在的编号，不挡住以后的请求。这两条是复验 2 记下的运行时边界。

### 18.8 红、绿和变异

先写测试再实现。`red-renderer.txt`：18 失败、2 通过（同时在途、按钮上的 Tab 当时已经是绿的）。`red-core.txt`：全角和零宽照片当时仍会外发，普通分数和无扩展名路径当时已经通过。实现后 `green-renderer-1.txt` 为 20／20，`green-core-1.txt` 为 3／3。字号和 lint 修正后再跑 `green-renderer-2.txt`（含字号档）21／21，`green-core-2.txt` 3／3。既有小窗回归 `regression.txt`：6 个文件、129 项通过。

四项变异都在对应业务断言上失败，退出码 1，然后按原字节恢复。日志在 `mut-1-no-cancel.txt`、`mut-2-ask-wording.txt`、`mut-3-bypass-guard.txt`、`mut-4-composing-tab.txt`，汇总 `mut-summary.txt`。

| 临时破坏 | 变红的测试 |
| --- | --- |
| 离开问时不取消问答 | 2bU2 |
| 删掉问答失败的专用改写，使识别用语漏出去 | 2bU8、2bU9 |
| 框选中仍把事项定位发给主窗 | 2bM3 |
| 组词时 Tab 仍切换模式 | 2bL1、2bU4 |

后面的字号、id 校验写法和面板句柄传递没有碰到这四个判断点。

### 18.9 门槛

| 检查 | 结果 | 日志 |
| --- | --- | --- |
| typecheck | 退出 0；架构边界通过，四份 tsconfig 无错误 | `typecheck.log` |
| test | 退出 0；core 2340／2340，renderer／main 1500／1500，99 个文件 | `test.log` |
| lint | 退出 0；错误 0，警告 64，不超过 65。本轮没有去改原有警告 | `lint.log` |
| 新测试连续 30 轮 | 30／30。每轮 renderer 20 项加 core 3 项 | `repeat.log`、`repeat-summary.json`、`repeat-01.log`～`repeat-30.log` |
| docs:check | 退出 0；223 份 Markdown，849 条本地链接，断链 0 | `docs.log` |
| git diff --check | 退出 0 | `diff-check.log` |

### 18.10 待验

本轮没有把窗口显示到桌面，没有截真实屏幕，没有模拟键鼠，没有启动 dev、`electron.exe` 或打包产物。`capturePage` 需要 Electron 宿主，和「不起 electron.exe」冲突，所以下面这些没有当成本轮已通过：

- 真实小窗的系统焦点、焦点环是否被透明外沿裁切。
- 真实输入法组词。组件测试只覆盖 `isComposing` 和 keyCode 229。
- 透明圆角外沿有没有底色。
- 桌面上的小窗高度。样式上限是 720px 和依据区 360px，主进程仍按工作区封顶；没有上屏测量 10 条依据和 60 行退路。
- 两种尺寸（1440×900、1024×640）、两种主题（纸色、暖墨），以及问的六种状态：输入前、结论和依据、没找到、也查之后、普通搜索、失败。旧图里的「正在想」也没有按当前小窗重拍。
- 独立验收。本节是实施方自测。

## 19. 2b 返工 r1

日期：2026-10-05。设计方初验：主窗收在托盘里时，小窗点一条事项会新建主窗。页面还在加载，`focusCapturedItem` 立刻 `webContents.send('app:focus-item')`，消息丢掉，打开后不定位。这条延迟路径执行时也没有再查截图守卫。第 18 节的其余结论保持原记录。本轮没有回退已落地的 2b 改动。证据仍在 `D:\CCSwitch\claude\agent-tmp\p2ask2b\`，新日志用 `r1` 后缀，不覆盖第 18.9 节引用的文件。

### 19.1 改法

`main-raise.ts` 抽出 `scheduleMainPlacement`，给「看没回应的提醒」和「小窗打开事项」共用。窗口还在 `isLoading()` 时挂 `did-finish-load`，回调里先 `interceptMainRaise()`，被拦住就返回；否则在窗口还在时调用传入的定位函数。已经加载完则马上走同一段。

`handleOpenUnanswered` 的顺序没改：`showMainWindow()` 失败就返回，不读标记、也不清除；成功后先 `unansweredIds()` 再 `window()`，然后交给上面的函数；函数返回前仍然 `clearUnanswered()`。加载中清除的仍是点下去那一刻的标记。

小窗仍先走 `openItemGuarded`，框选中不唤起、不进入回调。回调改为 `focusCapturedItemWhenReady(mainWindow(), id, focusItem)`。`focusItem` 是 `reminder-scheduler.ts` 里现成的函数，本轮没有改那个文件，也没有再写一份 `send`。回调不再次调用 `showMainWindow()`，避免页面还在加载时多唤起一次。真正定位时仍由 `focusItem` 做 `show`、`focus` 和 `send`。加载期间才开始框选的，完成时被守卫拦住，不会走到 `focusItem`。

第 18.4 节说主进程回调当时就把 id 发给主窗。主窗还在加载时，这句话从这一节起不再成立：要等 `did-finish-load`，并且执行时再查一次守卫。

### 19.2 测试

新文件 `main/test/ask-2b-r1.test.ts`，五条。先写测试再改实现。`red-r1.txt`：5 失败，退出码 1。实现后 `green-r1-targeted.txt`：本文件加上未答延迟、托盘唤起和 2bM3，4 个文件 26 项通过。

| 测试 | 锁住的行为 |
| --- | --- |
| 主窗正在加载 | 返回时只有 present 和 `once:did-finish-load`，定位在事件之后 |
| 加载期间开始框选 | 完成后不定位、不再 present，只 refocus 一次 |
| 主窗已加载完 | 立刻定位，不挂完成事件 |
| 框选中直接调用 | 打开路径不唤起、不定位；已加载窗口直接调用定位时同样被守卫拦住 |
| 小窗路径不直接 send | `main.ts` 回调含 `focusCapturedItemWhenReady` 和 `focusItem`，不含 `app:focus-item` 或 `.send(`。共用函数本身也不 send |

变异：把 `main.ts` 这处改回 `webContents.send('app:focus-item', id)`。新测试文件变红，失败标题是 `2b-r1 小窗路径复用 focusItem，不直接 send`，另外四条仍绿。退出码 1。随后按原字节写回。SHA256 前后都是 `ec5900cd737eb9a1d128015475bf18c3e750b7abe43158a9f93a0a4878027100`，字节一致。日志 `mut-r1-direct-send.txt`。

新测试连跑 30 次，30／30，每轮 5 项通过。日志 `repeat-r1.log`、`repeat-r1-summary.json`、`repeat-r1-01.log`～`repeat-r1-30.log`。

### 19.3 门槛

| 检查 | 结果 | 日志 |
| --- | --- | --- |
| typecheck | 退出 0；架构边界通过，四份 tsconfig 无错误 | `typecheck-r1.log` |
| test | 退出 0；core 2340／2340，renderer／main 1505／1505，100 个文件 | `test-r1.log` |
| lint | 退出 0；错误 0，警告 64，不超过 65 | `lint-r1.log` |
| 新测试连续 30 轮 | 30／30，每轮 5 项 | `repeat-r1.log` |
| docs:check | 退出 0；223 份 Markdown，849 条本地链接，断链 0 | `docs-r1.log` |
| git diff --check | 退出 0 | `diff-check-r1.log` |

docs 与 `git diff --check` 在本节写入后再跑了一次，上面两行对的是这次结果。

### 19.4 待验

本轮没有把窗口显示到桌面，没有截真实屏幕，没有模拟键鼠，没有启动 dev、`electron.exe` 或打包产物。主窗刚建出来后是否真的滚到那一条，没有在 Electron 里看过。第 18.10 节列出的实机项仍然待验。

## 20. 2b-m1 修正

日期：2026-10-05。副本 `D:\CCSwitch\claude\site-windows-todo-p2`，分支 `codex/p2`，HEAD `c5bf0f2`。未提交、未推送。2b 终验的次要问题：问模式顶栏的外扩焦点圈用 `--ink`，外壳用 `--btn`，纸色和暖墨里这两个令牌同色，圈画在外壳上看不见。证据根 `D:\CCSwitch\claude\agent-tmp\p2-m1\`。命令进程的工作目录是该目录下的 `cwd`，PATH 先加上 `C:\Program Files\nodejs` 和 `C:\Program Files\nodejs\node_global`，再用 `npm --prefix` 指向副本。日志只看结尾。

### 20.1 改法

`app/src/capture/capture.css` 只加一条。`.qc.mode-ask .qc-h :focus-visible` 的圈改成 `2px solid var(--btnfg)`，外扩仍是 2px。`--btnfg` 是反色外壳上的前景色：纸色 `#fefdfb`，暖墨 `#1c1a17`，都和外壳的 `--btn` 不同。选择器只覆盖顶栏。写模式仍走原来的 `.qc :focus-visible`，颜色仍是 `var(--ink)`。回答卡片和依据区的焦点规则没有改。

### 20.2 测试

新文件 `app/test/ask-2b-m1.test.ts`。做法与 2b 终验的 REV-STYLE 相同：从 `tokens.css` 取纸色第 1 处、暖墨第 2 处的颜色，替换进真实的 `capture.css` 和 `ask.css`，把 `:focus-visible` 换成属性选择器，再用 `getComputedStyle` 比较。jsdom 不展开自定义属性，也不命中 `:focus-visible`。

先写测试再改样式。`red-m1.log`：纸色焦点圈 `#28251f` 与外壳 `rgb(40, 37, 31)` 同色，暖墨 `#ece6db` 与 `rgb(236, 230, 219)` 同色，2 项失败，退出码 1。改完后 `green-m1.log` 为 2／2。

断言锁住这些结果：两个主题下，问模式顶栏焦点圈展开后等于 `--btnfg`，并且不等于外壳背景；圈仍是 2px、外扩 2px。写模式焦点圈仍是 `2px solid` 加上展开后的 `--ink`，源规则仍是 `var(--ink)`。回答卡片的焦点外扩仍是 3px，颜色不是 `--btnfg`。依据区外扩仍是 1px。

变异：删掉这条新规则。`mut-m1.log` 里两个主题再次因同色失败，退出码 1。随后按变异前的字节写回 `capture.css`。SHA256 前后都是 `D4682AD9F517EC77B995305B87D4CE240EB99DCB2FDEF72C53675376B2857AC2`。

新测试连跑 30 次，30／30，每轮 2 项。日志 `repeat.log`、`repeat-summary.json`、`repeat-01.log`～`repeat-30.log`。

### 20.3 门槛

| 检查 | 结果 | 日志 |
| --- | --- | --- |
| typecheck | 退出 0；架构边界通过，四份 tsconfig 无错误 | `typecheck.log` |
| test | 退出 0；core 2340／2340，renderer／main 1507／1507，101 个文件 | `test.log` |
| lint | 退出 0；错误 0，警告 64，不超过 65 | `lint.log` |
| 新测试连续 30 轮 | 30／30，每轮 2 项 | `repeat.log` |
| docs:check | 退出 0；223 份 Markdown，849 条本地链接，断链 0 | `docs.log` |
| git diff --check | 退出 0 | `diff-check.log` |

docs 与 `git diff --check` 在本节写入后再跑了一次，上面两行对的是这次结果。

### 20.4 待验

本轮没有把窗口显示到桌面，没有截真实屏幕，没有模拟键鼠，没有启动 dev、`electron.exe` 或打包产物。问模式顶栏焦点圈的桌面像素仍待上屏验证。
