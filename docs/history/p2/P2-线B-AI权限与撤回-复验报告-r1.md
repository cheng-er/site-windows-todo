# P2 · 线 B · AI 权限与撤回 · 复验报告（返工 r1）

- 评审对象：`D:\CCSwitch\claude\site-windows-todo-p2b`，分支 `codex/p2-ai-guard`，基线 `64648c8`。工作区未提交改动：`core/src/rpc.ts`、`core/src/service/items.ts`、`core/test/rpc.test.ts`，新增 `core/test/ai-guard.test.ts`。
- 依据：任务单 `devin-jobs\p2b.md`、返工决定 `devin-jobs\p2b-r1.md`；对照首次终验报告（同目录 `P2-线B-AI权限与撤回-终验报告.md`）和交付说明第 10 节。
- 评审方：独立复验（Opus），2026-10-04。只读源码、自己跑命令；临时变异做完都已还原。
- 证据目录：`D:\CCSwitch\claude\agent-tmp\p2b\opus-r1\`。里面有门槛日志、`probe-r1.mjs` / `probe-r1.log`、`mutate-r1.mjs` 和 `mut\*.log`、`fix-try.mjs`、`ui-*.json`、`probe-perf.log`、`start-hash.txt`。

## 结论：有条件通过

首次终验的阻断项 B1 和重要项 I1 都按设计方决定修好了，原复现场景已经不能删除事项；m3、m5、m6 也做到了；不带信封的人工写入和基线逐字节一致；改动范围干净。

但 B1 的新判定还有一个漏网（新问题「重要 R1」）。同一个 opId 在新建之后又改了这条事项的提醒；如果在这两次调用之间，手机通过同步改过这条提醒，期望值会被 AI 后来写的值覆盖，手机的改动就看不出来了，撤回仍会删掉这条事项并下发墓碑。我已实测复现。触发需要特定的调用顺序，概率不高，但它正落在本线要守的「不能误删用户改过的事项」上。

**通过条件**：按 R1 的修法补一条 old_value 连续性检查，并加一条对应测试。我已经把这个修法临时打进去验证过：75 项测试全过，探针场景变成跳过，验完已还原。修完后由设计方确认这条新测试先红后绿，再跑一遍 `probe-r1.mjs` 第 3 段（期望 `blocked` / `existsAfterUndo true`）即可，不必整体重审。

---

## 一、门槛（全部【实测】）

Node v24.16.0。进程工作目录是 `agent-tmp`，用 `npm --prefix <副本>` 调用。

| 检查 | 结果 | 日志 |
| --- | --- | --- |
| typecheck | 退出 0，边界检查和 4 个 tsc 全过 | `typecheck.log` |
| test | 退出 0。core：tests 1017 / pass 1017 / fail 0（968 + 49）；renderer/main：Test Files 63、Tests 1114 全过 | `test.log` |
| lint | 退出 0。错误 0，警告 65（门槛 65）。`rpc.test.ts:204/245` 两条是基线原有警告，插入一行后顺延 | `lint.log` |
| docs:check | 退出 0，断链 0（写入本报告后另跑一次，见第六节） | `docs.log`、`docs-after-report.log` |
| git diff --check | 退出 0，只有 LF→CRLF 提示 | `diffcheck.log` |
| 返工自报的红绿证据 | `r1\red.log` 48 项中 12 项失败；`red-audit-value.log` 49 项中 1 项失败；`green.log` 75 项全过；`repeat-summary.log` 30 轮每轮 49 项全过。与交付说明一致 | `agent-tmp\p2b\r1\` |

---

## 二、首次终验问题逐条关闭情况

| 编号 | 首次结论 | 本次结论 | 证据 |
| --- | --- | --- | --- |
| B1 同步改动识别不到 | 阻断 | **原场景已关闭**：同步改正文 + 状态后，`ai.ops` 显示 blocked，`ai.undo` 跳过，库逐字节不变。还有一个新的漏网路径，见 R1 | 【实测】`probe-r1.log` 1.*、2.*；新增 8 项 B1 测试全过 |
| I1 AI 能取消提醒 | 重要 | **关闭**。信封下 `setPlanDate(null)` 返回 FORBIDDEN；缺 `date` 或 `date: undefined` 返回 BAD_PARAMS；`toggleMyDay` 没有 AI 标记，返回 FORBIDDEN；`batch myDay` 幂等，只加入；同日提醒跟着挪，异日提醒和孤立提醒不动，从不取消 | 【实测】`probe-r1.log` 4.*；测试「I1 …」两项 |
| m3 越权和格式错不分 | 次要 | **关闭**。12 种组合：越权 6 种全部 FORBIDDEN；格式错为 BAD_PARAMS；领域校验错为 BAD_FIELD。全部零写入、零广播 | 【实测】`probe-r1.log` 5.* |
| m5 一个坏 op 拖垮整个列表 | 次要 | **关闭**。审计损坏、字段不支持、旧值非法、缺初值，都只把该 op 标成 blocked 并带 reason。注入一个非审计异常（模拟磁盘 I/O 错误）时 `ai.ops` 照样返回 INTERNAL，没有吞掉 | 【实测】`probe-r1.log` 6.*；测试「m5 …」两项 |
| m6 一条都撤不了也写完成标记 | 次要 | **关闭**。全部跳过时不写标记、不涨 revision、不广播、不清防重缓存；值恢复后同一 opId 可以再撤 | 【实测】`probe-r1.log` 7.*；测试「m6 …」两项 |
| m1、m2、m4、m7、m8、m9 | 只记录 | 已写进交付说明第 6 节和第 10 节。m4 重测：10 万行 `edit_log`、100 个 op 时，`ai.ops(20)` 76.7 ms、`ai.ops(100)` 363.6 ms、`ai.undo` 8.3 ms，和返工前（71 / 350 / 5 ms）同一量级。没有发现它们引出新的数据风险 | 【实测】`probe-perf.log`；【静态】交付说明 |

---

## 三、新问题

### 阻断

无。

### 重要

**R1　同一 op 在新建之后又写了这条事项的提醒，会把中间来自同步的提醒改动遮住，撤回仍删除事项（两端丢失）【实测】**

- 位置：`core/src/service/items.ts:702-717`（`#creationUnchanged`），第 712 行：`if (row.op === 'set') expected[...] = toSqlValue(row.field!, aiLogValue(row, row.new_value))`。期望值只取本 op 每次写入的 `new_value` 往上叠，**不检查这次写入时的 `old_value` 是否等于叠到这一步的期望值**。
- 机制：在 AI 新建之后、本 op 的后续写入之前，同步摄取（`ingest.ts` 的 `applyPresenceField`，不写 `edit_log`、不写 timeline）可以改 `remind_at`。之后同一个 opId 再调 `items.setPlanDate` 或 `items.batch op=myDay` 时，`reminderForPlan` 会把落在原安排日的提醒（这时已经是手机改过的值）挪到新的一天，并记一条 AI 审计：`old_value` 是手机的值，`new_value` 是挪过去的值。期望值叠加后正好等于当前值，timeline 归属也全是本 op 的，于是判定「没改过」。
- 复现：`agent-tmp\p2b\opus-r1\probe-r1.mjs` 第 3 段，结果在 `probe-r1.log`：
  1. 带信封 `createDrafts`：安排日 2-03，提醒 2-03 09:00（+08:00）；
  2. `ingestUplink` 把提醒改成 2-03 15:00，提醒版本戳更新。此时 `3.setPlanDate.opsAfterSync ["blocked"]`，说明判定本来是对的；
  3. 同一 opId 调 `items.setPlanDate` 改到 2-05，提醒跟着挪到 2-05 15:00。审计行 `old_value "2026-02-03T07:00:00.000Z" → new_value "2026-02-05T07:00:00.000Z"`；
  4. `3.setPlanDate.ops ["available"]`，`ai.undo` 返回 `{"undone":1,"skipped":[]}`，`existsAfterUndo false`。
  - 用 `items.batch op=myDay` 代替第 3 步，结果相同（`3.batchMyDay.*`）。
