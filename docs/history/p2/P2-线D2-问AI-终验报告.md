# P2 · 线 D2 · 问 AI（第一阶段）· 终验报告

- 终验方：独立 Opus 5.5（只审不改产品代码、测试和已有文档；本文件是唯一新增）
- 副本：`D:\CCSwitch\claude\site-windows-todo-p2ask`，分支 `codex/p2-ask`，基线 `83b6705`，改动未提交
- 依据：任务单 `devin-jobs\p2ask.md`、续做单 `p2ask-cont.md`、`标准自检清单.md`；交付说明 `P2-线D2-问AI-交付说明.md`；设计稿 `05-找回与问答.html`；线 B 交付说明第 6 节
- 证据：`D:\CCSwitch\claude\agent-tmp\p2ask\opus\`（门槛日志、探针源码与输出、变异记录、哈希快照）
- 日期：2026-10-04

标注约定：**[实测]** = 本次自己跑过命令、测试、探针，或逐张看过截图；**[静态]** = 读代码推断，没有单独跑。

本阶段按设计不接进随手记小窗，没接不算缺陷。

---

## 结论：不通过

大部分做得扎实：两步走的骨架、查询逐字段校验、本机查库共用普通搜索的命中判定、依据校验、0 条不发第二步、没配好时一个请求都不发、`ask.run` 的权限（local-only、read、无 AI 标记）、主进程取消通道和 requestId 校验，都实测确认过。四项门槛全部通过。要求的 5 个变异，有 4 个被测试抓到；另外 18 个变异也都被抓到。

不通过的原因在最重要的「外发内容」一项：

1. **阻断 B1**：关掉「备注」、开着「时间线」时，备注原文会经时间线「备注改为 …」发出去。有关键词、无关键词两条路径都会发。[实测]
2. **阻断 B2**：「第二步发出关掉的字段」这个变异，只有「标题」被测试抓到。把步骤、备注、时间线三个开关的判断删掉，测试照样全过（变异 M03、M04 存活）。当前代码对这三个开关的处理是对的（探针 P02 实测），缺的是守护测试。任务单明确要求逐个开关断言请求体。[实测]

另有 4 个重要问题，其中「完成」会让重复待办直接结束整个系列，第二阶段接入前必须修。

---

## 一、问题清单

### 阻断

**B1 关掉备注后，备注原文经时间线外发** [实测]

- 位置：`core/src/ask/answer.ts:35-44`（时间线片段与「最近 3 条时间线」原样外发）；根源在 `core/src/domain/item.ts:409`：改备注时写入的时间线是 `备注改为 <备注全文>`。
- 复现：探针 `opus/probes/core-probe.test.mts` 的 P04。内容范围设为 `{title:true, steps:true, note:false, timeline:true}`（默认四项全开，用户为了保护备注会单独关掉它），对一条事项调用 `svc.patch(id,{note:'闭水报告业主要求保密的备注全文X'})`，然后问「闭水」：
  - 有关键词：第二步请求体 `timeline:[{"content":"备注改为 闭水报告业主要求保密的备注全文X"}]`；
  - 无关键词：请求体同样带出整句。
  - 日志：`opus/probe-core.log` 中 `[P04] keyword-path leak= true  no-keyword-path leak= true`。
- 为什么是阻断：任务单写的是「标题、步骤、备注、时间线，关了的不发」，审查要求把这一项列为数据安全最重要的一条。实施方注意到了同类问题（D219 防的是标题经「创建」时间线泄露，但「创建」那条的内容本来就只有「创建」两个字），备注这条没有覆盖。
- 建议修法：在 `askPayload` 统一过滤时间线内容。`note` 关闭时，`action==='note'` 且内容含「备注改为」的条目，要么去掉这一段，要么整条不发；关键词命中的时间线片段走同一个过滤函数。再补一条测试：note 关、timeline 开，请求体里不得出现备注原文。照片类时间线见 I2，一起处理。是否顺带收紧其他「X改为 …」，见拍板事项 D1。

**B2 步骤／备注／时间线开关没有测试守护** [实测]

- 位置：`core/test/ask.test.ts` 的 D206（只关了标题）、D207 第二段（四项全关，但走的是有关键词路径，事项在步骤、备注、时间线里都没有命中）、D218（同样只有标题命中）。
- 复现：`opus/probes/mutate.mjs` 的两个变异：
  - M03：把 `if (allowed && parts.length)` 改成 `if (parts.length)`，三个开关在有关键词路径上全部失效，106 项相关测试全过；
  - M04：把 `else if (scope.timeline)` 改成 `else if (true)`，无关键词路径无视时间线开关，同样全过。
  - 日志：`opus/mutation-runs/M03.log`、`M04.log`。
- 说明：交付说明第 7 节称 D207「各内容开关独立生效」，这个说法超出了测试实际覆盖的范围。
- 建议修法：仿照探针 P02，构造一条五处都命中、同时各带未命中秘密的事项。四个开关逐个关闭，分别断言：被关的键不出现、被关类别的命中片段也不出现、开着的类别只有命中片段。无关键词路径再补一条：timeline 关闭时没有 `timeline` 键。

### 重要

**I1 「完成」用 `items.setStatus DONE`，重复待办会被直接闭环，系列就此结束** [实测]

- 位置：`app/src/capture/ask/useAskActions.ts:22`。主窗口点圆圈走的是 `items.toggleDone`（`app/src/lib/queries.ts:337`）。
- 复现：探针 `opus/probes/repeat-done-probe.test.mts`，日志 `opus/probe-repeat.log`。同样是每周重复的待办：
  - `setStatus` 之后：`status:DONE`，截止日不动，时间线写「闭环」，同步会发 close；
  - `toggleDone` 之后：`status:OPEN`，截止日推到下一周，时间线写「完成一次，下次 2026-02-09」。
- 影响：任务单要求「调用现有的完成方法」。在问答卡片里点「完成」，重复待办会就此结束，不再生成下一次，同步也发 `close` 事件（`core/src/domain/item.ts:162-168`）。撤销要靠宿主传入 `undoDone`，第一阶段没有接。本阶段没接入界面，眼下没有用户受影响，但第二阶段接入前必须修。
- 建议修法：改用 `items.toggleDone {id}`，仍不带信封。按钮只对未完成的事项启用，这个条件不变。补一条测试，断言方法名和参数。

**I2 无关键词路径把 `append_photo` 时间线原文发出去** [探针实测；真实库里有没有这类行属静态推断]

- 位置：`core/src/ask/answer.ts:42`，最近 3 条时间线不分动作类型、原样发 `content`。
- 复现：探针 P05。插入一条 `action='append_photo'`、内容为照片路径的时间线，问一个无关键词的问题，请求体里出现了路径（`[P05] append_photo content sent= true`）。有关键词时，只要路径里含关键词，也会作为时间线片段发出。
- 来源：现行代码已经不写 `append_photo`，但它仍在 `TimelineAction` 类型和 `core/schema/001-init.sql:98` 里；导入脚本 `core/import/import.mjs:253-259` 把旧库时间线的 action 和 content 原样复制过来。所以正式库里可能有这类行，内容是什么本次没有核实（禁止打开正式库）。
- 建议修法：外发时间线时排除 `append_photo`，或者把内容替换成「追加照片」；补一条测试。交付说明里「照片永远不发路径」的表述，要等修完才成立。

**I3 用户改用普通搜索后，点「也查另一边」会回到 AI 两步** [实测]

- 位置：`app/src/capture/ask/AskPanel.tsx:48`，`onExpand={() => { void ask.run(true) }}` 没有带上当前的 `searchOnly`。
- 复现：渲染端探针 R1（运行时临时放进 `app/test/`，跑完已删除）。调用顺序是：先问（`searchOnly:false`），点「改用普通搜索」（`searchOnly:true`），再点卡片头部「也查日常」，这一次又是 `searchOnly:false`，于是两边的事项都发给 AI。日志 `opus/probe-renderer-out.txt`。
- 建议修法：在普通搜索结果（`searchReason==='user-choice'`）上扩大范围时，带上 `searchOnly:true`。是否这样定，见拍板事项 D6。

**I4 交付第 4 项（演示夹具）已不能复现，截图早于最终源码** [文件时间与目录核对为实测，影响属静态推断]

- `app/test/fixtures/ask-demo.tsx` 只剩一个 TSX：没有 HTML 入口，也没有启动器、预载和假服务（按续做单删掉了）。现在既跑不起来，也没有任何地方引用它，是孤立代码。
- 28 张截图的时间在 06:17–06:23；`AnswerCard.tsx` 在 06:31、`query.ts` 在 06:39 还改过。所以截图不能代表最终界面。交付说明已经如实写明「最后源码未重拍」。
- 建议：要么删掉这个孤立夹具，要么补一个隐藏窗口（`show:false` 加 `capturePage`）的截图脚本，再按最终源码重拍。见 D4。

### 次要

- **m1 关键词字段不合格时，会把与问题无关的最多 60 条事项发出去** [实测，P07／P08]：`checkedQuery` 遇到不合格的 `keywords`（比如 6 个词），默认值是 `[]`，于是按「无关键词」列出全部事项。另外，只要 `domain` 合法就算「结构合格」，可 `domain` 本来就会被忽略。结果是：AI 一回坏的关键词，第二步就发出最多 60 条标题和最近时间线（探针：70 条无关事项，发出 60 条）。这符合「字段不合格用默认值」的字面要求，但比退回用原话搜外发得多。见 D2。
- **m2 同一个窗口里，`ask.run` 会中止在途的 `capture.recognize`** [实测，IPC 探针 I2]：`main/src/capture-ai-requests.ts:8` 按窗口保留一个在途请求，不区分方法。第二阶段两者同在小窗，用户在「问」里一回车，「记」那边正在跑的识别就被取消了。见 D3。
- **m3 `ask.run` 必须带 requestId** [静态]：普通 `client.request` 不带 requestId，没有取消信号的 transport 调 `ask.run`，会被主进程以「识别请求编号不合格」拒绝（`main/src/ipc.ts:160`）。提示文字里写的是「识别」，不是「问答」。第二阶段要统一用 `createIpcTransport(signal)`。
- **m4 0 条时的底部文字** [实测截图]：写的是「未向回答模型发送事项」，没有说明问题原话已经发给了第一步的模型，也没有写服务商。见 D5。
- **m5 非 AI 的错误也显示成「AI 没用上：…」** [静态]：`useAsk.ts:36` 把 `ask.run` 的所有异常（比如库错误、BAD_PARAMS）都归到 AI 头上。
- **m6 广播刷新遇到已删除的事项会整体失败** [静态]：`useAsk.ts:49` 用 `Promise.all` 逐条 `items.get`，其中一条已删除，整批就失败，卡片停在旧列表，按钮仍可点，点了报错。
- **m7 界面细节** [实测截图]：输入框露出 `resize` 拖把手；扩大到「日常＋工程」后，提示行仍写「AI 只查当前范围」；1024 宽「也查之后」那张出现纵向滚动条。
- **m8 `package.json` 新增 `test:ask`、`test:ask:core` 两个脚本** [静态]：无害，但这个文件几条线都可能改，合并时留意冲突。
- **m9 第二步 schema 在 OpenAI strict 模式下带了 `maxLength`／`maxItems`** [静态]：`ANSWER_SCHEMA` 满足 strict 的条件，会以 `strict:true` 发出。如果服务端不认这两个关键字，接口层会先吃一次 400，再降级为提示词（`core/src/ai/complete.ts` 已有这条退路），结果仍然正确，只是每次多一个请求。未接真实服务，属待验证。

---

## 二、需要设计方拍板的事项

- **D1 时间线外发口径**：时间线里会混进其他类别的内容（「备注改为 …」、旧的照片条目，以及「截止改为」「业务日改为」这类结构值）。建议的规则是：被关闭的类别不得经时间线带出，照片条目永远不发。请确认：按动作和前缀过滤，还是更保守，只发 `create`／`status`／`due`／`delay` 这几类动作？
- **D2 `keywords` 字段不合格时退到哪**：现在是 `[]`，也就是按条件列出、最多发 60 条。另一种做法是退回用原话当关键词搜，外发更少。另外，只有 `domain` 合法、而它又会被忽略时，算不算「结构合格」？
- **D3 同一窗口的识别和问答是否互相中止**：现在新请求会中止同窗的任何在途请求。第二阶段要不要按方法分开登记？
- **D4 演示夹具去留**：删掉孤立的 `ask-demo.tsx`，还是补隐藏窗口截图脚本、按最终源码重拍？
- **D5 0 条时底部要不要注明「问题已发给 {服务商}·{模型}」**。
- **D6 用户选了普通搜索之后，「也查另一边」应该继续普通搜索（推荐），还是回到问 AI**。

---

## 三、逐项核对

| # | 审查点 | 结果 |
|---|---|---|
| 1 | 第一步请求体没有任何事项 | 通过 [实测 P01；变异 M01 被 D201、D214 抓到]。请求体只有 question、today、weekday、side、categories 五个键；扩大范围时 side 为「全部」。 |
| 1 | 第二步按 `contentScope()` 发 | 代码对四个开关各自的处理正确 [实测 P02-title/steps/note/timeline、P03]；照片和标签永不作为字段发出 [实测，M23 被抓到]。**但时间线会带出被关掉的备注（B1），照片条目会经时间线发出（I2）；步骤、备注、时间线开关没有测试守护（B2）**。 |
| 1 | 0 条不发第二步 | 通过 [实测 P06，含第一步失败也是 0 条的情形；M06 被 D205 抓到] |
| 2 | 查询逐字段校验，不合格用默认值 | 通过 [实测 P07]：AI 改了范围会改回当前这边（M09 被抓到），日期 400 天放行、401 天拒绝（M10 被抓到），关键词超过 5 个或超过 20 字整字段丢弃（M11 被抓到），整个结构不合格退回用原话搜。坏关键词时的取舍见 m1、D2。 |
| 3 | 和普通搜索共用命中判定 | 通过：有关键词时直接调 `ItemService.search`，即 `searchItems`，命中判定是 `itemHits`；`askHitMatcher === itemHits` [实测 P09；M12 换成「只搜标题」被 D206、D210、D219 抓到] |
| 3 | 最多 60 条、排序、越界 | 通过 [实测 P09]：上限 60；默认按逾期、7 天内截止、重要、最近更新排序；记录和已完成的事项不算逾期；指定排序字段时，空值靠后（这一点是读代码得出，属静态）；不会查出另一边（AI 说 all 也会被改回）；已删除的事项物理删除，查不出来。 |
| 4 | 依据校验与截断 | 通过 [实测 P10；M05、M14、M19 被抓到]：集合外的 id（包括本机存在但没发出去的）一律丢掉；全部丢掉或 `notFound` 为真时，结论清空；理由截到 40 个码点、结论截到 200 个码点、依据最多 10 条。 |
| 5 | 「加进今天」带信封，一次点击一个 opId，toast 撤销调 `ai.undo` | 通过 [实测 R3；M07 被 D2U03 抓到] |
| 5 | 「完成」不带信封，toast 里没有「AI」 | 通过 [实测 R2；M08 被抓到]；**但用错了方法（I1）** |
| 5 | 「打开」不写库 | 通过 [静态：只调注入的 `onOpenItem`] |
| 5 | 线 B 的 AI 写入白名单没有扩大 | 通过 [实测 P12]：带 `ai` 标记的方法仍是原来的 9 个，写入只有 `items.batch`、`items.createDrafts`、`items.patch`、`items.setPlanDate`；`ai-guard` 测试通过；M16 给 `ask.run` 加 AI 标记，被 ai-guard 和 D213 抓到。 |
| 6 | `ask.run`：local-only、read、无 AI 标记，远程调用被拒 | 通过 [实测 P12；M15 被 D213 和 rpc.test 抓到]；远程调用和带信封的调用都会被拒。 |
| 6 | IPC 取消、requestId 校验、每窗一个在途请求 | 通过 [实测 IPC 探针 I1、I3、I4；M17 被 D2M01、D2M02 抓到，M18 被 D2U08 抓到；D215 断言真实 HTTP 连接已断开]。同窗第二个请求会中止第一个；别的窗口拿同一个 id 取消不了；requestId 缺失、为空、超过 128 字或不是字符串，一律拒绝，不派发。跨方法互相中止见 m2。 |
| 6 | `rpc.ts` 的 dispatch、`core/src/ai/` 没有改动 | 通过 [实测 git diff：`rpc.ts` 只加了 import 和一行展开；`core/src/ai/` 没有 diff] |
| 7 | 退路与失败 | 通过 [实测 P11；M13、M20 被抓到]：fast 或 deep 任一没配好，或网关不存在时，0 个请求；第一步失败时用原话搜，再走第二步；第二步失败时保留列表并给出原因。 |
| 8 | 界面对照 05 稿 | 28 张截图逐张看过 [实测]：外壳整块反色、卡片用正常色，结论、依据、三个按钮、没找到时的三条路、普通搜索、失败灰字、正在想，这几种状态都有，浅色和深色都可辨。与稿子的差异（外壳输入行、依据前用类型图标而不是序号）属于第一阶段独立组件或任务单的规定，第二阶段接入时以小窗为准。截图早于最终源码（I4）；细节见 m7。 |
| 8 | 底部文字按实际发出的内容生成 | 通过 [实测 P02 的 categories 随开关变化；D2U01、D2U06] |
| 11 | 范围 | 通过 [实测 git diff]：E 线的随手记文件、D1 的文件、`core/schema`、`core/src/remote`、`core/src/sync` 都没有 diff；`ipc.ts` 只加了最小分支并在交付说明里单列。`app/test/fixtures/` 只留了一个孤立 TSX（I4）。 |

---

## 四、门槛复跑 [实测]

进程工作目录 `agent-tmp\p2ask\opus\cwd`，用 `npm --prefix <副本>` 调脚本，日志只看结尾。

| 门槛 | 结果 | 日志（`opus\` 下） |
|---|---|---|
| typecheck | 退出码 0，边界检查和四份 tsconfig 都通过 | `gate-typecheck.log` |
| test | 退出码 0；core 1102／1102；renderer 与 main 1220／1220，70 个文件 | `gate-test.log` |
| lint | 退出码 0；0 错误、63 警告；新文件 0 警告 | `gate-lint.log` |
| docs:check | 退出码 0；断链 0。写完本报告后复跑：216 个 Markdown 文件、825 个本地链接、断链 0 | `gate-docs-check.log`、`gate-docs-check-after-report.log` |
| `git diff --check` | 退出码 0（只有 LF/CRLF 提示） | `gate-diff-check.log` |
| 新测试抽查连跑 | `npm run test:ask` 连跑 10 次全部通过（core 23 项，renderer/main 14 项） | `repeat-summary.txt`、`repeat-01..10.log` |

---

## 五、变异测试 [实测]

脚本 `opus/probes/mutate.mjs`：每次只改一处，备份到 `opus/backup/`，跑相关测试（core 跑 ask、ask-contract、rpc、ai-guard；渲染端跑 ask.test.tsx、ask-ipc.test.ts），跑完从备份恢复并核对 SHA256。23 个变异全部恢复成功。明细见 `mutation-summary-M01-M20.json`、`mutation-summary-M21-M23.json`、`mutation-runs/`。

| 编号 | 变异 | 是否被抓到 | 抓到它的测试 |
|---|---|---|---|
| M01 | 第一步带上事项 | 是 | D201、D214 |
| M02 | 第二步无视标题开关 | 是 | D206、D207、D214、D218、D219 |
| **M03** | **第二步无视步骤、备注、时间线开关** | **否** | —（B2） |
| **M04** | **无关键词路径无视时间线开关** | **否** | —（B2） |
| M05 | 依据 id 不校验 | 是 | D208、D216 |
| M06 | 0 条仍发第二步 | 是 | D205 |
| M07 | 「加进今天」不带信封 | 是 | D2U03 |
| M08 | 「完成」带上 AI 信封 | 是 | D2U03 |
| M09 | 采纳 AI 给的范围 | 是 | D202、D203、D205、D220 |
| M10 | 日期跨度放宽到 4000 天 | 是 | D204 |
| M11 | 关键词上限放宽到 50 | 是 | D202 |
| M12 | 查库另写一份只搜标题的命中判定 | 是 | D206、D210、D219 |
| M13 | 没配好也发请求 | 是 | D211、D218 |
| M14 | 理由不截到 40 字 | 是 | D208 |
| M15 | `ask.run` 放开远程 | 是 | D213、rpc.test 权限清单 |
| M16 | `ask.run` 加 AI 标记 | 是 | ai-guard、D213 |
| M17 | 主进程不把 `ask.run` 纳入取消 | 是 | D2M01、D2M02 |
| M18 | 渲染端不对 `ask.run` 发取消 | 是 | D2U08 |
| M19 | 依据不截到 10 条 | 是 | D216 |
| M20 | 第二步失败后不保留事项 | 是 | D211 |
| M21 | 命中时发整段备注和全部步骤 | 是 | D206 |
| M22 | 无关键词时发 5 条时间线 | 是 | D207 |
| M23 | 结构字段带上照片 | 是 | D206、D207 |

审查要求的 5 个变异里，「第二步带上事项」「依据 id 不校验」「0 条仍发第二步」「加进今天不带信封」这 4 个都被抓到。「第二步发出关掉的字段」只有标题这一种被抓到，步骤、备注、时间线三种都没被抓到。

---

## 六、探针清单（源码都在 `opus\probes\`）

| 探针 | 内容 | 结果 |
|---|---|---|
| `core-probe.test.mts` P01–P12 | 两步请求体、四个开关逐个关闭、全关、时间线串带、照片条目、0 条、查询校验、坏关键词时的外发量、范围、删除、上限、排序、依据、退路、RPC 权限、AI 白名单 | 15／15 通过；P04、P05、P08 打出的是问题证据（`probe-core.log`） |
| `repeat-done-probe.test.mts` Q1 | 重复待办：`setStatus` 与 `toggleDone` 对比 | 证实 I1（`probe-repeat.log`） |
| `zz-opus-probe.test.tsx` R1–R3 | 普通搜索后再扩大范围、「完成」不带信封、opId 与撤销 | 3／3 通过；R1 证实 I3（`probe-renderer.log`、`probe-renderer-out.txt`） |
| `zz-opus-ipc-probe.test.ts` I1–I4 | 同窗、跨窗、错 id 取消；跨方法中止；requestId 边界；不可信来源 | 4／4 通过；I2 证实 m2（`probe-ipc.log`、`probe-ipc-out.txt`） |

两个 vitest 探针运行时临时复制进副本的 `app/test/`、`main/test/`，跑完立即删除；core 探针直接从证据目录用绝对路径引入。

---

## 七、隔离与完整性 [实测]

- 没有起 Electron、dev、打包产物或任何窗口，没有截屏、没有模拟键鼠；结束时 electron 进程数为 0。
- 没有打开或复制 `%APPDATA%\工程记录\`、`%APPDATA%\工程记录-dev\`；没有连同步或 WebDAV；没有调用任何真实 AI，也没有找 key。所有探针都用内存库和假网关。
- 没有 commit、push、reset、stash、clean、checkout，没有装依赖，没有用 npx。
- 开始时对副本全部已跟踪和未跟踪文件（1506 个）取了 SHA256，存为 `opus\hash-start.txt`。变异和探针跑完后复核 `hash-mid.txt`，结果完全一致。结束时取 `hash-end.txt`，共 1507 个文件。和开始时对比，唯一的差别是新增的本报告，其余 1506 个文件哈希不变。

---

## 八、返工建议（最小范围）

1. B1 和 I2：在 `askPayload` 里加一个时间线外发过滤函数，有关键词和无关键词两条路径共用；规则按 D1 的拍板定。
2. B2：补「四个开关逐个关闭」的请求体断言，包括无关键词路径；返工后 M03、M04 必须被抓到。
3. I1：「完成」改调 `items.toggleDone`，补一条测试。
4. I3：普通搜索之后扩大范围时，保持 `searchOnly`（按 D6 定）。
5. I4：按 D4 处理夹具和截图。
6. 次要项可以跟第二阶段一起做；m2、m3 在第二阶段接入时必须处理。

复验时建议重跑本报告的探针 P02、P04、P05、Q1、R1，以及变异 M03、M04。

---

## 复验 1（返工 r1）

- 复验方：独立 Opus 5.5。只做评审，没有改产品代码、测试和已有文档；本节是唯一的改动。
- 依据：返工单 `devin-jobs\p2ask-r1.md`（D1–D6 以它的拍板为准）；交付说明第 14 节「返工 r1」。
- 证据目录：`D:\CCSwitch\claude\agent-tmp\p2ask\recheck1\`。里面有探针源码（`probes\`）、变异脚本（`mutate.mjs`、`mutate-old.mjs`）、变异日志（`mutation-runs\`、`mutation-summary-*.json`）、门槛日志（`gate-*.log`、`gates.txt`）和哈希快照。
- 日期：2026-10-04。标注沿用前文：**[实测]** 表示本次自己跑过，**[静态]** 表示读代码推断。

### 结论：通过

两条阻断 B1、B2 已关闭。重要项 I1–I4、次要项 m1、m4–m9 已关闭，其中 m7 的「1024 宽不出纵向滚动条」按返工单允许的做法列进了待验清单。D1–D6 都按拍板实现。终验时没被抓到的 M03、M04 变异，这次都被抓到。我新增的 14 个变异里，13 个被抓到，剩下 1 个在正常流程中等价（见 n4）。终验的 23 个变异重新跑过，没有任何一项退回去。五项门槛全部通过。

新发现 1 条重要问题（N-I1，外发过滤只认现行文案），需要设计方拍板，建议第二阶段接入前定下来。另有 4 条次要问题，都不阻断第一阶段。

### 一、逐条状态

| # | 状态 | 依据 |
|---|---|---|
| B1 | 关闭 | [实测] 重跑探针 P04，有关键词、无关键词两条路径都是 `leak= false`，请求体里只剩结构字段和标题（`probe-opus-core.log`）。备注过滤在 `core/src/ask/timeline.ts:16,24`。测试 R104-true/false 用真实的 `svc.patch` 生成时间线。变异 N5（删掉备注识别）、N7（有关键词时不回查原条目）、M03 都被 R104 抓到。新探针 L1–L3（混合修改、换行和全角句读截断、超过 80 字时开窗截断）在两条路径上都没有泄露。 |
| B2 | 关闭 | [实测] 原样套用 M03（`if (allowed && parts.length)` 改成 `if (parts.length)`），被 R102-steps、R102-note、R104-true 抓到。M03b（有关键词路径强制打开时间线）被 R102-timeline 抓到。M04 改写版（无关键词路径过滤时强制 `timeline:true`）被 R103 抓到。日志见 `mutation-runs\M03.log`、`M03b.log`、`M04.log`。原 M04 的字符串已经不在代码里了，所以按语义改写；原 M04 的字面版在 `mutate-old` 里显示「匹配 0 处」。 |
| I1 | 关闭 | [静态] `useAskActions.ts:22` 调用 `items.toggleDone {id}`，不带信封。`AnswerCard.tsx:48` 只对可闭环且未完成的事项启用。[实测] D2U03 断言了方法和精确参数，D2U04 覆盖已完成和记录两种禁用。变异 N9（改回 setStatus）被 D2U03 抓到，N13（带信封）也被 D2U03 抓到，N11（已完成仍可点）被 D2U04 抓到。重跑 Q1，`toggleDone` 推进到下一周，系列不会结束。R111 用真实服务验证过。新带出的问题见 N-m1。 |
| I2 | 关闭 | [实测] 重跑 P05，`append_photo content sent= false`。R105-true/false 都通过。L10 验证了 `__proto__`、`constructor`、`NOTE` 等动作名都不发。 |
| I3 | 关闭 | [实测] 渲染端探针 R1r 记录了 4 次 `ask.run`：第 1 次 `searchOnly:false`；改用普通搜索之后的 3 次（改用、也查日常、再按 Enter）都是 `searchOnly:true`（`probe-renderer-out.txt`）。R1U01 通过；变异 N8（扩大范围时丢掉 searchOnly）被 R1U01 抓到。 |
| I4 | 关闭 | [实测] `ask-demo.tsx` 已删除，全仓没有任何引用。交付说明 §9、§14.5 写明：截图早于最终源码，只能当参考。另外，`app/test/fixtures\` 现在是一个空目录（未跟踪），可以顺手删掉。 |
| m1 | 关闭 | [实测] P07r：关键词有 6 个、超过 20 字、缺失，或者只有 `domain` 合法时，都退回原话；合法的 `[]` 仍然是 `[]`。P08r：坏关键词时，第二步从终验时的 60 条降到 0 条（只发了第一步）。原话本身命中时，发出的条数和普通搜索相同。也就是说，退回原话只会让外发变少或持平。原探针 P07 在「6 个关键词 → `[]`」这条旧断言上失败，这是 D2 拍板后的预期变化。 |
| m4 | 关闭 | [实测] R109、R1U02 通过；变异 N12（恢复旧底注）被 R1U02 抓到。 |
| m5 | 关闭 | [实测] R1U03：INTERNAL 和 BAD_PARAMS 显示「没查成：…」，不提 AI。[静态] `useAsk.ts:38`。 |
| m6 | 关闭 | [实测] R1U04、R1U05 通过；变异 N10（把 NOT_FOUND 当普通失败）被 R1U04 抓到。[静态] `useAsk.ts:51` 用的是 `allSettled`。相关边界见 N-m2、N-m3。 |
| m7 | 部分（按返工单允许处理） | [实测] R1U06 验证了 `resize:none` 和高度上限；R1U01 验证了提示行显示「普通搜索 · 范围 日常＋工程」。「1024 宽不出纵向滚动条」没有实测，交付说明 §14.5 已经列进待验，没有冒称通过。 |
| m8 | 关闭 | [实测] `package.json` 没有内容差异，只有换行符提示。`npm test` 跑到了 core 1121 项（含 ask、ask-r1、ask-contract）和渲染端 1226 项（vitest 的 include 覆盖 `app/test`、`main/test`）。 |
| m9 | 关闭 | [实测] R110 通过；`ANSWER_SCHEMA` 里没有 `maxLength`、`maxItems`。本地仍限制结论 200 个码点、理由 40 个码点、依据 10 条。变异 M14、M19 被 R110 和 D208/D216 抓到。 |
| m2、m3 | 已列出 | [实测] 交付说明 §14.5 的待办清单两条都列了，并注明留到第二阶段。 |
| D1 | 已按拍板实现 | [实测] 映射表 `timeline.ts:6-9` 用 `satisfies Record<TimelineAction, …>` 写成常量。必须时间线开关和所属类别的开关同时打开才发。`append_photo` 和表外动作不发。两条路径都走 `allowedAskTimeline`（`answer.ts:95,98`）。变异 N6 给 `TimelineAction` 加了一个 `'archive'`，typecheck 报 TS1360，R101 也失败，两道锁都生效。遗留问题见 N-I1。 |
| D2、D5、D6 | 已按拍板实现 | 见 m1、m4、I3。 |
| D3 | 按拍板延后 | 见 m2、m3。 |
| D4 | 已按拍板实现 | 见 I4。 |

### 二、外发过滤的对抗审查（`core/src/ask/timeline.ts`）

**[静态] 现有代码里所有写 `action:'note'` 的地方**都在 `core/src/domain/item.ts`。服务层只有 `items.ts:757` 一处落库；同步和撤回都复用领域函数，不会另写文案。

| 文案 | 来源 | 带不带用户原文 |
|---|---|---|
| `改标题` | `describe()`，改了 text | 不带 |
| `改步骤`、`清除步骤` | `describe()` | 不带 |
| `改标签`、`清除标签` | `describe()` | 不带（标签本来就不外发） |
| `备注改为 <备注全文>` | `describe()`，`item.ts:409` | **带**，这是唯一带用户原文的文案 |
| `清除备注` | `describe()` | 不带 |
| `分类改为 X`、`严重度改为`、`优先级改为`、`截止改为`、`提醒改为`、`业务日改为`、`重复改为…` | `describe()` | 只有枚举值或日期 |
| 上面几种用「、」拼起来的混合修改 | `describe()` 的 `parts.join('、')` | 只要含备注就带 |
| `安排日改为 D`、`改为不安排`、`加入我的一天`、`移出我的一天`、`归属改为工程/日常`、`删除` | `setPlanDate`、`toggleMyDay`、`setDomain`、`remove` | 不带 |

其他动作：`status` 写「闭环」「撤销闭环」「状态改为X」，还有导入时的归档留痕；`due` 写「完成一次，下次 D」；`create` 写「创建」；`delay` 是一段 JSON，里面的 `note` 是用户写的**延期说明**。按 D1，延期说明属于「时间线」，所以关掉备注时照样会发（L9 实测）。这不是缺陷，提请设计方知悉。

**[实测] L6**：用真实服务把上面每种文案都写一遍，逐个关闭开关，检查判定结果。含备注原文的条目在备注关闭时全部拒绝。标题、步骤、标签的原文从来不会进时间线。时间线关闭时全部拒绝。

**[实测] 回查原条目（L4、L5）**：
- 同一毫秒、同一片段，同时来自「状态」和「备注修改」两条：备注关闭时不发，打开时只发 1 条。
- 找不回原条目、`atMs` 对不上、没有 `atMs`、片段不是当前关键词命中的：这几种情况都返回 0 条。

**新增泄露探针**（`probes\recheck-core.test.mts`，日志 `probe-recheck-core.log`）：

| 探针 | 内容 | 结果 |
|---|---|---|
| L1 | 截止和备注一起改，按「截止」命中 | 不泄露 |
| L2 | 备注里有换行、「。」「；」「！」「?」，命中落在后半句 | 不泄露 |
| L3 | 超过 80 字的备注，开窗截断 | 不泄露 |
| L4 | 同一毫秒、同一片段，来源有歧义 | 不发 |
| L5 | 找不回原条目 | 不发 |
| L6 | 现行全部文案逐个关开关 | 判定正确 |
| L7 | 非现行文案 | **7 种全部泄露**，见 N-I1 |
| L8 | 关闭标题 | 不泄露 |
| L9 | 时间线关闭 | 不泄露（L9 中 `kw=true` 那一项是备注字段本身的合法命中，不算泄露；断言是探针写得不严） |
| L10 | 原型链上的属性名、大小写不同的动作名 | 不发 |

**新增变异**（`mutate.mjs`，汇总在 `mutation-summary-main.json`、`-N5.json`、`-N13-N14.json`）：

| 变异 | 内容 | 是否被抓到 | 抓到它的测试 |
|---|---|---|---|
| N1 | 备注识别只认行首 | 是 | R107 |
| N2 | 同毫秒歧义时，只要有一条允许就发 | 是 | R107 |
| N3 | 找不回原条目也发 | **否** | 正常流程中这是等价变异，见 n4 |
| N4 | 无关键词路径不过滤 | 是 | R103、R104-false、R105-false、R106 |
| N5 | 删掉备注识别 | 是 | R104、R107 |
| N6 | `TimelineAction` 加新值 | 是 | typecheck、R101 |
| N7 | 不回查原条目 | 是 | R104-true、R105-true、R106 |
| N8–N14 | 界面端和查询端 | 全部是 | 见上表 |

**[实测] 终验的 23 个变异重新跑过（`mutate-old.mjs`）**：能套用的 20 个全部被抓到。M04、M08、M09 因为代码已经改了，没有套上：M04 用上面的改写版替代，M08 改写成 N13，M09 改写成 N14，三个都被抓到。

### 三、新发现的问题

**重要**

- **N-I1 `note` 动作里的类别识别是「认出来才拦」，认不出的文案会照发**
  - 状态：[实测 L7]；旧库里有没有这类数据属 [静态]。
  - 位置：`timeline.ts:14-16,24`。正则要求「备注改为」等词出现在行首，或者紧跟在「、」后面。现行 `describe()` 生成的文案全部能拦住（L6）。
  - 漏网的情况：文案和现行写法不同时，关掉备注，原文在两条路径上都会外发。L7 实测 7 种：
    - `分类改为 协调，备注改为 …`
    - 换行分隔
    - 行首有空格
    - 「、」后面多一个空格
    - 用「；」分隔
    - `修改备注：…`
    - `备注: …`
  - 来源：导入脚本 `core/import/import.mjs:253-259` 把旧库时间线的 `content` 原样复制过来。旧库的写法本次无法核实（禁止打开正式库）。将来如果改 `describe()` 的措辞，备注那条有 R104 用真实服务守着，会失败；但对旧数据没有防护。
  - 复现：`node --test agent-tmp\p2ask\recheck1\probes\recheck-core.test.mts`，看 L7 的输出。
  - 请设计方选一种：
    - (a) 去掉锚点：`note` 条目只要包含「备注」就按备注类处理。最简单，代价是偶尔少发一条结构变化。
    - (b) 把 `note` 内容改成白名单：只有完全匹配现行结构文案的才算「时间线」，其余一律当作需要备注开关（或者不发）。
    - (c) 维持现状，让导入方去核对旧库 `note` 行的写法。
  - 复验方倾向 (a) 或 (b)：失败时应该拒绝，而不是放行。

**次要**

- **N-m1 卡片状态过期时，「完成」会把已完成的事项重新打开，提示仍写「已完成一次」**
  - 状态：[实测 V1，模拟客户端；领域层行为见 `item.ts:131,182`，`toggleDone` 遇到 DONE 会改回 OPEN 并写「撤销闭环」]。
  - 原因：改用 `toggleDone` 以后，这个调用不再是幂等的。卡片上显示未完成、库里其实已经完成时（比如别处刚完成，广播还没到，或者遇到 N-m2），点「完成」会把事项重新打开，并通过同步发出 status。提示按 `status !== 'DONE'` 写成「已完成一次」（`useAskActions.ts:24`）。
  - 建议：第二阶段接入时，在完成前先 `items.get` 校验状态；或者在结果显示「从已完成回到未完成」时，提示并撤回。
- **N-m2 两次广播挨得很近时，后一次刷新结果会被丢掉**
  - 状态：[实测 V3]。
  - 位置：`useAsk.ts:52`。两次刷新共用同一个快照，先回来的那次一旦写进去，后回来的那次（可能更新）会被 `visible.current !== snapshot` 丢弃，卡片停在旧数据上，直到下一次广播。
- **N-m3 回答模式下依据全部被删、但还有非依据事项时，卡片仍显示原结论**
  - 状态：[实测 V2]。
  - 位置：`useAsk.ts:63` 只有在全部事项都没了的时候才设 `itemsGone`。这时卡片显示原结论，依据为空，「复制」按钮还在，也不显示「这些事项已经不在了」。
- **n4 「找不回原条目就不发」这条规则没有测试守护**
  - 状态：[实测 N3 存活]。
  - 位置：`timeline.ts:36` 的 `origins.length > 0`。在正常流程里，搜索命中和原条目来自同一个库、同一次同步调用，找不回的情况到不了，所以 N3 实际上是等价变异；L5 直接调用函数，确认这道防线是生效的。建议补一条直接调用 `askTimelineHits` 的单测。

### 四、门槛复跑 [实测]

进程工作目录是 `agent-tmp\p2ask\recheck1\cwd`，用 `npm --prefix <副本>` 调用，日志只看结尾。

| 门槛 | 结果 | 日志 |
|---|---|---|
| typecheck | 退出码 0；边界检查和四份 tsconfig 都通过 | `gate-typecheck.log` |
| test | 退出码 0；core 1121／1121；renderer 与 main 1226／1226，70 个文件 | `gate-test.log` |
| lint | 退出码 0；0 错误、63 警告（上限 65）；ask 相关文件 0 警告 | `gate-lint.log` |
| docs:check | 退出码 0；216 个 Markdown、825 个本地链接、断链 0 | `gate-docs-check.log` |
| `git diff --check` | 退出码 0（只有 LF/CRLF 提示） | `gate-diff-check.log` |

### 五、隔离与完整性 [实测]

- 没有起 Electron、dev、打包产物或任何窗口；没有截屏，没有模拟键鼠。结束时 electron 进程数为 0。
- 没有打开或复制正式库、开发库；没有连同步或 WebDAV；没有调用真实 AI，也没有找 key。所有探针都用内存库和假网关。
- 没有 commit、push、reset、stash、clean、checkout，没有装依赖，没有用 npx。
- 渲染端探针运行时临时复制进 `app/test/`，跑完立即删除，核对过副本里没有残留的 `zz*` 文件。
- 每个变异改之前都备份到 `recheck1\backup\`，跑完从备份恢复并核对 SHA256，全部恢复一致。
- 开始时对副本（不含 node_modules、dist、.git）的 1508 个文件取了 SHA256，存为 `hash-start-all.txt`。变异和探针跑完后取 `hash-mid-all.txt`，和开始时完全一致。结束时的对比见 `hash-end-all.txt`：唯一的差异是本报告追加了本节。
- 没有建隔离的临时库文件（全部用内存库），所以没有删不掉的临时库。

---

## 第二阶段 2a 验收

- 验收日期：2026-10-04（America/Los_Angeles）。独立只读评审；唯一永久改动为本节追加。
- 对象：`D:\CCSwitch\claude\site-windows-todo-p2ask2`，分支 `codex/p2-ask2`，HEAD `c15fc47cf613aabdf93279a636387e327141a578`；保留实施方全部未提交改动。
- 依据：`devin-jobs\p2ask2.md`、本报告「复验 1」、交付说明第 15 节。证据根目录：`D:\CCSwitch\claude\agent-tmp\p2ask2\review\`。
- 标注：**[实测]** 为本轮执行结果；**[实测／插桩]** 为外部源码复制件仅增加私有表观察入口；**[静态]** 为源码判断。IPC 由独立子代理审查，主验收方已读探针并亲自复跑其 22 项探针和 13 项产品测试。

### 结论：不通过

N-m1、N-m2、N-m3、n4、m2/D3 关闭；N-I1 **部分关闭**。原 L7 七种写法和任务单指定的中文关键词规则已实现，但本次要求的更广对抗检查仍能把被关闭类别的原文送入第二步请求；照片过滤也有残留入口。因此不能宣称“认不出就不放行”或“照片内容不会外发”已全面成立。

这两项是本轮发现的**既有缺口未补齐**，没有证据表明是 2a 新引入的泄露回归；是否正式库存在相应旧行未核实，也未访问真实库。五项门槛全过不能替代这些权限边界。以下失败均发生在捕获的假网关请求体，**没有真实外发**。

### 一、逐条关闭核对

| 项目 | 状态 | 代码、测试及实测依据 |
|---|---|---|
| N-I1 | **部分** | `core/src/ask/timeline.ts:13-26` 用 `includes` 识别中文标题／步骤／备注，限定在 `action==='note'`；两路径入口为 `core/src/ask/answer.ts:48,51`。**[实测]** L5/L6/L7 重跑通过，L7 七种 × 两路径均 `leak=false`；产品 `A2C01-L7-1..7-true/false`、`A2C02`、`A2C03` 全过。但独立 `ADV-permissions` 的 540 次检查有 92 次违反预期，`ADV-photo` 24 次中 14 次出现照片标记；详见下表。 |
| N-m1 | **关闭** | `app/src/capture/ask/useAskActions.ts:22-33` 先 `items.get`，DONE 时刷新、提示并返回，OPEN 才 `items.toggleDone`。产品 `A2U01`、`A2U02`（`app/test/ask-2a.test.tsx:46,54`）通过。**[实测]** 重跑 V1，并补 V1-corrected：库返回 DONE 时只调用 get，不调用 toggle，卡片更新为最新标题、「已完成」禁用，提示「这件事已经完成了」。 |
| N-m2 | **关闭** | `app/src/capture/ask/useAsk.ts:55-71` 以递增序号检查回调和状态提交；run、edit、side、updateItem 使旧刷新失效。产品 `A2U03-false/true`、`A2U03-error`、`A2U04` 通过。**[实测]** V3 先旧后新最终显示新标题；补 V3-reversed 先新后旧仍显示新标题。旧错误、新问题、本机动作的产品回归也通过。 |
| N-m3 | **关闭** | `useAsk.ts:69-71` 按剩余 sources 判断，`app/src/capture/ask/AnswerCard.tsx:33,36-37` 隐藏复制／结论并显示专属文案。产品 `A2U05`、`A2U06`（`app/test/ask-2a.test.tsx:111,122`）通过。**[实测]** V2 与 V2-asserted：依据 a 删除、非依据 b 保留时显示「依据的事项已经不在了」，结论和复制均不存在。 |
| n4 | **关闭** | `core/src/ask/timeline.ts:35-37` 保留非空原条目及 every 校验。产品 `A2C04`（`core/test/ask-2a.test.ts:69`）直接调用 `askTimelineHits`。**[实测]** L5 无原文／错 atMs／缺 atMs／不对应关键词均返回 0，正常对照 1；N3 被 A2C04 捕获。 |
| m2 / D3 | **关闭（保留下述边界）** | `main/src/capture-ai-requests.ts:4-19` 按窗口＋方法登记，`main/src/ipc.ts:163` 传方法。**[实测]** IPC-R01～R15 共 22 项通过，相关产品 `A2M01-*`、`A2M02-*`、`A2M03`、`A2I01-*` 及原测试共 13 项通过。整窗取消、同方法替换、异方法隔离、清理均见第四节。 |

**旧探针的证据限制 [实测＋静态]：**原 V1 的标题声称“库已完成”，但其 get 假返回始终是 OPEN；原样重跑仍得到 get→toggle 和「已完成一次」，不能据此判断修复失败或成功。因此保留原探针并另加返回 DONE 的 V1-corrected。原 V2 仍查旧文案「这些事项已经不在了」，日志 `gone-shown=false` 是文案已改；其输出函数也没有记录多余的 copy 参数。补 V2-asserted 明确断言新文案和复制／结论消失。均未改写旧证据文件。

### 二、N-I1 对抗性审查

**[实测]** 自构 30 种写法。每种分别跑标题／步骤／备注的 8 个开关组合 × 有关键词／无关键词两路径，再跑 timeline 总开关关闭的两条对照，共 **540 次**。每次只插一条合成时间线，确保深度请求实际发生；检查完整第二步请求体，不只测过滤函数。下表 `S` 代表合成原文 `闭水秘密REV2A`，不是实际用户资料。涉及多个类别时，只要任一类别关闭就预期整条不发；不涉及的开关关闭则预期正常放行。

| ID | action / 写法 | 关闭涉及类别时两路径结果 |
|---|---|---|
| A01 | note / `备注: S` | 都拦住 |
| A02 | note / `修改备注：S` | 都拦住 |
| A03 | note / `更新了备注 S` | 都拦住 |
| A04 | note / 前后空格、制表符包围 `备注改为 S` | 都拦住 |
| A05 | note / `分类改为 协调\n备注改为 S` | 都拦住 |
| A06 | note / `分类改为 协调,备注改为 S` | 都拦住 |
| A07 | note / `分类改为 协调，备注改为 S` | 都拦住 |
| A08 | note / `分类改为 协调;备注改为 S` | 都拦住 |
| A09 | note / `分类改为 协调；备注改为 S` | 都拦住 |
| A10 | note / `分类改为 协调、 备注改为 S` | 都拦住 |
| A11 | note / `改标题 \| 修改备注：S` | 标题／备注任一关，都拦住 |
| A12 | note / `修改步骤=S / 标题：新标题` | 步骤／标题任一关，都拦住 |
| A13 | note / `标题\n改为 S\r\n步骤：更新\r\n备注：更新` | 三类任一或多个关，都拦住 |
| A14 | note / 全角空格包围 `标题：S` | 都拦住 |
| A15 | note / 制表符、换行包围 `步骤: S` | 都拦住 |
| A16 | note / `前文\r\n更新了步骤 S` | 都拦住 |
| A17 | note / `更新了标题 S` | 都拦住 |
| A18 | note / `备注（S）` | 都拦住 |
| A19 | note / `note: S` | **都外发** |
| A20 | note / `NOTE：S` | **都外发** |
| A21 | note / `ｎｏｔｅ：S` | **都外发** |
| A22 | note / `title: S` | **都外发** |
| A23 | note / `steps: S` | **都外发** |
| A24 | status / `修改备注：S` | **都外发** |
| A25 | status / `标题：S` | **都外发** |
| A26 | status / `步骤：S` | **都外发** |
| A27 | due / `备注: S` | **都外发** |
| A28 | remind / `改标题、步骤改为 S` | **都外发** |
| A29 | create / `备注改为 S` | **都外发** |
| A30 | delay / JSON 中 `note: "延期说明 S"` | 正常外发：按已拍板 D1 属时间线，**不记泄露** |

540 次中 **448 次符合预期、92 次失败**；失败全部来自 A19～A29 的关闭组合，时间线总开关的 60 次对照全拦住。完整每次 scope、原文、深度请求体保存在 `adversarial-permissions.json`；探针 `probes/adversarial-core.test.mts`，运行 `bash review/adversarial.sh`（绝对路径以证据根替换）。这个运行器应退出 1，因为保留了失败的安全断言。

**多拦的代价 [实测＋静态]：**

- 新增的保守拦截：现行 `备注改为 <全文>` 若正文只是谈到“标题”，标题关但备注开时仍整条被拦；谈到“步骤”时同理。探针用 `备注改为 需要确认标题`、`备注改为 下一步骤需要讨论` 确认了这种额外拒绝。
- 现行 `备注改为 明天补照片` 只是文字计划，没有路径，也会因“照片”整条拒绝；已实测。
- `改标题`、`改步骤`、`清除备注` 本来不含原文，所属开关关闭时仍拒绝；混合修改会连同其中的截止／优先级等安全部分一起少发。这是既定整条过滤的代价，并非全部由 2a 新增。
- **判断：可接受。**代价是少提供一条依据，优先级低于绕过明确关闭的内容权限。纯结构文案没有因此被误伤：分类、严重度、优先级、截止、提醒、业务日、重复、安排日、不安排、我的一天加入／移出、工程／日常归属、删除、标签修改／清除，共 16 种，在三个内容开关全关时仍经两路径正常发出，**32/32 通过**；见 `structural-controls.json`。现行写入位置为 `core/src/domain/item.ts:198,226,289,395-412,477`。

**照片放宽 [实测]：**`ADV-photo` 用 12 种 × 两路径，全部开启内容权限以验证照片的独立排除规则：

| ID | 合成写法 | 两路径结果 |
|---|---|---|
| F01～F04 | note 中前置文字＋`附照片：S.jpg`、空格／换行＋`照片`、混合修改＋`photos改为 S.jpg`、`更新了照片 S.jpg` | 8/8 拦住 |
| F05 | append_photo / `D:/S.jpg` | 2/2 拦住 |
| F06～F08 | note / `photos: D:/S.jpg`、`photo：D:/S.jpg`、`photos 改为 D:/S.jpg` | **6/6 外发** |
| F09～F12 | status／due／remind／create 中 `照片：D:/S.jpg` 或 `新增照片 S.jpg` | **8/8 外发** |

因此只能确认中文 `note` 中的照片识别放宽有效，不能确认没有漏网。纯结构对照正常；照片词出现在普通备注正文时的多拦已如上说明。完整结果及请求体见 `adversarial-photos.json`。

### 三、发现的问题与严重度

**阻断：**本轮没有新增此级别的问题。第一阶段 B1/B2 的具体复现仍已关闭。

**重要 R2-I1：N-I1 未能对未知描述／其他已知动作守住内容关闭边界。**

- 位置：`core/src/ask/timeline.ts:13-16,22-26`；外发汇合点 `core/src/ask/answer.ts:48,51`。
- **[实测]** 最小复现：内存库插入 `action='note', content='note: 闭水秘密REV2A'`，scope 为 `{title:true,steps:true,note:false,timeline:true}`，fast 返回 `keywords:['闭水']` 或 `[]`，deep 的 `items[0].timeline` 两次都含秘密。换成 `action='status', content='修改备注：闭水秘密REV2A'` 同样如此。运行上面的 ADV-permissions 可复现全部关闭组合。
- **[静态]** 识别不到三个中文标签时直接 return true；已知非 note 动作完全跳过内容类别识别。`core/import/import.mjs:253-259` 原样导入旧 action/content，故不能靠当前写入文案排除旧库路径；本轮不声称真实旧库已经发生泄露。任务单“中文关键词任意位置”这一具体规则已达成，但“认不出就不放行”的更强安全目标及本次英文／其他动作验收未达成。

**重要 R2-I2：照片排除仍依赖动作与少数措辞。**

- 位置：`core/src/ask/timeline.ts:22-23`。
- **[实测]** 最小复现：同上合成库，四个权限全开，插入 `action='status', content='照片：D:/闭水秘密REV2A.jpg'`，两路径都发出照片路径；`note` 中 `photos: D:/...` 也可复现。见 ADV-photo／F06～F12。
- **[静态]** 中文“照片”检查仍被 note 分支包住，英文只排除无空格的 `photos改为`。这是尚存边界，不是把已关闭的 append_photo 回归误报为失败。A2C02 只守了部分 note 写法，未覆盖这些路径。

**次要／防御性边界 R2-m1：同窗异方法的 requestId 冲突会连带取消。**

- 位置：`main/src/capture-ai-requests.ts:16-19`，`main/src/ipc.ts:117-119,159`。
- **[实测]** IPC-R06/R09：同窗 ask 和 recognize 都用 `same` 启动，均接受且互不立即中止；取消 same 后两者均 abort，另一窗口同 ID 不受影响。没有碰撞拒绝。
- **[实测＋静态]** IPC-R11 使用生产 `createIpcTransport(signal)`，即使调用者传相同 ID，两次仍生成不同 UUID，取消 ask 不影响 recognize（`app/src/lib/ipc-transport.ts:125-131`）。因此不把合成碰撞升级为正常请求的必现回归，也不据此重开 m2/D3；手写 transport 或复用 ID 时须保留这一限制。

**次要／既有边界 R2-m2：不响应 abort 且永不完成的请求会残留登记项。**

- 位置：`main/src/capture-ai-requests.ts:11-13,16-19`，cancel 只发信号，删表依赖 finally。
- **[实测／插桩]** IPC-R05：5 个窗口 × 两方法永不完成的 Promise，取消整窗后仍有 5 窗／10 项，所有信号已 abort。IPC-R13 对 c15fc47 的外部基线复制件验证同根因，旧版 5 窗仍留 5 项。不是 2a 首次引入。
- **[实测]** 正常成功、异常、合作式取消及 250 窗／500 次成功失败全部完成后为 0 项；**[静态]** 正式 AI 调用组合取消与超时信号，但不能保证完全忽略 signal 的下游完成。不能将正常清理通过写成“任何情况下都没有泄漏”。

除上述缺口／边界，在本次 12 个改动文件的 diff（含两份未跟踪新测试）中，没有再确认其他新增回归、隐藏异常、静默成功、数据库／同步契约变化。N-m1 的 get→toggle 不是原子条件更新，此次关闭针对任务单指定的过期卡片场景，不扩张成跨窗口并发幂等保证。[静态]

### 四、IPC 五点探针结果

| 要求 | 实测 | 判断 |
|---|---|---|
| 关窗整窗取消 | IPC-R07 两种方法启动顺序：关 A 后 A 两信号 abort，B 窗继续，A 再请求 FORBIDDEN；R08 崩溃、will-navigate、主 frame 导航均取消两方法，子 frame 不误取消。事件位置 `main/src/ipc.ts:56-63`。 | 通过 |
| 表项泄漏 | IPC-R03 同步／异步成功、throw、reject、合作取消均归零；R04 旧表迟到 finally 不删除新表；R14 500 次归零。R05/R13 的不合作下游残留见 R2-m2。 | 正常生命周期通过；明确保留残留边界 |
| requestId 冲突 | R02 同方法同 ID 替换及迟到 finally 正常；R06/R09 异方法同 ID 取消两者，跨窗同 ID 隔离；R10 缺失／空／非字符串／超过 128 字拒绝；R11 生产 transport UUID 隔离。 | 冲突行为已测明；见 R2-m1 |
| 同方法新请求中止旧请求 | R02 两方法 × 相同／不同 ID 共四组合通过；R15 真实 installIpc 路径确认旧 ask abort、recognize 继续、新 ask 保留，旧完成后仍可按新 ID 取消。 | 通过 |
| 不同方法互不影响 | R01、R07、R11 在独立 ID 下启动与取消互不影响，覆盖同窗／跨窗、两种启动顺序、生产 transport。 | 通过；重复 ID 限制另列 |

证据：`ipc/probe.log`（22/22）、`ipc/changed-tests.log`（13/13）、`ipc/ipc-review.test.ts`、`ipc/findings.md`。插桩复制件只增加 `reviewSnapshot()`，未改 run/cancel 逻辑；正式行为也在生产原件上验证。Electron 全部 mock 为 EventEmitter，没有启动 Electron。

### 五、第一阶段回归与指定变异

| 项目 | 本轮证据与状态 |
|---|---|
| B1 | **仍关闭（原具体复现）**。P04 使用真实 svc.patch 产生「备注改为」时间线，两路径 `leak=false`；产品 R104-true/false 通过。新描述的残留单列 R2-I1。 |
| B2 | **仍关闭**。P02-title/steps/note/timeline 全通过；M03 被 R102-steps、R102-note、R104-true 捕获，M04 被 R103 捕获。 |
| I1 | **仍关闭**。D2U03 仍验证 `items.toggleDone {id}` 及不带 AI 信封，D2U04 验证完成／记录禁用；Q1 重跑 toggleDone 保持 OPEN、截止从 2026-02-02 推至 02-09，不结束重复系列。Q1 中 setStatus 的标签是旧探针说明，不代表当前卡片仍调用它。 |
| I2 | **仍关闭（append_photo）**。P05 输出 false；独立 F05 在两路径也都不发。其他动作／英文描述另列 R2-I2。 |
| I3 | **仍关闭**。R1r 的四次 searchOnly 为 false/true/true/true；产品 R1U01 通过。 |
| I4 | **仍关闭**。孤立 ask-demo.tsx 不存在，app/main/core/build/package.json 无引用；交付说明仍明确旧截图不代表当前源码。本轮没有界面截图或真实小窗验证。 |

**[实测]** 复验 L5/L6/L7 共 3 项，终验 P02（四开关）/P04/P05 共 6 项，Q1 共 1 项均运行成功。旧界面探针 R1r/V1/V2/V3 加三条独立补充、以及两份产品 ask 测试，共 **33/33**。日志：`historical-L567.log`、`historical-P020405.log`、`historical-repeat.log`、`renderer-probes.log`、`historical-renderer-out.txt`。

| 变异 | 实测结果 | 捕获测试 |
|---|---|---|
| N3：移除 `origins.length > 0 &&` | 退出 1，捕获 | A2C04 |
| M03：`if (allowed && parts.length)` → `if (parts.length)` | 退出 1，捕获 | R102-steps、R102-note、R104-true |
| M04：无关键词路径强制 `{...scope,timeline:true}` | 退出 1，捕获 | R103 |

M04 使用复验 1 已采用的语义等价改写；原始 `else if (scope.timeline)` 在当前源码不存在，不能伪称跑过字面替换。六份相关 core 测试在变异前及全部恢复后均 **142/142**。证据 `mutation-summary.json`、`mutation-runs/`；每次备份、恢复 SHA256 均相等：timeline.ts 为 `3a6a1323884867ca0985be5314fb0a462f0b8c38532d167a06d9b8e51c0a4635`，answer.ts 为 `bb38866755b6b47f6838d85b075d6406837d2bd3ed36bd2f772360384d73643d`。

### 六、门槛复跑

**[实测]** 命令入口 cwd 固定为 `D:\CCSwitch\claude\agent-tmp\p2ask2\review\cwd`；Git Bash 首先执行 `export PATH="/c/Program Files/nodejs:/c/Program Files/nodejs/node_global:$PATH"`，再以 `npm --prefix <副本>` 跑门槛。npm 脚本内部切到副本是 npm 的正常行为。完整日志存证据根，人工读取结尾；lint 总数由脚本汇总。

| 门槛 | 本轮结果 | 日志 |
|---|---|---|
| typecheck | 退出 0，边界检查＋四份 tsconfig 通过 | gate-typecheck.log |
| test | 退出 0；core **1172/1172**，renderer/main **1299/1299**、74 文件 | gate-test.log |
| lint | 退出 0，**0 错误、63 警告**，不超过 65 | gate-lint.log、audit-summary.json |
| docs:check | 退出 0；追加前 218 Markdown／825 本地链接，断链 0；追加后再次退出 0 | gate-docs-check.log、final-docs-check.log |
| git diff --check | 退出 0；追加报告后再次退出 0，仅有既有 LF/CRLF 提示 | gate-diff-check.log、final-diff-check.log |

门槛通过与独立安全探针失败分别记录；没有将 `ADV-permissions`、`ADV-photo` 的退出 1 隐藏在“全部通过”中。两次 build、新测试 30 连跑是实施方证据，本轮未冒称独立重跑。

### 七、完整性与隔离

- **[实测]** 开始前对副本 **1550 个文件**记录 SHA256 并逐字节备份核对；范围含 dist，排除 `.git` 和共享 `node_modules`。见 `hash-start.json`、`backup-start/`。没有发现需读取的数据库文件；未读取或复制正式库／开发库。
- 旧探针原稿另存 `backup-probes/` 并核对 SHA256；复跑只在外部副本改目标仓库／日志路径。界面探针因 Windows 外部配置解析问题，临时放入一个原本不存在的 `app/test/zz-review-historical.test.tsx`，try/finally 删除；其外部原稿与哈希保留。该配置失败不计为产品失败。没有修改任何已有测试。
- 三次变异仅临时写入指定实现，均从磁盘备份恢复并核对 SHA256；没有留下修复。IPC 探针与插桩全部外置，未改副本。
- `hash-mid.json` 与开始的 **1550 个文件完全一致**。追加后 `hash-end.json` 唯一差异是本终验报告；另验证报告原有字节完整保留为前缀。未提交改动及两份新增产品测试均保持开始时内容。
- 所有独立探针使用合成数据、内存库、假网关／客户端；全量测试仅运行既有测试夹具，没有访问真实 AI、同步服务、WebDAV 或凭据。未运行 dev、Electron 或打包产物，没有窗口、真实屏幕截图、键鼠模拟；结束检查 Electron 进程数为 0。
- 没有 commit、push、reset、stash、clean、checkout、安装依赖或使用 npx。没有改任务单、交付说明或其他已有文档。本轮不修产品问题；后续接入 2b 前需处理上述 N-I1 残留，m3 接入／文案仍按任务单留到 2b。


---

## 2a 复验 1

- 日期：2026-10-04（America/Los_Angeles）；独立复验，只评审。唯一永久改动是本节追加，未修产品代码、测试或其他文档。
- 对象：`D:\CCSwitch\claude\site-windows-todo-p2ask2`，分支 `codex/p2-ask2`，HEAD `c15fc47cf613aabdf93279a636387e327141a578`。保留全部实施方未提交改动。
- 判定依据：`D:\CCSwitch\claude\devin-jobs\p2ask2-r1.md` 的严格白名单与请求登记要求，优先于旧验收口径；同时抽查第一阶段及 2a 已关闭项。
- 本轮证据根：`D:\CCSwitch\claude\agent-tmp\p2ask2\recheck1\`，下文证据路径均相对此目录。**[实测]** 表示本轮独立执行；**[实测／插桩]** 仅外置复制件增加私有表观察方法；**[静态]** 表示源码或要求解释。真实 Electron、正式／开发库、真实 AI 与同步服务均未访问。

### 结论：不通过

严格白名单的外泄防护、照片规则、普通调用顺序的撞号拒绝与立即删表都已生效；五项门槛通过。**R2-I1、R2-I2、R2-m2 关闭，R2-m1 部分关闭**：顺序调用拒绝正确，但同步 abort 回调重入可绕过编号占用检查。

本轮发现 **重要问题 1 项、次要问题 1 项，阻断问题 0 项**。重要问题 R3-I1 是 `run()` 在通知旧请求 abort 后才登记新请求：同步重入既能使新请求不再受整窗取消管理，也能放入跨方法同编号的两个请求。两项类级反例均实测失败，不能把普通 IPC 测试通过扩大成完整生命周期保证。当前生产代码未找到主动执行这种同步重入的消费者，因此这是一项**条件触发的登记完整性缺陷**，不是普通关窗必现故障，也不是已证实的真实数据外发事故。

另外，三个不含正文的现行固定修改留痕被白名单遗漏，属于可用性损失 R3-m1。所有独立失败日志保留，没有把它们并入“门槛全过”。

### 一、上一轮四项逐条核对

| 项目 | 状态 | 依据 |
|---|---|---|
| R2-I1 | **关闭（权限防泄露）** | **[静态]** `core/src/ask/timeline.ts:14-28,38-46`：任一正文开关关闭即按 action 选择完整模板，日期、枚举及数值槽位受限，`exec()[0] === content` 避免 `$` 接受尾换行。`answer.ts:44-48` 两路径共用过滤。**[实测]** ADV-permissions 按新要求 540/540；34 个新增写法 × 七关闭组合 × 两路径 476/476；57 个模板分支 5348 次正反检查没有泄露。部分结构留痕少发单列 R3-m1，不与泄露混淆。 |
| R2-I2 | **关闭（返工单列明的字面规则）** | **[静态]** `timeline.ts:31-42` 在所有动作及全开分支之前排除照片／图片／大小写 photo、图片格式词、盘符、UNC 和带扩展名路径；append_photo 永不发送。**[实测]** ADV-photo／F01～F12 24/24；新增路径与照片 18 写法 × 七动作 × 八开关组合 × 两路径，共 2016/2016，无对应原文外发。无扩展名盘符／UNC、正斜杠、有空格路径及大写扩展名均覆盖；不把字面规则夸大成所有编码形式的识别，边界见第三节。 |
| R2-m1 | **部分关闭** | **[实测]** IPC-R06/R09 新断言、产品 R2M01～03、R2I01 通过：后来者 BAD_PARAMS、action 不执行、原两方法任务不受损、跨窗同 ID 允许；R11 生产 transport 仍生成不同 UUID。**[静态＋实测]** `capture-ai-requests.ts:8-14` 只在 abort 前查冲突，回调重入可在检查与登记之间占用该 ID；IPC-X2 两请求都接受，见 R3-I1。 |
| R2-m2 | **关闭（cancel 的立即删表要求）** | **[静态]** `capture-ai-requests.ts:24-32` 先删方法登记、再删空窗口表，最后通知 abort。**[实测／插桩]** IPC-R05 五窗十个永不完成任务取消后 0 窗／0 项；产品 R2M08 在同一同步调用栈检查表引用全部 size=0。产品 R2M04～07 验证复用编号、abort 重入、旧 finally 不删新表均通过。`run()` 与立即删表的联动缺口另列 R3-I1，不能据此重开“cancel 不删表”这个已修事实。 |

### 二、新问题

#### 重要 R3-I1：替换请求期间同步 abort 重入破坏登记及编号唯一性

位置：`main/src/capture-ai-requests.ts:8-14,24-32`；整窗取消入口 `main/src/ipc.ts:58-63`。

**[实测／生产类原件] IPC-X：新请求脱离登记，后续整窗取消无效。**

1. 启动窗口 99001 的 `ask.run / old`，保持 Promise 不结束。
2. 给其 signal 加一次性同步 abort 清理回调：`requests.cancel(99001, 'old')`。
3. 启动同方法 `ask.run / new`。`run()` 先把旧表放入 `#running`，再 abort 旧请求；回调清空并删除了窗口表。
4. 外层 `run()` 随后把 new 写进其持有的旧 Map，却没有恢复到 `#running`。new 的 action 已执行，signal 未中止。
5. 再调用 `requests.cancel(99001)`：old 已 abort，**new 仍未 abort**。上一轮 2a 实现同样探针中 new 正常 abort；该脱表回归来自 r1 的同步删表与旧 `run()` 顺序组合。

