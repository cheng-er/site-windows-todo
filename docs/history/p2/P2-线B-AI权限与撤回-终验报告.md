# P2 · 线 B · AI 权限与撤回 · 终验报告

> 1.6 起已移除电脑端随手记、我的一天、主窗口四象限/日历/统计、有截止视图、清单与模板界面及内置 AI；本文相关内容仅为旧版本记录，桌面组件、历史数据及 AI 改动记录/撤销继续保留。

- 评审对象：`D:\CCSwitch\claude\site-windows-todo-p2b`，分支 `codex/p2-ai-guard`，基线 `64648c8`，工作区未提交改动（`core/src/rpc.ts`、`core/src/service/items.ts`、`core/test/rpc.test.ts`，新增 `core/test/ai-guard.test.ts` 和交付说明）。
- 依据：任务单 `D:\CCSwitch\claude\devin-jobs\p2b.md` 中「设计方已定的规则」1～8；规划 `docs/history/p1/03-日常与AI助手-实施规划.md` 第四节 P2 第 2、6 条。
- 评审方：独立终验（Opus），只读源码、自己跑命令，不采信交付说明的汇总。日期 2026-10-03。
- 证据目录：`D:\CCSwitch\claude\agent-tmp\p2b\final\`（门槛日志、对比脚本与输出、探针脚本与输出、变异日志）。

## 结论：不通过

权限边界（规则 1～4）、人工写入零影响（规则 5）、防重和事务回滚都做得扎实，实测结果与源码一致。但规则 6 的核心判定「新建事项之后被改过就跳过」**没有识别同步写入**：用户在手机上改过、甚至闭环过的 AI 新建事项，撤回时会被当成「没改过」删掉，墓碑再下发到手机，两端一起丢。`ai.ops` 对这种操作还显示「可撤」。这是这条线要守的数据安全边界本身出了问题，所以判为阻断。

修复范围不大，只涉及 `#undoPlan` 的新建分支，外加一条测试。修完重验这一项，同时请设计方对「重要 1」拍板，就可以复审。

---

## 一、门槛（全部【实测】）

Node v24.16.0。命令用 `npm --prefix <副本>` 调，进程工作目录是临时目录。

| 检查 | 结果 | 日志 |
| --- | --- | --- |
| `npm run typecheck` | 退出 0，边界检查和 4 个 tsc 全过 | `typecheck.log` |
| `npm test` | 退出 0；core：tests 1002 / pass 1002 / fail 0（968 + 新增 34）；renderer/main：Test Files 63、Tests 1114 全过 | `test.log` |
| `npm run lint` | 退出 0；0 错误，65 警告。改动行没有新增警告：`rpc.test.ts` 那 2 条 `no-array-sort` 在基线第 204、244 行原样就有，只是因为插入一行顺延到 204、245 | `lint.log` |
| `npm run docs:check` | 断链 0（Markdown 208 个） | `docs.log` |
| `git diff --check` | 退出 0，只有 LF→CRLF 提示 | `diffcheck.log` |
| `core/schema/**` | `git diff --stat 64648c8 -- core/schema` 为空 | — |
| 改动范围 | `git status` 只有上面列出的 3 个修改文件和 2 个新增文件；`main/`、`app/`、`core/src/ai/`、`core/src/remote/`、同步代码都没动 | — |

---

## 二、问题清单

### 阻断

**B1　撤回新建事项时不识别同步改动，会删掉用户在手机上改过的事项（两端丢失）【实测】**

