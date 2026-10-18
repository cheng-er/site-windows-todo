# P2 · 线 A · AI 设置与调用通道 · 交付说明

> 1.6 起已移除电脑端随手记、我的一天、主窗口四象限/日历/统计、有截止视图、清单与模板界面及内置 AI；本文相关内容仅为旧版本记录，桌面组件、历史数据及 AI 改动记录/撤销继续保留。

- 副本：`D:\CCSwitch\claude\site-windows-todo-p2a`，分支 `codex/p2-ai-settings`，基线 `64648c8`
- 任务单：`D:\CCSwitch\claude\devin-jobs\p2a.md`
- 完成时间：2026-10-04
- 截图证据：`D:\CCSwitch\claude\agent-tmp\p2a\shots\`（7 张，逐张人工检查过）
- 日志：`D:\CCSwitch\claude\agent-tmp\p2a\`（typecheck / test / lint / pack / capture / run30 / build×2）

标注约定：**[实测]** = 跑过、看过截图或断言输出；**[静态]** = 读代码/类型推断，未单独跑实机。

---

## 一、改了什么

### 新增文件

| 文件 | 内容 |
|---|---|
| `core/src/service/ai-gateway.ts` | 门面接口与公共形状：`AiContentScope`（title/steps/note/timeline 四布尔，**无 photos 字段**——字段不存在即「没有开关」）、`AiGatewayRequest = Omit<CompleteRequest,'purpose'>`、`AiGateway`（`available`/`complete`/`contentScope`）、`AiSettingsView`/`AiProviderView`/`AiConfigurePatch`/`AiProviderInput`/`AiProbeParams`/`AiFacade`。只依赖 `ai/types`，renderer 可安全 import。 |
| `core/src/rpc-ai-settings.ts` | 三条方法 `ai.settings`（read）/`ai.configure`（write）/`ai.probe`（write），全部 `permission:'local-only'`。参数校验全部用白名单式 `object()`，未知字段拒收；`routes` 只认 fast/deep/vision，`content` 只认四个布尔。门面类型从此处 re-export 供 main/测试单侧取用。不开「随便发提示词」的方法——C、D 线共用 `svc.ai` 门面各自加窄口径方法。 |
| `main/src/ai-settings.ts` | 存取 + 门面实现。meta `ai_settings` 存不含 key 的 JSON；每家 key 单独存 `ai_key_enc:<providerId>`，`safeStorage.encryptString` → base64。**加密不可用时不存 key**；解不开按无 key 处理且视图带 `keyUndecryptable` 标记，与「没填过」区分。`toView` 只回 `hasKey`/`keyTail`（key>4 位才回末 4 位）/加密可用性/能力表，明文永不出主进程。`buildAiConfig` 每次调用现组、不缓存明文。门面 `available` 复用接口层 `resolveTarget`（enabled/路由/服务商/地址/key 一次判完）；`complete` 转发 `core/src/ai` 的 `complete`，返回值带服务商名和模型名；`probe` 只允许探测该家 models 列表里的模型，结果写回 `capabilities`（写前重读，期间被删就丢）。`deps.log` 透传接口层，打码由接口层 `makeLogger(secrets)` 负责。 |
| `core/test/rpc-ai-settings.test.ts` | dispatch 级测试，14 例（stub 门面 + harness）。 |
| `main/test/ai-settings.test.ts` | 门面/存取测试，21 例（mock electron safeStorage + `safe-listen` 假 AI 服务）。 |
| `app/src/components/AiSettings.tsx` | 设置 → AI 分节，结构照 v3 稿：说明 callout → 总开关 → 接了哪几家（名称/格式/key 状态/逐模型测试结论/测试一下·编辑·删除）→ 添加一家（预设全列出、DeepSeek 第一、自定义）→ 三个用途选模型（看图只列探测过能看图的，没有就写「没有能看图的模型」；已选但不能看图的挂出标注）→ 四个内容开关 + 「照片 一律不发」固定行 → 固定说明（写死文案，不可改）。key 框全部 `type="password"`。`client=null`（远程页）整节只显示「AI 设置只在本机窗口可调」。 |
| `app/test/ai-settings-ui.test.tsx` | 分节测试，15 例（stub client，`structuredClone` 保证引用变化）。 |

### 修改文件（最小触碰）

| 文件 | 改了什么 | 原因 |
|---|---|---|
| `core/src/rpc.ts` | `Services` 加 `ai?: AiFacade \| null`（+注释）；`METHODS` 末尾加 `...AI_METHODS` | 任务单接线点。MethodDef/dispatch 一行未动，B 线合并不撞车。 |
| `main/src/main.ts` | import + `Services` 加 `ai: createAiFacade(db, { log })` | 门面注入 |
| `app/src/components/SettingsDialog.tsx` | `SettingsSection` 加 `'ai'`；`SETTINGS_SECTIONS` 在「提醒与系统」后插 `{key:'ai',label:'AI',icon:'spark',cls:'ai'}`；`.sep` 判定 `index===7` → `group.key==='status'` | 分隔线钉在 key 上，加节不挪位 |
| `app/src/components/SettingsView.tsx` | `Row`/`Toggle` 改 export；props 加 `aiClient`；`<AiSection>` 挂在提醒节后 | AI 节复用同一套行样式，不另写样式组件 |
| `app/src/App.tsx` | `SettingsDialog` 传 `aiClient={backend.kind==='ipc' ? backend.client : null}` | 远程页拿不到本机通道 |
| `app/src/components/icons.tsx` | 加 `spark` 图标 | AI 导航图标 |
| `app/src/styles/views.css` | `[data-section="ai"] #set-ai` 显隐规则；`.ai-pv`/`.ai-models`/`.ai-model`/`.ai-scope`/`.ai-fld`/`.ai-form-actions`/`nav .sn.ai` 样式 | 全部用现有令牌，紫色只用 `--ai`/`--aibg`/`--ailine` |
| `core/test/rpc.test.ts` | `local-only` 显式清单加 `ai.settings`/`ai.configure`/`ai.probe` | 清单锁权限 |
| `app/test/settings-dialog-b3.test.tsx` | 导航清单加 `'AI'`；环绕断言 `buttons[7]` → `buttons.at(-1)`；sep 断言下标 7→8 | 新节移位后的修正，断言未放宽 |
| `app/test/polish.test.tsx` | 输入框清点表加 `components/AiSettings.tsx`（8 个输入） | 新组件入册 |