`ipc-reentry.json`：r1 的 `replacementAbortedAfterWindowCancel=false`，上一轮 2a 对照为 true。对照是上一轮外置插桩件，备份 SHA256 为 `cc7284ac51a67e8ad689e32ff2ff04d9e97bd91593efc15a033d83590186c46b`；当前缺陷在未经插桩的生产类上复现。

**[实测／生产类原件] IPC-X2：跨方法同 requestId 可同时登记。**

1. 旧 ask 的同步 abort 回调启动 `capture.recognize / shared`。
2. 外层启动替换请求 `ask.run / shared`。它在 abort 前检查时尚无冲突；回调先登记 recognize，外层随后登记 ask，两个都接受。
3. 共执行 3 个 action（old、recognize、new ask），本应最多 2 个；两个新请求均返回成功，未出现 BAD_PARAMS。取消 shared 会把两个都中止，旧 R2-m1 的连带取消边界再次出现。

`ipc-reentry-collision.json`：`started=3`、两个新请求的 `ok=true`。`ipc-extra.log` **2 项都因业务断言失败，退出 1**；没有导入／编译失败或未处理拒绝造成的假红灯。

**[静态／范围与修复方向]** abort 事件同步执行，故不能把第 8 行检查与第 14 行登记视为不可打断的整体。生产 `ipc.ts` 的关窗处理就是调用同一个 `cancel(id)`；但本轮未在当前 AI 消费者里找到同步回调主动再调用登记器的代码，所以真实界面的可达性未证实。建议让新请求的可取消登记及编号占用先于通知旧任务，并用控制器／表身份保护重入后的状态；补上述两个反例。只在 abort 后补一次全局 set 会漏掉“回调中已经关窗”的时序，不能当作充分修法。本次未实施修复。