- 位置：`core/src/service/items.ts:562-568`（`#undoPlan` 的 `op === 'create'` 分支）。判断「之后有没有被改过」只查 `edit_log WHERE item_id = ? AND id > ? AND (来源或批次不同)`。可是同步摄取 `core/src/sync/ingest.ts` 的字段级 LWW 更新（:295）、闭环（:352）和重复推进（:387）**都不写 `edit_log`**，所以手机端的修改在这个判定里看不见。
- 复现：`agent-tmp\p2b\final\probe-ai.mjs` 第 1 段，输出在 `probe-ai.log`：
  1. 带信封调 `items.createDrafts` 新建一条问题；
  2. 用 `ingestUplink` 喂一份上行快照：同一 id，正文改成「手机上改过的正文」，状态改为 FOLLOW_UP，`updated_at_ms` 和 `status_updated_at_ms` 都比本地新；
  3. 结果：`1.sync.stats {"updated":1}`，事项已经被改；`1.editlogRowsForItem 1`（只有 AI 的 create 那一行）；`1.ops [["available",true]]`；`1.undo {"undone":1,"skipped":[]}`；`1.itemExists false`；同时写了墓碑，`sync_outbox` 里多了一条 `delete`。
- 影响：手机端的正文修改、闭环结果、照片（`photos` 走同一条 LWW 路径），撤回时会被静默删除；墓碑下行后手机端也删掉，只能从备份找回。`ai.ops` 显示「可撤」，用户得不到任何提示。这违反规则 6「被改过，就跳过并说明原因」，任务的重点核查第 3 项点名的「被同步改过」正是这个场景。
- 测试缺口：`ai-guard.test.ts` 只覆盖了「人工改过」和「其他 AI 批次改过」，没有覆盖同步改动。
- 修法供设计方选（实施方不要自己定）：
  - (a) 在新建分支里加一层「当前行是否仍是本批写完时的样子」的比对。同步会动的列是 `text`、`canonical_status`、`result`、`photos`、`due_at`、`remind_at`、`category`、`business_date`，以及四个版本戳。用本批该事项最后一次 AI 审计的 `new_value` 和插入时的初值推出期望值，任何一项对不上就记 `changed_after_create`。注意 `photos` 在同一 `updated_at_ms` 下也能被覆盖（ingest 用的是 `>=`），所以不能只比版本戳。
  - (b) 更保守的做法：只要该事项已经有过下行（发件箱里的 create 事件已投递），或者在 `mobile_counterparts` 有记录，就一律跳过。实现简单，代价是可撤的范围明显变小。
  - 不管选哪种，都要补一条测试：AI 新建 → `ingestUplink` 改正文或状态 → `ai.undo` 跳过并带原因，同时 `ai.ops` 显示 partial 或 blocked。

### 重要

**I1　AI 可以通过 `setPlanDate(null)` / `toggleMyDay` 取消提醒，包括别的日子的提醒，dispatch 不拦【实测】，需要设计方拍板**

- 位置：领域规则 `core/src/domain/date.ts:97`（`reminderForPlan` 在 `next` 为空时直接返回 undefined，也就是清空安排日就一律取消提醒），以及 `core/src/domain/item.ts:211-226`。`rpc.ts` 里 `items.setPlanDate`、`items.toggleMyDay` 都没有 `aiParams`。
- 复现：`probe-ai.mjs` 第 3 段。
  - 事项没有安排日、但有 2-05 的提醒，带信封调 `setPlanDate({date:null})`：安排日不变，提醒被清空。审计行是 `myDayDate null→null`、`remindAt 2026-02-05T01:00Z→null`。
  - 事项在今天（2-02），提醒在 2-09，带信封调 `toggleMyDay` 移出今天：2-09 的提醒也被清空（`3.toggleOutReminderOtherDay {"remindAt":null}`）。
  - 两种情况都能被 `ai.undo` 恢复（`3.afterUndo` 提醒恢复）。