## 二、关键行为（与设计方确认一致）

- **只第一家自动填路由**：`addProvider` 时 `providers.length===1` 才把空用途路由指向新家的第一个模型；之后添加一律不动路由，包括用户手动清空的（`ai-settings.ts:235-242`）。**[实测]** `只有添加第一家时才自动填三个用途的路由`。
- **删除级联**：删服务商连同 `ai_key_enc` 密文、能力记录、指向它的用途路由一起删；改 models 列表时被删模型同样连能力+路由清理（`:267-274, :257-264`）。**[实测]** `删服务商：连 key、能力记录、指向它的路由一起删`、`改模型列表：被删的模型连能力、路由一起清`。
- **探测取消**：UI 侧中断，r2 起用代次号——点「取消」忙碌当场消失；已发出的那次 probe 照常完结并把真实结果写进设置，只是该行不再刷新；剩余模型不再发起；下次打开显示持久化结果。**[实测]** `取消立刻生效：忙碌马上消失、按钮马上回来，回来的结果丢弃`。
- **不可用零请求**：`available=false` / 配置缺环时 `complete` 回接口层现成的 `not-configured`，假 fetch 断言调用次数 0。**[实测]** `不可用时 complete 回 not-configured，一个请求都不发`。
- **远程只读**：远程页 `aiClient=null` 整节一行说明，无任何可操作控件。**[实测]** `远程页（没有本机通道）：只读说明，不给假开关`。
- **key 不出主进程**：视图只有 hasKey/末 4 位/undecryptable；≤4 位短 key 不回尾。**[实测]** `视图永不带明文`、`短 key（≤4 位）不回尾`。
- **加密不可用**：`encryptionAvailable=false` 写进视图，saveKey 直接不存并 warn；界面出黄色 callout「这台电脑的系统加密用不了」。**[实测]** `加密不可用时不存 key，视图标明`。
- **坏档容错**：`ai_settings` JSON 坏了按默认值走，不崩启动。**[实测]** `坏掉的存档不崩启动，按默认值走`。

## 三、问题编号 → 测试名 对照