- 触发范围【静态】：同步能改、而 AI 在新建之后还能再写的列，只有 `remind_at`（`text`、`photos`、状态、闭环、`due_at`、`category` 这些，AI 新建之后都写不到）。所以只有一种情况会被遮住：手机改了提醒或者新加了提醒，日期正好落在当时的安排日上，之后同一个 opId 又改了这条事项的安排日。手机改到别的日子、或者清空提醒，都能被识别（`probe-r1.log` 2.remind、2.remindClear）。按目前 C、D 线的用法（C 一次 `createDrafts` 就保存完，D 改的是已有事项），这种情况很少出现，但 API 允许，交付说明也说 opId 可以跨多次调用。
- 影响：事项被删，手机端对提醒的修改丢失，墓碑下发后手机端也删掉。这违反 r1 第 1 条「有任何一项对不上就跳过」的本意，也违反「宁可误判不可撤」。
- 建议修法（我已临时验证）：在第 712 行叠加 `new_value` 之前，先比对本行的 `old_value` 和当前期望值；对不上就直接判为改过。版本戳列不参与比对，因为同步会改戳，而且戳本来就不比。示意：

  ```ts
  if (row.op === 'set') {
    const column = FIELD_TO_COLUMN[row.field!]!
    if (!GENERATED_STAMPS.has(row.field!)
        && !sameCreationValue(column, expected[column] ?? null, toSqlValue(row.field!, aiLogValue(row, row.old_value)))) return false
    expected[column] = toSqlValue(row.field!, aiLogValue(row, row.new_value))
  }
  ```

  验证（`fix-try.mjs`，临时打进去后已还原）：`ai-guard` 和 `rpc` 两个文件 75 项全过（`mut\fix-try-tests.log`）；探针第 3 段两种路径都变成 `ops ["blocked"]`、`undone 0`、`existsAfterUndo true`（`mut\fix-try-probe.log`）。