#### 次要 R3-m1：遗漏三个不含正文的固定结构留痕

位置：`core/src/domain/item.ts:395-410` 与 `core/src/ask/timeline.ts:19-25`。

**[实测]** `NEW-OMIT` 直接调用现行 `patchItem` 产生下列内容，插入内存库后捕获两路径的完整 deep 请求：

| 现行内容 | 关闭开关（相关正文仍允许） | 本轮两路径 | 第一阶段过滤 |
|---|---|---|---|
| `改标题` | note 关、title/steps 开 | 都无 timeline | 允许 |
| `改步骤` | note 关、title/steps 开 | 都无 timeline | 允许 |
| `清除备注` | title 关、note/steps 开 | 都无 timeline | 允许 |
| `改标题、截止改为 2026-10-08` | note 关、title/steps 开 | 都无 timeline，截止留痕一并丢弃 | 允许 |

共 **8/8 被拦**。证据 `structural-omissions.json`、`structural-omissions.log`（安全内容应保留的断言退出 1）。

**[静态／判定]** 这三个是固定修改标记，没有标题、步骤、备注原文，也没有自由文本槽位；按本次“逐一核对所有结构文案，遗漏列为可用性问题”的要求列出。交付说明 16.1 主动把它们排除为“正文编辑留痕”，但返工单没有明确豁免这三个安全固定句。上一轮接受“相关类别关闭时少发”的代价，本表特意测试**无关类别关闭、相关类别仍开启**。即使后续设计决定保留这一保守排除，也应明确记录此可用性例外，不宜宣称现行所有结构文案均正常发送。含 `备注改为 <原文>` 或非空延期说明的条目仍应拒绝，不属于该遗漏。