| 问题 | 测试 |
|---|---|
| RPC 白名单/权限 | `三条方法都在白名单里` `三条全是 local-only，且读写标对` `远程调用一律 FORBIDDEN` `未知字段被拒（顶层与嵌套都查）` `routes 只认三个用途名` `content 只认四个字段且是布尔` `类型不对的字段被拒`；`rpc.test.ts` local-only 清单 |
| 门面缺失 | `门面未接入 → INTERNAL`（×3，settings/configure/probe 各一） |
| 存取往返/坏档 | `往返：写进去的字段读回来一致` `坏掉的存档不崩启动` `ai.configure → ai.settings 走通` |
| key 生命周期 | `key 加密落库，密文不是明文` `视图永不带明文` `短 key 不回尾` `加密不可用时不存 key` `密文解不开：hasKey=false 且带 keyUndecryptable` `清空 key：密文行删掉` `给不存在的家填 key → NOT_FOUND` |
| 删改级联 | `删服务商：连 key、能力记录、指向它的路由一起删` `改模型列表：被删的模型连能力、路由一起清` `删不存在的家 → NOT_FOUND` |
| 首家路由 | `只有添加第一家时才自动填三个用途的路由` |
| 路由校验 | `路由校验：服务商不存在 / 模型不在列表里 → BAD_FIELD` |
| 门面通道 | `总开关关 / 没路由 / 非本机没 key → available=false` `不可用时 complete 回 not-configured，一个请求都不发` `contentScope 跟着设置走` `complete：转发给接口层，结果带服务商名和模型名` |
| 探测 | `probe：四项都记进设置，视图能看到结论` `probe 校验：服务商/模型不在设置里 → 错，不发请求`（全程只打 `safe-listen` 本地假服务） |
| UI | `分节出现` `总开关 → ai.configure {enabled:true}` `远程页只读` `服务商行：名称、格式、key 末 4 位` `key 解不开的提示` `删服务商要确认` `预设全部列出，DeepSeek 排第一` `key 输入框是密码框` `自定义家：名称必填` `看图的只列能看图的` `一个能看图的都没有 → 「没有能看图的模型」` `选快的用途 → routes patch` `四个开关、照片一律不发` `逐个模型探测` `进行中显示「正在测试 i/n」，可以取消` |

## 四、门槛结果

| 门槛 | 结果 |
|---|---|
| `npm run typecheck`（边界检查 + 4 个 tsconfig） | 过 **[实测]** |
| `npm test` | core **982** pass / renderer+main **1168** pass，0 fail **[实测]**（基线 968/1114，r2 新增 +14/+54） |
| `npm run lint` | 0 error；**65 warnings = 主线基线 65**（逐条核对无新文件告警）**[实测]** |
| `git diff --check` | 干净 **[实测]** |
| `npm run docs:check` | 断链 0 **[实测]** |
| 新测试 30 连跑 | core 14 例 ×30、main+app 36 例 ×30，全过 **[实测]** |
| `npm run build` ×2 | 两次全过 **[实测]** |
| `npm run pack` | `release/win-unpacked/工程记录.exe` 产出 **[实测]**（首次因 PATH 缺 System32 失败，补上后成功） |

## 五、实机截图（打包产物 + 隔离 userData）

`capture.mjs` 启动后先核对 `dbPath = D:\CCSwitch\claude\agent-tmp\p2a\ud\data.db`（隔离目录，**非正式库**）。两家服务商指向本地假 AI 服务（`127.0.0.1:19317`，截图期间自启的 node 脚本，用完已杀）；失败行指向空端口 59998。**全程无真实厂商请求、无真实 key。**

| 文件 | 内容 | 检查 |
|---|---|---|
| `ai-01-empty-light-1440.png` | 空状态：callout、总开关、「还没接」、路由（不选）、「没有能看图的模型」、四个内容开关、照片一律不发 | 中文字无截断，紫色 spark 导航图标 **[实测]** |
| `ai-02-addform-light-1440.png` | 添加表单展开：预设下拉 DeepSeek 第一、名称/地址/模型名/key 密码框 | **[实测]** |
| `ai-03-two-light-1440.png` | 两家假服务：逐模型「正常 · 能按固定格式输出 · 能看图 · 0.0 秒」、头像徽章、测试一下/改/删 | **[实测]** |
| `ai-04-failed-light-1440.png` | 失败行：`fail-m 失败：网络错误：fetch failed / ECONNREFUSED`（打码后信息） | **[实测]** |
| `ai-05-two-dark-1440.png` | 暖墨主题两家（失败示例已删） | **[实测]** |
| `ai-06-two-dark-1024.png` | 暖墨 1024×640，弹窗自适应、文字可读 | **[实测]** |
| `ai-07-two-light-1024.png` | 纸色 1024×640 | **[实测]** |

## 六、标准自检清单