- 为什么列为重要：规则 2 明确「不能……提醒方法」，又要求「参数级限制要在 dispatch 里检查，不能只靠调用方自觉」。实施方照字面开放了 `setPlanDate` 和 `toggleMyDay`，这本身没错，但实际效果是 AI 拿到了「取消任意提醒」的能力，而且 dispatch 拦不住。
- 选项：
  - (a) 接受：把它当作「设哪天做」的既有联动，要求 C、D 线的确认界面列出「会取消提醒」；
  - (b) 收紧：信封下 `setPlanDate` 不允许 `date:null`，或者事项有提醒时不允许；`toggleMyDay` 不开放 AI，改由 `items.batch op=myDay` 承担「加进今天」（幂等，只会把同日提醒挪过去，不会取消）。改了要同步更新快照测试。

### 次要

| 编号 | 问题 | 位置 / 证据 |
| --- | --- | --- |
| m1 | 带信封的 `createDrafts` 会删掉随手记暂存 `capture_state`，并往 `capture_batches` 追加 batchId。用已经保存过的 batchId 重放时，事项一条不写，暂存照删。撤回不会恢复这两项。在随手记自己的保存流程里这是预期行为，但如果 D 线或别处也用 `createDrafts` 走 AI 保存，就会清掉用户在小窗里还没保存的草稿。交付说明第 6 节只提醒了 batchId，没提暂存会被清。【实测】 | `items.ts:260-263, 287-291`；`probe-ai.log` 中 2.* |
| m2 | `createDrafts` 带信封时，新建的事项可以带截止日、提醒、业务日期。规则 2 禁的是「改截止日、提醒方法」，新建时带值算不算在内，任务单没写清，请设计方确认。【实测】 | 现有测试「草稿归属、提醒与业务日期的初始化全部属于同一个 AI 操作」已经证明可以写入 |
| m3 | 信封下所有 `parse` 失败都返回 FORBIDDEN，C、D 线分不清「参数格式错」和「越权」。比如正文超长的草稿，带信封得到 FORBIDDEN，不带信封得到 BAD_PARAMS。安全上没问题，只是语义上有损失。【实测】 | `rpc.ts:909`；`probe-ai.log` 中 10.* |
| m4 | 性能：`edit_log.batch_id` 没有索引（规则禁止改结构，所以不能加），`ai.ops` 对每个 op 还要再跑一遍 `#undoPlan`。在 10 万行 `edit_log`、100 个 AI 操作的内存库上：`ai.ops(20)` 71 ms，`ai.ops(100)` 350 ms；一次 AI 写入 4.7 ms，人工写入 0.2 ms；`ai.undo` 5 ms。眼下可以接受，库变大后会线性变慢。【实测】 | `probe-perf.log`；`items.ts:495-501, 506-509` |
| m5 | 健壮性：只要有一个 op 的审计行坏了（`result` 不是 JSON 或者为 NULL），或者出现 `#restoreField` 不支持的字段，`ai.ops` 整个列表都会报 INTERNAL。以后 C、D 线如果给新方法加了 AI 标记却没扩充撤回逻辑，就会触发。【静态】 | `items.ts:511-513, 577, 598` |
| m6 | 状态为 blocked（`canUndo=false`）的 op 仍然可以调 `ai.undo`：会写一个 `undone=0` 的完成标记，op 变成 undone。之后即使字段值又回到 AI 写的新值，也撤不了了。这符合规则 6 的字面，但界面必须按 `canUndo` 控制按钮。【实测】 | `probe-ai.log` 中 9.* |
| m7 | op A 新建事项 → op B 改了它 → 撤回 B → 撤回 A 时这条永远是 `changed_after_create`。偏保守，可以接受，记录在案。【实测】 | `probe-ai.log` 中 8.* |
| m8 | `meta` 里每撤回一次就多一条 `ai.undo:<opId>`，没有清理，值里带完整的 skipped 列表；`edit_log.result` 每一行都重复存 provider 和 model。都是用户手动触发，量小。【静态】 | `items.ts:537`、`#logEdit` |
| m9 | `toggleMyDay` 对已经在今天的事项是「移出」。C、D 线做「加进今天」应该用 `items.batch op=myDay`（交付说明的示例已经这么写了），建议在 C、D 任务单里写明，不要用 toggle。【静态】 | `rpc.ts` `items.toggleMyDay` |