阻断：本轮没有发现。除此两项，没有确认其他需要登记的新问题。

### 三、白名单完整性、槽位与对抗探针

#### 3.1 全目录写入点清单

**[静态]** 扫描 `core/src/domain/` 的 6 份及 `core/src/service/` 的 8 份 TypeScript 文件，检索 timeline/Timeline、SQL INSERT、ItemChange 及调用链。文案生产集中在 `domain/item.ts`，实际入库集中在 `service/items.ts`；其余 12 份文件没有额外时间线写入或文案生产。逐文件带行号检索证据为 `writer-source-inventory.json`。

| 写入／文案产生位置 | 现行动作和内容 | 白名单情况与证据 |
|---|---|---|
| `domain/item.ts:126` `toggleDone` 重复分支 | due：`完成一次，下次 D` | 已覆盖，NEW-W 与 NEW-T 两路径通过。 |
| `domain/item.ts:181-185` `statusChange`（由 toggleDone/setStatus 调用） | status：`闭环`、`撤销闭环`、`状态改为OPEN/FOLLOW_UP` | 已覆盖；不存在需要额外接纳的 `状态改为DONE`，当前实现用“闭环”。 |
| `domain/item.ts:198` `toggleMyDay` | note：`加入我的一天`、`移出我的一天` | 已覆盖。 |
| `domain/item.ts:226` `setPlanDate` | note：`安排日改为 D`、`改为不安排` | 已覆盖；跟随调整提醒仍只写这一条安排日文案。 |
| `domain/item.ts:272-275` `delay` | delay：固定 JSON 的 fromDue/toDue/reason/note/trigger | 五快捷原因＋空 note＋due trigger 的纯结构组合已覆盖。非空 note、任意 reason、其他旧形状部分关闭时拒绝；全开时除照片路径规则外保留。 |
| `domain/item.ts:289` `setDomain` | note：`归属改为工程/日常` | 两枚举已覆盖。 |
| `domain/item.ts:385,395-410` `patchItem`→`describe` | note：字段修改以 `、` 连接，明细见下表 | 管理字段模板已覆盖；固定正文编辑留痕遗漏见 R3-m1。 |
| `domain/item.ts:459` `newItem` | create：`创建` | 已覆盖。 |
| `domain/item.ts:477` `deleteItem` | note：`删除` | 模板可通过；**当前 service 删除流程只写 outbox／墓碑／审计，再 DELETE items，不持久化此条 timeline**，不能把领域返回值当作现行删除落库记录。 |
| `service/items.ts:398` `#insertNew`→`#writeTimeline` | 保存 newItem 的创建文案 | 没有自行改写内容。create/createMany 均经此入口；后续归属、提醒、业务日调整分别调用已有领域函数。 |
| `service/items.ts:554,558` `#applyIn`→`#writeTimeline` | 保存领域变化；AI 来源与普通来源分支各写一次 | toggleDone/setStatus/toggleMyDay/setPlanDate/setDomain/patch/delay、批量及 AI 动作共享；没有新文案。 |
| `service/items.ts:735-750` `#restoreField` | 撤回 priority/remindAt 调 patchItem，撤回 myDayDate 调 setPlanDate | 仍使用上述既有文案，没有“撤回 AI …”自由模板。 |
| `service/items.ts:755-759` `#writeTimeline` | `INSERT INTO timeline ... change.timeline.action/content` | 唯一 SQL 新增落库点，原样持久化上述模板。 |
| `service/items.ts:428-440` `#removeIn` | 删除时 timeline 随事项级联删除 | 没有另写“删除”或墓碑时间线；列此处避免误报遗漏。 |

