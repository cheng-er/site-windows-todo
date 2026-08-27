# 前端对齐 Grok ＋ 润色下线 —— 任务单（手机端 V/N/A/R 四组，共 21 条）

> 2026-08-26 ｜ 状态：**待开工** ｜ 实施对象：`site-record-app`（Kotlin / Gradle，`D:\CCSwitch\claude\site-record-app`）
> 角色：本文件作者是**设计与验收方**；收到本单的 agent 是**实施方**。
> **中途不设验收点。** 一次做完 V1–V6 ＋ N1–N6 ＋ A1–A8 ＋ R 组，中间不交阶段性成果、不等确认。
> 全部完成后由验收方一次性独立跑第八节。每条的「完成的定义」是给实施方**自查**用的，**不是交付点**。
>
> **依据（两份，各管一半）**
> - 数值依据：`site-record-app/grok/GROK_1.2.24_XAPK_FRONTEND_DISSECTION.md`（ARSC 二进制实测 ＋ `grok/evidence/` 22 份证据）。标 <ins>实锤</ins> 的条目参数直接抄它。
> - 形态依据：`site-record-app/work/grok-style-mockup/index.html` ＋ `README.md`（**v2.2**）。标 <ins>推断</ins> 的条目以渲染稿为准。
> - 选项来源：`site-record-app/work/ui-redesign/前端对齐grok-逐屏差距分析.html`（r2，程环宇已全选 18 条 ＋ 搜索页 2 条）。
>
> **基线**：`431c718`（v0.26.2 / versionCode 47）。目标 **v0.27.0 / versionCode 48**。

---

## 零、这一单从哪来

程环宇要「进一步对齐 Grok、美化细节、动效也对齐」＋「去掉润色功能及相关显示」。
差距分析出过 r1，**r1 有四条判断是错的**（对着两张 JPEG 目测，发丝线在截图里看不见），
经二进制拆解复核后已撤回，**下面不含那四条**：

| 已撤回，**不要做** | 为什么 |
| --- | --- |
| ~~描边改填充~~ | §1.3 实锤 `plaid_line_thickness=1dip`、「卡片仅 1px 发丝线」。**闪记那 26 处 `BorderStroke` 是对的，一处不许动** |
| ~~底导黄条改灰~~ | §4.5 实锤「底导激活**黄条 20×3**」。闪记 `SiteRecordApp.kt:778` 就是 `20.dp × 3.dp` AccentYellow，**完全一致，不许动** |
| ~~卡片圆角 18→26~~ | §1.3 实锤圆角体系：卡片 18 / 照片 12 / 弹层 28 / 对话框 22。**闪记正确** |
| ~~整体放松留白~~ | 真实差距只有卡间距 8→12（见 V3），不是全局放松 |

### 0.1 已核实的现状（2026-08-26 对 `431c718` 实测，实施方不必重新勘察）

| 事实 | 数据 / 位置 |
| --- | --- |
| **图标实心 vs 描边** | `Icons.Filled` **66 处**、`Icons.Outlined` **8 处**、`AutoMirrored.Filled` 2 处；自绘矢量 13 个 |
| 触控尺寸 | `TouchTarget = 48.dp` ✅；`ComposerIconButtonSize = 38.dp`、`ComposerMicButtonSize = 44.dp` ❌ 低于 48 |
| 间距 | `PagePadding = 12.dp` ✅（Grok 屏边距 12–20）、`CardPadding = 16.dp` ✅、`CardGap = 8.dp` ❌（Grok 卡间 12） |
| 等宽字体 | 全仓 **0 处** `FontFamily.Monospace` |
| 按压反馈 | `graphicsLayer` 仅 2 处（捕获条抖动、完成圈），**卡片与按钮无按压反馈** |
| 强调黄 | `PageChrome.kt:121,134`、`PhotoUploadBacklogBanner.kt:50,51`、`SiteRecordApp.kt:778`、`Theme.kt:18,19,46,47` |
| **动效总量** | `animateFloatAsState` **2 处** ＋ `tween` **6 处**（裸调用，不给曲线）；**0 处** `AnimatedVisibility` / `AnimatedContent` / `animateContentSize` / `Crossfade` / `spring` |
| 搜索页（v0.26.2 新增） | `ui/search/GlobalSearchScreen.kt` 206 行；`OutlinedTextField` 在 `:69`；`HorizontalDivider` 在 `:186`；行高 `ListItemMinHeight` `:151` |
| 润色触点 | `TranscriptPolishingPresentationPolicy.kt` 33 处、`RecordCard.kt` 24、`RecordDetailScreen.kt` 19、`SettingsScreen.kt` 15、`TimelineScreen.kt` 8、`SiteRecordApp.kt` 5、`ScreenBits.kt` 2、`Dimens.kt` 1 |
| 润色**不过同步线** | `sync/ItemPoolSyncCodec.kt` 无润色字段；电脑端 `items` 表也没有 → **手机端单仓，不碰两端契约** |