- [x] 只改任务单允许的路径（`git status`/`diff --stat` 见下，逐文件理由见第一节）
- [x] 没碰 `core/schema/**`、同步、远程（`core/src/remote/`）、契约文件、`core/src/ai/` 行为、B 线的 `MethodDef`/`dispatch`/`items.ts` 已有段落
- [x] 无 commit/push/reset/clean/checkout、未装依赖（npx 误用一次仅查包信息，未写库；后续全部 `npm run`）
- [x] 构建/测试/lint 输出全部重定向到 `agent-tmp\p2a\*.log`，只读结尾
- [x] 同一条规则只写一处（`available` 复用 `resolveTarget`；行样式复用 `Row`/`Toggle`；模型结论走接口层 `Capability`）
- [x] 界面 1440×900 / 1024×640 × 纸色/暖墨全看过（截图表）
- [x] 键盘可达：`Toggle`、`Pick` 都是 button、`input` 原生控件、Esc 走 `pushEscape` 逐层关 **[静态]**（与设置页其它节同一套焦点机制 `useModalFocus`）
- [x] 数据变更即时刷新（configure 返回新视图直接 setView；探测逐模型 `applyCap`）
- [x] 先写测试再实现；对照表见第三节
- [x] 测试无真实时间/日期依赖；本地服务全部走 `safe-listen.ts`
- [x] 新测试 30 连跑、build×2 全过
- [x] 已有测试只在结构变化处改选择器（导航下标、sep、polish 清点），断言未放宽
- [x] lint 警告不多于基线（65 = 65）
- [x] 隔离目录纯英文、先核 `dbPath`、不碰正式/开发库、结束后杀掉自起进程（fake-ai、打包 exe 经 `app.quit` 正常退出）
- [x] 不用 dev/裸 electron；全程打包产物 + `--user-data-dir`

### git status --short / diff --stat

```text
 M app/src/App.tsx                       |  1 +
 M app/src/components/SettingsDialog.tsx | 15 +++++++++------
 M app/src/components/SettingsView.tsx   | 11 ++++++++---
 M app/src/components/icons.tsx          |  2 ++
 M app/src/styles/views.css              | 22 ++++++++++++++++++++++
 M app/test/polish.test.tsx              |  2 ++
 M app/test/settings-dialog-b3.test.tsx  |  8 ++++----
 M core/src/rpc.ts                       | 11 +++++++++++
 M core/test/rpc.test.ts                 |  3 +++
 M main/src/main.ts                      |  4 ++++
?? app/src/components/AiSettings.tsx
?? app/test/ai-settings-ui.test.tsx
?? core/src/rpc-ai-settings.ts
?? core/src/service/ai-gateway.ts
?? core/test/rpc-ai-settings.test.ts
?? main/src/ai-settings.ts
?? main/test/ai-settings.test.ts
```

## 七、遗留与边界

- `available`/`complete` 每次调用现组 `AiConfig`：key 明文不驻留，代价是每次一次 meta 读。**[静态]** 量小（C/D 线调用频率按次计），有意取舍。
- `probe` 的 `deps` 只暴露 fetch/now/log；真实运行走全局 fetch。**[静态]**
- `capabilities` 键 ⊆ models 由「改列表级联清」保证；探测期间删家则结果丢弃（写前重读）。**[实测]** 测试覆盖级联，竞态丢弃为静态推断。
- 添加表单在 r2 起提交成功即收起并清空草稿（避免连点加出两家）；r0 截图里可见残留草稿值是旧行为。**[实测]**
- 第一轮截图窗口在 shot03 前被缩到最小尺寸一次（原因未查明，第二轮复现不了、诊断跑全程 1440），已重截，现 7 张尺寸全部正确。

---

## 八、返工 r1（界面观感，2026-10-04）

设计方初验功能/门槛无问题，提 6 条观感返工。逐条：

