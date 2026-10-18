# P2 · 线 B · AI 权限与撤回 · 交付说明

> 1.6 起已移除电脑端随手记、我的一天、主窗口四象限/日历/统计、有截止视图、清单与模板界面及内置 AI；本文相关内容仅为旧版本记录，桌面组件、历史数据及 AI 改动记录/撤销继续保留。

实施副本：`D:\CCSwitch\claude\site-windows-todo-p2b`。分支：`codex/p2-ai-guard`。基点：`64648c81a264ebbc51d0695ac6b5f0b9ce4d7757`。

已实现显式 AI 方法许可、参数级写入限制、AI 来源审计、冲突保护的整批撤回和操作列表。本线无界面；首次独立 Opus 终验不通过，r1 复验有条件通过，已按设计方决定完成返工 r2，待复验；未提交、未推送。当前规则见第 1–6 节，首次交付门槛保留在第 7 节，返工 r1、r2 证据分别见第 10、11 节。

## 1. 最终方法清单与信封

`MethodDef.ai?: 'read' | 'write'` 是独立于 `permission` 的显式标记。没有标记，一律不能带 AI 信封调用。原 remote-allowed 清单保持原样。

| AI 标记 | 完整清单 | 限制 |
| --- | --- | --- |
| read | `items.list`、`items.get`、`items.counts`、`items.search`、`items.delays` | 只保留现有读参数 |
| write | `items.createDrafts` | 使用现有草稿创建参数；创建时可确认归属、安排日、截止日、提醒和业务日期 |
| write | `items.setPlanDate` | `date` 必须是合法日期且不早于服务层今天；带信封的 `date: null` 或过去日期返回 FORBIDDEN，零写入 |
| write | `items.patch` | 只能带 `id` 和有效的 `priority: 'high' | 'normal'` |
| write | `items.batch` | `myDay` 只带 `ids`、`op`，目标固定为服务层今天，不接受 date；`priority` 只带 `ids`、`op`、可选 `priority`（省略沿用原默认 normal） |

最终 AI 写方法共 4 个：`items.createDrafts`、`items.setPlanDate`、`items.patch`、`items.batch`。`items.toggleMyDay` 不带 AI 标记，带信封直接 FORBIDDEN；“加进今天”一律使用 `items.batch op=myDay`，幂等，同日提醒跟随，例外日提醒保持。`ai.undo` 和 `ai.ops` 都是 local-only，均不带 AI 标记。删除、状态、正文、归属修改、截止日修改，以及其他未列方法均不给 AI。

信封放在 params 顶层，业务参数与信封平级：

```ts
{
  id: 'item-id',
  priority: 'high',
  __ai: { opId: 'confirmation-id', provider: 'provider-name', model: 'model-name' }
}
```

`opId` 长度 1–128，`provider` 长度 1–128，`model` 长度 1–256；字段必填、字符串类型、不得夹带信封字段。畸形信封返回 BAD_PARAMS，不能降为人工调用。方法没有 AI 标记或 `aiParams` 不通过返回 FORBIDDEN；允许范围内的业务参数若 `parse` 失败，照常返回 BAD_PARAMS，例如日期格式错、id 非字符串或草稿正文超长。远程带信封时，先于业务参数校验直接 FORBIDDEN。

dispatch 剥掉信封，再执行方法 parse；来源作为显式可选参数传到服务层，无全局来源状态。未带信封时，现有参数校验、requestId 防重、审计内容及 ID 生成顺序保持原样。

安排日下限放在服务层共用的 `#planChange`：`setPlanDate`、`batch myDay` 使用同次计算的 `env.today`，带 AI 来源且目标日期早于今天时，在计算变更、生成审计/时间线/出站前抛出 FORBIDDEN，由 RPC 的领域错误映射原样返回。`aiParams` 只检查原始参数权限，不接时钟；parse 格式错误仍为 BAD_PARAMS。不带信封的人工写入、source=ui 的撤回不受日期下限影响。

## 2. 来源存储与批次

AI 写入的每一行 `edit_log`（包括初始化字段、联动提醒、自动版本戳）均为：

```text
source = 'ai'
batch_id = __ai.opId
result = JSON.stringify({ provider: __ai.provider, model: __ai.model, timelineId, ...createOnly })
```

厂商与模型存于现有 `edit_log.result`，不存 key、URL 或凭据。`timelineId` 是本次正常写入产生的时间线行号，同一字段操作的多行审计共用该行号；`createOnly` 仅在 create 审计中为 `{ initial }`，保存插入时的业务列初值（列名见第 3 节），字段审计不重复初值。人工及撤回写入的 `result` 仍为 NULL。没有修改数据库结构或 schema 注释。

一次用户确认可以跨多次调用共用 opId；厂商和模型必须保持一致。已经属于其他来源的批次号、已撤回 opId，或同一 opId 换厂商/模型，返回 BAD_FIELD 且不写入。未发生任何修改的调用不单独建操作记录。

requestId 与 opId 用途不同：前者防同一次请求重放；后者将多次写入归成一个可撤回操作。AI 防重键包含来源信息，与人工及其他 AI 操作隔离；撤回只清除本 opId 的 AI 防重缓存。草稿跨重试的持久防重仍使用原有 `batchId` / `meta.capture_batches`。

## 3. 整批撤回判定与返回

`ai.undo({ opId })` 按本 opId 的 AI 审计行 ID 倒序处理，以追加顺序表示新到旧，固定时钟下也有确定顺序。