### 0.2 §4.2 动效参数表（A 组直接抄，不要自己拍数）

| 场景 | 时长 | 缓动 | 交错 | 备注 |
| --- | --- | --- | --- | --- |
| 页面 / 弹层进 | 300ms | emphasized `(.25,.8,.3,1)` | — | 底表 / 侧表 / 片段 |
| 卡片入流 | 300ms | emphasized | 30ms | `y 10→0 + fade` |
| 按压回弹 | 150ms | standard | — | `scale .985→1`，spring d0.7 |
| Checkbox / Radio | 280–300ms | emphasized | 50ms 内外框错开 | trimPath |
| Switch | 200ms | standard | — | thumb 滑移 |
| Snackbar | 150 进 / 75 出 | standard | — | `Y 100%→0` |
| Lottie 点阵 | 1333ms 循环 | `(.45,0,.1,1)` | 167ms | 3 点 |

置信度（§5）：Lottie 关键帧 <ins>内容实锤</ins>；转场时长/缓动 <ins>半实锤</ins>（interpolator XML 在，时长多为 M3 默认，风险低）。

---

## 一、红线（违反任何一条 = 停工报告，不得自行变通）

1. **Grok 的资产一律不进包。** 不引入 Lottie 运行时依赖、不使用 `grok/evidence/lottie/*.json`、
   不打包 Chirp 字体（`grok/evidence/fonts/*.otf`）、不复制 321 个图标的 `pathData`。
   **只抄尺子（色值/字阶/间距/圆角/动效参数），不抄画。** 程环宇原话：「从代码层面我们还是自己来」。
2. **底导那条 20×3 黄条保持实心 `AccentYellow`，位置也不动**（`SiteRecordApp.kt:778`）。
   它是 §4.5 实锤项，**不是待优化项**，别顺手跟着 V6 改了。
3. **不动 26 处 `BorderStroke`。** 发丝线是 Grok 的实锤做法，撤回条目里第一条。
4. **不动同步契约、不动 Room schema。** 润色是**浅删**：`polished_note` / `correction_state`
   两列与已有数据**原样保留**，只是 App 不再写入、不再显示。做到一半发现「得动库才行」→ 停下报告。
5. **不能拔掉这两样**：`CorrectionRunner` 的**中文时间短语解析**（提醒的来源）、
   `LlmClient`/DeepSeek（**日志组稿**还在用）。只拔 `TranscriptPolisher` 这一条支路。
6. **不削弱既有结构测试**：`FrontendRewriteStructureTest`、`WidgetStructureTest` 的现有断言一条都不许删。
7. **电脑仓 `site-windows-todo` 一个字不许改**，包括本任务单。U 组刚落地的电脑端改动不许碰。
8. **不许 `git commit` / `push` / `reset` / `checkout --`。** 改动留工作区，提交由程环宇本人做。
9. **产出的 APK 不自行装生产手机。**

---

## 二、授权范围（只许动这些）

```
app/src/main/java/com/site/record/ui/**              V/N/A/R 各组（UI 层主战场）
app/src/main/java/com/site/record/correction/**      R 组（只删润色分支，保留时间解析）
app/src/main/java/com/site/record/settings/**        R 组（SettingsBackedTranscriptPolisher 整条链）
app/src/main/java/com/site/record/domain/client/TranscriptPolisher.kt   R 组（接口下线）
app/src/main/java/com/site/record/remote/deepseek/DeepSeekTranscriptPolisher.kt  R 组
app/src/main/java/com/site/record/AppContainer.kt    R 组（拆掉润色装配）
app/src/main/res/drawable/*.xml                      V1（13 个自绘图标改 1.8px 圆头）
app/build.gradle.kts                                 版本号两行
设计文档.md                                           新增一节
app/src/test/java/com/site/record/**                 回归与结构测试
```

**不在清单里的要动 → 停工报告。** 尤其：`sync/`、`db/`、`domain/model/`、`log/`（日志组稿）**只读**。

---

## 三、V 组 · 视觉实锤（6 条）

### V1 · 图标全面改描边，1.8px 圆头线帽　<ins>实锤</ins>　【本单最大一条】

**现状**：`Icons.Filled` **66 处** vs `Icons.Outlined` **8 处**；自绘矢量 13 个。
**Grok**：§1.4 实锤 —— 321 个 `ic_vector_*` **全部描边**，24dp 网格、**1.8px 圆头线帽**、`fill:none`、`currentColor`。
**为什么重要**：实心图标让界面「重」，这是闪记看起来不像 Grok 的**首要原因**，比任何间距圆角都显眼。

