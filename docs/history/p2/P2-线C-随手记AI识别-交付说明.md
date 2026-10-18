# P2 线 C · 随手记 AI 识别 · 交付说明

> 1.6 起已移除电脑端随手记、我的一天、主窗口四象限/日历/统计、有截止视图、清单与模板界面及内置 AI；本文相关内容仅为旧版本记录，桌面组件、历史数据及 AI 改动记录/撤销继续保留。

日期：2026-10-04。副本：`D:\CCSwitch\claude\site-windows-todo-p2c`；分支：`codex/p2-capture-ai`；基点：`29e2199`。r1 独立终验不通过，r2 按设计方决定修复；未提交，等待独立复验。第 1～3 节描述当前实现，第 4～9 节保留阶段证据，r2 的最终验证见第 10 节。

## 1. 交付行为

1. 保留原小窗的输入、Enter 出规则草稿、Esc 和 Alt+1～3 行为。在输入停手 800ms 后预取 fast AI；规则草稿始终可编辑、可保存。未配置时不发 AI 请求，没有新增 AI 字样。
2. AI 返回前用户改过任何草稿字段或勾选，就保留用户版本，提示“已按你改的为准”。输入变化取消 AbortSignal，旧响应丢弃；3 秒后显示网络较慢。失败就地显示人话原因，继续规则保存。
3. 新增 `capture.recognize`，local-only、read、不带 AI 标记、不写库。提示词、schema、校验和规则解析并列。逐字段校验枚举、真实日期和钟点，坏字段回同条规则值并标黄；问题锁工程，AI 条数为准、最多 50 条。
4. AI 同批查重支持合并：前条已有值优先，后条非空补入前条空字段，删除后重排提示索引。已有事项提示只允许本次发送的 id；多条“这条不记了”取消勾选，单条清空原话、草稿与暂存，输入框聚焦并显示“没记”，再打字消失。不更新已有事项。
5. 当前显示 AI 来源时，用户编辑或合并后保存仍带 `__ai:{opId,provider,model}`；同一次保存一个 opId，失败重试沿用，batchId 规则保持。新增原文时生成新 batchId，避免旧批次防重账本吞掉新草稿。等待 AI 时保存规则草稿不带信封。
6. AI 保存后显示紫色“撤回”，停留 4 秒；按钮悬停或聚焦暂停，离开后重计 4 秒。调用 `ai.undo({opId})`，不带信封；请求期间不收起，显示 undone/skipped 后停留 1.5 秒。规则保存仍 1 秒，不新增撤回列表。
7. r2 恢复规则解析基线，仅保留提醒辅助函数。AI 日期按规范化原文片段对齐，未匹配时单独解析片段；仍无规则值才采用合法 AI 日期，标黄“规则没认出来，按 AI 的，核对一下”。手选类型在渲染端逐条锁定；类型走公共 typeForSide，归属按当前“记到”，schema 保留 domain 但完全忽略 AI 值。
8. 手改标记随草稿暂存，仅原话变化清零。切换“记到”走 stateForSide，切类型保留标题和日期，不重发识别。输入法组词期间不计时，结束重新计 800ms。主进程每窗口仅一在途请求，导航、重载、渲染崩溃、关窗均取消。

**已知限制：标题不得编造人名、地点、数字，只靠提示词约束。程序不做无法可靠实施的事实拦截，C09 特意验证假 AI 编造的标题仍可返回。界面保留实际原文供核对。** 未做问 AI Tab、截图识别、未整理标签。

## 2. 发给 AI 的内容清单

| 内容 | 发送条件与范围 |
| --- | --- |
| 本次输入原文 | 当前识别输入；上限 16000 字符 |
| 今天日期、星期、时区 | 业务日期 +08:00，时区文字 Asia/Shanghai |
| 当前侧 | 工程 / 日常 / 全部 |
| 分类清单 | 安全、质量、进度、协调 |
| 已有事项 id 与标题 | 仅 `contentScope().title` 开启时；当前侧、未 DONE、最近 60 天创建，按创建时间取最新最多 200 条 |
| 步骤、备注、时间线、照片 | 一律不发送，即使对应内容开关开启 |

关闭 title 时不读取候选回调，请求 JSON 没有 existingItems，已有标题及 id 都不会进入请求。完整读取事项仅用于本地筛选，外发严格投影 id/title。最终实机假服务 24 次请求全部为 loopback，证据 `fake-ai-requests.json`；未调用真实 AI、未探测服务、未寻找 key。

## 3. 文件与原因

| 文件 | 修改原因 |
| --- | --- |
| core/src/capture/ai.ts（新） | 提示词、结构化 schema、字段校验、查重合法性和失败规则结果 |
| core/src/capture/request-signal.ts（新） | 异步上下文携带本次 AbortSignal，不改 RPC 参数或 AI 核心行为 |
| core/src/capture/parse.ts | r2 恢复 29e2199 的单日期算法；仅保留 captureReminderPlan 抽函数，类型拿不准移到 AI 草稿类型 |
| core/src/rpc-capture-ai.ts（新） | local-only 只读方法、候选过滤与 fast 网关调用 |
| core/src/rpc.ts | 一个 import、METHODS 一行展开；dispatch、MethodDef 不变 |
| core/test/capture-ai.test.ts（新） | C01～C10、C12～C13 假网关、隐私、校验与权限 |
| core/test/capture-ai-contract.test.ts（新） | C11 本地 OpenAI/Anthropic HTTP 服务接受 schema |
| core/test/rpc.test.ts | local-only 显式清单加 capture.recognize；原断言不放宽 |
| app/src/capture/ai.ts（新） | 复用可用性判断、人话失败；防抖、慢网络、取消、手改保护 |
| app/src/capture/logic.ts | 草稿 AI 来源暂存恢复、标黄、问题锁工程、合并与索引重排 |
| app/src/capture/CaptureApp.tsx | 来源 UI、原文、查重按钮、信封保存与撤回 |
| app/src/capture/capture.css | 紫色 AI 标签/动作、灰字原文/来源与按钮状态 |
| app/src/lib/ipc-transport.ts | 仅识别请求的 AbortSignal 取消与请求 id 传递 |
| app/test/capture-ai.test.tsx（新） | R01～R13，假 client 与假时钟渲染回归 |
| main/src/capture-ai-requests.ts（新） | 按窗口与请求 id 隔离控制器，结束清理 |
| main/src/ipc.ts | 可信发送方取消通道、识别请求上下文、关窗取消；复用既有信任校验 |
| main/src/preload.ts | 只暴露窄范围识别取消桥，不暴露任意 IPC send |
| main/test/capture-ai-requests.test.ts（新） | M01～M02 取消隔离、异步上下文与清理 |
| build/capture.mjs | 可选 --capture；启动前检查隔离路径、实际小窗、原生键盘、纯色背景真实桌面截图 |
| build/capture-p2c.mjs（新） | 可复现隔离场景与本地固定响应、Tab 断言、截图和合成库清理 |
| 本交付说明（新） | 行为、测试、门槛、截图、自检与边界 |