- 要补的测试：AI 新建（带安排日和同日提醒）→ `ingestUplink` 改提醒，日期仍在安排日 → 同一 opId 调 `setPlanDate`（或 `batch myDay`）→ `ai.ops` 显示 blocked，`ai.undo` 跳过，原因是 `changed_after_create`，事项还在。

### 次要

| 编号 | 问题 | 位置 / 证据 | 建议 |
| --- | --- | --- | --- |
| R2 | 带信封的 `setPlanDate` 可以把安排日改到过去，落在原安排日上的提醒会跟着挪到过去。提醒没被取消，但超过 24 小时宽限（弹窗）或 7 天（错过列表）就再也不会出现，实际效果和取消差不多。人工 setPlanDate 本来也是这个规则，I1 方案 (b) 只禁了 `null`。【实测】 | `probe-r1.log` `4.pastPlanMovesReminder`：安排日改到 2020-01-01 后，提醒变成 2020-01-01T01:00Z；`domain/date.ts:94`、`reminders.ts:47`、`reminders.ts:126` | C、D 线的确认界面要列出「提醒会跟着挪到某天」。如果要从根上收紧，可以让 `aiParams` 拒绝早于今天的日期，这要设计方定 |
| R3 | 测试缺口一：没有测试锁住「`ai.ops` 遇到非审计异常要照常报错」。变异 `m5-swallow`（删掉 `items.ts:621` 那行重新抛出）后，75 项全过。当前代码是对的。【实测】 | `mut\m5-swallow.log`；`probe-r1.log` 6.* | 补一条：注入一个非 `AiAuditError` 的异常，断言 `ai.ops` 返回 INTERNAL |
| R4 | 测试缺口二：新建撤回判定里「之后有没有别的 edit_log」那一层没有单独的测试。变异 `editlog-off` 后 75 项全过，因为现有服务层的每次写入都会写 timeline，被 timeline 归属检查兜住了。眼下没有风险；以后如果有写 `edit_log` 但不写 timeline 的路径，这一层没有测试保护。【实测】 | `mut\editlog-off.log`；`items.ts:681-685` | 可选：补一条只插 `edit_log` 行、不动值也不动 timeline 的测试 |
| R5 | 「改了又改回」的口径两边不一样：在电脑上改了又改回，会被 timeline 和 `edit_log` 识别，跳过；在手机上改了又改回（值相同、戳更新），判为没改过，可以撤（测试「m6 同步改过的新建…手机恢复初值后仍可撤回」就是按这个写的）。内容和 AI 新建时完全一样，不丢数据，只是口径不统一。交付说明第 3 节表格写的是「即便用户改了又改回，也视为被其他批次编辑」，没区分来源。【实测】 | `probe-r1.log` `8.ops ["available"]` | 交付说明里写清楚「同步改了又改回按值判定」；不需要改代码 |

### 已知边界（不算问题）

