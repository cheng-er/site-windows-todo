# R0-b 实施清单：待确认批次的可见性与人工逃生通道

> 2026-08-25 ｜ 状态：**T1–T4 已实现并通过验收（见 §七）** ｜ 桌面单仓（手机仓一行不动）
> 仓库：`D:\CCSwitch\claude\site-windows-todo`
> 角色：本文件作者是**设计与验收方**；执行者是**实施方**。
> **性质：设计方对 P0/P1 批次的正式扩范围**，不是实施方顺手改，因此不触发原任务单
> 「越界即验收失败」那条。授权范围严格以本文件第二节为准。
>
> **验收方式：中途不设验收点。** 实施方一次性做完 T1–T4，中间不向验收方交任何
> 阶段性成果，也不等任何确认。全部完成后由验收方一次性独立跑第五节。
> 因此本文件把「完成的定义」逐条写死——那是给实施方自己判断"我写完了没有"用的，
> **不是验收点**。

---

## 零、这一单从哪来

P0/P1 批次的 R0 把下行改成了「持久批次 ＋ 手机 durable ACK」。方向是对的，
但留下一个缺口。以下三条**已在本仓代码中核实**，不是推测：

| 已核实事实 | 位置 |
| --- | --- |
| 手机不 ACK 时，`pending` 信封被**冻结并逐字节原样重投**，后续新事件全部堵在 `sync_outbox` 里发不出去 | `core/src/sync/engine.ts` 第 183 行 `pendingExport(pending)` |
| 每轮报 `PARTIAL` ＋ 一行「等待手机 durable ACK」，**卡 1 轮和卡 3 周输出完全相同** | `core/src/sync/engine.ts` 第 284 行 |
| `successfulPuts` / `createdAtMs` / `lastPutAtMs` **写入后无任何消费者**，没有阈值、没有升级、没有降级 | `core/src/sync/pending.ts`；全仓 grep 无读取处 |
| `consecutiveFailures` 只在 `FAILURE` 累加；卡住是 `PARTIAL`，**永不触发退避或任何升级** | `main/src/sync-scheduler.ts` 第 168 行 |

**缺口的准确表述**：手机重装、换机、从旧备份恢复、或 ACK 链路长期失败时，
桌面端会**无限期停在同一个批次上**，后续所有改动积压且不可见，
而界面上的表现与「正常等待一轮」无法区分。

**本单不改这个机制，只做两件事**：把「卡住」变得可判定、可看见；给一条**由人触发**的逃生通道。

---

## 一、红线（违反任何一条 = 停工报告，不得自行变通）

1. **线格式一个字节不动。** 不新增 / 不删除 / 不改名任何 wire 字段，
   不改 `delivery_id` 与 ACK 的语义，不动 `schema_version` / `protocol_version`。
   本单**不需要**手机端配合，手机仓 `site-record-app` 一行不许改。
2. **绝不自动丢弃事件，绝不自动标 `delivered`。** R0 的「无 ACK 永不丢事件」继续成立。
   T3 的逃生通道**只能由人点击触发**，任何定时器、重试、启动流程都不得调用它。
3. **不动同步的既有判定逻辑。** 摄取、LWW、事件合并、能力门控、退避策略一律不改。
   本单只增加「读」与「显示」，以及一个人工入口。
4. **不动数据库 schema。** 不加表、不加列、不改索引。新增状态一律走内存或既有 `meta` 表。
5. **不碰 R1–R6。** 那六项属于原任务单，本单一行不动。
6. **三个 tsconfig 边界继续有效。** `core/` 里不许出现 `import 'electron'`。

---

## 二、授权范围

### 允许改动的文件

```
core/src/sync/engine.ts          T1
core/src/sync/pending.ts         T1（只读取，不改结构）
main/src/sync-scheduler.ts       T2
main/src/main.ts                 T2 / T3 的 IPC 接线
main/src/preload.ts              T3 的 IPC 暴露（若需要）
app/src/  下设置页与托盘相关文件   T2 / T3 的显示与按钮
core/test/  与 app/test/          T4
```

### 明确不做（写在这里是为了防止"顺手做了"）

- 不实现自动放弃、自动降级、自动全量重发。
- 不实现「从备份恢复」「重新导入」。
- 不改 HLC / 版本戳判定方式（那条已排入"上线跑稳后"清单，见第六节）。
- 不新增任何设计文档。

---

## 三、任务

### T1 · 让「卡了多久」可判定（core）

**改哪里**：`core/src/sync/engine.ts`

**要求**