| 对象 | 判定和动作 |
| --- | --- |
| 本操作新建事项 | 插入初值按本 op 的字段审计正序叠加；每次业务 `old_value` 必须接上叠到这一步的期望值，再叠 `new_value`。审计连续、当前业务值相同、时间线仅含本 op 所有行、且创建后没有其他来源或批次编辑才删除 |
| 本操作新建事项后来被电脑编辑 | 有 edit_log / timeline 修改记录，整条保留；电脑改了又改回也跳过 |
| 本操作新建事项后来被手机改了又改回 | 同步不写 edit_log / timeline；业务值恢复且本 op 审计仍连续，按值判为没改过，可以撤。版本戳更新本身不阻止撤回 |
| 既有事项业务字段 | 当前值等于该日志 new_value 才恢复 old_value；按倒序模拟恢复过程，支持同字段跨多次调用 |
| 字段冲突 | 跳过该字段，保留当前值；其他字段仍可撤回 |
| 事项已不存在 | 跳过，不重复删除、不重新写墓碑 |
| 自动版本戳 | 不作为独立撤回项，不恢复旧戳；正常领域写入重新铸造单调递增的戳 |
| 安排日联动提醒 | 两个业务字段分别检查；恢复安排日时不额外联动提醒，提醒由自己的审计行恢复，保护用户之后的提醒编辑 |

新建事项逐列比对：`canonical_type`、`canonical_status`、`text`、`business_date`、`created_by`、`created_at_ms`、`due_at`、`remind_at`、`photos`、`category`、`result`、`closed_at_ms`、`closed_by`、`promoted_to`、`promoted_from`、`origin_ref`、`archived`、`severity`、`priority`、`tags`、`next_steps`、`note`、`my_day_date`、`repeat_rule`、`domain`。照片、标签、步骤和重复规则按 JSON 值比对；照片在版本戳相同情况下也受保护。新增非本 op 的 timeline 或步骤同样记为 `changed_after_create`。不以自动版本戳、同步修订号、手机状态镜像或已下行状态代替值比对，已下行但手机未修改仍可撤。

同一 op 跨调用时，业务审计旧值接不上期望值即判 `changed_after_create`，后一次 AI 写入不能用 new_value 遮住中间来自同步的改动。old_value 用同一列映射转换为存储值再比对；版本戳列不做连续性比对。单独出现其他来源/批次的 edit_log，也会跳过，即便当前值和时间线没有变。

旧创建审计缺少初值，不能安全重建期望值，操作标为 blocked / `missing_create_snapshot`，不猜测、不删除。字段撤回仍按当前值检查，保留原有冲突规则。

删除共用正常删除路径，保留墓碑与 delete 出站事件；字段恢复共用正常领域计算和 `#applyIn` 落库路径，保留时间线、字段审计、提醒同步与版本戳规则。优先级和安排日仍是本地字段。

整批写入、墓碑、出站事件、审计、完成标记在一个事务里。撤回审计为 `source='ui'`，全部共用一个新 batch_id。revision 只在外层事务提交后涨一次；异常时数据库、revision 和广播全部保持原状。

首次返回：

```ts
{ undone: number, skipped: [{ itemId, field, reason }] }
```

`undone` 是恢复的业务字段行数加删除的事项数。新建事项的初始化字段不重复计数；自动版本戳不计数。`field=null` 表示整条新建事项被跳过；原因值：

| reason | 含义 |
| --- | --- |
| `changed_after_create` | 新建后出现其他来源/批次编辑、业务审计旧值不连续，或业务值、照片、步骤、时间线归属与本 op 的期望状态不同 |
| `value_changed` | 当前字段值与 AI 当时的新值不同 |
| `item_missing` | 事项已经不存在 |

完成标记存于现有 `meta`：键为 `ai.undo:<opId>`，值为 JSON `{ atMs, batchId, undone, skipped }`。至少撤回一项才写标记，部分跳过仍完成本次撤回。全部跳过时返回 `undone: 0` 和原因，不写任何行、不涨 revision、不广播、不清防重缓存；以后值恢复成 AI 写入值，用户可用相同 opId 再撤。

重复撤回（包括相同 requestId）不写任何行、不涨 revision，返回 `{ undone: 0, skipped: [], alreadyUndone: true }`。标记从库读取，重建服务/RPC 实例后仍有效。不存在的 opId 返回 NOT_FOUND，不创建标记。

## 4. 操作列表

`ai.ops({ limit })` 返回数组，limit 默认 20，整数范围 0–100。按本 opId 最新审计时间倒序，时间相同时按最新审计 ID 倒序：

```ts
[{
  opId, atMs, provider, model, changedItems,
  status: 'available' | 'partial' | 'blocked' | 'undone',
  canUndo: boolean,
  reason?: 'invalid_audit' | 'unsupported_field' | 'missing_create_snapshot'
}]
```

`changedItems` 是本操作修改过的去重事项数量，不是含版本戳的 edit_log 行数。available 表示全可撤；partial 表示部分受阻但仍能撤；blocked 表示所有业务改动均受阻或该 op 的审计不可用于撤回；undone 表示完成标记已存在。只有 available、partial 的 canUndo=true。预览和实际撤回共用 `#undoPlan`，列表查询不写库。