**要做的**：

- 66 处 `Icons.Filled.*` → `Icons.Outlined.*`；2 处 `AutoMirrored.Filled.*` → `AutoMirrored.Outlined.*`。
- 13 个自绘 drawable 按 **`android:strokeWidth="1.8"`、`strokeLineCap="round"`、`strokeLineJoin="round"`、无 fill** 重画。

**三个防呆点**：

1. **不是所有 Filled 都有同名 Outlined。** 没有对应件时，**优先换语义最近的 Outlined 图标**，
   **绝不允许**为了凑数换成语义不对的图标（比如把「删除」换成「关闭」）。
   实在没有的，在交付报告里单独列出来，保留 Filled 并说明原因——**留几个比换错了强**。
2. **别顺手改尺寸。** 本条只改风格，`Modifier.size()` 一律不动（触控尺寸归 V2 管）。
3. **组件语义色不动。** 图标的 `tint` / `color` 参数原样保留，只换 vector 来源。

**完成的定义**：`grep -rn "Icons\.Filled\|AutoMirrored\.Filled" app/src/main/java/com/site/record/ui`
结果 ≤ 交付报告中列明的例外数；`assembleDebug` 通过；深浅色各截一屏对比图进交付报告。

---

### V2 · 触控目标补到 48dp　<ins>实锤</ins>

**现状**：`ComposerIconButtonSize = 38.dp`、`ComposerMicButtonSize = 44.dp`。
**Grok**：§1.3 实锤 `plaid_min_tap_target_size = 48dip`，主按钮 48–52px。

**要做的**：两个都提到 `48.dp`。

**防呆**：捕获条那一行本来就挤（相机钮 ＋ 输入区 ＋ 麦克风钮）。放大后若输入区被挤瘪，
**优先压缩内边距，不许把钮改回去**——这两个钮是戴手套点得最多的，是本条的全部意义。
真放不下就停工报告，不要自行折中成 44。

**完成的定义**：真机上捕获条两个圆钮实测 ≥48dp；输入区仍能显示至少一行文字不截断。

---

### V3 · 卡间距 8 → 12　<ins>实锤</ins>

**现状**：`CardGap = 8.dp`。**Grok**：§1.3 实锤栅格 `4/8/16/24/32/40/48`（`space_1x=8`），**卡间 12**。

**要做的**：`CardGap = 12.dp`。`PagePadding = 12.dp` 与 `CardPadding = 16.dp` **已在栅格上，不动**。

**防呆**：**一屏能看的记录会变少，这是有意的，不是 bug。** 验收时不要因为「看着变少了」判失败。

**完成的定义**：`Dimens.kt` 改动一行；时间流卡片间距真机目视变松。

---

### V4 · 时间戳改等宽　<ins>实锤</ins>

**现状**：全仓 0 处 `FontFamily.Monospace`，时间戳走正文字体，数字宽度不一致、列表会「跳」。
**Grok**：§4.5 验收清单「字阶 ＋ **等宽时间戳**」。

**要做的**：时间流卡片右侧时间、待办行时间标签、搜索命中行时间，改 `FontFamily.Monospace`。

**防呆**：**不要引入 Grok 的 `google_sans_code.ttf`**（红线 1）。用系统等宽即可。

**完成的定义**：连续几条记录的时间戳右缘对齐，不再左右跳动。

---

### V5 · 补按压反馈 `scale .985`　<ins>实锤</ins>

**现状**：`graphicsLayer` 仅 2 处，卡片与按钮**无按压反馈**。
**Grok**：§1.3 ＋ §4.2 实锤 `:active scale .985`、**150ms standard**、spring d0.7。

**要做的**：抽一个可复用 `Modifier.pressScale()`（内部用 `interactionSource` ＋ `animateFloatAsState`），
落到：时间流卡片、待办行、搜索命中行、主按钮、筛选胶囊、设置行。参数走 A1 的 token。

**防呆**：**不要给完成圈加**——它已有自己的打勾动画（A3），两个动画叠一起会打架。

**完成的定义**：上述元素按下时可见轻微下压并回弹；完成圈行为不变。

---

### V6 · 大面积选中高亮改半透明黄 `#99FFED45`　<ins>实锤</ins>

**现状**：统一实心 `AccentYellow = #FFED45`。
**Grok**：§5 已修正 —— 资源里的 `default_highlight_color` 实为 **`#99FFED45`（60% 不透明）**；
实心 `#FFED45` 在 Compose 代码里、提取不到。

**要做的**：**只改大面积用黄的地方**——日期筛选选中态、其它选中高亮底色。