- 手机上还没上行的修改，在电脑撤回时识别不到，墓碑下发后会被删掉。人工删除也一样，这是同步模型本身的限制，本线判定不可能覆盖。【静态】
- 和线 A 合并：线 A 的 `ai?: AiFacade | null` 是可选字段，`ai-guard.test.ts:396` 里直接 new `Rpc` 的写法不会出类型错误。会有两处文本冲突，都很好解：`METHODS` 末尾（B 的 `ai.undo`、`ai.ops` 和 A 的 `...AI_METHODS` 在同一位置），以及 `rpc.test.ts` 的 LOCAL_ONLY 清单开头。A 的 `ai.configure`、`ai.probe`、`ai.settings` 没有 AI 标记，合并后 `ai-guard` 的遍历测试会自动覆盖它们，带信封时在 run 之前就被拒，不会发出真实请求。【静态】（只读了 `site-windows-todo-p2a` 的 `git diff`，没有动它）

---

## 四、逐项核查记录

### 1. B1 撤回新建前的判定

| 检查 | 结论 | 证据 |
| --- | --- | --- |
| 比对的列是否齐全 | `CREATION_VALUE_COLUMNS` 覆盖了 `items` 表所有用户可见的列。只排除 `id`、4 个版本戳、`sync_rev`、`sj_last_status`，都是内部列。schema 只有 `001-init.sql`，没有后续加列 | 【静态】`items.ts:123`；`core/schema/001-init.sql:25-85` |
| 同步会写的列是否都在比对里 | `ingest.ts` 会写 `text`、`photos`、`canonical_status`、`result`、`closed_at_ms`、`closed_by`、`due_at`、`remind_at`、`category`，重复推进还会写 `due_at`；全部都在比对里 | 【静态】`ingest.ts:217-295, 352, 387`；【实测】`probe-r1.log` 1.*、2.* |
| 同戳只改照片 | 能识别 | 【实测】测试「B1 只同步照片…」；变异 `photos-eq` 有 2 项变红 |
| 值相同但版本戳不同 | 判为没改过，可以撤（见 R5） | 【实测】`probe-r1.log` 8.* |
| 本 op 后续写入的叠加顺序 | 按审计 id 正序叠加，后写的覆盖先写的，顺序正确；漏的是 old_value 连续性，见 R1 | 【实测】变异 `order` 有 1 项变红；`probe-r1.log` 3.* |
| 其他来源的 timeline 或步骤 | timeline 行必须全部属于本 op；步骤按 `next_steps` 的 JSON 比对 | 【实测】变异 `timeline-off` 有 1 项变红；测试「B1 新增非本 op 的 timeline…」 |
| 旧审计缺初值 | `ai.ops` 显示 blocked / `missing_create_snapshot`；`ai.undo` 返回 INTERNAL，事务不写任何东西；不会拿当前值冒充初值 | 【实测】变异 `initial-fake`（缺初值时改用当前行）有 1 项变红 |
| 已下行、手机没改 | 照常可撤 | 【实测】测试「B1 已下行且手机未修改…」 |
| 判定和执行是否一致 | `ai.ops` 和 `ai.undo` 共用 `#undoPlan`，而且都在同一个事务里读，没有先查后改的竞态 | 【静态】`items.ts:651` |

### 2. I1

- AI 写方法快照是 4 个：`items.batch`、`items.createDrafts`、`items.patch`、`items.setPlanDate`。读方法是 5 个：`items.counts`、`items.delays`、`items.get`、`items.list`、`items.search`。和任务单规则 2、3 一致，扣掉了 r1 决定去掉的 `toggleMyDay`。`ai.undo`、`ai.ops` 是 local-only，不带 AI 标记。【实测】快照测试；变异 `toggle-ai` 有 3 项变红
- `setPlanDate` 的 `aiParams: raw => raw.date !== null`（`rpc.ts:356`）：变异 `plan-null` 有 1 项变红。`date` 缺失或为 undefined 时由 `nullable(dateKey)` 拒成 BAD_PARAMS，不会落成 `null`。【实测】`probe-r1.log` `4.noDate`、`4.undefDate`
- `batch myDay` 走 `setPlanDate(today)`：`reminderForPlan` 在 `next` 不为空时不会返回空，所以 AI 现在没有任何能取消提醒的路径；挪到过去的问题见 R2。【静态】`domain/date.ts:94`；【实测】`probe-r1.log` 4.*

### 3. m3、m5、m6

见第二节。m3、m6 的变异（`m3-forbid`、`m6-off`）分别有 1 项、3 项变红；m5 的「不吞异常」没有测试，见 R3。