| 要求 | 怎么改的 | 测试 |
|---|---|---|
| 1. 不用原生 `<select>` | 新增内部组件 `Pick`：按钮显示当前值 + `chevD`，点开是 `Popover` + `.picker-list`、选中带 ✓（写法对齐 `pickers.tsx` 的 `RepeatPicker`）。预设、三个用途路由共 4 处全换。Esc/点外/重选关闭由 `Popover` 管，关闭时焦点还给触发按钮（`Popover` 挂卸载即恢复 opener）。 | `预设全部列出，DeepSeek 排第一，自定义在最后`（含「整节 select 数为 0」断言）`弹层 Esc 关闭、焦点还给按钮`（jsdom 的 click 不自动聚焦，测试先 `btn.focus()` 再开层） **[实测]** |
| 1b. 两选项用分段 | 格式选择（OpenAI 兼容 / Claude）在添加、编辑两副表单里都换成 `.segment`，写法同「主题」。 | `自定义家：名称必填，格式分段，提交 addProvider patch` **[实测]** |
| 2. 「改」「删」→「编辑」「删除」 | 服务商行按钮改名，删除仍走 `window.confirm`（r2 起改走应用 `ConfirmDialog`）。 | `删服务商要确认：它的 key 和测试记录一起删` **[实测]** |
| 3. 失败原因写人话 | 新文件 `app/src/lib/ai-fail.ts`：`humanizeProbeError` 把技术信息映射成中文（连不上/超时 N 秒/401·403 key 不对/404 地址或模型名不对/429 太频繁/其他 HTTP N/回话没按固定格式/中止），原文（已过 `redact` 打码）以 `.ai-raw` 灰字跟在后面。`capText` 改回 `ReactNode` 渲染两段。 | `失败文案映射（humanizeProbeError）`describe 三例、`逐个模型探测，结论就地更新；失败写人话 + 灰字原文` **[实测]** |
| 4. 模型名分隔提示 | `splitModels`（同一文件）认空格/中英文逗号/顿号/换行/Tab；添加、编辑两副表单的模型名框下加「多个模型用空格或逗号分开」。 | `模型名解析（splitModels）：空格、中英文逗号、顿号、换行都认`；提示文字断言在 `自定义家：名称必填…` 例内 **[实测]** |
| 5. 说明块孤字 | callout 拆两段：第一段用途+不外发，第二段 key 存放+「AI 能改什么」固定条；`.ai-note p` 段间距 + `overflow-wrap:anywhere`。1440 与 1024 截图均无孤字。 | 截图 r1-01 / r1-13 **[实测]** |
| 6. 补截图 | `capture-steps-ai-r1.json` 13 步改走新控件（点 `.ai-pick` 开 `picker-list`）；假 AI 服务加分支：模型名含 `novis` 时探测发图回 400，让「看图的」选单有真过滤效果可截。 | 见下表 **[实测]** |

### r1 改动文件

- 新：`app/src/lib/ai-fail.ts`
- 改：`app/src/components/AiSettings.tsx`（Pick/FormatSeg/capText 返回 ReactNode/说明分段/按钮文案）、`app/src/styles/views.css`（+`.ai-pick`/`.ai-pick-v`/`.ai-fld-note`/`.ai-raw`/`.ai-note`，仍全用现有令牌）、`app/test/ai-settings-ui.test.tsx`（15 → 20 例）
- 测试资产：`agent-tmp/p2a/fake-ai.mjs`（novis 分支）、`agent-tmp/p2a/capture-steps-ai-r1.json`
- `core/`、`main/` 零改动。

### r1 门槛

| 门槛 | 结果 |
|---|---|
| `npm run typecheck` | 过 **[实测]** |
| `npm test` | core **982** / renderer+main **1155**（+5），0 fail **[实测]** |
| `npm run lint` | 0 error；**65 warnings = 基线** **[实测]** |
| `git diff --check` | 干净 **[实测]** |
| `npm run docs:check` | 断链 0 **[实测]** |
| 新测试 30 连跑 | `ai-settings-ui.test.tsx` 20 例 ×30 全过 **[实测]** |
| `npm run pack` | 重新打包成功 **[实测]** |

### r1 截图（`agent-tmp\p2a\shots-r1\`，13 张逐张人工检查）

`capture.mjs` 起 `release\win-unpacked` + 隔离 `ud-r1`（`dbPath` 已核在隔离目录）；两家服务商仍指 `127.0.0.1:19317` 假服务，失败行指空端口。1440 窗口内容区 1424×892、1024 组 1024×640，尺寸逐张核过。