**防呆（重要）**：
**底导那条 20×3 黄条（`SiteRecordApp.kt:778`）保持实心，不许动**——见红线 2。
`PhotoUploadBacklogBanner` 的横幅底色属大面积，可改；`Theme.kt` 的 `secondary` 定义**不动**。

**完成的定义**：底导黄条仍是实心；日期选中态变为半透明黄；深浅色下对比度都还够。

---

## 四、N 组 · 按渲染稿收口（6 条）

> 依据是 `work/grok-style-mockup/index.html`（**v2.2**）＋ `README.md` §3。
> 这些项 <ins>推断</ins>（Grok 布局树反编译不出来），**以渲染稿为准，不要自己发挥**。

### N1 · 设置页分组：组头灰色小字 ＋ 行间只靠留白

按渲染稿 §3「分组卡（大写小字号组头）＋ 行（32px 图标底 ＋ 标题/说明 ＋ 开关/值/箭头）」收口。
现状与渲染稿基本一致，**只差组头字重与行距**。

**完成的定义**：与渲染稿设置页并排截图，组头与行距一致。

### N2 · 待办行按渲染稿核对

完成圈 ＋ 类型标 ＋ 单行正文 ＋ 时间标签（逾期红 / 24h 琥珀 / 灰三档），问题行尾「复查」胶囊。
**大部分已实现，逐项核对差异即可。**

### N3 · 捕获条按渲染稿核对

`[相机圆钮] [自适应 textarea] [麦克风圆钮]`，外层 26px 圆角 ＋ **描边保留**（红线 3）。
本条唯一要改的是圆钮尺寸——**已并入 V2，这里只做核对**。

### N4 · 汇总页六态状态卡逐态核对

渲染稿定义六态（待收口/汇总中/需重试/已上传/空日/缺凭证）整卡变形。
**闪记实现较完整**，本条只核对、不重写。差异写进交付报告，**不确定的不要改**。

### N5 · 搜索框改浅灰实心胶囊　<ins>推断</ins>

**现状**：`GlobalSearchScreen.kt:69` 用 `OutlinedTextField`（描边框）。
**渲染稿 v2.2**：搜索框是**浅灰实心圆角胶囊**（`surface-2` 底、`r-input` 22px 圆角、无描边），
对照 Grok 实拍 shot1 底部搜索。

**要做的**：改成 `surfaceVariant` 实心 ＋ 22dp 圆角 ＋ 无描边的输入容器，左侧放大镜、右侧有值时给清空钮。

**防呆**：**这是唯一一处「输入框不描边」的例外**，因为 Grok 的搜索框实拍就是实心的。
**不要顺手把捕获条那个也改成实心**——那个是描边（红线 3、N3）。

**完成的定义**：搜索框无描边、浅灰底；捕获条仍描边。

### N6 · 搜索命中行去掉分隔线　<ins>推断</ins>

**现状**：`GlobalSearchScreen.kt:186` 每行底部一条 `HorizontalDivider`。
**渲染稿 v2.2**：命中行**不画分隔线**，靠留白断开（对照 shot1 的对话列表，无分隔线无卡片）。

**要做的**：删掉 `HorizontalDivider`，行上下内边距提到 12dp，保证不画线也分得开。

**防呆**：**只改搜索页**。时间流和待办的卡片/分隔不许跟着改——它们要放照片和状态章，形态不同。

**完成的定义**：搜索结果行之间无线条，但视觉上仍清晰分组。

---

## 五、A 组 · 动效（8 条，参数抄 §0.2 表）

### A1 · 立动效 token　【其余七条的前提，必须先做】

**现状**：6 处裸 `tween`（`tween(200)` ×2、`tween(150)` ×2、`tween(60)`…），**不给曲线、时长各写各的**。

**要做的**：新建 `ui/theme/Motion.kt`：

```kotlin
object SiteMotion {
    val Emphasized = CubicBezierEasing(0.25f, 0.8f, 0.3f, 1f)  // §4.2 实测
    const val DurEnter = 300   // 页面 / 弹层进
    const val DurPress = 150   // 按压回弹
    const val DurSwitch = 200  // 开关
    const val PressScale = 0.985f
    const val LoopDots = 1333  // 点阵/呼吸循环
    val LoopEasing = CubicBezierEasing(0.45f, 0f, 0.1f, 1f)
}
```

**并把现有 6 处裸 `tween` 全部改为引用这些常量**——不许留一个各写各的。

**完成的定义**：`grep -rn "tween(" app/src/main/java/com/site/record/ui` 的每一处都带 `SiteMotion` 常量或明确注释说明为何例外。

### A2 · 弹层 / 对话框进场 300ms emphasized

长按操作单、提醒选择、免手持面板、分类拦截弹窗——现在全是**硬切**。

### A3 · 完成圈打勾 280–300ms emphasized，内外框 50ms 错开