### 4. 人工写入、撤回来源和事务

- 人工写入逐字节对照：用 `git archive` 解出的基线（`final\base\core`，我核对过它和 `64648c8` 里 `rpc.ts`、`service/items.ts`、`domain/item.ts`、`test/helpers.ts`、`sync/ingest.ts` 的内容一致）和副本，各跑一遍原 `diff-ui.mjs`（38 次调用）。两份输出逐字节相同，sha256 都是 `a0d90f60…ffa4`，也和首次终验的 `ui-base.json` 一致。【实测】`opus-r1\ui-base.json`、`ui-p2b.json`
- 撤回本身：`source='ui'`，整次撤回共用一个新的 batch（例：`b-6`）；撤回后再用同一个 opId 写，返回 BAD_FIELD。【实测】`probe-r1.log` 9.*；变异 `undo-src` 有 5 项变红
- 事务回滚：两条触发器注入测试（删到中途失败、写标记时失败）都过了，库、revision、广播都没变。【实测】测试通过；没有另做变异

### 5. 范围

- `git diff --stat 64648c8 -- core/schema core/src/sync core/src/remote core/src/ai core/src/domain main app core/src/service/mapper.ts core/test/helpers.ts` 输出为空。`git status` 只有任务单列的 4 个代码文件，加交付说明、首次终验报告和本报告。【实测】
- `rpc.ts` 的改动集中在几处：`MethodDef` 加两个可选字段；8 个方法加标记，其中 3 个写方法加了 `aiParams`；`METHODS` 末尾加两个方法；`aiEnvelope`；`dispatch` 里信封处理、防重键、撤回后清缓存、广播条件。`Services` 没动。【静态】

### 6. 测试能不能在改坏时变红

用 `mutate-r1.mjs` 每次精确替换一处，只跑 `ai-guard.test.ts` 和 `rpc.test.ts`（不改时 75 项全过），跑完从备份拷回原文件。

| 变异 | 失败数 | 抓到它的测试（节选） |
| --- | --- | --- |
| `b1-off`：去掉值比对，只看 edit_log | 7 | B1 正文、状态闭环、同戳照片、全部列、timeline、缺初值、m6 同步 |
| `photos-eq`：照片不比 | 2 | 同戳照片；全部列 |
| `col-remind`：不比 `remind_at` | 1 | 全部列 |
| `timeline-off`：不比 timeline 归属 | 1 | 新增非本 op 的 timeline |
| `initial-fake`：缺初值时用当前行冒充 | 1 | 缺初值不可撤 |
| `order`：审计按倒序叠加 | 1 | 初值叠加本 op 后续审计 |
| `m6-off`：全部跳过也写标记 | 3 | m6 两项；状态闭环 |
| `plan-null`：放开 `date:null` | 1 | I1 拒绝清空 |
| `toggle-ai`：给 toggle 恢复 AI 标记 | 3 | 快照；I1；夹带字段 |
| `m3-forbid`：信封下 parse 失败报 FORBIDDEN | 1 | m3 |
| `undo-src`：撤回写成 AI 来源 | 5 | 新建三条撤回；版本戳；列表；重复撤回；m6 |
| `editlog-off`：去掉 edit_log 这层 | **0** | 见 R4（timeline 归属检查兜住了） |
| `m5-swallow`：列表吞掉所有异常 | **0** | 见 R3 |

还原核对：两个文件的 sha256 都回到 `331dae06…f768`（items.ts）和 `c7c0d3fe…10d3`（rpc.ts），和 `start-hash.txt` 一致。

---

## 五、需要设计方决定的事

1. R1：按建议补 old_value 连续性检查。另一个办法是在任务单里规定 C、D 线不得用同一个 opId 再改本 op 新建的事项，但只靠调用方自觉，不如在代码里改。
2. R2：AI 能不能把安排日设到今天之前。可以接受，由确认界面提示；也可以让 `aiParams` 拒绝过去的日期。
3. R3、R4：要不要补这两条测试。不影响这次能不能通过。

## 六、评审过程说明