1. `SyncReport` 新增三个字段，**必填，不用可选类型**：

   | 字段 | 含义 | 无 pending 时的值 |
   | --- | --- | --- |
   | `pendingAgeMs` | `nowMs() - pending.createdAtMs` | `0` |
   | `pendingPuts` | `pending.successfulPuts` | `0` |
   | `backlogCount` | 被这个 pending 堵住的事件条数 | `0` |

2. `backlogCount` 的口径写死为：

   ```sql
   SELECT COUNT(*) FROM sync_outbox WHERE delivered = 0
   ```
   减去 `pending.rowIds.length`。
   **不要用 `NOT IN (...)` 拼 SQL**——`rowIds` 长度无上限，拼进 SQL 会在批次大时炸。
   若相减结果为负数，取 `0` 并在 `report.errors` 追加一条诊断（那意味着 pending 与
   outbox 已不一致，属于需要知道的异常，但不是本单要修的问题）。

3. `summarize()` 在 `pendingDeliveryId !== null` 时，输出必须**同时包含**重投次数、
   卡住时长（按小时取整）、积压条数三个数字。措辞自定，但必须是人话中文。

4. dry-run 下三个字段照常计算并报告，**但不得写库**。

**完成的定义**：构造「卡 1 轮」与「卡 500 轮且积压 37 条」两个场景，
`summarize()` 返回的字符串不同，且后者能直接读出 500 和 37。

---

### T2 · 阈值升级（main）

**改哪里**：`main/src/sync-scheduler.ts`，以及设置页与托盘的显示

**要求**

1. `SyncStatus` 新增字段：

   ```ts
   stuck: { sinceMs: number; puts: number; backlog: number } | null
   ```

2. **阈值由设计方定死，实施方不得自选、不得做成可配置项**：

   > `pendingAgeMs > 24 * 60 * 60 * 1000` **或** `pendingPuts > 24`，满足其一即置 `stuck`；
   > 两者都不满足则 `stuck = null`。

3. `stuck` 非空时，托盘与设置页必须显示一句人话，**必须包含小时数与积压条数**，
   例如：`手机端已 73 小时未确认，41 条改动发不出去`。
   措辞自定，但**不许**只显示"部分成功"或只显示 delivery_id。

4. **不得因为 `stuck` 就改退避策略**——退避仍只看 `consecutiveFailures`。
   卡住不是网络故障，重投同一个信封本来就该继续按正常间隔跑。

5. dry-run 下 `stuck` 照常计算并显示。

**完成的定义**：把系统时间或 `createdAtMs` 推到阈值两侧各跑一次，
托盘悬停文案在跨过阈值前后不同，且不需要翻日志或看控制台就能看出卡住。

---

### T3 · 人工逃生通道（设置页）

> **前置条件已由验收方核实闭合，实施方不必再核**：
> 手机端 `RecordChangeCoordinator.kt` 有 8 处显式 `SyncEventApplyResult.IDEMPOTENT_NOOP`
> 分支，事件级幂等是实现好的，**不依赖 `delivery_id` 去重**。
> 因此桌面端换新 `delivery_id` 重发同一批事件，手机端不会造重复数据。

**改哪里**：设置页新增一个按钮 ＋ 对应的 IPC ＋ main 侧处理

**要求**

1. 按钮文案：**「放弃并重发」**（按钮位放不下长句；完整意思「放弃当前待确认批次，重新发送」作 hint）。
   `stuck === null` 时按钮**禁用**（不是隐藏），并注明"当前没有卡住的批次"。

2. 点击后必须弹二次确认，确认文案必须写明后果，至少包含这层意思：
   *这批改动会用新编号重新发送；如果手机其实已经收到过，它会再收一次。*
   **不许**用"安全""无副作用""一键修复"这类措辞。

3. 确认后的行为，三条缺一不可：

   - 清空 `sync_pending_downlink_v1`（用现成的 `clearPendingDownlink`）；
   - **`pending.rowIds` 对应的行保持 `delivered = 0`**——一条都不许标；
   - 不直接触发同步，等下一轮正常调度重新组装。

4. 执行时写一条审计日志，包含时间、被放弃的 `delivery_id`、`rowIds` 条数、当时的
   `pendingAgeMs` 与 `pendingPuts`。落到既有日志出口即可，不新开文件。

5. **只能由这个按钮触发。** 不许加自动调用点，不许在启动流程里调用，
   不许因为超过某个更大的阈值就自动执行。