§4.2 的 Checkbox 行参数（trimPath 描边生长）。`CompletionCircle` 已在用 `graphicsLayer`，接参数即可。
**你每天点得最多的交互。**

### A4 · 按压回弹落地（配合 V5）

150ms standard、`scale .985→1`、spring d0.7。与 V5 是同一件事的两半。

### A5 · 展开 / 收起改 `animateContentSize`

卡片正文折叠、详情页各折叠区、待办分组折叠现在**高度瞬变**，列表会跳。参数走 A1。

### A6 · 按住说话呼吸环（自绘）

§4.2 Lottie 点阵参数：**1333ms 循环、`(.45,0,.1,1)`、167ms stagger、3 点**。
**不引入 Lottie 运行时、不用 Grok 的 JSON**（红线 1）——`rememberInfiniteTransition` 自绘几十行即可。
**这条不只是好看：它是「正在录」的唯一视觉确认**，静止画面分不清是在录还是卡住了。

### A7 · Snackbar 150 进 / 75 出

§4.2 实测值，`Y 100%→0`。现在走 M3 默认。

### A8 · 卡片入流 `y 10→0 + fade`，30ms 交错

§4.2 有实测参数。**防呆：只在首屏加载放一次，切筛选 / 切日期 / 切 Tab 一律不放。**
时间流每次重放会让快速翻找变卡——这是程环宇的高频动作。

---

## 六、R 组 · 润色浅删

**口径**：UI 与调用链删干净、App 不再产生任何润色数据；
**Room 的 `polished_note` / `correction_state` 两列与已有历史值原样保留**（红线 4）。

| # | 位置 | 做什么 |
| --- | --- | --- |
| R1 | 设置页 | 删「AI 润色」开关行、首次开启的一次性隐私告知、「当前有 N 条记录待润色」说明行。**「AI 组稿」保留** |
| R2 | 时间流卡片 | 删润色角标（「AI 已润色」/「联网润色未开启」/「等待 AI 润色」）与「重试润色」按钮 |
| R3 | 详情页 | 删润色状态行；**「原话与润色」折叠区改为「修改历史」卡**——正文即转写原文，不再区分原话/润色稿 |
| R4 | 修改历史 | **来源为「AI 润色稿」的条目隐藏**（程环宇 2026-08-26 裁定）。**只隐藏不删数据**，库里原样留着 |
| R5 | 后台 | 删 `TranscriptPolishingPresentationPolicy`、`SettingsBackedTranscriptPolisher` 整条链、`DeepSeekTranscriptPolisher`、`TranscriptPolisher` 接口；`CorrectionRunner` 只删润色分支 |
| R6 | `Dimens.kt` | 删 `PolishingCheckIconSize` |

**三个防呆点**：

1. **`CorrectionRunner` 不能整个删。** 它同时干两件事：润色 **和中文时间短语解析**
   （`chineseTimeParserAt`，「明天下午三点」→ 提醒时间）。**删润色不能把时间解析带走，否则提醒功能跟着废。**
2. **`LlmClient` / DeepSeek 不能拔。** `DailyLogGenerator`（日志组稿）还在用。只拔 `TranscriptPolisher` 支路。
3. **R4 是隐藏不是删除。** 过滤发生在**展示层**，不许写迁移去删库里的历史行。

**完成的定义**：全仓 `grep -rn "润色\|TranscriptPolisher"` 在 `ui/`、`settings/`、`remote/deepseek/` 下无残留；
设置页仍有「AI 组稿」；说一句带时间的话仍能自动设提醒；日志组稿仍能跑。

---

## 七、明确不做（防止顺手做掉）

1. **零节表格里那四条撤回项，一条都不做。**
2. **不引入 Lottie 依赖**，不打包 Chirp 字体、不复制 Grok 图标 pathData。
3. **不动电脑端**（U 组刚落地）。
4. **不改润色的 Room 列与历史数据**（浅删）。
5. **不动 4×2 组件与桌面组件**（v0.26.0 刚验收）。
6. **不重写汇总页六态**（N4 只核对）。

---

## 八、验收方式（**一次性，由验收方独立跑**，实施自测不算）

### 8.1 门禁

```bash
cd D:\CCSwitch\claude\site-record-app
.\gradlew.bat :app:compileDebugKotlin
.\gradlew.bat :app:testDebugUnitTest
.\gradlew.bat :app:assembleRelease
```

三条全绿；单测总数**不得少于本单前**（当前 687）。
> 注：Git Bash 下 `./gradlew` 会把 `-Xmx64m` 当主类、跑不起来却返回 0。**必须用 PowerShell ＋ `gradlew.bat`。**

### 8.2 真机