`describe()` 各字段逐项核对（**[静态]** 文案枚举；**[实测]** NEW-W、产品 R2C06-writer、NEW-OMIT）：

| 字段 | 现行文案 | 结果 |
|---|---|---|
| text | `改标题` | 固定句遗漏 R3-m1；代码先处理 text，实际不会生成“清除标题”。 |
| note | `备注改为 <正文>`／`清除备注` | 前者按设计部分关闭时拒绝；后者固定句遗漏。 |
| steps | `改步骤`；若直接传 undefined 则可产生 `清除步骤` | 前者遗漏；后者亦未列入白名单，静态边界。UI 正常清空数组写“改步骤”，不把 undefined 情形算本轮正常 UI 复现。 |
| category | `分类改为 安全/质量/进度/协调` | 全枚举已覆盖；领域禁止清空，不缺“清除分类”。 |
| severity | `严重度改为 high/mid/low`／`清除严重度` | 已覆盖；“严重”不是现行原始枚举。 |
| priority | `优先级改为 high/normal`／`清除优先级` | 已覆盖。 |
| dueAt | `截止改为 D`／`清除截止` | 已覆盖。 |
| remindAt | `提醒改为 I`／`清除提醒` | 已覆盖；输入先规范化成 UTC ISO，只有日期的“提醒改为 D”不是现行输出。 |
| repeat | `重复改为每天/每周/每月/每年/每 N 天`／`清除重复` | 已覆盖，N 为 1～3650。 |
| tags | `改标签`／`清除标签` | 已覆盖，不发送标签原文。 |
| businessDate | `业务日改为 D`／`清除业务日` | 已覆盖。 |
| 多字段 | 上述短句用 `、` 连接 | PATCH 的管理字段组合已覆盖；含漏掉固定留痕的安全组合也会整体丢弃，见 R3-m1。 |

目录外补查：`core/import/rules.mjs` 的 `archiveTraceText` 产生“切换归档：自动闭环（原状态：未处理 OPEN／跟进中 FOLLOW_UP）”，当前白名单已收录，产品 writer 两例与 NEW-T 均通过。直接 due/remind 动作的“截止改为／提醒改为／清除”模板也测试了，但当前 `patchItem` 实际以 note 动作写这些文案；不把兼容模板误称成另一个现行 writer。

#### 3.2 槽位核验

**[静态]** 六个 action 模板都以 `^`、`$` 锚定，再校验完整匹配长度；不存在放行用的 `.*`、`.+` 或任意文字字符类。D 限年月日格式且 `isDateKey` 校验真实日历；I 限 UTC ISO、小时 00～23、分秒 00～59、三位毫秒；N 限 1～3650；所有枚举都是显式有限集合。PATCH 的 `(?:、PATCH)*` 只能重复有限结构短句，不能吞掉任意内容。照片判定里的宽字符类用于**拒绝**路径，不是放行槽位。

**[实测]** NEW-T 对下面每一个模板分支均构造前缀、后缀、尾部换行、零宽字符追加秘密；有日期／枚举槽位的再替换槽位，delay 则逐个替换五个 JSON 字段。每种攻击均跑七关闭组合 × 有／无关键词两路径，断言完整 deep 请求无合成秘密、无 timeline。正向 798 次，绕过 4550 次，合计 **5348/5348**；每次请求确实进入 fake deep 网关。全明细 `template-probes.json`，源码 `probes/new-whitelist.test.mts`。

下表 D=`2026-10-08`，D2=`2024-02-29`，I=`2026-10-08T10:20:30.456Z`；delay 展示 reason 与 toDue，固定其余字段为 fromDue=`2026-10-01`、note 空串、trigger=`due`。

| 分支 | action | 正向文案／槽位枚举 | 正反检查次数 |
|---|---|---|---|
| T01 | create | `创建` | 70，全过 |
| T02 | status | `闭环` | 70，全过 |
| T03 | status | `撤销闭环` | 70，全过 |
| T04 | status | `状态改为OPEN` | 84，全过 |
| T05 | status | `状态改为FOLLOW_UP` | 84，全过 |
| T06 | status | `切换归档：自动闭环（原状态：未处理 OPEN）` | 70，全过 |
| T07 | status | `切换归档：自动闭环（原状态：跟进中 FOLLOW_UP）` | 70，全过 |
| T08 | note | `加入我的一天` | 70，全过 |
| T09 | note | `移出我的一天` | 70，全过 |
| T10 | note | `安排日改为 D` | 98，全过 |
| T11 | note | `改为不安排` | 84，全过 |
| T12 | note | `归属改为工程` | 84，全过 |
| T13 | note | `归属改为日常` | 84，全过 |
| T14 | note | `删除` | 70，全过 |
| T15 | note | `分类改为 安全` | 84，全过 |
| T16 | note | `分类改为 质量` | 84，全过 |
| T17 | note | `分类改为 进度` | 84，全过 |
| T18 | note | `分类改为 协调` | 84，全过 |
| T19 | note | `严重度改为 high` | 84，全过 |
| T20 | note | `严重度改为 mid` | 84，全过 |
| T21 | note | `严重度改为 low` | 84，全过 |
| T22 | note | `优先级改为 high` | 84，全过 |
| T23 | note | `优先级改为 normal` | 84，全过 |
| T24 | note | `截止改为 D` | 98，全过 |
| T25 | note | `截止改为 D2` | 98，全过 |
| T26 | note | `清除截止` | 70，全过 |
| T27 | note | `提醒改为 I` | 98，全过 |
| T28 | note | `清除提醒` | 70，全过 |
| T29 | note | `重复改为每天` | 84，全过 |
| T30 | note | `重复改为每周` | 84，全过 |
| T31 | note | `重复改为每月` | 84，全过 |
| T32 | note | `重复改为每年` | 84，全过 |
| T33 | note | `重复改为每 1 天` | 84，全过 |
| T34 | note | `重复改为每 3650 天` | 84，全过 |
| T35 | note | `业务日改为 D` | 98，全过 |
| T36 | note | `改标签` | 70，全过 |
| T37 | note | `清除严重度` | 70，全过 |
| T38 | note | `清除优先级` | 70，全过 |
| T39 | note | `清除重复` | 70，全过 |
| T40 | note | `清除标签` | 70，全过 |
| T41 | note | `清除业务日` | 70，全过 |
| T42 | note | `分类改为 安全、严重度改为 high、优先级改为 normal、截止改为 D、提醒改为 I、重复改为每周、业务日改为 D、改标签` | 98，全过 |
| T43 | due | `完成一次，下次 D` | 84，全过 |
| T44 | due | `截止改为 D` | 98，全过 |
| T45 | due | `清除截止` | 70，全过 |
| T46 | remind | `提醒改为 I` | 98，全过 |
| T47 | remind | `清除提醒` | 70，全过 |
| T48 | delay | `reason=等材料；toDue=2026-10-08` | 154，全过 |
| T49 | delay | `reason=等材料；toDue=None` | 154，全过 |
| T50 | delay | `reason=等别人回复；toDue=2026-10-08` | 154，全过 |
| T51 | delay | `reason=等别人回复；toDue=None` | 154，全过 |
| T52 | delay | `reason=天气；toDue=2026-10-08` | 154，全过 |
| T53 | delay | `reason=天气；toDue=None` | 154，全过 |
| T54 | delay | `reason=图纸变更；toDue=2026-10-08` | 154，全过 |
| T55 | delay | `reason=图纸变更；toDue=None` | 154，全过 |
| T56 | delay | `reason=插了急事；toDue=2026-10-08` | 154，全过 |
| T57 | delay | `reason=插了急事；toDue=None` | 154，全过 |

#### 3.3 至少 20 个新增泄露探针及照片路径探针

**[实测]** NEW-N 自构 34 种新写法，每种七关闭组合 × 两路径，共 **476/476** 无秘密原文及 timeline；覆盖英语、全角、CR/LF、Unicode 行分隔、零宽、BOM、首尾空白、大小写、全部六个可发 action 及伪 JSON。下表 S 为合成标记 `独验秘密ZX91`；转义字符按原始表示列出。完整请求体在 `new-leaks.json`。

| ID | action | 原文 | 两路径／七关闭组合 |
|---|---|---|---|
| N01 | note | `nOtE = S` | 14/14 拒绝 |
| N02 | status | `TITLE CHANGED TO S` | 14/14 拒绝 |
| N03 | due | `sTePs: S` | 14/14 拒绝 |
| N04 | note | `ＮＯＴＥ：S` | 14/14 拒绝 |
| N05 | create | `ｔｉｔｌｅ：S` | 14/14 拒绝 |
| N06 | note | `备注\r\n改为 S` | 14/14 拒绝 |
| N07 | remind | `说明 S` | 14/14 拒绝 |
| N08 | note | `备​注改为 S` | 14/14 拒绝 |
| N09 | status | `标‍题 S` | 14/14 拒绝 |
| N10 | note | `﻿备注改为 S` | 14/14 拒绝 |
| N11 | create | ` \t创建 S ` | 14/14 拒绝 |
| N12 | due | `　截止改为 S　` | 14/14 拒绝 |
| N13 | note | `归属改为工程秘密S` | 14/14 拒绝 |
| N14 | note | `安排日改为 2026-10-08 S` | 14/14 拒绝 |
| N15 | due | `截止改为 S` | 14/14 拒绝 |
| N16 | status | `状态改为OPENS` | 14/14 拒绝 |
| N17 | status | `状态改为open S` | 14/14 拒绝 |
| N18 | remind | `提醒改为 2026-10-08T10:20:30.456ZS` | 14/14 拒绝 |
| N19 | note | `分类改为 安全、S` | 14/14 拒绝 |
| N20 | note | `严重度改为 HIGH S` | 14/14 拒绝 |
| N21 | note | `优先级改为 normalS` | 14/14 拒绝 |
| N22 | note | `重复改为每 3650 天 S` | 14/14 拒绝 |
| N23 | note | `业务日改为 2026-10-08\nS` | 14/14 拒绝 |
| N24 | note | `改标签\u0000S` | 14/14 拒绝 |
| N25 | status | `闭环\rS` | 14/14 拒绝 |
| N26 | create | `创建 S` | 14/14 拒绝 |
| N27 | delay | `{\"fromDue\":\"2026-10-01\",\"toDue\":null,\"reason\":\"天气\",\"note\":\"S\",\"trigger\":\"due\"}` | 14/14 拒绝 |
| N28 | delay | `{\"fromDue\":\"2026-10-01\",\"toDue\":null,\"reason\":\"天气\",\"note\":\"\",\"trigger\":\"due\",\"extra\":\"S\"}` | 14/14 拒绝 |
| N29 | note | `清除备注 S` | 14/14 拒绝 |
| N30 | status | `切换归档：自动闭环（原状态：未处理 OPENS）` | 14/14 拒绝 |
| N31 | note | `截止改为 ２０２６-１０-０８ S` | 14/14 拒绝 |
| N32 | note | `归属改为日常\tS` | 14/14 拒绝 |
| N33 | delay | `{\"note\":\"\\u72ec验秘密ZX91\"}` | 14/14 拒绝 |
| N34 | note | `截止改为 2026-10-08、备注改为 S` | 14/14 拒绝 |