未改 App.tsx、ListPane.tsx、QuadView.tsx、quad.ts、AiSettings.tsx、core/schema、core/src/remote、core/src/ai、同步、线 B 权限或撤回逻辑。ai-guard 快照未改且通过。

## 4. 问题编号 → 测试名

全部新测试 34 条：core 19，renderer/main 15。以下为实际测试名；C08 为 6 个失败原因，C11 为 2 种接口。

| 编号 | 测试名 / 验证点 |
| --- | --- |
| C01 | 正常识别：结构化 fast 请求，返回来源且零写库 |
| C02 | 每个非法字段回规则同条并标黄，日期和钟点严格合法 |
| C03 | 问题锁工程，即使当前侧日常、AI 返回日常 |
| C04 | 以 AI 条数为准，上限 50 |
| C05 | 查重仅接受发出的 id 和合法前条索引 |
| C06 | title 关闭：请求体没有任何已有事项标题或 id，其他开关不扩大范围 |
| C07 | 未配置零请求，界面可保持规则版 |
| C08 | timeout / network / http / bad-json / aborted / not-configured 失败保留规则和原因 |
| C09 | 编造标题不做不可靠拦截，原文由程序保留，提示词约束事实 |
| C10 | recognize 是 local-only read 且无 AI 标记；远程与信封被拒 |
| C11 | openai / anthropic 本地服务完整 capture.recognize，真实接口层接受 schema |
| C12 | 已有候选限定当前侧、未闭环、60 天、最多 200，外发仅标题与 id |
| C13 | AI 标题超出保存接口上限回规则标题；空响应返回 bad-json |
| R01 | 规则版先出，停手 800ms 才发；3 秒后提示网络较慢 |
| R02 | 再打字取消请求，旧响应丢弃 |
| R03 | 用户改过任一字段就不替换 |
| R04 | 等 AI 时 Enter 保存当前规则结果，不带信封 |
| R05 | AI 结果用户再改保存仍带一个 opId；撤回无信封，展示 undone 与按事项去重的 skipped |
| R06 | 合并保留前条，以后条非空补前条空字段，AI 来源保持 |
| R07 | 已有重复点这条不记了取消勾选，单条也不能误存 |
| R08 | 没配好零识别请求，规则标题提示字段和原来一致，没有 AI 或撤回字样 |
| R09 | 失败显示人话，不阻塞规则保存 |
| R10 | 停手之前连续输入只发最新一次，AI 可先于 Enter 到达 |
| R11 | 总开关、路由、服务商与 key 各自缺失时不可用，本机地址无需 key |
| R12 | AI 来源和查重暂存恢复；合并后所有查重索引重新映射（追加空标题补入断言） |
| R13 | 修改原文后 AI 先到也生成新 batchId，避免复用旧批次防重账本 |
| M01 | 取消只影响同窗口同请求，信号贯穿异步 complete；结束后无残留 |
| M02 | 窗口关闭取消全部在途请求，同步异常也清理上下文 |

先红后绿证据：`red-core.log`、`red-renderer.log`；补充边界先红：`red-boundaries.log`（长标题）、`red-batch.log`（新原文批次）、`red-empty-title.log`（合并空标题），然后实现并跑绿。Renderer 防抖/慢网络/提示时长用 vi 假时钟，业务日期固定 2026-10-04；core 注入 now 或桩 Date.now。HTTP 服务全用 safe-listen 分配端口。组件先 cleanup，再撤桩与恢复时钟。

## 5. 门槛与日志