---

## 三、逐项核查记录

### 1. 越权

| 检查 | 结论 | 证据 |
| --- | --- | --- |
| 未标记方法（写和读）带信封，并带上**合法业务参数** | 遍历 `METHODS`，全部 FORBIDDEN，库逐字节不变，没有广播。`items.delete`、`setStatus`、`toggleDone`、`create`、`setDomain`、`delay`、模板、筛选、提醒、随手记等都带了能真正执行的参数 | 【实测】`probe-ai.log`：`4.notForbidden []`、`4.dbUnchanged true`、`4.broadcasts 0` |
| 新测试的遍历方式 | `ai-guard.test.ts:71-85` 用 `Object.entries(METHODS)` 遍历，不是手写子集；读方法另有一条遍历（:87-95）。参数只传了信封，但我做的「去掉守卫」变异能被它抓到（见第 7 节） | 【实测】【静态】 |
| `items.patch` 夹带字段、`undefined` 值、空 patch、非法 priority | 全部 FORBIDDEN。`aiParams` 在 parse 之前检查原始的自有键，`note: undefined` 也会被拒 | 【实测】测试 :108-117、:130-142，以及 `5.undefinedNote` |
| `items.batch` 的组合 | 只放行 `op=myDay` 只带 ids、`op=priority` 带可选 priority；`delete`、`status`、`myDay` 带 `priority:undefined`、`priority` 带 `status:undefined`，全部 FORBIDDEN | 【实测】测试 :119-128，以及 `5.batch*` |
| `__proto__` 键（JSON 解析出的自有键） | FORBIDDEN（`Object.keys` 能看到它，白名单不认） | 【实测】`5.jsonProto` |
| 原型链上夹带 `text` | 不生效：`{ __ai, ...rest }` 只拷贝自有可枚举属性，`text` 没写进库，只写了 priority 和 updatedAtMs。IPC 的结构化克隆本来也会丢原型 | 【实测】`5.protoChain`、`5.protoChainWroteOnlyPriority` |
| 数组参数带 `__ai` | BAD_PARAMS，不写库 | 【实测】`5.arrayWithAi` |
| `createDrafts` 草稿里夹带未知字段 | FORBIDDEN（`object()` 白名单，未知键直接拒） | 【实测】`5.draftExtraField` |
| 远程带信封 | 在方法名校验之前就 FORBIDDEN，遍历全部方法和未知方法名都覆盖到了。远程用 JSON `__proto__` 包一层 `__ai` 不会被当成信封，按未知字段返回 BAD_PARAMS | 【实测】测试 :144-152，以及 `5.remoteProtoAi` |
| 畸形信封 | BAD_PARAMS，不会降级成人工写入 | 【实测】测试 :160-169 |
| `toggleMyDay` 语义、`setPlanDate(null)` | 会取消提醒，见 I1；toggle 会移出，见 m9 | 【实测】 |
| `createDrafts` 能带的字段 | type、text、category、domain、planDate、dueAt、remindAt、businessDate、batchId，见 m1、m2 | 【实测】 |

### 2. 用户亲手写入不受影响