| 文件 | 内容 | 检查 |
|---|---|---|
| `r1-01-empty-light-1440` | 空状态：两段 callout、Pick 占位「（不选）」、「没有能看图的模型」 | 无孤字 **[实测]** |
| `r1-02-addform-light-1440` | 添加表单：预设 Pick 按钮、模型名分隔提示、key 密码框 | **[实测]** |
| `r1-03-preset-open-light-1440` | 预设选单打开：picker-list 全预设、DeepSeek 第一带 ✓ | **[实测]** |
| `r1-04-two-light-1440` | 两家探测后：逐模型结论（jia-novis「不能看图」）、编辑/删除 | **[实测]** |
| `r1-05-failed-light-1440` | 失败行：「连不上：地址不对或网络没通」+ 灰字原文 `网络错误：fetch failed / ECONNREFUSED` | **[实测]** |
| `r1-06-routes-scope-light-1440` | 滚到底：三个用途 Pick + 四个内容开关 + 照片一律不发 | **[实测]** |
| `r1-07-visionpick-light-1440` | 看图的选单：只列 jia-flash / jia-vision，jia-novis 被滤掉，选中带 ✓ | **[实测]** |
| `r1-08-two-dark-1440` | 暖墨两家 | **[实测]** |
| `r1-09-routes-scope-dark-1440` | 暖墨底部区 | **[实测]** |
| `r1-10-visionpick-dark-1440` | 暖墨看图选单 | **[实测]** |
| `r1-11-two-dark-1024` | 暖墨 1024 | **[实测]** |
| `r1-12-routes-scope-dark-1024` | 暖墨 1024 底部区 | **[实测]** |
| `r1-13-two-light-1024` | 纸色 1024，callout 两段换行无孤字 | **[实测]** |

### r1 遗留

- `Pick` 弹层宽度固定（预设 240、路由 280），选项名超长时省略号截断——与 `picker-list` 既有行为一致。**[静态]**
- jsdom 不模拟 click 聚焦，Esc 焦点归还只在真实浏览器路径验证过（截图流程里 Esc 关层正常）；测试用显式 `focus()` 覆盖 Popover 的恢复逻辑。**[实测]**

---

## 九、返工 r2（终验返工，2026-10-04）

终验：`docs/history/p2/P2-线A-AI设置与通道-终验报告.md`，有条件通过、无阻断项。照报告第二节逐条修完。

### 必须修（重要）

| 条目 | 怎么改的 | 测试 |
|---|---|---|
| I-1 取消立刻生效 | 换**代次号**：`probeGen` ref，每轮探测 `++` 领一个代数；「取消」立即 `gen++` 并 `setProbing(null)`——忙碌当场消失、「测试一下」当场可点。在途 probe 回来时 `probeGen.current !== gen`：结果丢弃、不再发起下一个模型；`finally` 只在仍是本代时清忙碌，不会把新一轮的状态清掉。 | `取消立刻生效：忙碌马上消失、按钮马上回来，回来的结果丢弃` **[实测]** |
| I-2 label 包按钮 | 放控件（预设 Pick 触发器、格式分段）的字段全部改 `div.ai-fld` + `span.ai-fld-t`，只有包输入框的字段保留 `label`。添加、编辑两副表单同改。 | `「格式」「预设」的标题不是 label：点它不切格式、不开选单` **[实测]** |
| I-3 首家路由三步测试 | 用例已是三次 `applyConfigure`：加第一家 → `{routes:{fast:null}}` → 加第二家，断言 `fast` 仍 `null`、`deep`/`vision` 仍指第一家。**变异验证**：把 `ai-settings.ts` 的 `s.providers.length === 1` 条件临时去掉，该例如期失败（第二家把手动清空的 fast 又填上了），已恢复正确实现。 | `只有添加第一家时才自动填三个用途的路由` **[实测]** |

### 设计方拍板

- **m-5 预设触发器**：`Pick` 加 `block` 形态 `.ai-pick-block`——占满字段列、文字左对齐、箭头靠右、外观照 `.set-input`（高 30、`--field` 底、`--fline` 边）。设置行右侧的紧凑 Pick 不变。截图 r2-01/02/11/12 **[实测]**
- **m-2 能力失效**：`updateProvider` 里 `baseUrl.trim()` 或 `format` 变了 → `delete s.capabilities[id]`；改名、改 models 列表、只换 key 不清。`recordCapability(providerId, model, cap, {baseUrl, format})` 写回前再核对探测发起时的地址与格式，对不上就丢。`ai-settings.ts:253-256, :338-343` **[实测]**
- **design-3 添加后收起**：`configure` 改回 `Promise<boolean>`，`addProvider` 成功才 `setAdding(false)` + 预设回 DeepSeek + 清 key；失败保留表单内容。断言在 `自定义家：名称必填…` 例内（添加后 `.ai-form` 不存在、重开是干净的）。**[实测]**
- **`ai.probe` 保持 `kind:'write'`**（多一次广播接受现状，不改）。
- **npx**：本轮一次未用；r1 那一次的记录在自检清单（第六节）保留。

### 次要（一并修完）