单个 op 的审计损坏、旧值非法、字段不支持或创建初值缺失时，仅该 op 标为 blocked / canUndo=false，并带上述 reason；其他 op 正常列出。provider/model 无法从损坏审计读取时为 null，不伪造名称。此隔离只捕获明确的审计错误，真实数据库或运行故障仍正常报错；直接撤回损坏 op 返回 INTERNAL，事务不写入。

## 5. 规则与测试对照

新增测试文件：[core/test/ai-guard.test.ts](../../../core/test/ai-guard.test.ts)，当前 57 项测试（首次交付 34 项，返工 r1 新增 15 项，返工 r2 新增 8 项）；已有测试只在 [core/test/rpc.test.ts](../../../core/test/rpc.test.ts) 的 local-only 显式清单追加两项，没有修改原有其他期望。返工规则与测试对照见第 10、11 节。

| 编号 / 规则 | 对应测试名 |
| --- | --- |
| B01 显式读写许可与禁用自撤回 | AI 读写标记集合等于显式清单，撤回与操作列表不开放 |
| B02 全部未标写方法无副作用拒绝 | 遍历 METHODS：每个未标记写方法都先拒绝信封，数据库与广播不变 |
| B03 未标读方法也拒绝 / 允许的五个读方法 | 未标记读方法也不能带信封，包括有副作用的 kind=read 门面；五个允许的读方法剥离信封后正常读取，不写库 |
| B04 patch / batch 参数级边界 | priority 以外的 patch 字段和空 patch 一律 FORBIDDEN；batch 仅允许 myDay 与 priority，拒绝删除、状态和夹带参数；允许的 AI 写方法夹带字段或 priority 无有效值也 FORBIDDEN |
| B05 远程不得使用信封或本地撤回方法 | 远程带信封遍历所有方法均 FORBIDDEN，且优先于参数校验；ai.undo 和 ai.ops 不带信封也拒绝远程调用 |
| B06 来源信封不静默降级 | 畸形信封不能退成人工写入 |
| B07 所有 AI 写入来源与批次 | 同一 opId 跨全部允许写方法，所有审计行标 ai 并记录厂商模型；草稿归属、提醒与业务日期的初始化全部属于同一个 AI 操作 |
| B08 人工完整审计保持原样 | 人工 create、patch、toggleMyDay、delete 的 edit_log 全行保持原样；失败的 AI 草稿保存整批回滚，下一笔人工写入仍是 ui |
| B09 防重来源隔离与不可复用操作 | requestId 防重隔离人工来源与不同 AI 操作；撤回只清除本 opId 的防重缓存，其他操作的重试不会重复新建；opId 不得混入人工批次、不同厂商模型或已撤回操作 |
| B10 新建三条正常删除与 ui 新批次 | 新建三条撤回：删除、墓碑和出站队列与手动删除一致 |
| B11 新建事项被别批改过不删除 | 新建后被人工或其他 AI 批次修改：只删两条并说明原因；新建后修改又改回原值也跳过 |
| B12 字段倒序恢复与戳递增 | 按日志新到旧撤回同一字段的多次调用，版本戳继续单调递增 |
| B13 第三个值冲突不覆盖 | 安排日已经被改为第三个值：跳过而不覆盖 |
| B14 安排日、提醒的独立保护与正常同步 | 安排日与跟随提醒都恢复旧值，提醒同步戳递增并正常出站；撤回安排日不会清除已被用户改过的提醒，包括原安排日为空；AI 改过的提醒后来变为第三个值：跳过该字段并保留提醒 |
| B15 事项已删除不重复墓碑 | 事项已手动删除：跳过，不能重复写墓碑 |
| B16 持久幂等与不存在操作 | 重复撤回什么都不写，重建 RPC 后仍返回已撤回；同一个 requestId 重复撤回也返回已撤回；不存在的操作返回 NOT_FOUND，不写撤回标记 |
| B17 事务失败全回滚 | 撤回中途数据库报错：整批删除、审计、出站、标记与 revision 全回滚；写撤回完成标记时失败也全回滚，随后可以正常重试 |
| B18 列表时间、去重计数、状态与只读 | 按时间倒序，记录厂商模型，按去重事项计数，limit 有效；列表与撤回使用同一判定：可撤、部分受阻、全部受阻与已撤回；列表只读且参数范围严格，默认 limit 可用 |
| B19 本地权限的既有显式快照 | core/test/rpc.test.ts：local-only 集合等于显式清单；remote-allowed 集合等于显式清单 |

先写测试并运行 `red.log`，观察 AI 标记缺失、信封被当未知字段和撤回方法缺失。自审发现参数边界、缓存清理范围、相同 requestId 撤回结果三项问题时，先补测试并运行 `red-review.log`（3 项失败），随后实现修正。最终补测远程携带信封调用未知或非字符串方法名，`red-remote-order.log` 复现 1 项失败；把远程信封拦截移到方法名校验前，`green-remote-order.log` 中相关 60 项全部通过，再重跑 30 轮与两个全量 build。新测试中提醒断言使用现有规范化 UTC 格式；SQLite 返回的无原型对象转普通对象后逐列对照原完整审计样本，未放宽字段或值断言。

## 6. 给 C、D 线的用法

来源信封表示**用户已确认的 AI 建议写入**。C、D 线须先展示草稿/建议，用户点确认后才调用 mutate；AI 模型生成结果本身不能直接触发保存。此线提供 core 约束，无确认界面。