| # | 动作 | 期望 |
| --- | --- | --- |
| 1 | 通览三个 Tab | 图标**全部是描边**（例外项须与交付报告列表一致） |
| 2 | 捕获条两个圆钮 | 实测 ≥48dp；输入区仍显示一行不截断 |
| 3 | 时间流 | 卡片间距变松；时间戳右缘对齐不跳 |
| 4 | 按住任意卡片 / 按钮 | 可见轻微下压回弹；完成圈行为不变 |
| 5 | 点完成圈 | 打勾有生长动画，不是硬切 |
| 6 | 长按卡片出操作单 | 从底部滑入，不是瞬间出现 |
| 7 | 展开 / 收起卡片正文 | 高度平滑，列表不跳 |
| 8 | 按住说话 | **呼吸环在动**（这是「正在录」的唯一确认） |
| 9 | 切筛选 / 切日期 / 切 Tab | 卡片**不重放**入场动画 |
| 10 | 底部导航 | 激活条仍是**实心黄 20×3**，位置未变 |
| 11 | 日期筛选选中态 | 半透明黄 |
| 12 | 搜索页 | 搜索框**无描边、浅灰底**；命中行**无分隔线**但分得开 |
| 13 | 捕获条 | **仍是描边**（没被 N5 顺手改掉） |
| 14 | 设置页 | 无「AI 润色」；**有「AI 组稿」** |
| 15 | 详情页 | 无润色状态行；有「修改历史」卡；老记录的「AI 润色稿」条目**不显示** |
| 16 | 说一句带时间的话保存 | **仍能自动设提醒**（时间解析没被带走） |
| 17 | 汇总页生成日志 | **组稿仍能跑** |
| 18 | 深浅色各通览一遍 | 对比度够，无糊 |

**第 8、9、13、16、17 五条最容易出问题，必须实测，不许推理代过。**

### 8.3 红线核验

- `git diff` 里 `sync/`、`db/`、`domain/model/`、`log/` **不出现**。
- `git diff` 里 `BorderStroke` 净减少数 = 0（红线 3）。
- `app/build.gradle.kts` 的 `dependencies` **无新增 Lottie**。
- 仓内**无** `.otf` / `.lottie` 新增文件。
- `SiteRecordApp.kt` 的 `20.dp`/`3.dp`/`AccentYellow` 三者仍同现一处（红线 2）。
- 电脑仓 `git status --short` 干净；两仓均无提交。

---

## 九、交付报告要求

放 `site-record-app/docs/前端对齐Grok与润色下线-实施记录.md`，至少含：

1. **V1–V6 / N1–N6 / A1–A8 / R1–R6 逐条完成状态**，每条一句话说清实际怎么做的。
2. **V1 的例外清单**：哪些 `Icons.Filled` 没有合适的 Outlined 对应件、保留原因。
3. **N2 / N4 的核对差异**：发现了但**没改**的地方，逐条列出并说明为何不改。
4. **改动文件清单**，对照第二节授权范围；越界的单独列出。
5. **8.2 十八条的实测结果**（真跑，不是「应该没问题」）。
6. **深浅色各一组前后对比截图**（至少时间流、设置、搜索三屏）。
7. 已知未做与已知风险。
8. 两个仓的 `git status --short`。
9. 任何一条「我觉得这里设计得不对」的意见——照做，但写进报告，不要自行改设计。

---

## 十、修订记录

| 版本 | 日期 | 内容 |
| --- | --- | --- |
| r1 | 2026-08-26 | 初版。依据差距分析 r2（程环宇全选 18 条 ＋ 搜索页 2 条）＋ 润色浅删裁定。基线 `431c718`（v0.26.2 / 47），目标 v0.27.0 / 48。 |

---

## 十一、验收记录（2026-08-27，验收方独立跑）

### 11.1 门禁（验收方本人跑，非引用自查）

| 项 | 结果 |
| --- | --- |
| `:app:testDebugUnitTest --rerun-tasks`（PowerShell 独立重跑，30 tasks executed） | BUILD SUCCESSFUL，**718 tests / 0 failures / 1 skipped**（从 125 份 XML 独立计数，与交付报告一致） |
| `:app:assembleRelease` | BUILD SUCCESSFUL |
| APK | 365,732,254 bytes，与报告一致。**SHA-256 不同**（验收方 `8503881A…` / 实施方 `6FA2678D…`）——APK 打包含时间戳，本就不可字节复现，**不算差异**，记录在案免得以后有人追 |

### 11.2 红线核验（全部通过）