- 没有修改副本里任何已有文件，只新增了本报告。所有变异和候选修法都是临时的，跑完已从备份还原，并核对过哈希：开始和结束时，`(git diff; cat core/test/ai-guard.test.ts)` 的 sha256 都是 `6594f0e4…f973`，单个文件的哈希见 `start-hash.txt`。
- 没有 commit、push、reset、stash、clean、checkout；没有装依赖，也没有用 npx。
- 所有探针都用 `:memory:` 库，同步只在内存库上直接调 `ingestUplink`。没有打开或复制正式库、开发库，没有跑 dev、electron 或安装包，没有调真实 AI，没有连同步服务或 WebDAV。

---

## 复核 r2（2026-10-04）

- 对象：同一副本，在 r1 改动基础上按 `devin-jobs\p2b-r2.md` 返工，仍未提交。和 r1 复验时的快照（`opus-r1\orig\`）相比，产品代码只改了三处：`items.ts` 的 `#creationUnchanged` 加了 old_value 连续性检查，新增 `#planChange` 日期下限（`setPlanDate` 和 `#setMyDay` 共用），`rpc.ts` 的 `toRpcError` 把领域错误 `FORBIDDEN` 原样转出。另外 `ai-guard.test.ts` 新增 8 项测试，交付说明新增第 11 节。
- 证据目录：`D:\CCSwitch\claude\agent-tmp\p2b\opus-r2\`，内有门槛日志、`probe-r2.mjs` / `probe-r2.log` / `probe-r2-LA.log`、`probe-r1-adapted.*`、`mutate-r2.mjs`、`mut\*.log`、`ui-p2b.json`、`start-hash.txt`。

### 结论：通过

R1、R2、R3、R4 都已关闭，R5 已写进文档。没有新的阻断或重要问题。

### 门槛（全部【实测】）

| 检查 | 结果 |
| --- | --- |
| typecheck | 退出 0 |
| test | core 1025 / 1025（968 + 57）；renderer/main 63 个文件、1114 项全过 |
| lint | 退出 0，错误 0、警告 65 |
| docs:check | 断链 0（追加本节后另跑一次，见 `docs-after-report.log`） |
| git diff --check | 退出 0 |
| 返工自报证据 | `r2\red.log` 57 项中 3 项失败（R1 两项、R2 一项）；`green.log` 83 项全过；30 连跑每轮 57 项全过；两次 build 都退出 0。与交付说明一致 |

### 逐项核对

| 项 | 结论 | 证据 |
| --- | --- | --- |
| R1 是否关闭 | **关闭**。复跑 `probe-r1` 第 3 段，`setPlanDate` 和 `batch myDay` 两条路径都变成 `ops ["blocked"]`、`undone 0`、`changed_after_create`、事项仍在。其余段落和 r1 时逐行一致，只有第 4 段按 R2 的预期改变（见下行）。原探针第 4 段没有捕获异常，会被新的 FORBIDDEN 打断，所以复制了一份只包一层 `tryCall` 再跑（`probe-r1-adapted.mjs`），原文件没动 | 【实测】`probe-r1-adapted.log` 和 `opus-r1\probe-r1.log` 的 diff |
| R1 有没有误伤正常撤回 | 没有。8 个正常场景都是 `available`、撤回后删干净或完全恢复：本 op 连续两次改安排日、提醒每次跟随（B1）；新建后本 op `batch myDay`、提醒跟随到今天（B2）；本 op 优先级 high → normal → high（B3）；草稿把归属、业务日、截止、安排日、提醒一次带全（B4）；无安排日的新建加进今天，以及异日提醒的新建改安排日、提醒不动（B5）；安排日改走再改回（B6）；手机只抬了提醒版本戳、值没变，之后本 op 改安排日（B7，说明版本戳确实不参与比对）；已有事项的字段撤回路径（B8，5 项全部恢复原值） | 【实测】`probe-r2.log` B1～B8 |
| R2「今天」从哪来 | `#apply` 每次调用只构造一次 `env`，`env.today` 取自注入的 `clock.today()`。生产环境是 `main.ts:352` 的 `todayKey(Date.now())`，固定按 +08:00 业务日算，和机器时区无关。日期下限检查和领域计算用的是同一个 `env`，所以同一次调用里不会出现两个不同的「今天」 | 【静态】`items.ts:263-270、486-498`、`main/src/main.ts:347-353`、`domain/date.ts:40` |
| R2 跨零点和时区 | 用生产同款时钟实测：北京时间 2-02 23:59:59.999，AI 设 2-02 可以；2-03 00:00:00.000，AI 设 2-02 返回 FORBIDDEN、设 2-03 可以；UTC 2-02 16:30（北京时间已是 2-03）按 2-03 算。在 `TZ=America/Los_Angeles` 下再跑一遍，输出逐字节相同 | 【实测】`probe-r2.log` 和 `probe-r2-LA.log` 的 C.* |
| R2 带信封和不带信封的行为 | 带信封：早于今天返回 FORBIDDEN，库、revision、广播都不变；今天、明天可以设，同日提醒照常跟随。`batch myDay` 的目标就是 `env.today`，永远不会早于今天；夹带 `date` 键会被 `aiParams` 拒绝。不带信封：人工可以设昨天、可以清空。撤回恢复成过去的安排日也不受限（撤回走 `#restoreField`，来源是 ui） | 【实测】`probe-r2.log` C2.*；R2 四项测试 |
| R3 测试 | 变异 `m5-swallow`（列表吞掉所有异常）后 R3 变红 | 【实测】`mut\m5-swallow.log`（失败 1） |
| R4 测试 | 变异 `editlog-off`（去掉 edit_log 这层）后 R4 变红 | 【实测】`mut\editlog-off.log`（失败 1） |
| 其余变异 | 去掉连续性检查：2 项变红（R1 两项）。版本戳也参与连续性比对：18 项变红，说明「戳不参与」有测试锁住。去掉日期下限：1 项变红。`<` 改成 `<=`：6 项变红。下限对人工也生效：1 项变红（人工可设昨天）。错误映射去掉 FORBIDDEN：1 项变红。去掉整个值比对：10 项变红 | 【实测】`mut\*.log`；不改时 83 项全过（`mut\none.log`） |
| R5 和 C、D 用法 | 交付说明第 3 节（第 60、61 行）分开写了电脑上和手机上「改了又改回」的不同口径；第 6 节写明 AI 不能设到今天之前，确认界面要列出提醒会挪到哪天、几点 | 【静态】交付说明 |
| 人工写入逐字节一致 | 原 `diff-ui.mjs` 38 次调用的输出，和基线 `ui-base.json` 逐字节相同（`a0d90f60…ffa4`） | 【实测】`opus-r2\ui-p2b.json` |
| 范围 | `git diff --stat 64648c8 -- core/schema core/src/sync core/src/remote core/src/ai core/src/domain main app core/src/service/mapper.ts core/test/helpers.ts core/src/errors.ts core/src/validate.ts` 输出为空。`rpc.ts` 的新改动只有 `toRpcError` 里一行；领域层别处没有用到 `DomainError('FORBIDDEN')`，这次映射只影响新的日期下限 | 【实测】【静态】 |