`items.createDrafts` 带信封只给 C 线随手记流程使用：保存会清随手记暂存 `meta.capture_state` 并记录 `meta.capture_batches`，已保存 batchId 重放也会清暂存，撤回不恢复这两项，这是预期行为。**D 线不用它建事项**。新建草稿可以带截止日、提醒、业务日期，须在确认界面逐条展示给用户确认；这是创建初值，不算修改既有事项的截止日或提醒（m2）。

AI 不能把安排日设到今天之前。带信封的 `setPlanDate` 对过去日期返回 FORBIDDEN，今天、明天可用；“加进今天”仍只用 `batch op=myDay`，目标由服务层的业务日决定，不能夹带 date。确认界面必须列出实际联动，例如“提醒会跟着挪到 2026-03-02 09:00”；只有提醒落在原安排日时才跟着挪，例外日或孤立提醒保持原值也应准确展示。服务层负责权限下限，C、D 界面负责在保存前让用户看到具体结果。

在一次确认开始时生成 opId，并保存在该确认流程的状态中；同一次“全部保存”的多个调用共用它。建议使用浏览器原生 `crypto.randomUUID()`；不要用事项 ID、模型返回的 ID 或可重复的日期串。provider/model 取实际生成该批建议的服务商和模型名称，不传 key。

```ts
// 用户确认时生成一次；后续重试继续使用这份来源。
const opId = crypto.randomUUID()
const __ai = { opId, provider: usedProvider, model: usedModel }

// C：草稿保存；沿用原草稿 batchId，避免重复保存。
await client.mutate('items.createDrafts', {
  batchId: captureBatchId,
  drafts: confirmedDrafts,
  __ai,
})

// D：确认的一批重要性建议；“加进今天”一律用 batch myDay，不能用 toggle。
await client.mutate('items.batch', {
  ids: confirmedHighPriorityIds, op: 'priority', priority: 'high', __ai,
})
await client.mutate('items.batch', {
  ids: confirmedTodayIds, op: 'myDay', __ai,
})

// 单条重要性 / 安排日同样可用；本次确认的所有调用仍用同一 __ai。
await client.mutate('items.patch', { id: selectedId, priority: 'high', __ai })
await client.mutate('items.setPlanDate', { id: selectedId, date: confirmedDate, __ai }) // 合法日期，不能为空或早于今天

// 记录 opId 给保存后的撤回入口；撤回由用户点击，不带 __ai。
const result = await client.mutate('ai.undo', { opId })
const recent = await client.request('ai.ops', { limit: 20 })
```

使用现有 AppClient：写操作用 mutate，读操作用 request。批量写仍保留原“每条原子、逐条回报失败”语义，调用方需展示 `done` / `failed`；草稿保存整体原子。同一 opId 跨调用是撤回分组，不代表这些调用共同处于一个事务。用户再次确认新建议时生成新 opId；已经撤回的 opId 不能继续追加。若重新保存已经撤回的草稿，还要生成新的 capture batchId，原 batchId 的持久防重账本照旧保留。撤回时展示 undone、skipped 和已撤回状态，不把部分跳过当全部成功；全部跳过不表示已撤回，可在冲突值恢复后重试。列表审计错误按 reason 提示不可撤，不给损坏记录显示成功。

## 7. 首次交付门槛与证据（返工前历史）

所有 npm 脚本的进程工作目录为 `D:\CCSwitch\claude\agent-tmp\p2b\cwd`，使用 `npm --prefix D:\CCSwitch\claude\site-windows-todo-p2b ...`。输出重定向到 `D:\CCSwitch\claude\agent-tmp\p2b\`，只读取结尾、错误及汇总。新增业务测试全部为独立内存库、注入的固定时钟和业务日期。

### 实测

| 检查 | 结果 | 日志 |
| --- | --- | --- |
| npm run typecheck | 通过；两个全量 build 均再次执行 | typecheck-initial.log、build-1.log、build-2.log |
| npm test | 最终 core 1002 / renderer-main 1114 全通过；两个全量 build 均执行 | build-1.log、build-2.log |
| 新增测试单独连续运行 | 34 项 × 30 次，全通过 | repeat-summary.log、repeat-1.log 至 repeat-30.log |
| npm run build 连续两次 | 均通过 | build-1.log、build-2.log |
| npm run lint | 0 错误 / 65 警告，与基点 65 警告相同 | lint-baseline.log、lint.log |
| git diff --check | 通过 | diff-check.log |
| npm run docs:check | 通过，断链 0 | docs-check.log |

原基线 core 968，本线新增 34，共 1002；renderer/main 原 1114 未变。首轮测试旧输出 998 是补齐自审与初始化案例之前的证据，最终结论以两个最终 build 为准。

### 静态核对与未执行项

最终源码差异审查：未放宽原有断言；来源显式传递；审计插入共用一处；撤回列表与执行共用冲突判断；删除与字段恢复复用正常写入；没有吞掉撤回异常或伪造成功。schema、同步实现/协议、remote、core/src/ai、main、app 与契约文件均未修改；Services 未加字段，给 A 线保留了接入位置。

不把上述静态核对当真实 Electron 运行证据。按任务单未运行 pack、dev、裸 Electron、安装包、截图、真实 AI 调用或外部同步连接；未打开/复制正式库与开发库，未改系统设置或凭据。首次独立终验已执行且不通过，r1 复验有条件通过；两份报告不修改，返工 r2 待复验。

## 8. 文件范围与工作区

| 文件 | 原因 |
| --- | --- |
| core/src/rpc.ts | AI 标记、原始参数边界、信封剥离、来源传递、防重来源隔离、两个本地方法，以及服务层 FORBIDDEN 错误映射 |
| core/src/service/items.ts | 统一来源审计、正常删除复用、冲突撤回事务、只读操作列表、审计旧值连续性及共用安排日守卫 |
| core/test/rpc.test.ts | 按任务单更新 local-only 显式清单，两项追加 |
| core/test/ai-guard.test.ts | 新增 57 项行为测试，含 r1 的 15 项和 r2 的 8 项 |
| docs/history/p2/P2-线B-AI权限与撤回-交付说明.md | 本交付说明、逐条自检与 C/D 用法 |

`git status --short --untracked-files=all`（展开新增文件）：

```text
 M core/src/rpc.ts
 M core/src/service/items.ts
 M core/test/rpc.test.ts