| 红线 | 核验方式 | 结果 |
| --- | --- | --- |
| 1 · 资产不进包 | `grep -ci lottie build.gradle.kts` = 0；新增 `.otf`/`.lottie` = 0 | ✅ |
| 2 · 底导黄条不动 | `SiteRecordApp.kt` 内 `20.dp` / `3.dp` / `AccentYellow` 仍同现一处 | ✅ |
| 3 · 26 处 BorderStroke 不动 | 改前 26，现在 **26** | ✅ |
| 4 · 不动库与契约 | `git diff --stat` 对 `sync/` `db/` `domain/model/` `log/` **全空** | ✅ |
| 5 · 时间解析与组稿不能拔 | `chineseTimeParserAt` 活在保存路径 `RecordSaveFields.kt:30`；`LlmClient` 未动 | ✅ |
| 7 · 电脑仓不动 | `git status --short` 干净 | ✅ |
| 8 · 未提交 | 两仓均无新提交 | ✅ |

### 11.3 逐条抽查（代码级，全部通过）

| 条 | 核验 |
| --- | --- |
| V1 | `Icons.Filled` **清零**（71 Outlined ＋ 3 AutoMirrored.Outlined，0 Filled） |
| V5 / A4 | 新增 `components/PressScale.kt`；落到按钮、页头、设置行；**`CompletionCircle` 明确不加**并注了原因——本单防呆点被执行 |
| N5 | 搜索页 `OutlinedTextField` = 0、`HorizontalDivider` = 0 |
| N3 | 捕获条 `BorderStroke` 仍 4 处 —— **没被 N5 顺手统一掉**，这是本单最担心的一处 |
| A1 | 新增 `theme/Motion.kt`，§4.2 参数逐条落地；唯一例外 `DurShake=60` 明确注明「不属于 §4.2 转场表」；全部 `tween` 均引用常量 |
| A3 | 打勾 `DurCheck=300` ＋ `StaggerCheck=50` 内外框错开 |
| A6 | 新增 `components/BreathingDots.kt`，`LoopDots=1333` ＋ `LoopEasing(.45,0,.1,1)` ＋ `LoopStagger=167`，**自绘、未引 Lottie** |
| A8 | `RecordCard.kt:118,121` 用 `animateIn` ＋ `entranceIndex` 门控，非无条件重放 |
| 动效总量 | 改前 2 `animateFloatAsState` ＋ 6 裸 `tween`、0 其它；现 **7 `animateContentSize` ＋ 5 `animateFloatAsState` ＋ 2 `rememberInfiniteTransition` ＋ 1 `spring`** |
| R1 | 设置页无「AI 润色」开关，**「AI 组稿」保留** |
| R4 | `RecordDetailScreen.kt:516` 过滤 `source != AI_POLISH_REPLACED`，**展示层隐藏、数据未删** |
| R 组残留 | `ui/` 下「润色」只剩 3 处：2 条注释 ＋ 1 个 `AI 润色稿` 标签串（过滤要用），**均属正常** |

### 11.4 必须处置的一条：25 个空测试 ＋ 2 个死函数（**本单作者的责任**）

实施方在交付报告里主动报了「CorrectionRunner 掏空后仍留 25 个同名测试保条数」。查证属实，且比「保条数」更严重：

- `CorrectionRunner` 已掏空成 59 行：`start()` 只 `awaitCancellation()`、`drainPending()` = `Unit`。
- 但 `CorrectionRunnerTest.kt` 保留 **25 个 `@Test`**，方法名仍是
  `retriesOnlyIo429And5xxWithOneAndTwoSecondBackoff`、`blankApiKeyKeepsGateClosedAndFillingItRetriggersDrain`
  这类**润色行为**的名字，而方法体是这样的：
  ```kotlin
  val store = FakeStore(candidate("target"))
  CorrectionRunner().drainPending(setOf("target"))   // runner 拿不到 store
  assertTrue(store.completed.isEmpty())              // 断言「什么都没发生」
  ```
  `store` 根本没传给 runner，断言恒真。**它们不测任何东西。**
- 为撑住这些测试，两个函数被留在生产代码里：`isValidPolishedTranscript`、`reconciledParseState`。
  实测 `grep -rn` 全仓**只有定义、没有调用点**——**死代码**，唯一的"用户"是那 25 个测试。

**这是我这张单子造成的。** 第八节写的是「单测总数**不得少于**本单前（当前 687）」——
一条纯计数门禁，在删功能的单子里必然把实施方逼向"留壳保数"。**实施方照单执行且主动报告，判无过错。**

正确的判据应该是「**不许删除仍有意义的用例；因功能下线而失效的用例应当删除并在报告中列出**」。
后续任务单沿用后者。

**处置（2026-08-27，程环宇授权验收方直接清理，已完成）**：