| 条目 | 怎么改的 | 测试 |
|---|---|---|
| m-1 探测锁行 | 探测中该行「编辑」「删除」禁用（别家不受影响）；探测循环每轮先查 `viewRef` 里该家还在不在——不在就停，也不报错 | `测试中这家不能编辑、删除；家没了循环停下` **[实测]** |
| m-3 失败映射顺序 | `humanizeProbeError` 先认「响应格式认不出/流式事件格式不对」→「回复格式不对」；HTTP 码只有 **≥400** 才走服务报错分支（「HTTP 200：响应格式认不出」不再被 HTTP 分支吃掉） | `按类别出人话，原文留作灰字`（含 `HTTP 200：响应格式认不出`、`HTTP 200：流式事件格式不对`、`HTTP 400：响应格式认不出` 三例） **[实测]** |
| m-4 已选标注 | 路由 Pick 的 missing 项分两种：无能力记录 →「（已选，还没测试）」；探测成功且 `vision:false` →「（已选，但探测说不能看图）」 | `已选的模型没测过：标「还没测试」，不是「不能看图」`、`已选的模型测过不能看图：标「探测说不能看图」` **[实测]** |
| m-6 说明孤字 | `.ai-note p:first-child { text-wrap: balance }`，第一段不再把「规则」拆行；第二段保持 pretty | 截图 r2-01 / r2-11 第一段无孤字 **[实测]** |
| m-7 确认对话框 | `window.confirm` 全部移除：删除服务商、「清掉 key」都走应用 `ConfirmDialog`（`role="alertdialog"`、Esc 关闭、焦点归还），确认前不发 patch | `删服务商要确认：它的 key 和测试记录一起删`（取消不发、确认发、native confirm 0 次）、`清掉 key 也要确认` **[实测]** |
| m-8 无障碍 | `.picker-list` 去掉 `role="listbox"`（选项按钮保留 `aria-pressed`）；三个路由按钮都有 `aria-label`：快的/深的/看图的用途模型 | `选快的用途 → routes patch；清空 → null` 等用 `aria-label` 定位；截图 r2-09/19 **[实测]** |
| m-9 key trim | `saveKey` 先 `trim()`：去完是空串就当作清掉（删密文行）；非空才加密落盘 | `key 先去首尾空白再存：全是空白等于清掉` **[实测]** |
| m-10 加密不可用 | `encryptionAvailable === false` 时「解不开」行改指黄字警示（不再叫「重填」），key 框 placeholder 改「看上面的黄字提示」；`saveKey` 不可用时**不动已有密文** | `系统加密用不了时，解不开的提示指向警示、不叫重填`、`加密不可用时重填 key：不存新的，也不动已有的密文` **[实测]** |
| m-11 两列/右对齐/头像 | `.ai-scope` 改两列 grid 靠右对齐；`Pick`/`Popover` 加 `alignEnd`（弹层右缘对锚点右缘，路由行不伸出对话框）；头像拉丁名仍取大写字母、中文名只取**第一个字** | `头像：拉丁名取大写字母，中文名只取第一个字`；截图 r2-08/18（两列）、r2-09/19（右对齐） **[实测]** |
| m-12 竞态测试 | 挂起的假服务：探测进行中 `removeProvider`，probe 结果回来后 `recordCapability` 查无家 → 丢弃 | `探测期间删掉这家：结果照样回来，但没人接收——丢弃`、`探测期间地址被改：结果丢弃…`、`探测期间只改了名字：结果照样写进去` **[实测]** |
| m-13 拆共享件 | 新 `app/src/components/settings-ui.tsx`（`Row`/`Toggle`）；`SettingsView` 与 `AiSettings` 都从这里 import，两个文件不再互相 import | typecheck + 全套件 **[实测]** |
| m-14 文档订正 | 见本节末「r2 文档订正」 | — |

### r2 改动文件

- 新：`app/src/components/settings-ui.tsx`
- 改：`main/src/ai-settings.ts`（saveKey trim / 不可用保留密文、地址或格式变清能力、`recordCapability` 核对）、`app/src/components/AiSettings.tsx`（代次号取消、`viewRef`、ConfirmDialog、div 字段、`Pick` block/alignEnd/aria、missing 标注、头像、加密提示、添加后收起）、`app/src/lib/ai-fail.ts`（映射顺序）、`app/src/components/Popover.tsx`（`alignEnd`）、`app/src/components/SettingsView.tsx`（`Row`/`Toggle` 移出）、`app/src/styles/views.css`（`.ai-pick-block`/`.ai-scope` 两列/`.ai-note` balance）、`build/capture.mjs`（key 表补 `Tab:9`，截焦点圈用）、`main/test/ai-settings.test.ts`（21→27 例）、`app/test/ai-settings-ui.test.tsx`（20→27 例）
- 测试资产：`agent-tmp/p2a/fake-ai.mjs`（新增 `slow` 慢响应分支）、`agent-tmp/p2a/capture-steps-ai-r2.json`
- `core/` 零改动。