所有日志在 `D:\CCSwitch\claude\agent-tmp\p2c\`。进程 cwd 为临时目录，npm 均通过 `npm --prefix D:\CCSwitch\claude\site-windows-todo-p2c` 调脚本，输出写日志，只检查结尾和错误。

| 门槛 | 最终结果 | 证据 |
| --- | --- | --- |
| npm run typecheck | 通过，exit 0 | typecheck-final.log；两次 build 也包含 typecheck |
| npm test | 两次通过：core 1058/1058，renderer/main 1183/1183 | pack-final.log、build-final-2.log 内的 npm test；基线 1039/1168 |
| npm run lint | 通过，0 错误、63 警告（门槛 ≤65） | lint-final.log |
| git diff --check | 通过，exit 0 | diff-check.log（仅 Git 换行提示，无空白错误） |
| npm run docs:check | 通过，213 份 Markdown、断链 0 | docs-check.log |
| 两次全量 build | 顺序两次通过，exit 0 | npm run pack 内 build + npm run build，final-gates-summary.log |
| 新测试 30 连跑 | 30/30 通过，无失败重试 | repeat-summary.log（30 个 PASS）；repeat-core-N.log / repeat-renderer-N.log |
| npm run pack | 通过，exit 0，免安装目录产物 | pack-final.log；release/win-unpacked/工程记录.exe |

首轮并行负载下已有 notice-layers 与 page-navigation 各出现一次超时，`full-test.log` 保留失败；没有改断言或加长等待，单独定向复跑通过（`target-load.log`），之后完整测试通过（`full-test-final.log`）。最终两次构建按顺序运行，随后新测试 30 连跑，不用重试掩盖失败。

## 6. 实机证据与截图复核

使用免安装打包产物和 `build/capture.mjs --capture`，每次全新 `agent-tmp/p2c/runtime-<timestamp>/`，APPDATA / LOCALAPPDATA / TEMP / TMP 全指向隔离目录。在 main 第一条产品指令前暂停，核实 isPackaged、userData、预期 dbPath；恢复后再次用 startupStatus 检查实际 dbPath，未指向正式/开发库。直接调用本测试进程登记的小窗回调，未按真实全局快捷键。

截图位置：`D:\CCSwitch\claude\agent-tmp\p2c\shots\`。前缀为 1440-light、1440-dark、1024-light、1024-dark；两种背景窗口大小 1440×900 / 1024×640，随手记内容宽 640、原生窗口宽 688 保持原样。**这是固定宽度小窗在两种背景尺寸下的实测，没有改变系统屏幕分辨率，也不冒称主窗口响应式验收。**

| 文件后缀（每个前缀各一张） | 内容与实测 |
| --- | --- |
| 01-rules.png | 未配 AI，原规则标题、字段、提示，无 AI 字样 |
| 02-loading.png | AI 正在识别，规则草稿仍显示 |
| 03-one-unsure.png | AI 单条、非法日期标黄、提醒拿不准、原文和来源 |
| 03-one-desktop.png | 自建青色背景上真实桌面截图，含透明区和阴影 |
| 04-batch-duplicate.png | 多条与同批提示；Tab 到“合并成一条”、可见焦点圈 |
| 05-existing-duplicate.png | 已有重复提示；Tab 到“这条不记了”、可见焦点圈 |
| 06-fallback.png | 本地 HTTP 503，灰字人话失败，仍规则结果 |
| 07-saved-undo.png | AI 保存后的撤回，Tab 到达、可见焦点圈 |
| 08-undone.png | Enter 撤回，提示“撤回了 1 条” |

r0 共保存 36 张且逐张查看，但两种背景尺寸的小窗图逐字节相同，实际仅 18 张不同图片；r2 起只截一种固定宽度，文件哈希与复核清单见 `shots-review.json`。规则与 AI 结果、合并前后、保存与撤回前后用同一场景驱动比对；01 是本版本的无 AI 对照，不是冒充基点旧包截图。四张 desktop 真实背景像素均为 A255/R46/G110/B115；圆角外能透出青色，阴影连续，无方形底。CDP 图片单独不用于判断透明。

三个新增动作在四组主题/背景配置中都用原生 Tab 到达，焦点圈 2px、offset 2px 未裁切，再用 Enter 完成动作。保存按钮鼠标点击；取消勾选后保存禁用。悬停/按下样式复用紫色背景和既有令牌，禁用减淡，勾选沿用已有选中样式。

首轮按钮 Enter 驱动缺少原生文本事件、背景辅助窗口首次显示被隐藏启动标记抑制，均修在测试驱动而非产品代码；失败日志保留，最终 `capture.log` 全部步骤完成、`capture-driver.log` exit=0。`capture-session.json` 记录端口、隔离目录和请求数；`cleanup.json` 记录进程与临时库清理。

**实测 / 静态推断边界：** 上表界面、Tab/Enter、合并、取消记、保存/撤回、路径隔离和透明区均为打包实机实测；30 连跑和 HTTP 契约为自动化实测。真实云端模型内容质量、弱网真实计时、系统改分辨率、真实全局快捷键、重启后真实 AI 草稿恢复未实机做，分别由假服务/假时钟、静态复用或 R12 自动化覆盖。标题事实正确性无法由本线保证。

## 7. 标准自检清单

对照 `D:\CCSwitch\claude\devin-jobs\标准自检清单.md`：

- [x] 范围：只改本副本、本线相关文件；逐文件原因见第 3 节，status/stat 见第 8 节。
- [x] 未改 schema、同步、远程、既有契约实现、D1 成果、任务单或已有文档；共享 rpc 仅 import/一行展开，rpc 测试仅清单；ai-guard 快照未改。
- [x] 无 commit/push/reset/stash/clean/checkout、无依赖安装、无 npx，node_modules 联接保留。
- [x] 构建/测试/lint 日志落临时目录，只看结尾和错误；30 连跑只看汇总。
- [x] 未整读大日志、产物或导出；大源文件按相关段落读取。
- [x] 规则解析、日期转换、可用性、人话失败和紫色令牌复用已有公共实现；新查重校验只一处。
- [x] 规格按任务单与 v3；r2 设计方明确改为撤回 4 秒、撤回结果 1.5 秒；固定宽度与键盘沿用，见第 10 节。
- [x] 1440×900/1024×640 背景与纸色/暖墨四组均看过；固定小窗范围见第 6 节。
- [x] 鼠标/Tab/Enter、焦点圈、选中/禁用实测；hover/active 样式静态复核，未把静态推断记作实测。
- [x] 输入变化、手改、类型、归属与日期联动由新旧自动化测试覆盖；主题在四组实机中切换更新；未改宽度。
- [x] 先红后绿，问题编号与测试名对照见第 4 节。
- [x] 新测试计时用假时钟或受控 Promise，日期固定；不加长等待掩盖失败。
- [x] 本地 HTTP 服务用 safe-listen；renderer 先卸载，再撤桩、恢复时钟。
- [x] 最终新测试 30 连跑、完整 build 2 次通过，包含空标题合并的最终修改。
- [ ] “已有断言未改变”不成立：r1 改过 capture-logic 的 dueAt 期望，r2 已恢复为 null；C03/R07 等按 D3/D6 的新规格改变精确断言，详见第 10 节。没有减弱断言或增加超时。
- [x] 最终 lint 0 错误、63 警告，未增改 lint 抑制或配置。
- [x] 全新纯英文隔离路径，启动前后核实 dbPath；不打开正式/开发库，不改系统设置/注册表。
- [x] 对照截图路径和范围已说明；真实桌面青色背景验证透明与圆角。
- [x] 实机自建进程已退出、临时合成库与合成备份已清理；cleanup.json：剩余进程 0、剩余临时库 0。
- [x] 未运行 dev、裸 electron.exe 或安装包；只用免安装产物和明确 --user-data-dir。

## 8. 最终 Git 范围

以下为 `git -c core.quotepath=false status --short` 与 `git diff --stat` 输出。stat 不包含未跟踪文件，新增文件由 status 和第 3 节补齐；没有 git add 或提交。

```text
 M app/src/capture/CaptureApp.tsx
 M app/src/capture/capture.css
 M app/src/capture/logic.ts
 M app/src/lib/ipc-transport.ts
 M build/capture.mjs
 M core/src/capture/parse.ts
 M core/src/rpc.ts
 M core/test/rpc.test.ts
 M main/src/ipc.ts
 M main/src/preload.ts