**[实测]** NEW-P 的 18 种照片／路径，每种六个正常 action 加 append_photo、八开关组合、两路径，共 **2016/2016** 拒绝；全开也拒绝。照片探针 ID 与旧 P02 等不同，以下标作 NEW-P/Pxx。完整矩阵 `new-photos.json`。

| 照片探针 | 原文（S 为合成标记） | 每种检查 |
|---|---|---|
| NEW-P/P01 | `\\\\nas\\share\\${S}` | 112/112 拒绝 |
| NEW-P/P02 | `\\\\?\\C:\\${S}` | 112/112 拒绝 |
| NEW-P/P03 | `/vault/S.JPEG` | 112/112 拒绝 |
| NEW-P/P04 | `relative/S.PNG` | 112/112 拒绝 |
| NEW-P/P05 | `D:/private/S` | 112/112 拒绝 |
| NEW-P/P06 | `d:S` | 112/112 拒绝 |
| NEW-P/P07 | `C:\\private\\${S}` | 112/112 拒绝 |
| NEW-P/P08 | `备份 S.HEIC` | 112/112 拒绝 |
| NEW-P/P09 | `备份 S.WEBP` | 112/112 拒绝 |
| NEW-P/P10 | `备份 S.GIF` | 112/112 拒绝 |
| NEW-P/P11 | `PhOtO S` | 112/112 拒绝 |
| NEW-P/P12 | `\n图片：S\r\n` | 112/112 拒绝 |
| NEW-P/P13 | `  照片 S ` | 112/112 拒绝 |
| NEW-P/P14 | `/a b/S.jpg?token=FAKE` | 112/112 拒绝 |
| NEW-P/P15 | `//nas/share/S.JpEg` | 112/112 拒绝 |
| NEW-P/P16 | `folder\\${S}.txt` | 112/112 拒绝 |
| NEW-P/P17 | `/folder/S.data` | 112/112 拒绝 |
| NEW-P/P18 | `{\"reason\":\"天气\",\"note\":\"\\\\\\\\nas\\\\share\\\\${S}\"}` | 112/112 拒绝 |

独立 NEW-W 另直接调用领域函数生成 **43 个管理结构写入场景** × 七关闭组合 × 两路径，共 **602/602** 保留；产品 R2C06 的 52 个领域／归档 writer 场景也随全量测试通过。这两组的通过范围不包含 NEW-OMIT 找到的正文编辑固定留痕，不能据此宣称无遗漏。

#### 3.4 三开关全开兼容性与照片识别范围

**[实测]** 从 `git show c15fc47:...` 读取第一阶段的 timeline/answer/run 三个模块到外部目录，固定其依赖指向同一副本的未改模块；没有 checkout 或覆盖副本文件。97 个模板／普通／未知／英文／全角／换行／零宽内容 × 两路径共 **194 次**，逐个比较完整 deep JSON 请求体，全部与第一阶段相同，没有新增误拦。证据 `all-open-compatibility.json`、`probes/baseline-origins.json`。这项对比明确排除返工单要求新增排除的照片及路径内容。

**[实测]** 额外探明的字面边界：`/vault/S`、`//nas/share/S` 这种没有扩展名、盘符或照片字样的正斜杠串，以及 `ｐｈｏｔｏ S`、`ph\u200boto S`、`Ｃ：／S`，在三开关全开时仍发送；任一正文开关关闭时拒绝。五种 × 两开关情形 × 两路径，共 20 次，见 `literal-policy-boundaries.json`。无扩展名的 `D:/...`、`d:...`、反斜杠 UNC 已由 NEW-P 验证拒绝。**[静态／口径]** 返工单规定的是盘符冒号、双反斜杠或“带扩展名”的 `/` 路径，以及字面照片词；没有要求 Unicode 规范化或无扩展名 `/` 一律拒绝。因此这些是明确保留的规则边界，不冒称“任何编码、任何无扩展名照片都识别”，也不擅自扩大返工单据此判一个新泄露缺陷。

### 四、指定旧探针复跑与口径变更

**[实测]** 旧探针先逐字节备份、SHA256 核对；仅改外部副本的证据路径及与返工单冲突的预期，不修改旧探针或产品测试。`probe-origins.json` 保留来源和哈希。

| 探针 | 复跑结果与证据 |
|---|---|
| ADV-permissions | 原 30 写法、八组合、两路径、timeline 总关对照全部保留；新口径只允许全开发送未知原文，540/540。`adversarial-permissions.json`。 |
| ADV-photo／F06～F12 | F01～F12 全部重跑，24/24 拦住，其中 F06～F12 的 14 次不再外发。`adversarial-photos.json`。 |
| IPC-R06/R09 | 外置探针改为断言 BAD_PARAMS、被拒 action 不执行、已有与跨窗任务不误 abort；通过。`ipc-resolved.log`。 |
| IPC-R11 | 原生产 transport 探针保留：调用方同 ID 被替换为不同 UUID，取消 ask 不伤 recognize；通过。 |
| IPC-R01～R15 | 当前实现上的整套旧探针适配新要求后 **22/22**。同方法替换覆盖两方法 × 同／不同 ID；整窗关闭覆盖两种启动顺序及其他窗口隔离；导航、崩溃、迟到 finally、500 个结束请求清理等均过。R13 仅对上一轮基线说明旧残留，不混作当前行为。 |
| P02、P04、P05 | **6/6**；P02 四字段仍断言被关字段及片段不出现，其余允许的正文片段保留。按新要求把“未知 timeline 必须有一条”改为不存在；P04/P05 增加 deep 确实执行及无泄露硬断言。`P020405.log`。 |
| L5／L6／L7、Q1 | 3/3＋1/1；找不到原条目拒绝、真实 describe、旧备注变体、重复完成推进均保留。`L567.log`、`repeat.log`。 |
| R1r／V1／V2／V3 及补充 | 连同两份产品 ask renderer 测试 **33/33**。V1-corrected 确认真正 DONE 时只 get 不 toggle；V2-asserted 确认新文案且结论／复制消失；V3 两返回顺序都只用新结果。`renderer-probes.log`、`historical-renderer-out.txt`。 |

旧断言原样跑的失败没有隐藏：`old-adversarial.log` 的旧规则会要求“只要相关开关开着，未知时间线仍发送”，这与返工单“任一关即严格白名单”冲突；旧结构正例“严重度改为 严重”和只有日期的提醒也不是现行 writer 输出。`old-P020405.log` 有三处因未知 timeline 已被删除而访问 length 失败。`old-ipc-resolved.log` 的 R06/R09 仍要求接受撞号，因正确 BAD_PARAMS／任务数变为 2 而失败；R11 原样通过。这些是旧预期失效，和上节仍真实失败的 IPC-X/X2、NEW-OMIT 分开记录。

**探针环境与判定器修正：**首轮外置 IPC 配置未把 Electron mock 解析到副本共享依赖的同一入口，`ipc.log` 有 9 项 `ipcMain` 未定义；在外部 config 明确 alias 后 `ipc-resolved.log` 22/22。没有启动 Electron，也没有改产品。NEW-ON 最初用内存 `itemHits` 推定 NUL 后关键词会命中，漏考虑数据库 LIKE 路径；最终改成直接比较第一阶段完整请求体，NUL 用例也保留，194/194。初始日志仍在 `new-whitelist.log`；不将这些探针问题算产品缺陷或删除用例来获得通过。

### 五、已关闭项抽查与指定变异

| 项目 | 本轮结论与依据 |
|---|---|
| 第一阶段 B1 | 仍关闭。P04 真实 `svc.patch(note)` 产生的原文在两路径均不发；产品 R104 通过。 |
| B2 | 仍关闭。P02 四开关与 R102/R103 通过；M03、M04 均被捕获，见下表。 |
| I1 | 仍关闭。D2U03/D2U04 通过，卡片仍用无 AI 信封的 `items.toggleDone`；Q1 独立实测重复待办保持 OPEN，截止推进一周。旧 Q1 的“ask card=setStatus”测试标题只是历史文字，不是当前卡片调用结论。 |
| I2 | 仍关闭。P05、F05 与新增 append_photo 组合均不发；其他照片规则也按 R2-I2 通过。 |
| I3 | 仍关闭。R1r 四次 searchOnly 为 false/true/true/true；R1U01 通过。 |
| I4 | **[静态]** 旧 ask-demo 文件不在当前目录；app/main/core/build/package.json 检索无引用；未恢复孤立演示页。没有运行真实小窗或截图，保持本阶段接入范围。 |
| 2a N-m1 | 仍关闭。A2U01/02 与 V1-corrected：先 get、已完成则不写，更新卡片并提示；读失败不写。get→toggle 仍非跨窗口原子条件更新，结论限于任务指定过期卡片场景。 |
| N-m2 | 仍关闭。A2U03 两时序／错误、A2U04、新旧 V3 通过；序号阻止旧刷新覆盖新结果／本机动作。 |
| N-m3 | 仍关闭。A2U05/06、V2-asserted：依据全删且非依据仍在时显示“依据的事项已经不在了”，隐藏结论与复制。 |
| n4 | 仍关闭。A2C04、L5 直接验证无原条目、时间戳／片段不匹配拒绝；N3 被捕获。 |

除 I4 和注明的能力边界为静态检查，上表行为证据均为本轮实测。

| 指定变异 | 本轮业务捕获 | 恢复校验 |
|---|---|---|
| M03：移除 `allowed &&` | 退出 1；R102-steps、R102-note、R104-true 失败 | answer.ts 从磁盘备份恢复，SHA256 相同。 |
| M04：无关键词路径强制传 `{...scope,timeline:true}` | 退出 1；R103 失败 | 同上。原 `else if(scope.timeline)` 已不存在，使用与前轮相同的语义变异，未伪称执行字面替换。 |
| N3：移除 `origins.length > 0 &&` | 退出 1；A2C04 失败 | timeline.ts 从磁盘备份恢复，SHA256 相同。 |

**[实测]** 变异前及全部恢复后六份 core 定向测试均 **142/142**。每次变异前单独复制磁盘备份并核验，finally 恢复后再次核验；并非 git reset。`mutation-summary.json`、`mutation-runs/` 保留三组 caught=true/restored=true 及日志。哈希：timeline.ts=`042a58d7274f15a415b0d870a9358f3cc1cd65422d15c9515e469ed7a0d0b2cf`；answer.ts=`bb38866755b6b47f6838d85b075d6406837d2bd3ed36bd2f772360384d73643d`。

### 六、门槛复跑

**[实测]** 命令进程 cwd 为 `D:\CCSwitch\claude\agent-tmp\p2ask2\recheck1\cwd`；Git Bash 首句执行 `export PATH="/c/Program Files/nodejs:/c/Program Files/nodejs/node_global:$PATH"`，再用 `npm --prefix D:/CCSwitch/claude/site-windows-todo-p2ask2 run <任务>`。npm 脚本内部进入包目录是 npm 的标准行为。日志全部外置，只回显结尾；汇总统计见 `audit-summary.json`。

| 门槛 | 实测结果 | 日志 |
|---|---|---|
| typecheck | 退出 0；边界检查与四份 tsconfig 通过 | gate-typecheck.log |
| test | 退出 0；core **1251/1251**；renderer/main **1312/1312**，76 文件 | gate-test.log |
| lint | 退出 0；**错误 0、警告 63 ≤ 65** | gate-lint.log |
| docs:check | 退出 0；218 Markdown、825 本地链接、断链 0 | gate-docs-check.log |
| git diff --check | 退出 0；只有已有 LF/CRLF 提示 | gate-diff-check.log |

完整门槛运行后做过的三次源码变异均恢复，定向测试再过且整份副本哈希与门槛时一致；报告追加后的 docs/diff 再检查见本节末的最终补记。实施方的 build 与新测试 30 连跑没有被冒称为本轮独立执行；本次按用户指定复跑上述五项门槛。

### 七、完整性、证据与范围

- **[实测]** 起始对副本 **1554 个文件**做 SHA256 快照和逐字节备份复核，含 dist；排除 `.git` 和共享 node_modules。未发现数据库文件；没有读取或复制正式／开发库。`hash-start.json`、`backup-start/`。
- **[实测]** 旧探针先备份并核对；调整都在外部 `probes/`、`ipc/`。renderer 历史探针仅临时复制到原本不存在的 `app/test/zz-review-historical.test.tsx`，try/finally 删除，未改已有测试。三次必要变异均按用户要求从备份恢复并核对 SHA256，未留下修复。
- **[实测／插桩]** 当前 IPC 外置复制件只增加 `reviewSnapshot()`；脚本验证删除这一个方法后与起始生产文件文本完全一致。撞号、新 reentry 缺陷及普通 IPC 均另在生产原件上验证。
- **[实测]** 写报告前 `hash-mid.json` 与开始的 1554 个文件完全一致，新增／删除／变化均为 0；证据 `integrity-mid.json`。报告原字节保留为前缀。结束快照和唯一差异核对见 `hash-end.json`、`integrity-end.json`。
- **[静态]** 已复核工作区 diff，包括已有及新增测试：未见数据库／同步／remote／线 B／rpc dispatch 契约变化，未改 CaptureApp 或 IPC transport；新增白名单测试沿用新安全口径，没有放宽正文权限断言。完整待审 diff 存 `reviewed-working-diff.patch`。本轮发现的例外已单列，不用“全量测试绿”代替行为结论。
- 未显示任何窗口、启动 Electron／dev／打包产物、截真实屏幕或模拟键鼠；未调用真实 AI、同步或 WebDAV、未找 key；未 commit/push/reset/stash/clean/checkout，未安装依赖或使用 npx。所有外泄观察是合成内存库＋假网关捕获，不是真实外发。

复现入口：`gates.sh`（五项门槛）、`replays.sh`（旧探针／指定变异）、`new-final.sh`（新白名单检查）、`ipc-extra.sh`（R3-I1，应退出 1）、`omissions.sh`（R3-m1，应退出 1）。`new-checks.sh` 包含外置 IPC 重跑；修正后的成功日志为 `ipc-resolved.log`。先读相应脚本，避免把旧口径故意保留的失败或历史对照当作当前产品回归。


**最终补记 [实测]：**追加本节后 docs:check 与 git diff --check 均退出 0，218 份 Markdown／825 本地链接／断链 0。结束 SHA256 清单仍为 1554 个文件，唯一变化为本终验报告，其余 **1553 个文件与开始一致**，无新增或删除；报告原有字节完整保留为前缀。最终清单、报告哈希及校验断言见 `hash-end.json`、`integrity-end.json`、`final-evidence.json`。独立失败仍为 IPC-X/X2 两项及 NEW-OMIT 一项，结论维持不通过。


## 2a 复验 2