- 方法：用 `git archive 64648c8 core` 把基线的 `core/` 解到 `agent-tmp\p2b\final\base\`（没有建 worktree，不动 git 元数据）。用同一个脚本 `diff-ui.mjs` 在基线和 p2b 上各跑 38 次不带信封的调用，覆盖 create（三类）、patch（正文/备注/优先级/标签/截止/提醒/清空/重复/步骤/分类/业务日、NO_CHANGE）、toggleDone（含重复任务）、setStatus、toggleMyDay、setPlanDate（含提醒跟随和清空）、setDomain、delay、batch 四种 op（含失败 id）、createDrafts（带 batchId、重放、不带 batchId、整批失败）、requestId 防重、templates.apply（嵌套事务）、batch delete、delete（含重复删和防重）。导出全部表、每次调用的返回值、revision 和广播序列。
- 结果：**两份输出逐字节一致**，sha256 都是 `0e447b37…c98b`，含 `edit_log` 108 行、`sync_outbox` 30 行、`timeline` 24 行。`SeqIds` 的 item、timeline、batch 共用一个计数器，所以 id 的生成次数和顺序只要有一点变化都会在这里露出来。【实测】
- 静态核对：`#apply`、`#applyIn`、`#writePatch` 在 `audit` 为空时，批次号取法和原来完全相同（`linkBatch ? (audit?.batchId ?? ids.batch()) : undefined` 的优先级没有问题）。`remove` 拆出 `#removeIn` 后，事务边界和写入顺序（发件箱 → 墓碑 → 审计 → 删行）没变。`#logEdit` 显式写 `result=NULL`，与列默认值相同。`toLogValue(item.text)` 对字符串是原样返回，和原来直接写 `item.text` 等价。`#aiAudit(undefined)` 不查库。【静态】

### 3. 撤回的正确性

| 场景 | 结论 | 证据 |
| --- | --- | --- |
| 新建 3 条撤回，墓碑和出站与手动删除一致 | 一致，走的是同一个 `#removeIn` | 【实测】测试 :283-298 |
| 新建后被用户改过、被其他 AI op 改过、改了又改回 | 跳过，原因 `changed_after_create` | 【实测】测试 :300-319 |
| **新建后被同步改过** | **没有识别，照样删除** | 【实测】见 B1 |
| 字段被改成第三个值 | 跳过，不覆盖 | 【实测】测试 :335-342、:367-376 |
| 同一 op 跨多次调用，同一事项被改多次（toggle 进、toggle 出、setPlanDate、batch priority，提醒跟着变） | 撤回后安排日、提醒、优先级完全回到初值，`undone=6` | 【实测】`probe-ai.log` 中 7.* |
| 撤回中途出错 | 删除、审计、出站、完成标记、revision、广播全部回滚，之后可以重试 | 【实测】测试 :416-441（用触发器注入错误） |
| 重复撤回 | 不写任何东西，revision 不变；重建 RPC 后仍然返回已撤回；同一 requestId 也一样 | 【实测】测试 :386-414 |
| 撤回自身的写入 | `source='ui'`，整次撤回共用一个新 batch_id，并且保证不与 opId 或已有批次冲突 | 【实测】测试 :294-297、:331-332；【静态】`items.ts:530` |
| 撤回安排日不覆盖提醒 | 处理正确：恢复安排日时去掉这次领域计算出的提醒改动和 remind 出站事件，提醒由它自己那一行审计判定是否恢复。按 id 倒序时提醒行先于安排日行处理，先恢复提醒再恢复安排日，`reminderForPlan` 不会再挪一次 | 【实测】测试 :344-365、probe 第 7 段；【静态】`items.ts:589-596` |
| `GENERATED_STAMPS` 跳过会不会漏撤 | 不会。不是本批新建的事项，AI 能写的业务字段只有 priority、myDayDate、remindAt，版本戳只是跟着它们产生的，跳过后由恢复写入重新生成，保证单调；本批新建的事项，所有非 create 行本来就整体跳过 | 【静态】`items.ts:97, 553-554` |

### 4. 防重缓存

- AI 的防重键是 `JSON.stringify(['ai', opId, provider, model, method, requestId])`，人工的键 `method:requestId` 保持原样。两者形式不同，不会撞键：AI 的键以 `["ai",` 开头，方法名不会以 `[` 开头。【静态】
- 同一个 requestId，先 AI 写、后人工写：人工那次照常执行，不会命中 AI 的缓存。【实测】`6.uiAfterAiSameRid normal`
- 撤回后用同一 opId、同一 requestId 重试草稿保存：缓存已清，服务层返回 BAD_FIELD「已撤回」，库不变。不会出现「重新写入」，也不会错误地返回缓存里的「保存成功」。【实测】`6.retryAfterUndo`、`6.dbUnchanged true`
- `ai.undo` 本身不进防重缓存，靠持久化的完成标记做到幂等。【实测】测试 :406-414