### r2 门槛

| 门槛 | 结果 |
|---|---|
| `npm run typecheck` | 过 **[实测]** |
| `npm test` | core **982** / renderer+main **1168**（+13），0 fail **[实测]** |
| `npm run lint` | 0 error；**65 warnings = 基线** **[实测]** |
| `git diff --check` | 干净 **[实测]** |
| `npm run docs:check` | 断链 0 **[实测]** |
| 新测试 30 连跑 | `ai-settings` 两个文件合计 54 例 ×30 全过 **[实测]** |
| `npm run pack` | `release/win-unpacked/工程记录.exe` 重新产出 **[实测]**（electron-builder 26.15.3 的 npm 依赖收集走 `powershell.exe`，本 shell PATH 缺 System32 时报 ENOENT；直接调 `cli.js` 后 npm 收集落空自动落到 traversal 模式，本仓 `files` 不含 node_modules，产物一致） |

### r2 截图（`agent-tmp\p2a\shots-r2\`，21 张逐张人工检查）

`capture.mjs` 起 r2 新打的 `release\win-unpacked` + 隔离 `ud-r2`（启动后核 `dbPath = D:\CCSwitch\claude\agent-tmp\p2a\ud-r2\data.db`，在隔离目录内）；甲乙两家指 `127.0.0.1:19317` 本地假服务，丙带 `jia-slow` 慢响应模型供「正在测试」截图，用完已删、假服务已停。1440 窗口内容区 1424×892、1024 组 1024×640，尺寸逐张核过。

| 文件 | 内容 | 检查 |
|---|---|---|
| `r2-01-addform-light-1440` | 添加表单：预设触发器新样式（占满宽度、左对齐、箭头靠右、照输入框） | m-5 **[实测]** |
| `r2-02-custom-seg-light-1440` | 选「自定义」：格式分段控件出现 | **[实测]** |
| `r2-03-editform-light-1440` | 编辑表单：div 字段 + 格式分段 + 输入框 | I-2 **[实测]** |
| `r2-04-probing-light-1440` | 探测中：`jia-slow 正在测试 1/1…`、取消顶替测试一下、编辑/删除禁用 | I-1/m-1 **[实测]** |
| `r2-05-cancelled-light-1440` | 刚点完取消：忙碌消失、「测试一下」立即可点 | I-1 **[实测]** |
| `r2-06-delconfirm-light-1440` | 应用 `ConfirmDialog`「删掉「假服务丙」？」 | m-7 **[实测]** |
| `r2-07-focusring-light-1440` | 乙行「编辑」焦点圈（真实 Tab 后聚焦） | **[实测]** |
| `r2-08-scope-light-1440` | 「能发出去的内容」四个开关两列 | m-11 **[实测]** |
| `r2-09-visionpick-light-1440` | 看图弹层右对齐贴行尾、只列能看图的（jia-novis 被滤） | m-8/m-11 **[实测]** |
| `r2-10~r2-19` | 深色同套九张（overview/addform/custom-seg/editform/probing/cancelled/delconfirm/focusring/scope/visionpick） | **[实测]** |
| `r2-20-overview-dark-1024` | 暖墨 1024×640 | **[实测]** |
| `r2-21-overview-light-1024` | 纸色 1024×640 | **[实测]** |

### r2 文档订正（m-14）

- 第一节 `AiSettings.tsx` 行描述里的「改·删」按钮文案已过时：现是「编辑」「删除」；「三个用途下拉」现为 `Pick` 按钮（无原生 select）。
- 第二节「探测取消」一段按 r2 行为重写：代次号立即取消，在途结果仍由 main 写进设置但界面不刷新、不再发起下一个。
- 第四节测试计数：1150/1155 → **1168**。
- 第六节 `select`/`input` 原生控件 → `Pick` 按钮 + `input`（原生 select 自 r1 起清零）。
- 第七节「添加表单提交后不收起」已不成立：r2 起成功即收起并清空草稿。
- r1 节「删除仍走 `window.confirm`」→ r2 起删除与清 key 都走 `ConfirmDialog`。
- 一次性 `npx` 使用（r1，仅查包信息、未写库）已记录在自检清单；r2 全程未用。