### 次要和边界（不影响通过）

- 跨零点：用户在 23:59 确认「今天」，如果调用在 0 点之后才执行，会得到 FORBIDDEN。这是偏保守的方向，不会丢数据。C、D 线收到 FORBIDDEN 要提示用户重新确认；生成建议日期时也要用同一个业务日函数 `todayKey`，不要用机器本地日期，否则机器时区不是 +08:00 时，一天里会有十几个小时「今天」差一天，建议会被拒。【静态】
- `createDrafts` 带信封时，草稿里的 `planDate` 可以早于今天（`probe-r2.log` `C2.draftPastPlan true`）。这是新建时的初值，提醒是草稿里明确写的，不会被挪动，属于设计方已接受的 m2 范围，R2 本来也只针对改已有事项的安排日。只记录。【实测】
- R3 测试的故障是挂在 `FROM timeline WHERE item_id` 这条查询上注入的。以后判定流程如果不再走这条查询，这条测试会直接变红（变异 `b1-off` 时它就红了），不会悄悄失效。只记录。【实测】

### 复核过程

- 开始时记录了哈希（`opus-r2\start-hash.txt`）。所有变异都先从 `opus-r2\orig\` 备份拷回原文件再改，跑完立即还原；结束时 `items.ts`（`93ccc463…e8f2`）、`rpc.ts`（`619850f6…684b`）、`ai-guard.test.ts`、`rpc.test.ts`、交付说明、首次终验报告的哈希都和开始时一致。副本里只有本报告追加了本节。
- 所有探针都用内存库，同步只在内存库上直接调 `ingestUplink`。没有 commit、push、reset、stash、clean、checkout，没有装依赖、用 npx；没有打开正式库或开发库，没有跑 dev、electron 或安装包，没有调真实 AI，没有连同步服务。