### 5. 不改库结构

- `core/schema/**` 没动，注释也没动。【实测】
- 服务商名和模型名以 JSON 存在 `edit_log.result`。这一列在原代码里没有被 items 服务使用，也没有别的消费者（已 grep `edit_log` 和 `.source` 的使用点），不存 key 或 URL。我认为这个存法合理，代价见 m8。【静态】
- 新增的 meta 键只有 `ai.undo:<opId>`。代码里没有不带 `WHERE k` 的 meta 全表读取，备份、导出、自检都不受影响。不清理的问题见 m8。【静态】

### 6. 门槛

见第一节。

### 7. 测试是否齐全、能否在改坏时失败

- 任务单列出的测试都有对应用例（快照、遍历拒绝、参数级、远程、来源审计、人工一致、撤回 6 小项、`ai.ops` 四种状态、local-only 清单）。缺的只有「被同步改过」（B1）。【静态】
- 变异验证：用 `agent-tmp\p2b\final\mutate.mjs` 每次精确替换一处，只跑 `ai-guard.test.ts` 和 `rpc.test.ts`（共 60 项），跑完立即从备份拷回原文件并核对 sha256。【实测】

| 变异 | 失败数 | 抓到它的测试 |
| --- | --- | --- |
| 删掉 `if (!def.ai) throw FORBIDDEN`（`rpc.ts:893`） | 2 | 遍历 METHODS 的写方法拒绝；未标记读方法拒绝 |
| 字段撤回不比较当前值（`items.ts` 中 `toLogValue(...) !== row.new_value` 改成 false） | 2 | 安排日第三个值；提醒第三个值 |
| 新建撤回不检查之后的改动（`items.ts:567`） | 3 | 被人工或其他 AI 修改；改了又改回；`ai.ops` 状态 |
| 撤回后不清理同 opId 的防重缓存（`rpc.ts:942-946`） | 1 | 撤回只清除本 opId 的防重缓存 |
| AI 审计行 source 写死为 'ui'（`#logEdit`） | 21 | 来源审计、撤回、操作列表等 |

- 还原核对：结束时 `core/src/rpc.ts`、`core/src/service/items.ts`、`core/test/ai-guard.test.ts`、`core/test/rpc.test.ts`、交付说明的 sha256，以及 `git diff` 整体的 sha256（`5bd0cf01…b4d2`），都和开始时记录的 `start-hashes.txt` 一致；`git status` 与开始时相同。

---

## 四、需要设计方决定的事

1. B1 的修法选 (a) 还是 (b)，以及「被同步改过」的判定口径：哪些列算改过，照片算不算。
2. I1：接受「AI 改安排日会连带取消提醒」并由 C、D 界面提示，还是在 dispatch 里收紧 `setPlanDate(null)` 和 `toggleMyDay`。
3. m2：AI 新建草稿时能不能带截止日和提醒。
4. m1：`createDrafts` 是否只允许随手记流程带信封调用；如果 D 线也要用 AI 建事项，要不要另开一个不碰 `capture_state` 的入口。

## 五、评审过程说明

- 没有改动副本里的任何产品代码、测试、任务单或交付说明，只新增了本报告。变异是临时的，已经还原并核对过哈希。
- 没有 commit、push、reset、stash、clean、checkout；没有建 git worktree，基线用 `git archive` 解到 `agent-tmp`。
- 所有探针都用 `:memory:` 库，没有打开正式库或开发库，没有调真实 AI，没有连同步服务。