| 动作 | 结果 |
| --- | --- |
| 删除 `test/.../correction/CorrectionRunnerTest.kt` 整个文件 | 25 个 `@Test` 全部移除 |
| 删除 `CorrectionRunner.kt` 的 `isValidPolishedTranscript`、`reconciledParseState` | 连同只为它们存在的 `ParseState` / `TimeParseResult` / `abs` 三个 import 与 `THIRTY_MINUTES_MILLIS` 常量。文件从 59 行降到 **24 行** |
| 删前先确认没丢真实覆盖 | 活路径 `deriveRecordSaveFields` 有自己的 `RecordSaveFieldsTest`（4 条）＋ `ChineseTimeParserTest`，中文时间解析的覆盖不依赖被删的那条 |
| 独立重跑 | **693 tests / 0 failures / 1 skipped**（`--rerun-tasks`，30 tasks executed）。比清理前 718 正好少 25 |
| 死代码残留 | `grep -rn "isValidPolishedTranscript\|reconciledParseState" app/src` = **0** |

693 相对本单开工前的 687 仍是 **+6**，纯计数门禁其实也过得去——但重点不是数字过不过，是**这 693 条现在每一条都真的在测东西**。

### 11.5 未闭合：真机 18 条

**本机无 adb 设备、无模拟器，验收方同样跑不了。这 18 条由程环宇本人完成，本单在那之前不判通过。**
其中第 **8 / 9 / 13 / 16 / 17**（呼吸环在动、卡片不重放、捕获条仍描边、时间解析还在、日志组稿还能跑）
本单已在**代码级**核过（见 11.3），但代码级不能替代真机——第 8 条尤其：`BreathingDots` 参数对不代表真机上肉眼看得出在动。

深浅色前后对比截图同样待补。

### 11.6 实施方提的三条意见（本单作者答复）

| 意见 | 答复 |
| --- | --- |
| A2 可能叠 M3 自带动效 | **合理，接受**。M3 的 `ModalBottomSheet`/`AlertDialog` 自带进出场，再叠一层会变慢。真机第 6 条看观感，若明显拖沓则回退 A2，保留 M3 默认。 |
| CorrectionRunner 掏空后留 25 个测试保条数 | **是我的门禁写法逼出来的**，见 11.4。判实施方无过错，由验收方处置。 |
| V1 与第七节打架 | **属实，是本单的漏。** V1 要求「13 个自绘 drawable 按 1.8px 重画」，而这 13 个里有 **9 个是 `ic_widget_*`**，第七节又写着「不动桌面组件（v0.26.0 刚验收）」。实施方选择服从第七节、未重画，**判断正确**。`git diff --stat -- res/drawable/` 为空，已核。桌面组件图标要不要跟着改描边，另单处理。 |

### 11.6b 顺带查出：整套 correction 脚手架仍在空转（**未处置，建议另单**）

清理时顺手核了一遍，死的不止那两个函数——润色下线后，下面这套接线全部还在，但什么都不做：

| 位置 | 现状 |
| --- | --- |
| `AppContainer.kt:239` | `CorrectionRunner()` 仍被构造 |
| `AppContainer.kt:261` | `CorrectionDrain` 包着 `correctionRunner.drainPending(recordIds)` —— 里面是空实现 |
| `SiteRecordApplication.kt:74` ＋ `ApplicationStartup.kt:29,73` | 启动步骤 `START_CORRECTION_RUNNER` 仍在跑，起的协程只 `awaitCancellation()` |
| `AppContainer.kt:349` | 仍向 UI 传 `pendingCorrectionCount`，而设置页已不再展示（该文件注释自陈） |
| `RecordChangeCoordinator.kt:61,65,605` | `correctionStore.complete/fail/retry` 三个调用点仍在，但唯一的调用方（runner）已掏空；`retry` 对应的「重试润色」按钮已被 R2 删掉 |

**本次不动它**，两个理由：① 超出「清理 25 个空测试 ＋ 2 个死函数」的授权范围；
② 它牵到 `RecordChangeCoordinator` 的**写路径**，那不在本单第二节的授权清单里，
拆它需要自己的红线和回归，不该塞进一次验收收尾里顺手做。

**建议另开一单**处置：拆掉启动步骤与 `CorrectionDrain` 接线、评估 `CorrectionStore` /
`CorrectionCandidate` / `NoteRevisionSource.AI_POLISH_REPLACED` 写入路径是否一并退役
（注意：**枚举值本身要留**，老数据的历史行还在用它，R4 的过滤也要它）。

### 11.7 结论

**代码侧通过**（门禁、红线、26 条抽查全过），**11.4 的空测试与死代码已由验收方清理完毕**（693 / 0 / 1）。

**本单仍不判通过**，只卡一处：**11.5 的真机 18 条与深浅色对比截图，待程环宇本人补**。
真机跑完且无阻断问题，即可判通过。

11.6b 的脚手架空转另单处置，**不阻塞本单**。