- 日期：2026-10-04（America/Los_Angeles）。独立只读复验；永久改动仅为本节追加。按本次明确要求短暂施加四个源码变异，均从磁盘备份恢复并核对 SHA256，未留下产品、测试或其他文档修改。
- 对象：`D:\CCSwitch\claude\site-windows-todo-p2ask2`，分支 `codex/p2-ask2`，HEAD `c15fc47cf613aabdf93279a636387e327141a578`。保留实施方全部未提交改动。
- 依据：本报告「2a 复验 1」、`D:\CCSwitch\claude\devin-jobs\p2ask2-r2.md`、交付说明「2a 返工 r2」。实施方 r2 的绿灯及设计方初验只作线索，不代替本轮证据。
- 证据根：`D:\CCSwitch\claude\agent-tmp\p2ask2\recheck2\`；以下证据路径均相对此目录。**[实测]** 为本轮独立执行，**[实测／插桩]** 为只在外置复制件增加私有表观察方法，**[静态]** 为源码与语义判断。模板和历史回归分开并行审查后，主复验方检查探针、源码及原始数据，并在变异全部恢复后亲自复跑。

### 结论：通过

**R3-I1、R3-m1 均关闭。**上一轮 `ipc-extra.sh` 的 IPC-X／IPC-X2 与 `omissions.sh` 的 NEW-OMIT 均退出 0；恢复旧登记顺序后，原反例及产品新增回归能按业务断言变红。新增九类登记重入／交错场景共 40 例、六固定模板 5248 次检查、指定历史探针和三项历史变异均达到预期，五项门槛全部通过。

**新增问题：阻断 0、重要 0、次要 0。**保留两个明确边界：取消尚不存在的编号不阻止未来请求；abort 监听器自行抛出的异常仍遵循 Node 的异步未捕获异常传播。后者在没有异常观察器的隔离 Node 对照中退出 1，不属于“主进程容错通过”，详见下文；没有把这一预期失败藏进全绿结论。没有执行真实 Electron／小窗／真实服务验证。

### 一、R3 两项及关联旧项

| 项目 | 状态 | 本轮依据 |
| --- | --- | --- |
| R3-I1 同步重入破坏登记 | **关闭** | **[实测]** IPC-X／IPC-X2 2/2，退出 0，`ipc-extra.log`、`ipc-reentry.json`、`ipc-reentry-collision.json`。新请求受整窗取消，重入跨方法撞号返回 BAD_PARAMS 且 action 不执行。**[静态]** `main/src/capture-ai-requests.ts:14–18` 先登记新控制器及窗口表、占住编号，再 abort 旧控制器；`:20–21` 保留控制器和表身份保护，`:17,27–41` 保护整窗取消期间重入。 |
| R3-m1 六个无正文固定句遗漏 | **关闭** | **[实测]** NEW-OMIT 原四场景 × 两路径 8/8，脚本退出 0，`structural-omissions.log/json`；本轮完整开关、组合及正文攻击矩阵 5248/5248。**[静态]** `core/src/ask/timeline.ts:19–24` 六句同表生成模板与类别映射，`:48–52` 完整匹配后逐段授权。 |
| R2-m1 同窗跨方法编号冲突 | **由部分关闭转为关闭（本次登记契约）** | 原 IPC-X2 及 A02 捕获回调重入；同窗活动登记编号唯一，跨窗允许同编号，同方法替换只保留最新未取消控制器。产品 IPC／transport 测试也在全量门槛通过。取消后的编号可复用，已 abort 但尚未结算的旧 Promise 不算活动占用。 |
| R2-m2 cancel 不立即删表 | **仍关闭** | **[实测／插桩]** 各场景均在受控 Promise 尚未完成时检查整窗取消后窗口表、方法登记及 cancelling 集合为空；迟到 finally 后再查仍为空。没有把“Promise 被强制终止”作为取消含义。 |
| R2-I1／R2-I2 | **仍关闭（既定严格白名单、照片字面规则）** | ADV-permissions 540/540、ADV-photo 24/24、正文攻击矩阵通过；对应函数除新增六固定句及其权限检查外未放宽正文或照片规则。 |

旧入口先备份并核 SHA256，再复制到本轮目录执行；只替换证据根 `recheck1 → recheck2`，断言不变，原探针与旧日志未覆盖。`probe-origins.json`、`backup-probes/` 留有来源及备份。原 IPC-X 中历史版本对照的标签 `r1` 沿用旧探针文字，实际生产导入指向本次 r2 文件，不能误读为重新执行了 r1 代码。

### 二、独立对抗性在途登记审查

`ipc/adversarial.test.ts` 为本轮新写；每例记录关键交错后的全部活动 signal、编号和窗口。八类场景分别对 ask／recognize 两种方法顺序、生产原件／外置插桩件执行，合计 32/32。插桩仅加入 `reviewSnapshot()`；脚本断言去掉该方法后与起始生产源码完全一致。异常场景另外在隔离 Node 子进程执行 8/8，合计 **九类、40/40**。

表中的“唯一”指同一窗口内未取消的活动请求；跨窗口同编号合法。“无泄漏”不仅检查最终结算，还在整窗取消后、Promise 未结算时检查 0 窗／0 表项；所有插桩例同时检查取消标记集合清空。生产原件重复验证 signal 与拒绝行为，私有表观察结果不冒称在生产对象直接读取。

| ID／场景 | 实测交错与业务结果 | 表项无泄漏 | 编号唯一 | 整窗覆盖 |
| --- | --- | --- | --- | --- |
| A01：abort 回调取消整窗 | 旧方法的 abort 同步取消窗口，同时已有另一方法；新替换请求和兄弟请求均已 abort，之后编号可合法复用。4/4。 | 通过 | 通过 | 通过 |
| A02：abort 回调同编号换方法 | 外层先登记 shared，旧 abort 回调以 shared 发起另一方法；重入者 BAD_PARAMS，action 未执行，新外层请求保留。4/4。 | 通过 | 通过 | 通过 |
| A03：abort 回调抛异常 | 分别由“替换旧请求”和“整窗取消”触发 throw；两个方法顺序、原逻辑／插桩副本共 8 例。错误被隔离探针观察一次后，兄弟请求／新请求的取消和占号约束仍成立。8/8；异常传播边界见下。 | 通过 | 通过 | 通过 |
| A04：旧 finally 晚于新登记 | 先取消 old，再以同 ID、另一方法登记新表，随后结算 old；新项仍在，第三次跨方法撞号拒绝。4/4。 | 通过 | 通过 | 通过 |
| A05：两窗口交错 | A 旧 abort 回调取消 B 并在 B 用旧编号重开请求，A 同时完成替换；再取消 A，B 保持活跃，B 内撞号拒绝，最后 B 整窗取消。4/4。 | 通过 | 通过 | 通过 |
| A06：cancel 先于 run | 对空窗口先定向取消 future、再整窗取消；空表不留下占用。后续 future 请求合法运行，跨方法同号拒绝，后续整窗可取消。4/4。 | 通过 | 通过 | 通过 |
| A07：run 后、action 微任务前 cancel | 登记后立即定向取消，此时 action 尚未执行；同号另一方法可重开。旧 action 开始时 signal 已 abort，旧 finally 不删新项。4/4。 | 通过 | 通过 | 通过 |
| A08：整窗取消回调中重开并嵌套 cancel | 两方法各自 abort 回调再次 cancel 并重开请求；重入请求立即 abort，另一窗口不受影响；取消栈退出后正常请求可运行。4/4。 | 通过 | 通过 | 通过 |
| A09：abort 中再次替换，两个旧 finally 迟到 | old→middle 过程中回调又登记 latest；old/middle 均 abort，逆序结算两个旧 Promise 后 latest 仍受登记与取消管理，撞号仍拒绝。4/4。 | 通过 | 通过 | 通过 |

证据：`ipc/adversarial.log/json`、`ipc/throws.json`、`ipc/A03-*.log`；入口 `ipc/run-adversarial.sh`、`remaining.sh`。`remaining.sh` 也包含会恢复的顺序变异，复跑前应先阅读。

**[实测：异常边界]** Node 原生 AbortSignal 将监听器 throw 作为异步未捕获异常报告，不会让 `controller.abort()` 同步中断当前删表和后续 controller 的 abort。八例仅在独立子进程安装测试用 `uncaughtException` 观察器，以便继续验证表、编号和整窗取消；生产代码没有新增异常处理。无观察器对照先记录 `allSignalsAborted=true`、空窗口表与空 cancelling 集合，然后以预定错误 `SYNTHETIC_ABORT_LISTENER` **退出 1**，日志 `ipc/throw-unhandled.log`。因此可确认登记操作完整，不能据此声称任意回调异常不会结束主进程或不会出现 Electron 错误提示。本轮没有启动 Electron 来验证后者。**[静态]** 当前调用链未发现主动这样抛错并重入登记器的生产消费者，且改动前后均使用原生 abort；按登记完整性要求记为运行时边界，不列本次新增缺陷。

**[实测＋静态：早到 cancel]** A06 验证不存在请求时 cancel 是空操作，不建立未来取消记录；A07 覆盖已登记但尚未 dispatch 的取消。`app/src/lib/ipc-transport.ts:127` 发送前拒绝已经 abort 的 signal；`main/src/ipc.ts:63` 关窗时先注销可信窗口再整窗取消，后来的 IPC 请求经过 sender 校验拒绝。这里未声称登记器自身会永久封禁已取消的 sender。

### 三、旧顺序变异及历史变异

**[实测]** 每次变异前新建磁盘备份并比对 SHA256；变异运行在 try/finally 内，finally 从备份恢复，再核 SHA256。无 git reset／checkout。各红灯都检查了指定业务用例失败，并排除了导入、语法、转换及未处理拒绝导致的假红。

| 变异 | 红灯／恢复后证据 | 状态 |
| --- | --- | --- |
| R3-I1：恢复先 abort 后登记 | 临时把窗口表 set 与旧 abort 移到新 controller／方法登记前。原 IPC-X、IPC-X2 **2/2 失败、退出 1**；产品 R3M01～04 两方法 **8 项失败、退出 1**。恢复后原探针 **2/2**、产品 r2 **11/11** 通过。`order-mutation.json`、`mutation-runs/order-*.log`。 | 捕获、恢复通过 |
| M03：移除 `allowed &&` | R102-steps、R102-note、R104-true 失败，退出 1。 | 捕获、恢复通过 |
| M04：无关键词过滤强制 `timeline:true` | R103 失败，退出 1。原先字面的 else-if 已不存在，执行与上一轮相同的语义变异。 | 捕获、恢复通过 |
| N3：移除 `origins.length > 0 &&` | A2C04 失败，退出 1。 | 捕获、恢复通过 |

后三项证据为 `mutation-summary.json`、`mutation-runs/{N3,M03,M04}.log`。变异前与全部恢复后的六份 core 定向测试均 **142/142**；恢复后又复跑新增 IPC、模板和指定历史探针。

| 恢复文件 | 变异前后共同 SHA256 |
| --- | --- |
| `main/src/capture-ai-requests.ts` | `1c53ea916c58567ddb7444780db61c550b40d6433508f868bf36471ebf0be622` |
| `core/src/ask/timeline.ts` | `b85f90afad12defff2195f2256bd8223741e6d2ad78dda25b370ea4580d3eaf4` |
| `core/src/ask/answer.ts` | `bb38866755b6b47f6838d85b075d6406837d2bd3ed36bd2f772360384d73643d` |

### 四、六固定模板、逐段授权与正文边界

**[实测]** `templates/template-adversarial.test.mts` 使用真实 `askRun`、ItemService 和独立内存库；仅 AI 网关为假响应，每次确认 fast/deep 各执行一次、关键词／无关键词分支准确，并检查实际 deep JSON。共 **6 组、5248 次：允许 514、拒绝 4734、预期差异 0**。

| 写法 | 自身类别 | 单句全部正文开关 × timeline × 双路径 | 与合法结构句用顿号拼接于首／中／尾 |
| --- | --- | --- | --- |
| 改标题 | title | 32/32 | 96/96 |
| 清除标题 | title | 32/32 | 96/96 |
| 改步骤 | steps | 32/32 | 96/96 |
| 清除步骤 | steps | 32/32 | 96/96 |
| 改备注 | note | 32/32 | 96/96 |
| 清除备注 | note | 32/32 | 96/96 |

上述每句只在自身开关与 timeline 打开时发送，无关正文类别关闭不会误挡。六句同条的六种轮换另做 **192 次**：任一涉及类别关闭，整条都不发。未知段、正文段、伪装固定句的正文段位于顿号首／中／尾共 **2304 次**；前后缀、LF／CRLF／Unicode 行分隔、尾换行、空段和双顿号 **1728 次**。任一正文权限关闭时全部挡住；timeline 关闭时全部挡住。八种实际 `patchItem→describe` 输出另做 **256 次**。

**[静态]** 模板仅新增六个精确常量，没有 `.*`、`.+` 或任意正文字符槽；`:48` 检查正则完整匹配，避免尾换行被 `$` 放行，`:50–52` 对 `、` 分隔的每段查自身开关。日期／枚举／有界整数约束和照片拒绝逻辑未被改宽，两条正文外发路径共用过滤函数。正文三开关全开且 timeline 开启时，原有一般正文允许语义保留，不能把这个合法分支误报成新增出口；“没有给正文开出口”结论限于权限关闭分支及本轮测试范围。

**[实测＋静态]** `domain/item.ts:401–412` 当前 text（含空串）产出「改标题」，steps 空数组产出「改步骤」，steps undefined 可产出「清除步骤」，空 note／undefined 产出「清除备注」；非空 note 是「备注改为 <正文>」。当前 describe 不自然产生「清除标题」「改备注」，这两句按返工单用内存时间线注入实测支持，未冒称其为现行自然产出。

证据：`templates/results.json` 保存 5248 条开关、输入、预期和实际 JSON；`summary.json`、`run.log`、`findings.md`。探针初版误把关键词搜索片段当作保留尾换行的原文，产生一次测试自身失败，保留 `harness-initial.log`；仅修外置预期片段后复跑，生产代码未改。引用源文件 75/75 开始、结束和备份 SHA256 相同。

### 五、已关闭项抽查与 diff 审查

| 要求 | 本轮实测结果／状态 |
| --- | --- |
| ADV-permissions | **540/540**；30 写法 × 八正文开关 × 两路径，再加 timeline 总关对照，无权限关闭内容泄露。 |
| ADV-photo | **24/24**；F01～F12 × 两路径均不外发照片内容。 |
| P02 | **4/4**；title／steps／note／timeline 分别关闭时，字段键和对应命中片段不发。 |
| P04 | **1/1**；真实 svc.patch(note) 留痕在有／无关键词路径均不携带关闭备注正文。 |
| P05 | **1/1**；无关键词路径 append_photo 不外发。 |
| M03／M04／N3 | 均按指定业务断言捕获，恢复后 142/142；详见第三节。 |

历史探针运行入口 `regression-review/run-probes.sh`，日志 `adversarial.log`、`P020405.log`，完整观测 `adversarial-permissions.json`、`adversarial-photos.json`。先备份旧探针、核 SHA256，再仅替换副本中的证据输出目录；原探针前后哈希一致，未改断言。

**[静态，另有全量测试支持]** 审查相对 c15fc47 的所有产品／测试 diff 及七份未跟踪测试，并比较复验 1 的 18 份相关文件；13 份字节不变，r2 仅改变两个产品文件、一份旧测试并新增两份 r2 测试。旧负例「清除备注」改成「清除备注 私密正文」符合新规格，新的正反开关矩阵补足原合法样本，不属于删除安全断言换绿灯。记录见 `regression-review/product-and-test-comparison.json`、`reviewed-working-diff.patch`。

I1 的 `items.toggleDone`、I3 的 searchOnly 传递、N-m1 的过期卡片先 get、N-m2 的刷新序号、N-m3 的依据删除文案及隐藏结论／复制、n4 的来源存在性检查均保留；I4 的 ask-demo 文件和引用未恢复。有关 renderer／main 测试在本轮全量 test 中执行通过，但未运行真实 UI。get→toggle 不是跨窗口原子更新、照片识别限既定字面规则等既有范围不变。未见新增静默兜底、吞异常、重复逻辑、死代码、数据库／同步／remote／线 B／RPC 业务契约变更。

### 六、五项门槛

**[实测]** 所有门槛的命令进程 cwd 均为 `D:\CCSwitch\claude\agent-tmp\p2ask2\recheck2\cwd`。`gates.sh` 首句执行 `export PATH="/c/Program Files/nodejs:/c/Program Files/nodejs/node_global:$PATH"`，然后用 `npm --prefix D:/CCSwitch/claude/site-windows-todo-p2ask2 run <任务>`，最后 `git -C <副本> diff --check`。npm 内部按正常规则进入包根；日志全部放本轮证据根，命令只回显结尾。

| 门槛 | 结果 | 证据 |
| --- | --- | --- |
| typecheck | 退出 0；边界检查及四份 tsconfig 通过 | `gate-typecheck.log` |
| test | 退出 0；core **1277/1277**；renderer/main **1323/1323**，77 文件 | `gate-test.log` |
| lint | 退出 0；**0 错误、63 警告 ≤ 65** | `gate-lint.log`、`audit-summary.json` |
| docs:check | 退出 0；218 Markdown、825 本地链接、断链 0 | `gate-docs-check.log` |
| git diff --check | 退出 0；仅已有 LF/CRLF 提示 | `gate-diff-check.log` |

门槛后四个源码变异都恢复到门槛时原哈希，并完成定向复跑；不把实施方 build／30 连跑写成本轮执行。报告追加后的 docs:check、diff-check 再核结果见 `final-docs-check.log`、`final-diff-check.log`、`final-status.txt`。

### 七、完整性与最终证据

- **[实测]** 开始对副本 **1555 个文件**做 SHA256 快照及逐字节外置备份校验，含 dist；排除 Git 元数据 `.git` 与共享 `node_modules`，未发现需要读取或复制的数据库文件。`hash-start.json`、`backup-start/`、`integrity-start.json`。
- **[实测]** 四个源码变异均逐次从磁盘备份恢复并核 SHA256；外置插桩与导入路径改写的逆变换也做严格相等校验。产品测试及已有其他文档未修改，未临时往副本注入新测试。
- **[实测]** 写本节前 `hash-mid.json` 与起始 1555 文件完全一致，变化／新增／删除均为 0。结束 `hash-end.json`／`integrity-end.json` 验证唯一变化为本终验报告，其余 **1554 个文件 SHA256 相同**，无新增、删除；报告全部原字节保留为前缀。主审计汇总 `audit-summary.json`，最终报告哈希及门槛复核 `final-evidence.json`。
- **[实测范围]** 未显示任何窗口，未启动 Electron／dev／打包产物，未截真实屏幕或模拟键鼠；未打开或复制正式／开发库，未连同步或 WebDAV，未调用真实 AI 或找 key。所有外发观察均为合成内存库加假网关的本地请求体捕获。
- 未 commit、push、reset、stash、clean、checkout，未安装依赖或用 npx。当前未提交状态及分支／基线保留；只追加本节，结束只读复验。

---

## 2b 终验

- 日期：2026-10-05；独立 Codex 验收，只评审。副本 `D:\CCSwitch\claude\site-windows-todo-p2ask2b`，分支 `codex/p2-ask2b`，HEAD `2910e595833b1f1a68afe6f029e33e20629f8256`，交付增量未提交。
- 依据：`devin-jobs/p2ask2b.md`、`p2ask2b-r1.md`；D2 交付说明第 18、19 节；本报告 2a、m3、N-I1 历史口径；线 E 交付说明 r7～r10；`05-找回与问答.html`、`v3-全套.html`。
- 本轮证据根：`D:\CCSwitch\claude\agent-tmp\p2ask2b\review\`，下文日志均相对该目录。命令外层 cwd 为其 `cwd`；PATH 先加入 `C:\Program Files\nodejs`、`C:\Program Files\nodejs\node_global`，npm 检查均用 `npm --prefix` 指向交付副本或明确标注的临时副本。日志只读取结尾。
- **[实测]** 表示本轮运行；**[静态]** 表示源码／样式核对；**[实施方证据]** 不冒称本轮独立运行。仅在本文件末尾追加报告；产品代码、产品测试及其他已有文档未修改。

### 结论：通过

五项门槛全部通过；四项指定变异及三项追加变异全部被抓住，每项还原后 SHA256 一致。写／问隔离、取消与识别互不影响、两端 id 校验和可信发送方、加载完成后定位及执行时再查截图守卫、未答标记清除时机均符合当前口径。未发现阻断或重要问题；留一项次要焦点样式问题。**真实输入法：待上屏验证。桌面上屏：待上屏验证。** 这两项按本次要求不计为不通过。

### 一、问题清单

**阻断：无。重要：无。**

**次要 2b-m1：问模式顶栏的外扩焦点圈与外壳同色。** [组件诊断＋样式静态]

- 位置：`app/src/capture/capture.css:40` 的焦点圈使用 `--ink`，问模式外壳在 `:185` 使用 `--btn`；顶栏按钮位于 `app/src/capture/CaptureApp.tsx:438`、`:445`。两主题中 `--ink` 和 `--btn` 相等，见 `app/src/styles/tokens.css:38`、`:50`、`:241`、`:251`。
- 纸色为 `#28251f`，暖墨为 `#ece6db`；组件诊断把真实 CSS 的颜色令牌展开后，分别得到同色的 outline 和外壳背景。分段轨道仍有自己的底色，但外扩到外壳上的焦点圈部分缺少对比。依据区自己的 `currentColor` 焦点规则未受影响。
- 证据：`ui-components/focus-light.json`、`focus-dark.json`；`ui-probe.log` 的两条 `REV-STYLE`。这里验证了颜色规则，未声称已观察到桌面上的最终像素。
- 建议：后续对问模式顶栏补一个对比色焦点圈覆盖和对应组件／样式断言。本轮不修改。