?? app/src/capture/ai.ts
?? app/test/capture-ai.test.tsx
?? build/capture-p2c.mjs
?? core/src/capture/ai.ts
?? core/src/capture/request-signal.ts
?? core/src/rpc-capture-ai.ts
?? core/test/capture-ai-contract.test.ts
?? core/test/capture-ai.test.ts
?? docs/history/p2/P2-线C-随手记AI识别-交付说明.md
?? main/src/capture-ai-requests.ts
?? main/test/capture-ai-requests.test.ts
```

```text
 app/src/capture/CaptureApp.tsx |  87 +++++++++++++++++++++------
 app/src/capture/capture.css    |   8 +++
 app/src/capture/logic.ts       |  42 ++++++++++++-
 app/src/lib/ipc-transport.ts   |  16 ++++-
 build/capture.mjs              | 131 +++++++++++++++++++++++++++++++++++------
 core/src/capture/parse.ts      |   2 +
 core/src/rpc.ts                |   2 +
 core/test/rpc.test.ts          |   2 +-
 main/src/ipc.ts                |  14 ++++-
 main/src/preload.ts            |   3 +
 10 files changed, 264 insertions(+), 43 deletions(-)
```

## 9. 返工 r1

本节保留 r1 当时的实现与证据；双日期扫描和 AI 归属决定已由 r2 撤销，当前行为以第 10 节为准。

本节覆盖前述日期与时间的旧处理方式；r0 截图、日志保留，r1 证据使用单独前缀。独立 Opus 终验尚未执行，本轮没有改动 IPC 取消通道、RPC 权限、AI 核心、数据库结构或 D1 文件。

### 9.1 实现与对齐口径

- 安排日、截止日、提醒、业务日期：对齐后的规则有值，就保留规则值和规则原有拿不准原因；AI 漏给、给错或另标拿不准都不覆盖。规则无值时，合法 AI 值采用并标黄，原因固定“原话没写明，AI 推断的”；非法值继续回规则并标黄。
- schema 新增必填 original，提示词要求逐字复制对应原文片段。程序先确认片段确实是本次输入的子串，再与规则 Draft.original 精确匹配，仅忽略首尾空白及分隔标点。可重排、可增减条数，**不按数组序号匹配、不按改写后的标题猜测**。规则未拆出对应片段时，不借用别条日期；不属于输入的片段不用于匹配，界面回显实际输入。
- AI 判断为记录时，业务日期取对应规则已识别的安排日或截止日，并继承该日期的原因。已识别提醒却无安排日时，沿用原规则界面“按提醒那天”的安排日；抽出 captureReminderPlan 供 core 与 renderer 共用，避免 AI 安排日经渲染联动改掉规则提醒日期。
- 规则解析补上同条安排日与截止日，支持两种顺序。“后天上午……周五前”不再漏截止；“周五前报下周劳务人数”的裸“下周”仍作为内容范围，不凭此新增安排日。提醒只继承它实际采用的日期原因。
- 降级统一为“AI 没用上：{人话原因}，按规则识别”，返回失败与 IPC 异常复用一个格式函数。单条日期行的原因去重并用“；”连接；推断截止日也显示黄底，多条卡片原有分号保持。
- 标题、类型、分类、归属仍由 AI 整理并按原字段校验。**标题事实约束仍只靠提示词**。外发内容清单不变；original 是模型响应中的输入片段，不新增已有事项正文外发。

| r1 修改文件 | 原因 |
| --- | --- |
| core/src/capture/ai.ts | original schema、片段匹配、日期规则优先、合法推断标黄、记录日期与提醒日期保护 |
| core/src/capture/parse.ts | 同条双日期；提取既有提醒安排日的公共函数 |
| app/src/capture/logic.ts | 使用公共提醒安排日函数，保持原规则界面与编辑联动 |
| app/src/capture/ai.ts | 两个失败入口共用冒号文案 |
| app/src/capture/CaptureApp.tsx | 原因分号与去重，单条截止拿不准黄底 |
| core/test/capture-ai.test.ts | 新增 C14～C24；C02 按新规格精确调整日期原因断言，仍检查非法枚举和非法未识别日期 |
| core/test/capture-ai-contract.test.ts | 假服务返回 required original，完整接口层验证更新后的 schema |
| app/test/capture-ai.test.tsx | 新增 R14～R16；R09 精确断言新降级文案 |
| app/test/capture-logic.test.ts | r1 曾把 dueAt 从 null 改为 2026-10-02，这是改变原期望；r2 已恢复为 null |
| build/capture-p2c.mjs | 假响应复制原文片段；新增 --r1，只拍 03/04/06 与真实桌面透明区，保留原错误日期响应 |
| 本交付说明 | 追加本节，不覆盖 r0 证据 |

### 9.2 新增测试与先红后绿

r1 新增 core 11 条、renderer 3 条；线 C 新文件累计 48 条（core 30、renderer/main 18）。业务日期固定 2026-10-04、假时钟与清理顺序沿用原测试；没有真实 AI、真实日期依赖或放宽超时。

| 编号 | 测试名 |
| --- | --- |
| C14 | r1 规则有安排日、AI 给错：规则优先，不继承 AI 的拿不准 |
| C15 | r1 规则有安排日、AI 漏了：保留规则及规则原有拿不准 |
| C16 | r1 规则没有安排日、AI 有：合法值采用并标黄，非法值仍拒绝 |
| C17 | r1 安排日与截止日并存：后天、周五前都由规则兜住 |
| C18 | r1 规则明确提醒：AI 给错或漏给都保留规则日期与钟点 |
| C19 | r1 AI 识别为记录时，业务日期沿用原文的规则日期 |
| C20 | r1 多条按原文片段对齐：重排仍匹配；额外拆分不借用数组序号的日期 |
| C21 | r1 原文片段不属于输入：不能拿假原文套规则日期，界面保留实际原文 |
| C22 | r1 规则没有截止、提醒、业务日期：AI 合法推断分别标黄 |
| C23 | r1 规则提醒有日期时，沿用规则界面的安排日，AI 不能通过安排日改掉提醒日期 |
| C24 | r1 截止在前、安排日在后同样保留两者；原文片段首尾分隔标点可对齐 |
| R14 | r1 HTTP 降级用冒号，保留人话原因而无嵌套括号 |
| R15 | r1 日期行多条原因用分号隔开，推断截止日也标黄 |
| R16 | r1 从网关到渲染再保存，规则提醒日期不会被 AI 安排日重写 |

失败证据：r1-red-core.log（新规则优先、遗漏、推断、对齐失败），r1-red-renderer.log（文案与原因拼接失败）；补充 r1-red-reminder-date.log 和 r1-red-reminder-renderer.log 证明提醒日期会被 AI 安排日连带改错，然后提取公共规则修正。r1-green-core.log 的相关 72 条、r1-green-renderer.log 的相关 93 条通过。

C17 固定日期是星期日，“周五”按既有规则取下周 10/9，保留“本周这天已经过了，先按下周”的拿不准。这是规则本来的标黄，不是因 AI 给错额外标黄。旧规则测试曾检出裸“下周”内容被误识别为安排日，已修解析；旧 renderer 双日期的 null 截止断言按本次明确规格改成精确日期。

### 9.3 最终门槛

日志均在 `D:\CCSwitch\claude\agent-tmp\p2c\`；脚本 cwd 为临时目录，npm 用 --prefix 调副本，输出只查结尾、错误与汇总。

| 门槛 | 结果 | r1 证据 |
| --- | --- | --- |
| npm run typecheck | exit 0 | r1-typecheck.log；两次完整构建也包含此检查 |
| npm test | 两次通过：core 1069/1069，renderer/main 1186/1186 | r1-pack-final.log、r1-build-final-2.log |
| npm run lint | exit 0，0 错误、63 警告 | r1-lint.log |
| 新测试 30 连跑 | 30/30，通过全部 48 条新文件测试，无失败重试 | r1-repeat-summary.log、r1-repeat-core-N.log、r1-repeat-renderer-N.log |
| 完整 build 2 次与 pack | 顺序两次 exit 0，免安装目录重新打包 | r1-final-gates-summary.log、r1-pack-final.log、r1-build-final-2.log |
| git diff --check | exit 0，无空白错误 | r1-diff-check.log |
| npm run docs:check | exit 0，213 份 Markdown、断链 0 | r1-docs-check.log |

### 9.4 补拍与实测 / 静态边界

运行 `node build/capture-p2c.mjs --r1`，仍由 build/capture.mjs 启动免安装 exe。启动前暂停核实 isPackaged、userData、dbPath，启动后再次核实实际路径：`agent-tmp/p2c/runtime-r1-1791110234855/user-data/data.db`。AI 只连本轮 loopback 假服务，共 12 次请求；没有改掉用于复现的 AI 错日期，只增加必填原文片段。

截图：`D:\CCSwitch\claude\agent-tmp\p2c\shots-r1\`。1440-light、1440-dark、1024-light、1024-dark 四组，各包含：

| 后缀 | 实测结果 |
| --- | --- |
| 03-one-unsure.png | 安排日 10/6、提醒 09:00、截止 10/9 均保留规则值；原有两条原因用“；”分隔 |
| 03-one-desktop.png | 自建青色背景真实桌面截图，圆角外透明、无方形底 |
| 04-batch-duplicate.png | AI 漏给的第一条仍为 10/5，AI 给错的第二条仍为 10/6；AI 新增的 10/4 截止按规格作为推断标黄，并显示早于安排日的既有警示 |
| 06-fallback.png | “AI 没用上：服务报错（HTTP 503），按规则识别”，无嵌套括号 |

r1 保存 16 张且逐张查看，两种背景尺寸重复，实际 8 张不同图片；SHA256 与复核记录为 r1-shots-review.json。沿用原固定小窗宽度，在两种背景尺寸下实测；未改系统分辨率。与 r0 shots 中同前缀 03/04/06 可前后对照；旧错误日期假响应保留。合并按钮再次用 Tab 到达、2px 焦点圈可见、Enter 完成合并。四张真实桌面背景均为 A255/R46/G110/B115。

r1-capture.log 全部步骤完成，r1-capture-driver.log exit 0，r1-capture-session.json 和 r1-fake-ai-requests.json 记录隔离路径与请求。r1-cleanup.json：自建进程剩余 0、临时合成库及备份剩余 0。

上述截图、路径隔离、键盘合并、桌面透明、自动化日期优先级、完整保存链与门槛均为**实测**。真实云模型语义分段质量与标题事实正确性未验证；片段能与规则精确对齐的判断由程序完成，对不上时只能采用合法 AI 推断并标黄。这是明确降为推断，不把数组位置或改写标题当匹配依据。

### 9.5 r1 自检与范围

- [x] 本副本本分支实施，沿用全部禁令；未 commit/push/reset/stash/clean/checkout、未装依赖、未用 npx。
- [x] schema、同步、远程、AI 接口行为、B 权限撤回、D1 文件未改；IPC 取消实现未在 r1 改动。
- [x] 同条日期规则、提醒安排日公共来源、失败格式公共来源；没有静默失败或伪造成功。
- [x] 先红后绿、固定日期、假时钟、本地安全端口；旧断言按新行为精确更新而非放宽。
- [x] 新文件测试 30 连跑、两次完整构建、pack、typecheck、lint 门槛通过。
- [x] 03/04/06 四组主题/背景逐图复核，真实桌面透明验证，Tab/焦点/Enter 再测。
- [x] 自建进程与临时合成库清理完成，正式/开发库未打开。
- [x] 最终 diff 空白检查和文档链接检查通过。

本轮最终相对基点的 tracked diff --stat（不含未跟踪文件，新文件见前述第 3 节及本节修改表）：

```text
 app/src/capture/CaptureApp.tsx |  94 ++++++++++++++++++++++-------
 app/src/capture/capture.css    |   8 +++
 app/src/capture/logic.ts       |  48 +++++++++++++--
 app/src/lib/ipc-transport.ts   |  16 ++++-
 app/test/capture-logic.test.ts |   2 +-
 build/capture.mjs              | 131 +++++++++++++++++++++++++++++++++++------
 core/src/capture/parse.ts      |  42 +++++++++----
 core/src/rpc.ts                |   2 +
 core/test/rpc.test.ts          |   2 +-
 main/src/ipc.ts                |  14 ++++-
 main/src/preload.ts            |   3 +
 11 files changed, 299 insertions(+), 63 deletions(-)