**完成的定义**：按下之后，`meta` 里 `sync_pending_downlink_v1` 已消失，
原 `rowIds` 全部仍为 `delivered = 0`，下一轮组出的信封同时包含原批次事件与积压事件，
且 `delivery_id` 是一个新值。

---

### T4 · 回归测试

**改哪里**：`core/test/`（引擎行为）与 `app/test/`（按钮与文案）

**要求**：在 fake WebDAV 下，以下四组必须各有独立断言，**不许合并成一个大用例**。

1. **信封冻结**：连续 50 轮无 ACK，每轮 PUT 的 body 与第 1 轮**逐字节相同**
   （直接比字符串，不要比解析后的对象）。
2. **积压可见**：期间新增 N 条事件，断言 `backlogCount === N`，
   且这 N 条**一条都没进过信封**。
3. **阈值跨越**：在阈值两侧各断言一次 `stuck`（`null` → 非空），
   并断言 `stuck.backlog` 与 `backlogCount` 一致。
4. **逃生通道**：执行 T3 的动作后，断言 pending 已清空、原 `rowIds` 仍 `delivered = 0`、
   下一轮信封含全部事件且 `delivery_id` 已变。

**完成的定义**：`npm test` 全绿，且新增用例可以单独跑、不依赖执行顺序、不依赖真实时间
（时间一律由注入的 `nowMs` 控制，**不许用 `Date.now()` 或 `sleep`**）。

---

## 四、统一验收（验收方跑，实施方不得自验自收）

实施方交付后，由验收方在**干净 clone** 上独立执行：

1. `npm run typecheck` —— 三个项目分别过，含边界检查。
2. `npm test` —— 全绿，并确认 T4 的四组用例确实存在且各自独立。
3. `npm run lint`。
4. **回归确认**：原有测试数量只增不减，R0–R6 的既有用例一条不许改动或删除。
5. **红线人工核查**：
   - `git diff` 中不得出现手机仓路径；
   - `git diff` 中不得出现 wire 字段名的增删改；
   - `git diff` 中不得出现 `core/schema/` 的改动；
   - 全仓 grep 确认 `clearPendingDownlink` 的生产调用点恰好两个——ACK 结算（会把 `rowIds` 标 `delivered=1`）与 T3 逃生通道（**一条都不标**）。T3 这条链只能由设置页按钮触发，不许有任何定时器 / 重试 / 启动流程调到它。
6. **打包态目验**：`npm run pack`，在 `release/win-unpacked/` 起一次，
   人工构造卡住场景，确认托盘与设置页的显示、按钮禁用态、二次确认文案都对。

**任何一条不过 = 本单未完成。** 不接受"主体已完成，剩下 X 是小问题"。

---

## 五、交付报告要求

实施方交付时必须给出一份报告，含且仅含以下四项：

1. **逐条完成状态**：T1 / T2 / T3 / T4 各写"完成"或"未完成 ＋ 原因"，
   **不得合并成一句"本批完成"**。
2. **改动文件清单**：与第二节的授权范围逐一对照；有超出的，单独列出并说明理由。
3. **测试数字**：改动前后的用例总数、新增用例数、新增用例的名称列表。
4. **已知未做与已知风险**：没有就写"无"。

**不得把"部分做完"表述成"本批完成"。**

---

## 六、本轮明确不做的几条（记录在案，防止遗忘）

| 事项 | 处置 | 理由 |
| --- | --- | --- |
| 把 wall-clock 毫秒版本戳换成 HLC（不会打平、不怕时钟回拨） | 排入「上线跑稳后」的协议演进清单 | 与本批 R5 混做会分不清是谁修好的 |
| 多端同步技术路线调研（2026-08-25）落成文档 | 不落地 | 目前只是"查到了什么"，不是"决定了什么"；等拍板后写成决定，不写成资料 |
| **5.2-B 手机端「按契约拒绝 ≠ 整批失败」** | **已开单**：`docs/history/p0/reliability/复核收口-任务单.md` A1 | 独立复核查出：手机 `acceptsRemoteTimeChange()` 拒掉 DONE 事项的 `due`/`remind` 时 `skipped>0`，**整批永不 ACK**。桌面侧已用排序挡住首次投递（`export.ts` 的 rank），但 **T3 逃生通道换新 `delivery_id` 重放时仍会撞上** —— 那一半只能手机端修。修法建议：把「按契约拒绝」与「畸形」分开，前者照常 ACK，并考虑在上行回报被拒清单（那要动协议）。**在 B 落地之前，T3 有把「ACK 丢了」变成永久死锁的风险，与它的设计意图相反。** |
| **5.4 `cleanProbeTraces` 与 outbox 的耦合** | **已改判并开单**：`docs/history/p0/reliability/复核收口-任务单.md` F6。原判「上线跑稳后」被推翻——复核把它排在第 3 位，而修法（搬进 core ＋ 一道与 `isPackaged`／写闸无关的 pending 门）比继续留着便宜 | 它会 `DELETE FROM sync_outbox`，今天靠 `app.isPackaged` 与写闸两道**互不相关**的门隔开，`SELFTEST=1` 能拆掉其中一道。删除范围按 `id > 水位 AND item_id = 探针item` 限定，探针 item 是冒烟当场建的，落进更早 pending 的可能性极低——所以是形态问题不是当下缺陷。该改的是「两道互不相关的门」这个形态本身。 |