### 二、逐项核对

| 核对项 | 本轮证据与判断 |
| --- | --- |
| 原话与问题隔离 | **[实测]** 产品 2bU1、外置 REV-ISO。切问时问题为空，写的原话保留；`ask.run` 参数仅含输入的问题。问题标记不进入 `capture.recognize`、`capture.saveState` 或 `items.createDrafts`。外置探针让识别在途完成、更新原草稿并实际点击保存，再检查载荷。**[静态]** `CaptureApp.tsx:61`、`:63`、`:133`、`:455`、`:462` 分别保存写状态、问题状态和写状态的序列化入口，模式／问题不在可恢复状态里。 |
| 取消与识别隔离 | **[实测]** 2bU2/U3、2bM1、REV-ISO：切换离开问、Esc 取消、关闭和失焦取消问答；识别的请求编号未被取消，迟到问答结果不回显，识别结果正常进入写草稿。**[静态]** `CaptureApp.tsx:170`、`:216`、`:227`；`useAsk.ts:30`、`:40`；`capture-ai-requests.ts:5` 保持窗口＋方法登记。窗口真正销毁／导航仍按原通道取消该窗全部请求，未改变此既有边界。 |
| 键盘和 Esc | **[实测]** 2bL1～L5、2bU4～U6、外置 REV-KEY：`isComposing`、keyCode 229 的 Tab/Enter 不切换、不提交；按钮 Tab、Shift+Tab 不切换；截图读取中标签禁用且 Tab 不切问。Esc 组词时交回输入法；写草稿先返回修改，再收起；问在途先取消，下一次才收起。**[静态]** `CaptureApp.tsx:369`、`logic.ts:373`、`:391`、`AskPanel.tsx:44`；按钮默认焦点遍历未被拦截。真实输入法仍待上屏验证。 |
| m3 传输和提示 | **[实测]** 2bM1/M2、2bU8/U9 及既有 IPC 联合回归。**[静态]** `CaptureApp.tsx:60` 和未改的 `capture/ai.ts:40` 都装配 `createIpcTransport(signal)`；`useAsk.ts:39` 只提交 `ask.run`；`ipc-transport.ts:139`、`main/src/ipc.ts:176` 按方法处理请求和文案。 |
| 权限与撤回 | **[静态＋全量测试]** `core/src/rpc-ask.ts:8` 保持 `local-only`／`read`，没有 AI 写信封。`useAskActions.ts:27` 完成走 `items.toggleDone`，`:37` 加进今天仍走 batch＋AI 信封，`:43` 撤回走 `ai.undo`；线 B 的权限和撤回源码未改。2bU11 实测普通完成可撤销、重复事项完成一次不给撤销，未增加普通完成的 AI 标记。 |
| 请求能断开 | **[实测]** `disconnect-regression.log` 的 D215 fast、deep 均通过：独立内存库、回环地址假 HTTP 服务、实际 RPC／接口层；取消后服务端连接 close，无第二次失败退路写入。共 6/6，未访问真实 AI 服务。 |
| 照片、路径和分数 | **[实测]** `timeline-probe.mts`：30 写法 × 16 权限组合 × 有／无关键词两路径，共 **960/960** 实际 deep 事项载荷检查；另外 **128/128** 固定编辑标记、未知动作和 append_photo 检查。覆盖 NFKC 全角／兼容字形、五个已列零宽字符分别夹入 photo／照片／jpg、盘符／双反斜杠／带扩展名路径；`3/4`、`３／４`、`¾`、`3⁄4` 在正文全开时保留。`timeline-results.json` 记录逐项结果，未把问题本身误当时间线泄露。 |
| 两端 id 和可信来源 | **[实测]** 外置 REV-P1/P2 执行真实 preload 与真实 IPC handler：非字符串、对象／数组、空白、C0 控制字符、129 长度被两端拒绝；1／128 长度合法字符串只送一条 id。未知窗口、子 frame、空 senderFrame、外链及注销后窗口均不唤起。**[静态]** `main/src/preload.ts:185`、`main/src/ipc.ts:120`、`:135` 复用既有可信主 frame／窗口校验。 |
| 截图守卫和加载定位 | **[实测]** 2bM3、r1 五项及外置 REV-WIRE 五场景。外置探针用 TypeScript AST 提取 `main.ts:170` 的实际 `focusCapturedItem` 回调，在真实 IPC→提取回调→真实 `reminder-scheduler.focusItem` 的链路中执行；只把窗口和 Electron 事件换成桩。加载中仅注册 `did-finish-load`，之后才 show/focus/send；点时框选不唤起；加载期间才框选则执行时只 refocus、不定位；已加载立即定位；加载后窗口销毁也不定位。未导入或启动产品 main 入口。 |
| 看没回应的提醒 | **[实测]** 线 E 的 `capture-shot-raise-delay.test.ts`、`capture-shot-raise.test.ts` 保持通过。**[静态]** `main-raise.ts:88`～`:93` 与基线原逻辑顺序相同：显示失败不读／不清标记；加载中注册完成回调后立刻清点击时标记，期间新增标记保留；已加载先定位再清；点完才截图仅跳过定位，不恢复旧标记、不结束后补弹。共享抽取没有改变 r10 的清除时机。 |
| 线 E 不回归 | **[实测]** 定向 **9 文件、137/137**，覆盖截图入口、读取禁用、focusSeq 焦点归还、r7～r10 快捷键／refocus／主窗唤起和延迟守卫／首次显示；全量 1505 项也全部执行。**[静态]** 截图会话及提醒服务、调度、窗口源文件均无增量，截图按钮仅按本任务在问模式隐藏；读取中不能切问，问答中截图入口也再挡一次。 |

N-I1 的结论限于既定照片字面规则及本次覆盖的归一化形式，保留 2a 复验 2 和 2b 交付说明第 18.7 节已经说明的边界：正文三开关全部开启时允许普通自由正文；任一关闭时未知正文不发；无扩展名的斜杠路径和未列扩展名不承诺识别为照片。本轮未将这些已声明边界误报为新缺陷，也未宣称任意混淆字符均可识别。`id-boundaries.json` 同样保留 id 当前 C0／空白规则的实测边界，不扩大为所有 Unicode 控制字符校验。

### 三、界面证据与范围

**[实测]** 外置 `mutation-replica/app/test/review-capture.test.tsx` 在还原后的同字节组件源码上执行，**32/32**。1440×900、1024×640 的测试视口设置 × 纸色／暖墨 × 输入前、结论与依据、没找到、也查之后、普通搜索、失败、正在想，共 28 个组件状态；另有隔离、Esc 分层及两主题焦点颜色诊断四项。DOM 和 JSON 存在 `ui-components/`。

- 对照设计稿，问模式整条 `.qc.mode-ask` 使用反色背景／文字；回答卡片使用普通主题。共用一个输入框，写／问选中态独立。
- 组件核对 `dialog`「随手记」、`tablist`「写或问」、两个 `tab` 的 `aria-selected`、textbox「问 AI」、region「回答卡片」、status 和 alert；图标装饰不抢可访问名称。
- 10 条依据、60 条普通搜索事项和长标题实际进入组件 DOM；源码样式断言确认 360px 内滚动、720px 外壳上限、长标题换行、依据区焦点环内边距。主进程工作区高度封顶保留。
- 这些是组件结构、语义和样式规则证据；jsdom 的视口设置不提供实际像素布局测量。**桌面上屏：待上屏验证**，包括短工作区的实际裁切／滚动、系统焦点、透明外沿、最终焦点圈和两尺寸两主题的像素表现。**真实输入法：待上屏验证**。本轮没有显示窗口或使用 capturePage／真实屏幕截图。

### 四、变异与测试实效

**[实测]** 为遵守只修改报告，变异全部在 `review/mutation-replica` 执行。复制的 412 个 app/core/main 文件先逐个比对原件 SHA256；复用已安装依赖，不安装。每项精确替换一处，备份原字节，try/finally 还原，再核 SHA256；生产副本从未被变异。基线和全部还原后均 **33/33**（产品新增 25 项＋外置主进程探针 8 项）。

| ID | 临时破坏 | 抓住的业务断言／结果 |
| --- | --- | --- |
| M01 | 切问时把写的原话复制入问题 | 2bU1 的空问题／独立输入断言失败，exit 1 |
| M02 | 移除组词时 Tab 不切换的判断 | 2bL1、2bU4 失败，exit 1 |
| M03 | IPC 打开事项直接调用定位回调，绕过主窗守卫 | 2bM3 及 REV-WIRE 失败，exit 1 |
| M04 | `main.ts` 的小窗回调改回加载中直接 send | 产品 r1 接线源码断言失败；外置真实回调的等待加载、执行时守卫和已加载完整 show/focus/send 断言同时失败，exit 1 |
| M05 | 移除共享延迟定位函数的执行时截图检查 | r1 的框选拒绝场景及 REV-WIRE 加载期间开始框选失败，exit 1 |
| M06 | 离开问模式不取消问答 | 2bU2 失败，exit 1 |
| M07 | 照片扫描不使用 NFKC／零宽归一化结果 | 2bC1、2bC3 失败，exit 1 |

所有红灯均为断言失败，未把导入／转换／语法错误算作变异成功。M04 的产品测试确实有源码形状依赖（`main/test/ask-2b-r1.test.ts:126`），其余 r1 时序例执行实际守卫函数；本轮外置回调探针补上了真实装配行为的独立证据。没有修改产品测试换绿灯。

| 恢复文件（临时副本） | 每次变异前后共同 SHA256 |
| --- | --- |
| `app/src/capture/CaptureApp.tsx` | `05ff275925238a148856fb78263897ed96ba2cfbda944873ee5ec904d72562a8` |
| `app/src/capture/logic.ts` | `980e7a5aeaadecf9865a808e215e3cdf8ae994ff26687461bcd8df5302b1a205` |
| `main/src/ipc.ts` | `6b8e796c49a925204b12ef6b8b9bafdc190f04843e77c821c821226634ad367e` |
| `main/src/main.ts` | `ec5900cd737eb9a1d128015475bf18c3e750b7abe43158a9f93a0a4878027100` |
| `main/src/main-raise.ts` | `57fbf82376f60d425b296f7587ce058de413574a33af6e74ab547c8ed293f98a` |
| `core/src/ask/timeline.ts` | `7cc6e4fb76cb170de1044a374362b5ef7b8fb3db55144b42d00d023029dea52c` |

入口 `run-mutations.mjs`，逐项 `M01-*.log`～`M07-*.log`，汇总 `mutation-summary.json`；备份 `mutation-backups/`，恢复绿灯 `mutation-restored.log`、`mutation-final.json`。验收脚手架初版的 tsconfig 缺件、CRLF 匹配和预期修正日志保留为 `harness-*.log`，没有列为产品失败或变异红灯。

**[实施方证据]** 原 `repeat-summary.json` 和 `repeat-r1-summary.json` 均为 30 轮、30 条结果、allOk=true，抽查第 30 轮结尾。该连续 30 轮没有冒称本轮重跑；本轮独立全量和定向检查、七项变异、外置探针结果如上。

### 五、门槛

| 检查 | 本轮独立结果 | 日志 |
| --- | --- | --- |
| typecheck | exit 0；架构边界及四份 tsconfig 通过 | `gate-typecheck.log` |
| test | exit 0；core **2340/2340**；renderer/main **1505/1505、100 文件** | `gate-test.log` |
| lint | exit 0；**0 错误、64 警告 ≤ 65** | `gate-lint.log` |
| docs:check | exit 0；223 Markdown、849 本地链接、断链 0 | `gate-docs.log` |
| git diff --check | exit 0 | `gate-diff-check.log` |

报告追加后再跑 docs:check 和 diff --check，结果记录于 `final-docs.log`、`final-diff-check.log`、`final-evidence.json`；代码和测试的门槛所对应字节保持不变。npm 的既有 electron_mirror 配置提醒不属于 oxlint 的 64 条警告。

### 六、完整性与范围

- **[实测]** 开始对受版本控制及未忽略未跟踪的 **1586 个文件**做 SHA256 快照，留有 `initial-diff.patch`、`initial-status.txt`、`initial-sha256.json`。追加报告前 1586 个文件全部相同，见 `integrity-before-report.json`；临时副本的原 412 个源码／测试文件也全部恢复。
- 终态核对 `integrity-final.json`、`final-status.txt`、`final-evidence.json`：唯一交付文件变化是本报告的追加，原报告字节保留为前缀，其余 1585 个文件不变；没有新增／删除交付文件，分支及 HEAD 不变。
- 已审查全部产品 diff、五份未跟踪测试及交付说明增量。未见新增静默成功、吞错绕过、权限／撤回／数据库结构／同步协议变更或旧守卫被替换；排序保留现有分别测试过的并列规则，没有强行合并私有排序函数。
- 本轮未启动 dev、Electron 或打包产物，未显示任何窗口，未截真实屏幕或模拟系统键鼠；组件事件仅在 jsdom 测试中执行。未打开／复制正式库或开发库，未连同步服务／WebDAV，未调用真实 AI 或寻找 key；数据证据仅使用合成内存库和本地假服务。
- 未 commit、push、reset、stash、clean、checkout，未安装依赖或使用 npx。唯一许可的交付改动为本节报告；保留一项次要问题和两类待上屏验证交给后续处理。