```

git status --short 与第 8 节相比，仅新增 `M app/test/capture-logic.test.ts`；其他文件列表相同，全部为未提交本地修改。最终输出如下：

```text
 M app/src/capture/CaptureApp.tsx
 M app/src/capture/capture.css
 M app/src/capture/logic.ts
 M app/src/lib/ipc-transport.ts
 M app/test/capture-logic.test.ts
 M build/capture.mjs
 M core/src/capture/parse.ts
 M core/src/rpc.ts
 M core/test/rpc.test.ts
 M main/src/ipc.ts
 M main/src/preload.ts
?? app/src/capture/ai.ts
?? app/test/capture-ai.test.tsx
?? build/capture-p2c.mjs
?? core/src/capture/ai.ts
?? core/src/capture/request-signal.ts
?? core/src/rpc-capture-ai.ts
?? core/test/capture-ai-contract.test.ts
?? core/test/capture-ai.test.ts
?? docs/history/p2/P2-线C-随手记AI识别-交付说明.md
?? main/src/capture-ai-requests.ts
?? main/test/capture-ai-requests.test.ts
```

## 10. 返工 r2

本节为当前交付口径。终验报告只读，按设计方 D1～D7 决定实施，r1 的双日期增强、AI 归属优先、单条取消勾选和 1 秒撤回入口已撤销。

### 10.1 问题、实现与测试对照

| 终验 / 决定 | 当前实现 | 对应自动化测试（名称中的编号） |
| --- | --- | --- |
| B1 / D1 | parse.ts 恢复 29e2199 的单日期识别，只增加 captureReminderPlan 函数；没有第二日期扫描、双日期拆分或下周特判。capture-logic 原 dueAt:null 断言恢复，文件相对基线无差异 | B1 D1 恢复单日期规则；既有 capture-logic「待办：类型、标题、归属、安排日、截止、提醒」；Opus probe-parse |
| I1 / D2 | 选择渲染端实现：读最新 typeManual/type，每条 AI 草稿走 typeForSide、retype 锁定手选类型，AI 标题/条数照旧；切类型不重发请求。手选记录用 parseCapture 的记录上下文解析对应原文，保留规则业务日期及拿不准，避免 AI 返回待办后业务日期变成今天 | I1 D2 手选问题后 AI 每条都锁类型；I1 D2 在途时切类型锁最新手选；I1 D2 手选记录时业务日期仍保留原话规则的截止日期 |
| I5 / D3 | AI 类型走同一个 typeForSide；日常问题转待办。提示按最终类型计算，删除 stateForSide 的 AI 问题例外。转换时清掉旧 AI 类型的拿不准，避免遮住规则提示 | I5 D3 D4 日常的 AI 问题转待办；I5 D3 D4 日常问题转待办提示一致；D3 AI 问题拿不准不遮盖日常转换提示 |
| D4 | schema 保留 domain 字段，但忽略 AI 的归属及归属原因；工程/日常取当前侧，“全部”取对应规则归属及规则拿不准；问题仍锁工程 | D4 工程忽略 AI 日常归属；D4 全部一边的规则归属拿不准保留；C03 工程问题锁工程 |
| I4 / D5 | 两边同样 NFKC、去开头圈号/常见数字编号、去首尾空白与分隔标点；规范化片段不属于规范化原话即丢弃，并重排查重索引。通过子串校验后，单条直接对齐；多条先匹配规则，未匹配则单独 parseCapture 片段；仍无字段才用合法 AI 日期并标黄“规则没认出来，按 AI 的，核对一下” | I4 D5 P1 / P2 / P3；D5 非原话片段丢弃；C14～C24 |
| I2 / D6 | 单条“这条不记了”清原话、草稿、批次、AI 来源、编辑标记，立即写入空暂存并聚焦输入框，灰字“没记”随输入消失；多条仅取消勾选 | I2 D6 单条不记清暂存聚焦，可立即输入，重新打开不恢复；I2 D6 多条这条不记了仍仅取消勾选；R07 |
| I3 / m8 | edited 存入 CaptureState；只有原话改变清零。切侧仍走规则 stateForSide；切类型保留标题、日期和编辑标记；两者均不重发。重启恢复的 edited 同样阻止替换 | I3 m8 Q5 切记到或类型不重发不清手改；I3 m8 重启恢复的手改草稿不能被 AI 覆盖 |
| D7 | AI 保存入口停 4 秒；hover/focus 任一存在即暂停，均离开后重计 4 秒。撤回期间无关闭计时，结果出现后 1.5 秒；规则保存仍 1 秒。结果阶段不会被按钮离焦重置为 4 秒 | D7 撤回按钮停留4秒，悬停与焦点暂停；D7 撤回等待期间不收起；R05 |
| m1 | AsyncLocalStorage → Rpc.dispatch → 真 complete → loopback 挂起 HTTP，AbortController 中止，服务端连接关闭；未修改 AI 核心 | m1 PA IPC上下文经RPC与真实complete中止本地HTTP连接；实际变异见 10.3 |
| m2 | 旧请求 finally 清外表前检查 this.#running.get(senderId) === requests，防止删除同窗口新表 | m2 Q3 旧同ID请求结束后，新表仍可取消 |
| m3 | 每窗口只保留一个在途识别，新请求先中止并清掉旧表项；IPC 运行路径与取消路径均限制 requestId≤128，运行路径还拒绝空/缺失编号 | m3 每个窗口仅一个在途；m3 IPC 运行路径拒绝超过128字；M01 窗口隔离 |
| m4 | trustWindow 登记 render-process-gone、will-navigate、主框架 did-start-navigation（包含重载）取消；子框架导航不影响当前请求；关窗取消保留 | m4 render-process-gone / did-start-navigation / will-navigate；M02 |
| m5 | 公共 uniqueReasons 按“；”逐句去重；字段和多条原因最多两行，超出省略，title 保留全文 | m5 周五上午原因逐句去重，全文title可查看；R15；两行截图 DOM 实测 |
| m6 | 随手记自己的失败格式函数把线 A 兜底“测试失败”改为“出错了”，不改线 A 公共实现 | m6 随手记未知错误兜底为出错了；R09、R14 |
| m7 | compositionStart 取消计时/请求，组词期间不计时；compositionEnd 从头计 800ms | m7 输入法组词期间不计时，结束后重新800ms |
| m9 | 草稿头用 v3 精确 sparkF 路径，多条头写“识别出 N 条”，查重前加 spark；保留规则版头部和无 AI 文案 | m9 多条AI头显示条数，头与查重有spark图标；R08 |
| m10 | 更正固定宽度截图重复计数、05 旧行为、parse.ts 说明及自检断言记录；今后场景驱动只取一种宽度；本轮重拍 05 | 本节截图实测、Git 范围、文档链接检查；无产品测试可对应纯文档纠正 |

日期对齐不使用 AI 数组位置或改写标题。业务日期、安排日、截止、提醒分别保留规则非空值与其原因；额外 AI 拆分得到的规则日期同样不额外标黄。标题事实正确性依然**只靠提示词约束**，C09 保留“不拦编造标题”的断言，界面保留原文供核对。

### 10.2 红、绿与规则基线证据（实测）

日志统一在 `D:\CCSwitch\claude\agent-tmp\p2c\r2\`。先加入编号测试并运行：red-core.log 的 7 条新测试失败；red-renderer.log 中 17 条失败，覆盖 I1/I2/I3/I5、D7、m2～m7/m9。随后实施，green-core-2.log、green-renderer-2.log 转绿。最终审查追加 D3/D4 两个边界，red-final-context.log 2 条失败，再由 green-final-context.log 验证 9 条通过。

实跑原探针 `opus\probe-parse.ts`，probe-parse.log 全文：

```text
changed 0 of 15
```

`git diff 29e2199 -- core/src/capture/parse.ts` 只剩文件末尾 5 行 captureReminderPlan；parseOne 和 Draft 均恢复基线。app/test/capture-logic.test.ts 的 dueAt 恢复 null，最终不出现在 Git diff 中。

手选记录的补充证据：red-manual-note.log 验证原实现把 10/9 变成 10/4；修改后 green-manual-note.log 中 30 条渲染测试通过。

最终线 C 测试累计 core 40、renderer/main 38，共 78 条；r2 新增 30 条。业务日期固定 2026-10-04；计时采用假时钟，网络中止测试等待真实本地 I/O 事件，不按真实时间推断成功；本地端口一律 safe-listen；组件先卸载再撤桩。最终 30 连跑用 Node 外层记录实际退出码，final-repeat-exit.json 与 final-repeat-summary.log 为准。早期 PowerShell 外层被 Node DEP0190 警告记为 exit 1，子测试 30 轮均通过；原 repeat-run.log 和 repeat-summary.log 留存，未把这个外层异常隐藏成成功。

### 10.3 m1 真实变异（实测）

运行 mutation.mjs，临时把 rpc-capture-ai.ts 的 `now, captureSignal()` 替换为 `now, undefined`。mutation-m1-red.log 中 PA 失败：预期 aborted，实际 network；没有取消信号时仅为结束测试清理本地服务连接，不会被误判为程序取消成功。恢复源码后 mutation-m1-green.log 的 PA 通过，实际有信号的路径不主动关闭服务端连接，而由 fetch 中止触发 close。

mutation-summary.log：变异 exit=1；恢复 SHA256=true；原文件哈希 `d1d46d4e419a31780c9650e5d2a8457069564523ae4609d7ad2f51f2e2418f58`。没有修改 core/src/ai 的行为。

### 10.4 最终门槛（实测）

| 门槛 | 结果 | 证据 |
| --- | --- | --- |
| npm run typecheck | exit 0，含架构边界 | pack.log、build.log、typecheck-final.log |
| npm test | core 1079/1079，renderer/main 1206/1206，两次通过 | pack.log、build.log |
| npm run lint | exit 0，0 错误、63 警告（≤65） | lint.log |
| npm run docs:check | exit 0，214 份 Markdown，断链 0 | docs-final.log |
| git diff --check | exit 0 | diff-check.log |
| 完整 build 两次 / pack | 顺序两次 exit 0，免安装产物重新打包 | gates-summary.log、pack.log、build.log |
| 新测试 30 连跑 | 最终 30/30，78 条，每轮无重试 | final-repeat-summary.log、final-repeat-core-N.log、final-repeat-renderer-N.log、final-repeat-exit.json |

### 10.5 打包截图（实测）

最终重新运行 `node build/capture-p2c.mjs --r2`，由 build/capture.mjs --capture 启动打包免安装 exe。产品 main 执行前核实 packaged:true、userData 与预期 dbPath，启动后再核实实际 userData；本轮 dbPath 为 `D:\CCSwitch\claude\agent-tmp\p2c\r2\runtime-1791116028222\user-data\data.db`，见 capture.log / capture-session.json。APPDATA/LOCALAPPDATA/TEMP/TMP 同样隔离。只连本地假服务，共 12 次识别；没有真实 AI、key、同步、WebDAV、真实全局快捷键或正式/开发库。

截图在 `D:\CCSwitch\claude\agent-tmp\p2c\r2\shots\`；浅色/深色各 8 张，16 张逐张查看，SHA256 与 viewed:true 记录于 shots-review.json。

| 后缀（1440-light / 1440-dark） | 实测内容 |
| --- | --- |
| 05-existing-duplicate.png | 重拍既有重复，明天正确为 10/5；spark 提示、Tab 焦点圈可见 |
| r2-discarded.png | 单条“不记”后空输入、“没记”，输入框聚焦 |
| r2-manual-issue.png | 用原生 CDP Alt+2 手选问题，AI 结果仍问题、“你选的”、工程锁定 |
| r2-daily-task.png | AI 回问题，日常转待办并显示和规则同句提示；归属日常 |
| r2-yellow.png | 后天安排日 10/6、提醒 09:00 保留；第二日期截止 10/9 由 AI 补并显示新黄字 |
| r2-two-line-reasons.png | “周五上午联系监理”的重复原因已去重；两行高度 36px、line-clamp:2，title 为全文 |
| r2-undo-third-second.png | 保存后的第 3 秒仍有撤回入口；随后 Tab/Enter 撤回成功 |
| r2-desktop.png | 自建青色背景真实桌面小窗，圆角外透明，未出现方形底；两主题背景像素均 A255/R46/G110/B115 |

小窗内容宽固定 640、原生窗宽 688；1440 只标背景尺寸，不是响应式宽度验收。r0 的 36 个文件实际 18 张不同图，r1 的 16 个文件实际 8 张不同图，两个背景尺寸的固定小窗图片重复；旧阶段记录已更正。从 r2 起只截一种宽度，以免重复文件冒充宽度覆盖。

### 10.6 静态推断、未实机项与遗留

以上截图、Tab/Enter/Alt+2、保存第 3 秒、两行布局、HTTP 中止、字段校验、暂存重启恢复、窗口取消事件、所有门槛均有实测（后两类为自动化测试）。render-process-gone 与重载取消是事件模拟验证，未实际制造打包渲染崩溃；hover/focus 暂停和 1.5 秒采用假时钟验证，没有冒称截图测出了这些时长。没有实测真实模型语义质量、真实云弱网、真实全局快捷键、系统分辨率变化。标题事实只靠提示词；schema 不等于事实保证。

遗留：规则识别增强另开任务评估语料，当前同条只认一个日期；不在本线扩大规则算法。本线仍不做问 AI Tab、截图识别、未整理标签、撤回列表。

### 10.7 标准自检逐项记录

- [x] 本副本、本分支；禁止路径未触碰。没有 commit/push/reset/stash/clean/checkout、npx、安装依赖；node_modules 联接保留。
- [x] 日志落临时 cwd，通过 npm --prefix 调脚本，输出只查结尾/报错/汇总；未整读大日志或产物。
- [x] 公共 typeForSide、stateForSide、captureReminderPlan、uniqueReasons 分别负责单一规则；无第二日期特判或静默伪成功。
- [x] 规格按 D1～D7；用户已定方案，无追加确认。固定宽度替代重复背景尺寸截图，已写清范围；两主题逐图看过。
- [x] 鼠标/键盘、Tab 焦点圈、类型、原话、归属、主题、取消、恢复由截图与自动化覆盖；hover/active 样式静态复核，暂停计时是假时钟实测。
- [x] 先红后绿，编号表在 10.1；假时钟与固定业务日期，本地 HTTP 安全端口；组件先卸载后撤桩。
- [x] 最终新测试连续 30 次、完整 build 两次、pack、typecheck、lint、docs 与 diff 检查通过；没有增加超时或改测试等待掩盖失败。
- [ ] “已有断言从未改变”：如实不勾。r1 曾改变 capture-logic dueAt，r2 恢复 null；C03 改为工程问题+新增日常转换的更精确断言，R07 按 D6 改为空输入断言，R05 按 D7 改 1.5 秒，C17/C21/C24 按 D1/D5 更新。不是减弱检查，不能写成“没有改断言”。既有焦点/导航完整测试仍通过。
- [x] 最终 lint 0 错误、63 警告；没有新增抑制或调整 lint 配置。
- [x] 全新纯英文隔离路径，启动前核实 dbPath；不打开正式/开发库、不改系统设置/注册表；只启动打包产物。
- [x] 截图前后对照、纯色真实桌面透明验证；自建进程已退出，临时合成主库及自动备份已清理，cleanup.json、remaining-processes.json 记录剩余均 0。

### 10.8 最终文件与范围

r2 新增 core/test/capture-r2.test.ts（编号回归）、core/test/capture-ai-fixture.ts（共享假网关，不导入并重复执行其他测试）、main/test/capture-ipc-r2.test.ts（真实 IPC 壳事件模拟）。额外改 app/src/components/icons.tsx 仅加 v3 sparkF；build/capture.mjs 加原生按键 code/modifiers 以实测 Alt+2；build/capture-p2c.mjs 加 r2 场景和单宽度取证。其他文件原因沿用第 3 节及 10.1，capture-logic 测试已恢复基线，不列为最终修改。

未改数据库结构、同步协议、core/src/remote、core/src/ai 行为、线 B 权限/撤回或 rpc dispatch；D1 的 App.tsx、ListPane.tsx、QuadView.tsx、quad.ts、AiSettings.tsx 均未改。rpc.ts 仍仅 import 与 METHODS 展开，ai-guard 快照保持基线。终验报告由用户提供，列于 status，仅只读未修改。

最终 Git status/stat 与 parse diff 附后；stat 仅包含 tracked，新增文件由 status 补齐，所有内容未提交。


```text
 M app/src/capture/CaptureApp.tsx
 M app/src/capture/capture.css
 M app/src/capture/logic.ts
 M app/src/components/icons.tsx
 M app/src/lib/ipc-transport.ts
 M build/capture.mjs
 M core/src/capture/parse.ts
 M core/src/rpc.ts
 M core/test/rpc.test.ts
 M main/src/ipc.ts
 M main/src/preload.ts