?? core/test/ai-guard.test.ts
?? docs/history/p2/P2-线B-AI权限与撤回-交付说明.md
?? docs/history/p2/P2-线B-AI权限与撤回-复验报告-r1.md
?? docs/history/p2/P2-线B-AI权限与撤回-终验报告.md
```

`git diff --stat`（Git 此命令不计未跟踪文件；新测试与本说明见上表）：

```text
 core/src/rpc.ts           |  93 ++++++++--
 core/src/service/items.ts | 421 ++++++++++++++++++++++++++++++++++++++++------
 core/test/rpc.test.ts     |   1 +
 3 files changed, 444 insertions(+), 71 deletions(-)
```

未跟踪测试 876 行；本说明为新增文件。两份验收报告为独立评审提供的新增文件，此次未修改：首次终验报告 SHA256 为 `84C5022E1491F24C278E35643501AE1289385D30FE478AC548AE686E51FC27D5`，r1 复验报告为 `240060032DE80E151761A9B844AF2B74844CF341A4C1191E86AA625F8807BA2D`。node_modules 仍为指向主仓库的目录联接，未删除或重装依赖。

## 9. 标准自检逐条勾选

按 `D:\CCSwitch\claude\devin-jobs\标准自检清单.md`；其说明规定与任务单冲突时以任务单为准。N/A 项也标明原因，不伪称已实测。

- [x] 范围：仅改允许路径；status / diff stat 已贴；每个文件已解释。
- [x] 范围：未动 schema（包括注释）、同步、remote、契约、其他批次成果、任务单、首次终验及 r1 复验报告；按返工指令更新本交付说明。
- [x] 范围：没有 commit、push、reset、stash、clean、checkout、装依赖或 npx。
- [x] 输出：测试、构建、lint 均重定向；只读结尾、报错与汇总；30 连跑只看汇总。
- [x] 输出：未整份读取大日志、导出或产物；大源码按相关段落读取。
- [x] 规格：审计插入、删除、字段写入和冲突判定各自共用一处逻辑。
- [x] 规格：任务单已定核心规则；信封命名、存法、计数与返回形式是明确授权的实施细节，无待确认阻塞。
- [x] 界面两尺寸两主题：N/A，本线禁止界面和截图。
- [x] 鼠标/键盘、焦点与四态：N/A，本线没有界面修改。
- [x] 内容/宽度/主题/归属变化后即时更新：N/A，本线无界面；正常写后保留既有 revision 广播。
- [x] 测试先红后绿：首轮与自审补充均有失败日志；规则→测试对照已列。
- [x] 测试时间：使用 FakeClock 注入固定时钟，无真实等待。
- [x] 测试日期：固定业务日期，不依赖今日。
- [x] 本地服务端口：N/A，新增测试不启动本地服务。
- [x] 清理顺序：每个测试通过 after 关闭内存库；R3 故障桩在 finally 恢复后再查库，无组件或计时器需要清理。
- [x] 稳定性：新增测试连续 30 次、全量 build 连续 2 次通过。
- [x] 原有测试：只追加授权的本地权限清单，既有期望未放宽；所有原测试通过。
- [x] lint：0 错误，65 警告不超过基线。
- [x] 实机隔离与 dbPath：N/A，不启动实机；自动化测试用 :memory:，命令在独立临时 cwd 中，不接触正式/开发库或注册表。
- [x] 实机截图、进程与临时库清理：N/A，任务单禁止截图/启动；无 Electron 进程或文件数据库产生。
- [x] 透明/无边框窗口桌面截图：N/A，本线无界面且禁止截图。
- [x] 软件启动：未直接运行 electron.exe 或 npm run dev。
- [x] 打包产物或强制隔离启动并核实 dbPath：N/A，任务单禁止 pack 和实机启动。

## 10. 返工 r1

2026-10-04，按设计方对首次终验的决定继续现有改动。终验报告和 `agent-tmp/p2b/final/` 中的证据、探针未修改，返工日志单独放在 `D:\CCSwitch\claude\agent-tmp\p2b\r1\`。未提交，等待独立复验。

### 改动与对应测试

以下行为均有内存库实测，测试在 `core/test/ai-guard.test.ts`；表中列出实际测试名。

| 问题 | 改动 | 测试名 |
| --- | --- | --- |
| B1 / 同步正文 | 插入快照叠加本 op 审计后比当前业务值；同步不写 edit_log 也能发现改动，记 changed_after_create，列表 partial | B1 手机改正文无 edit_log：撤回跳过，ops 显示 partial |
| B1 / 状态与闭环 | 状态、闭环结果和闭环元数据纳入比值，保留手机改动；全部不可撤为 blocked | B1 手机改状态或闭环无 edit_log：撤回跳过且 ops 显示 blocked |
| B1 / 同戳照片 | 按照片 JSON 值比对，不能用版本戳相等判定未修改 | B1 只同步照片且版本戳完全相同：仍跳过新建撤回 |
| B1 / 正常下行 | 已投递 create、有手机映射及未修改上行不构成冲突 | B1 已下行且手机未修改：仍可正常撤回 |
| B1 / 初值与本 op 后续写入 | create 审计存 initial；本 op 的 domain、业务日期、安排日、提醒、重要性 new_value 正序叠加 | B1 插入初值叠加本 op 后续审计：归属日期提醒优先级正确且允许撤回 |
| B1 / 所有可编辑列 | 第 3 节完整列清单逐项比对，正文、日期、归属、优先级、备注、标签、步骤、重复规则和闭环等无审计修改都不能删除 | B1 所有可见业务列无审计改值：新建撤回都跳过 |
| B1 / 额外记录 | result 记 timelineId，当前时间线行须全部属于本 op；新增步骤按 next_steps JSON 发现 | B1 新增非本 op 的 timeline 或步骤记录：跳过且不能因戳相同漏检 |
| B1 / 旧审计兼容 | 没有插入初值时明确不可撤，不能把当前值当初值猜测；无需迁移表结构 | B1 创建审计缺少初值时显式标不可撤，不能拿当前值冒充初值 |
| I1 / 权限收紧 | setPlanDate(null) 信封调用 FORBIDDEN，toggleMyDay 去掉 AI 标记；写快照只剩 4 个方法 | I1 带信封清空安排日或 toggle 被拒，库和提醒不变；AI 读写标记集合等于显式清单，撤回与操作列表不开放；遍历 METHODS：每个未标记写方法都先拒绝信封，数据库与广播不变 |
| I1 / 加进今天 | batch myDay 只加入、幂等，同日提醒平移，例外日提醒保留 | I1 batch myDay 幂等加入今天：同日提醒跟随，例外日提醒保持 |
| m3 | 未授权或 aiParams 失败为 FORBIDDEN；parse 失败为 BAD_PARAMS，不写任何内容 | m3 越权参数 FORBIDDEN，合法权限内的参数格式错误 BAD_PARAMS |
| m5 | 逐 op 捕获明确的审计错误，损坏 JSON / NULL、未支持字段、非法旧值只阻塞该 op，并给 reason；其他 op 正常返回 | m5 单个 op 审计损坏或字段不支持：该 op 带原因阻塞，其余照常列出；m5 审计旧值不合法时标记不可撤，不能在执行时才失败 |
| m6 / 字段 | 全部跳过不写 meta 标记，不涨 revision、不广播；值恢复后同 op 可撤。部分可撤仍正常写标记 | m6 全部字段跳过不写完成标记，值恢复后同一 opId 可再撤；列表与撤回使用同一判定：可撤、部分受阻、全部受阻与已撤回 |
| m6 / 新建 | 同步把全部新建事项改过时不标已撤回；手机恢复初值后仍能撤，不因较新版本戳误阻塞 | m6 同步改过的新建全部跳过不写标记，手机恢复初值后仍可撤回 |

先运行返工测试得到 48 项中 12 项失败（`red.log`），再实现并通过。自审补充非法审计旧值测试先得到 1 项失败（`red-audit-value.log`），修复后 49 项加既有 RPC 26 项共 75 项通过（`green.log`）。仅调整本线新增测试以反映设计方收紧后的规则，原有 `rpc.test.ts` 仍只追加两项 local-only 清单，没有放宽基线期望。

### 只记录的决定与接受的遗留

| 编号 | 记录与证据性质 |
| --- | --- |
| m1 | 带信封 createDrafts 仅给 C 随手记保存；清 capture_state、记录 capture_batches、撤回不恢复暂存是预期行为。D 线不用它建事项。此次只更新第 6 节用法，未改暂存逻辑。【静态核对；首次终验探针已实测，此次未重测暂存探针】 |
| m2 | AI 新建可以带截止日、提醒、业务日期，确认界面须逐条展示；创建初值不算改既有截止日/提醒。沿用原行为，不新增限制。【实测：草稿归属、提醒与业务日期的初始化全部属于同一个 AI 操作；B1 插入初值叠加本 op 后续审计：归属日期提醒优先级正确且允许撤回】 |
| m4 | batch_id 没有索引，ai.ops 逐 op 计算计划，库增大后性能风险保留。首次终验在 10 万审计行、100 op 内存库测得 ops(20) 71 ms、ops(100) 350 ms；这些是返工前测值，此次新增值与时间线比对后的耗时未重测。不加索引或改结构。【静态核对；历史实测见终验报告和 final/probe-perf.log】 |
| m7 | A 新建 → B 修改 → 撤回 B 后，A 仍因其他批次审计被阻塞。接受该保守判定，未改变来源/批次检查。【静态核对；历史实测见 final/probe-ai.log 第 8 段】 |
| m8 | 已成功/部分成功的撤回 meta 标记没有清理，值含 skipped；每行 result 重复 provider/model。返工增加 timelineId，create 行还存 initial，存储增长风险保留。不另做清理机制。【静态核对】 |
| m9 | “加进今天”只用 items.batch op=myDay，示例与方法清单均已写明；不能带信封调用 toggleMyDay。【实测：I1 两项及权限快照】 |

### 返工门槛与证据

所有命令仍在临时 cwd，用 `npm --prefix <副本>` 调脚本，日志重定向后只看尾部、报错和汇总。同步案例仅在内存库直接调用 ingestUplink，没有连接同步服务。

| 检查 | r1 结果（实测） | r1 日志 |
| --- | --- | --- |
| typecheck | 连续两次 build 内的边界检查及 4 个 tsc 均通过，退出 0 | build-1.log、build-2.log |
| npm test | 两次均 core 1017/1017、renderer/main 1114/1114；基线 core 968 + 本线 49 | build-1.log、build-2.log |
| 新测试 30 连跑 | 49 项 × 30，全部退出 0、失败 0 | repeat-summary.log、repeat-1.log 至 repeat-30.log |
| npm run build 连续两次 | 均退出 0，通过 typecheck、test、打包编译；没有运行 pack | build-summary.log、build-1.log、build-2.log |
| lint | 退出 0；0 错误、65 警告，不超过门槛 65 | lint.log |
| 人工调用逐字节对照 | 用原终验 diff-ui.mjs 跑 38 次人工调用，与 final/ui-base.json 全部表、结果、revision、广播逐字节相同 | ui-summary.log、ui-diff.log、ui-p2b.json |
| git diff --check | 退出 0；只有既有 LF→CRLF 提示，无空白错误 | diff-check.log |
| docs:check | 退出 0；Markdown 209、本地链接 824、断链 0 | docs-check.log |

人工对照当前文件的 SHA256 为 `A0D90F606991BDEEA1791B78C3B71FA3A73F99BC0110803C81FD6B740321FFA4`，本次直接按实际提供的基线输出比对，不复用终验报告中的缩写。

静态自审：当前业务列与时间线归属共用一个判定，列表与执行共用撤回计划；字段分支仍比对当前值；非 AI 写入顺序和批次生成未改变；只隔离审计错误，不吞数据库故障；全跳过在生成新批次和写标记前返回。schema、同步、remote、core/src/ai、main、app、契约和终验报告没有修改。上述静态核对不作为真实 Electron 或外部同步运行证据。

- [x] 按第 9 节逐条重新自查范围、输出、测试隔离、原断言和禁令；无实机/界面项仍为 N/A。
- [x] 已跑新增测试 30 连跑、全量 build 两次、lint 和人工调用对照。
- [x] 最终 git diff --check、docs:check 及终验报告哈希核对通过（scope-summary.log）；终验报告保持原样。

## 11. 返工 r2

2026-10-04，按设计方对 r1 复验的决定继续本副本改动。首次终验报告、r1 复验报告及 `final/`、`opus-r1/` 的原证据和探针保持原样。r2 日志放在 `D:\CCSwitch\claude\agent-tmp\p2b\r2\`，未提交、未推送，待复验。第 10 节保留 r1 当时的实测结果。

### 逐条改动与实测

本次新增 8 项测试，全部在 `core/test/ai-guard.test.ts`，使用内存库、注入业务日与时钟；未改基线测试期望。

| 编号 | 改动 | 实测测试名 / 结果 |
| --- | --- | --- |
| R1 / setPlanDate | 每次叠加本 op 业务 new_value 前先核对 old_value 与该步期望值；不连续即 changed_after_create，不再被后续 AI 写入遮住。版本戳不参加比对 | R1 同步改提醒后同 op setPlanDate：旧值不连续，跳过新建撤回。AI 新建 + 同日提醒 → ingestUplink 改提醒 → 同 op 改安排日，ops blocked，undo 跳过且事项仍在，库不变 |
| R1 / batch myDay | 同一个连续性判定覆盖批量加入今天，无重复规则 | R1 同步改提醒后同 op batch myDay：旧值不连续，跳过新建撤回。ops blocked、canUndo=false，undo 原因 changed_after_create，未写墓碑 |
| R2 / 过去日期 | 服务层共用 #planChange，带 AI 来源时拒绝 date < env.today；DomainError FORBIDDEN 经 RPC 原样返回 | R2 AI 安排日早于服务层今天：FORBIDDEN，库、提醒、revision 和广播零改变。固定业务日 2026-03-01，昨天 2026-02-28 被拒 |
| R2 / 合法日期 | 今天与明天仍可用，提醒按原领域规则跟随，使用注入业务日而非实际系统日期 | R2 AI 今天和明天可以安排，同日提醒跟随，用注入的业务日判定 |
| R2 / batch myDay | 目标日期固定 env.today，与 setPlanDate 共用守卫；调用方不能传 date | R2 batch myDay 固定用服务层今天，夹带过去日期被拒且零写入。合法加入今天成功，提醒跟随到今天 |
| R2 / 人工调用 | source=ui 不受 AI 日期下限限制；撤回恢复旧日期继续走原路径 | R2 人工仍可安排昨天或清空安排日，审计来源 ui。人工昨天/清空均成功；38 次人工调用全库逐字节对照也通过 |
| R3 | 只补测试，不改已有异常隔离。注入普通 Error，发生在单个 op 计划的 timeline 读取中，不能被吞成 blocked | R3 ai.ops 非审计异常照常 INTERNAL，不吞成 blocked，不泄露异常原文。故障桩 finally 恢复，恢复后 ops 可正常返回，库不变 |
| R4 | 只补测试，单独锁住其他批次 edit_log 守卫；不靠 timeline 或当前值变化兜底 | R4 仅新增其他批次 edit_log，不改事项或 timeline：新建撤回仍跳过。ops blocked，undo skipped=changed_after_create，事项仍在且撤回零写入 |
| R5 | 只更新第 3 节口径，不改代码：手机改了又改回，值恢复且审计连续即可撤；电脑有修改记录，改回仍跳过 | 沿用并重跑：m6 同步改过的新建全部跳过不写标记，手机恢复初值后仍可撤回；新建后修改又改回原值也跳过 |
| C、D 用法 | 第 6 节补充不能安排到今天之前，确认界面须列出“提醒会跟着挪到某天”和实际时刻；例外日/孤立提醒准确显示保持 | 文档核对；本线无界面，未做 UI 实测 |

先加测试，在现有代码得到 57 项中 3 项失败：R1 两条从 available 误判为可撤、R2 昨天没有抛异常（`red.log`）。随后修复，57 项加既有 RPC 26 项共 83 项通过（`green.log`）。R3、R4 原行为正确，新增测试在修复前已经通过，无产品代码改动。

原复验探针的共用头部和第 3 段原样抽取到 r2 临时文件再执行（`probe-r1-section3.mjs`、`probe-r1-section3.log`），未改 `opus-r1/probe-r1.mjs`。setPlanDate 与 batchMyDay 两条均为 ops `["blocked"]`、undone=0、skipped 原因 changed_after_create、existsAfterUndo=true。没有执行原探针第 4 段的过去日期成功场景，因为 R2 已明确要求该调用失败。

### 接法与静态核对

R2 不把时钟塞进 `aiParams`，也不增加 Services 字段或读取 renderer 日期。服务层原有 #apply 构造的 env 同时用于权限下限和领域计算；#planChange 在任何落库动作前检查 AI 来源并比较已经通过 parse 的 YYYY-MM-DD 日期。batch myDay 的目标从同一 env.today 取值，因此不会安排到过去。RPC 只扩充领域错误映射的 FORBIDDEN，保留参数格式错 BAD_PARAMS。人工来源不触发守卫，撤回恢复过去旧值也不受影响。

R1 用现有 FIELD_TO_COLUMN、toSqlValue、sameCreationValue 做 old_value 比对，优先级 normal/NULL 及可空字段遵循原映射；四种 GENERATED_STAMPS 跳过连续性比对。列表和撤回仍共用同一计划，原业务值、时间线、步骤和其他批次 edit_log 判定都保留。R3 没有扩大异常捕获范围，R4 没有引入额外写入路径。对照 `opus-r1/orig/` 的源码差异，r2 产品改动仅为上述连续性、共用日期守卫和错误映射。

以上为静态核对，不能替代实测；手机尚未上行的修改仍受同步模型限制。本次没有修改 schema、同步、remote、core/src/ai、main、app 或契约，m1/m2/m4/m7/m8 等接受的遗留继续保持。

### r2 门槛与证据（实测）

进程 cwd 仍为 `D:\CCSwitch\claude\agent-tmp\p2b\cwd`，npm 脚本通过 `npm --prefix <副本>` 调用，输出重定向，只读汇总、尾部及错误。下表日志均在 r2 目录。

| 检查 | 结果 | 日志 |
| --- | --- | --- |
| typecheck | 两次全量 build 中的边界检查和 4 个 tsc 均通过，退出 0 | build-1.log、build-2.log |
| npm test | 两次均 core 1025/1025（基线 968 + 本线 57）、renderer/main 1114/1114，失败 0 | build-1.log、build-2.log |
| 新测试 30 连跑 | 57 项 × 30，全通过、每轮退出 0，包含本次 8 项 | repeat-summary.log、repeat-1.log 至 repeat-30.log |
| 全量 build 连续两次 | 均退出 0，未运行 pack | build-summary.log、build-1.log、build-2.log |
| lint | 退出 0，0 错误、65 警告，不超过 65 | lint.log |
| 人工逐字节对照 | 沿用 final/diff-ui.mjs，38 次不带信封调用的所有表、返回、revision、广播与 final/ui-base.json 逐字节一致 | ui-summary.log、ui-diff.log、ui-p2b.json |
| git diff --check | 退出 0；新增测试/文档空白与冲突标记检查也为 0 | diff-check.log |
| docs:check | 退出 0；Markdown 210、本地链接 824、断链 0 | docs-check.log |
| 两份验收报告未改 | 两份 SHA256 均与起始值相同，值见第 8 节；禁改路径 diff 为空，HEAD 仍为 64648c8 | report-start-hashes.log、scope-summary.log |

人工对照 SHA256 仍为 `A0D90F606991BDEEA1791B78C3B71FA3A73F99BC0110803C81FD6B740321FFA4`。node_modules 仍是主仓库目录联接，未删除或重装；未打开正式/开发库，未启动 dev、Electron 或安装包，未调真实 AI、同步服务或 WebDAV，没有 commit、push、reset、stash、clean、checkout、装依赖或 npx。

- [x] 第 9 节标准清单逐条重新自查；范围、输出、固定时间/业务日、清理顺序和原断言均核对，实机/界面项仍为 N/A。
- [x] R1、R2 先红后绿，R3、R4 补守卫测试，R5 与 C、D 文案已更新；人工对照、30 连跑和两次全量 build 通过。
- [x] 最终文档链接、差异空白、禁改路径及两份验收报告哈希核对通过；报告保持原样。