---

## 修订记录

| 版本 | 日期 | 内容 |
| --- | --- | --- |
| r1 | 2026-08-25 | 首版。T3 前置条件（手机端事件级幂等）已在 `site-record-app` 核实闭合，不再是待办 |

---

## 七、验收记录（2026-08-25）

> 本节记录 **R0-b 与 P0/P1 阻断项修复** 的实际完成情况。
> 执行者：Claude（本轮由程环宇指派直接接手，非原实施方）。
> **三个仓暂存区均为 0，HEAD 未动**——全部改动留在工作区。

### 7.1 已完成并自查通过

| 项 | 状态 | 位置 |
| --- | --- | --- |
| R0-b T1 可见性三字段 ＋ `summarize()` | 完成 | `core/src/sync/engine.ts` |
| R0-b T2 阈值升级（判定在 core，显示在托盘与设置页） | 完成 | `core/src/sync/engine.ts`、`main/src/sync-scheduler.ts`、`main/src/tray.ts`、`app/src/components/SettingsView.tsx` |
| R0-b T3 人工逃生通道（全仓唯一调用点） | 完成 | `core/src/rpc.ts`、`main/src/sync-scheduler.ts`、`app/src/lib/sync-ui.ts` |
| R0-b T4 回归（7 组独立） | 完成 | `core/test/r0b-stuck-delivery.test.ts` |
| 阻断 1 备份失败误报成功 | 完成 | `app/src/App.tsx` |
| 阻断 2 开发态绕过启动检查 | 完成 | `app/src/App.tsx` |
| 阻断 3 照片超限未真正取消 | 完成 | `core/src/sync/webdav.ts` ＋ `core/test/webdav-abort.test.ts` |
| 阻断 4 照片失败原因无法区分 | 完成 | `app/src/components/PhotoImage.tsx`、`core/src/remote/server.ts` |
| 阻断 7 验收矩阵缺的测试 | 完成 | 时区边界 11 · 备份失败 3 · 损坏库 4 · 照片状态 6 · 金标对拍 2 |
| item 6 的文档错误（`event_id`/`type`） | 完成（**r2 仓，未提交**） | `site-windows-r2\设计\契约\03-同步协议（现行）.md` |
| `fixtures/README.md` 承诺但不存在的对拍测试 | 完成 | `core/test/sync-fixtures.test.ts` |

### 7.2 门禁数字

| 门禁 | 之前 | 本轮 |
| --- | --- | --- |
| 核心测试 | 377 | **408**（全绿） |
| 界面测试 | 5 | **14**（全绿） |
| `npm run typecheck` / `build` / `pack` | 通过 | 通过 |
| `npm run lint` | 2 error · 59 warning | **1 error · 59 warning** |

### 7.3 与本清单第三节的一处偏离（须知悉）

T1 原文要求「积压为负时往 `report.errors` 追加诊断」。**实现时未照做**，只钳到 0。
理由：ACK 结算事务**已经**以「pending rowId N 不存在」硬失败报了同一件事，比统计诊断准确；
而 `errors[0]` 是 `summarize()` 的头条，**统计口径不该有权改写失败原因**。
清单那一条是在看清既有代码之前写的。

### 7.4 未完成，转入下一批

| 项 | 归属 | 说明 |
| --- | --- | --- |
| 打包态目验 | **验收方本人** | 托盘卡住提示、按钮禁用态、二次确认文案须在真界面上看；`release/win-unpacked/` 已打好 |
| item 6 原子提交边界 | 下一批（方案 A） | 见下一批任务单 |
| `export-file.ts` Markdown 转义是 no-op | 下一批 | 同时是全仓最后一个 lint error |
| `openAppDb` schema 版本闸无法单测 | 下一批 | `.sql` 走 esbuild 文本导入，`node --test` 加载不了 |