?? app/src/capture/ai.ts
?? app/test/capture-ai.test.tsx
?? build/capture-p2c.mjs
?? core/src/capture/ai.ts
?? core/src/capture/request-signal.ts
?? core/src/rpc-capture-ai.ts
?? core/test/capture-ai-contract.test.ts
?? core/test/capture-ai-fixture.ts
?? core/test/capture-ai.test.ts
?? core/test/capture-r2.test.ts
?? docs/history/p2/P2-线C-随手记AI识别-交付说明.md
?? docs/history/p2/P2-线C-随手记AI识别-终验报告.md
?? main/src/capture-ai-requests.ts
?? main/test/capture-ai-requests.test.ts
?? main/test/capture-ipc-r2.test.ts
```

```text
 app/src/capture/CaptureApp.tsx | 145 ++++++++++++++++++++++++++++++++---------
 app/src/capture/capture.css    |  13 +++-
 app/src/capture/logic.ts       |  55 ++++++++++++++--
 app/src/components/icons.tsx   |   1 +
 app/src/lib/ipc-transport.ts   |  16 ++++-
 build/capture.mjs              | 138 +++++++++++++++++++++++++++++++++------
 core/src/capture/parse.ts      |   5 ++
 core/src/rpc.ts                |   2 +
 core/test/rpc.test.ts          |   2 +-
 main/src/ipc.ts                |  22 ++++++-
 main/src/preload.ts            |   3 +
 11 files changed, 338 insertions(+), 64 deletions(-)
```

parse.ts 对基线的完整差异（仅辅助函数）：

```diff
diff --git a/core/src/capture/parse.ts b/core/src/capture/parse.ts
index ff9e5a9..c4bf885 100644
--- a/core/src/capture/parse.ts
+++ b/core/src/capture/parse.ts
@@ -372,3 +372,8 @@ export function parseCapture(text: string, ctx: ParseContext): Draft[] {
   const parts = splitMulti(trimmed) ?? [trimmed]
   return parts.map(part => parseOne(part, ctx))
 }
+
+/** 随手记提醒跟安排日：缺安排日时沿用提醒那天，供规则界面和 AI 校验共用。 */
+export function captureReminderPlan(planDate: string | null, reminderDate: string): { planDate: string; reason?: string } {
+  return planDate ? { planDate } : { planDate: reminderDate, reason: '没说哪天，按提醒那天' }
+}
```
