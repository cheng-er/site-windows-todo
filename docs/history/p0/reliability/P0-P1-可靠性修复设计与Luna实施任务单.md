# P0/P1 可靠性修复设计与 Luna 实施任务单

> 2026-08-25 ｜ 状态：**R0–R6 已实施，2026-08-25 通过独立验收**（未提交） ｜ 修订版 r2  
> 桌面仓：`D:\CCSwitch\claude\site-windows-todo`（Electron / React / TypeScript）  
> 手机仓：`D:\CCSwitch\claude\site-record-app`（Android / Kotlin）  
> 角色：Luna 是实施方；本文件是需求、设计和验收事实源。实施方不得把“部分做完”表述成“本批完成”。

---

## 一、任务目标与范围

本批只修复 2026-08-25 审查报告中明确列为 **P0 / P1** 的七组问题：

| ID | 级别 | 问题 | 本批出口 |
| --- | --- | --- | --- |
| R0 | P0 | `下行.json` 在手机读取前被下一轮空信封覆盖 | 下行必须由手机 durable ACK 后才能标 delivered；无 ACK 永不丢事件 |
| R1 | P1 | 带 `+08:00` 等 offset 的提醒按字符串比较，早弹或晚弹 | 所有合法时区形态按真实 instant 比较；新写入统一为 UTC ISO |
| R2 | P1 | 截止、提醒、重复无法清除；高优先级不能改回普通 | wire 层用 `null` 表示显式清除；`normal` 权威落库为 `NULL` |
| R3 | P1 | 设置页显示错误数据目录和不存在的自动备份 | 显示真实状态；生产库每日自动备份和手动备份真实生成、可独立校验 |
| R4 | P1 | 数据库打开失败被渲染成空库，关闭后还可能成为幽灵进程 | 启动失败进入持久错误页；正常关闭退出；绝不挂载业务查询 |
| R5 | P1 | LWW 同值新戳不推进、旧值可倒灌；撤销闭环残留旧闭环字段 | 版本戳和字段值分别收敛；非终态清空全部闭环元数据 |
| R6 | P1 | 正式界面仍显示照片色块，下载、缓存、查看和导出未接通 | 本机与远程均显示真实照片；离线/缺失/历史引用有诚实状态；导出可用 |

以下问题**不在本批**：跨午夜日切、托盘时区、假系统开关、详情时间线、隐藏多选、计划内新建、IME、远程会话撤销、SSE 重连、响应式窄屏。实施时若顺手改动这些行为，验收按越界处理。

---

## 二、执行前置与红线

### 2.1 当前仓库前置条件

截至本文件编写时：

- 桌面仓 Git **没有 `HEAD`，全部文件尚未形成基线 commit**。
- 手机仓有基线 commit，但工作区有一个无关的未跟踪 APK。

Luna 开工前必须先检查两仓 `git status` 和 `git rev-parse --verify HEAD`：

1. 桌面仓仍无 `HEAD` 时，**停工报告**。不得自行 `git init`、提交整仓、删除文件或把当前目录当成可回滚基线。
2. 用户或上层 agent 提供桌面基线后才能开始源码修改。
3. 手机仓的未跟踪 APK 不得删除、移动、打包进提交或据此修改构建配置。

### 2.2 行为红线

违反任一条，立即停止并报告，不得用替代实现绕开：

1. **真实写闸保持关闭。** 实施、测试和截图期间不得对生产 123 云盘 PUT，不得使用真实账号密码；只用 fake WebDAV、临时目录和临时库。
2. **R0 必须双仓完成。** 不接受“把 PC 间隔改成 20 分钟”“非空文件保留 30 天”“PUT 成功就算送达”等无消费确认方案。
3. 旧手机未声明 `downlink_ack_v1` 能力时，桌面端不得写 `下行.json`，即使用户已把 `dryRunOnly` 关掉。
4. 不自动修复、删除、重建生产数据库；启动失败只能报告，并提供打开数据目录、诊断报告等人工恢复所需入口。
5. 不把异常吞掉成空数组、默认成功、空照片或“未配置”。失败必须保留稳定错误码和可见状态。
6. 照片路径校验必须复用 `core/src/sync/photos.ts`，并保留解析后根目录守卫；不得接受 renderer 传来的任意本地路径或任意 WebDAV 路径。
7. 不改变三类型、三状态、字段级 LWW 的既定业务语义；本批只修复版本推进和非终态清理。
8. 不把 `repeat_rule`、`priority`、`my_day_date` 等电脑本地字段新增到手机同步 payload。
9. 不增加第三方原生 addon，不引入需要 `electron-rebuild` 的依赖。
10. 不安装 APK 到生产手机，不生成发布安装包，不切换生产权威写者。

本单对 `delivery_id`、`acked_delivery_id` 和 `downlink_ack_v1` 的新增，构成对
`docs/history/p0/reliability/手机端对齐-批次1-任务单.md`“线格式一个字节不动”红线的**唯一授权例外**。
旧字段、事件 payload、schema/protocol 版本仍须逐字保持；不得借 R0 顺手改其他协议字段。

### 2.3 实施纪律

- 每项先写能复现原缺陷的回归测试，确认红灯，再改实现转绿。
- 一项完成并通过定向测试后再进入下一项；不要七项同时铺开。
- 发现设计与真实代码不一致时，先在交接里给出“代码证据、影响、建议修订”，不得静默换方案。
- 任何未运行的验证必须写“未运行”和原因，不得引用旧 XML、旧截图或旧构建产物冒充本轮结果。
- 本批明确授权引入 `vitest + @testing-library/react + jsdom` 作为纯开发依赖，建立 renderer 回归测试；
  不得把它们打进正式 asar，也不得用“此前没有 UI 测试框架”为理由跳过 R3/R4/R6 的界面测试。
- 调整脚本后，`npm test` 必须同时覆盖现有 core 测试与新增 renderer 测试，`npm run build` 继续把完整测试作为门禁。

---

## 三、全局设计裁定

### 3.1 R0：下行改成“持久批次 + 手机确认”

当前 `delivered` 的实际含义是“WebDAV PUT 返回 2xx”，但产品需要的是“手机已经完整消费”。本批把语义改为：

> `sync_outbox.delivered = 1` 只表示对应事件所属 delivery 已被手机 ACK。

桌面端同一时刻最多有一个未确认 delivery。其生命周期为：

```text
IDLE
  │ 有待发事件
  ▼
PREPARED（先持久化 delivery_id、精确信封、rowIds）
  │ PUT 成功或失败都不标 delivered
  ▼
WAITING_ACK ── 定时轮重复 PUT 同一份精确信封 ──┐
  │                                               │
  │ 手机全部应用/幂等确认                         │ 无 ACK / 错 ACK
  │ 将 delivery_id 持久化并上行 ACK                └── 留在 WAITING_ACK
  ▼
ACKED（桌面事务内标 rowIds delivered + 清 pending）
  │
  └── 若已有新事件，建立下一个 delivery；否则回 IDLE
```

任何时刻都不允许从 WAITING_ACK 直接跳到 IDLE。

### 3.2 R0 线格式：协议 1.1 的能力门控式增量

`schema_version` 和 `protocol_version` 都保持现值，不做破坏性升级；新增字段仅在双方声明能力后生效。

手机上行能力新增：

```json
"capabilities": {
  "canonical_three_types": true,
  "canonical_three_statuses": true,
  "field_presence": true,
  "tombstones": true,
  "downlink_ack_v1": true
}
```

桌面下行新增：

```json
{
  "schema_version": "1.0",
  "protocol_version": "1.1",
  "capabilities": {
    "canonical_three_types": true,
    "canonical_three_statuses": true,
    "field_presence": true,
    "tombstones": true,
    "downlink_ack_v1": true
  },
  "generated_at": "2026-08-25T12:00:00.000+08:00",
  "delivery_id": "pcd-<不可预测唯一值>",
  "events": []
}
```

手机完整消费后，在后续每一份上行中重复携带最近一次 ACK，直到收到并完整消费新的 delivery：

```json
"acked_delivery_id": "pcd-<同一个值>"
```

约束：

- `delivery_id` / `acked_delivery_id` 为 1–128 字符，不回显非法原值。
- 真实 `delivery_id` 由 main 注入的唯一 ID 生成器铸造；core 不自行读随机数或墙钟。
- 旧手机没有能力位：桌面可读、可 dry-run，但真实 PUT 必须返回明确 FAILURE，不能退化成旧投递语义。
- 手机收到没有 `delivery_id` 的旧下行，保持现有兼容读取，但不产生 ACK。
- 手机收到已 ACK 过的 `delivery_id`：不重复改业务数据，只重新把 ACK 标成待上行。
- ACK 只有“整批成功”一种。任一事件 malformed、unsupported 或应用失败，整批不 ACK；合法兄弟可以已经应用，下一轮靠幂等重放。

发布握手顺序固定为：手机代码先具备兼容读取和 ACK 能力 → 手机上行实际出现
`downlink_ack_v1=true` → 桌面设置页才允许关闭长期写闸。Luna 本批只做代码和测试，
不替用户执行生产 APK 安装或写闸切换。

### 3.3 桌面 pending delivery 的持久化

不为本批扩 schema；使用现有 `meta` 表的单一键：

```text
sync_pending_downlink_v1
```

值的形状固定为：

```ts
interface PendingDownlinkV1 {
  version: 1
  deliveryId: string
  rowIds: number[]          // 真正进入 events 的 outbox 行
  envelope: DownlinkEnvelope
  createdAtMs: number
  successfulPuts: number
  lastPutAtMs: number
}
```

规则：

1. 创建 delivery 时，在**同一个 SQLite 事务**中：
   - 把被本地合并掉、无需发送的 `mergedRowIds` 标为 delivered；
   - 写入完整 pending JSON；
   - 真正发送的 `rowIds` 仍保持 `delivered=0`。
2. 事务提交后才能 PUT。
3. 重启后若 pending 存在，必须原样重发其 `envelope`，不得重新组装、换 `delivery_id` 或把新事件塞进去。
4. pending JSON 损坏、`delivery_id` 不一致或 rowIds 形状非法：同步硬失败，不得当成“没有 pending”。
5. 收到匹配 ACK 时，在一个事务内检查 rowIds、全部标 delivered、删除 meta 键；任一步失败整体回滚。
6. 错误 ACK、旧 ACK、无 ACK只记诊断，不改变 outbox。
7. 没有 pending 且没有新 events 时不 PUT 空信封。云上保留的已确认信封由手机按 `delivery_id` 去重。
8. dry-run 不写 pending、不标 merged/delivered、不写云盘。dry-run 的 `delivery_id` 必须由
   “有序 rowIds + 规范化 events/payload”做稳定 hash 得到（不含 `delivery_id`、`generated_at` 和墙钟），
   重复输入产生相同值；不得每轮随机生成，
   否则逐日差分会永远有噪声。
9. `soak-check` 与旧 C# 语义对拍时，只忽略新增的 `delivery_id` 和
   `capabilities.downlink_ack_v1` 两个传输元数据；`events` 及全部 payload 仍逐字段严格比较。

### 3.4 手机 ACK 的持久化与幂等

手机端新增窄接口 `ItemPoolDeliveryAckStore`，生产实现放设备本地设置存储，至少提供：

```kotlin
fun lastAppliedDeliveryId(): String?
fun setLastAppliedDeliveryId(value: String)
```

`SyncDownlinkPuller` 的 `applyEvent: suspend (SyncEvent) -> Boolean` 不足以表达 ACK 判据，必须改成明确结果：

```kotlin
enum class SyncEventApplyResult {
    APPLIED,
    IDEMPOTENT_NOOP,
    REJECTED,
}
```

- `APPLIED` 和 `IDEMPOTENT_NOOP` 都允许 ACK。
- `REJECTED` 不允许 ACK，并使本轮为 PARTIAL。
- 全批通过后，先持久化 ACK，再把上行 dirty 标志置为 true。
- 若进程在“业务已应用、ACK 未持久化”之间退出，下一轮事件必须以 `IDEMPOTENT_NOOP` 收敛。
- 若进程在“ACK 已持久化、dirty 尚未置位”之间退出，下一次拉到同一 delivery 时必须重新置 dirty。
- `buildUplinkSnapshotBuild` 从 ACK store 读取并输出 `acked_delivery_id`；所有上行入口共用，不能只在手动同步路径加。

### 3.5 R1：提醒时刻的单一解释

新增 core 纯函数，例如：

```ts
parseReminderInstant(raw: string): number | null
normalizeReminderInstant(raw: string): string // UTC `toISOString()`
```

规则：

- 带 `Z` 或显式 offset：按该 offset 解析。
- `YYYY-MM-DD HH:mm[:ss[.SSS]]` 或无 offset 的 ISO：按业务时区 `+08:00` 解析，绝不使用机器本地时区。
- 非真实日期、非真实时刻、尾随垃圾、空串：拒绝。
- 新的本机写入和手机 ingest 一律落成固定三位毫秒的 UTC ISO，例如 `2026-08-25T01:00:00.000Z`。
- 存量值不在本批自动重写；调度查询必须逐条解析为 epoch 后比较，保证旧 `+08:00`、旧分钟格式和新 UTC 格式同时正确。
- `reminder_fired` 继续以数据库中的原始 `remind_at` 为主键，避免迁移后重复弹；用户再次修改提醒时会写入新的规范值并形成新的触发键。
- renderer 的快捷提醒、自定义 `datetime-local` 输入和展示格式都必须调用同一组业务时区 helper；
  不得在 `pickers.tsx` / `DetailPane.tsx` 继续用机器本地构造或显示，造成“调度正确、界面仍错时”。
- 对存量非法 `remind_at`，调度器跳过通知但要产生一次性诊断（同一 `itemId+raw` 不得每 30 秒刷日志）；
  不得把非法值当当前时间、零点或空值。

### 3.6 R2：wire 层的“缺键”和“清除”分离

RPC 语义固定如下：

| 字段 | 缺键 | 非空值 | `null` |
| --- | --- | --- | --- |
| `dueAt` | 不改 | 设日期 | 清除并抬 `dueUpdatedAtMs` |
| `remindAt` | 不改 | 设规范 instant | 清除并抬 `remindUpdatedAtMs` |
| `repeat` | 不改 | 设规则 | 清除，本地字段不下行 |
| `priority` | 不改 | `high` / `normal` | 拒绝；普通值用 `normal` 表达 |

实现约束：

- 给校验库新增窄 `nullable(inner)`；不得修改 `object()` 对所有 optional 字段的全局行为。
- RPC parse 后，只有 `Object.hasOwn()` 为真的字段才进入 domain patch。
- `dueAt/remindAt/repeat` 的 `null` 在 RPC→domain 边界映射为“有这个键、值为 `undefined`”，让 domain 现有 presence 逻辑看得见清除动作。
- renderer 不再发送 `undefined` 作为跨进程清除值。
- priority 的唯一 DB 编码：`high → 'high'`，`normal/undefined → NULL`；编码集中在 mapper/service，一处定义，单条与 batch 共用。

### 3.7 R3：备份是生产能力，不是设置页文案

备份目录由 main 注入，固定在：

```text
<userData>/备份/自动/
<userData>/备份/手动/
```

要求：

- 自动备份：每个 `+08:00` 业务日至少成功一份，保留最近 14 份成功备份。
- 手动备份：用户点击一次产生一份，不参与自动 14 份清理。
- 使用 `db.backupTo()`；禁止直接复制运行中的 `.db`。
- 先写同目录 `.partial`，打开备份执行 `PRAGMA integrity_check` 并确认 `schema_version`，通过后原子改名为 `.db`。
- 失败时删除本轮 `.partial`；旧成功备份不动。
- 同一时刻只允许一个 backup Promise；重复点击复用进行中状态，不并发拷两份。
- 自动保留清理只匹配本应用规定的自动备份文件名，绝不递归删除目录、手动备份或用户文件。
- 自动触发采用“启动后延迟检查 + 北京日切/窗口恢复检查”，不承诺虚假的固定 03:00；应用当天没运行就不伪称已备份。
- 当天自动备份失败时，在应用存活期间按 30 分钟退避重试；成功后当天不再自动重复。
  手动按钮不受退避限制，但仍复用全局 backup 互斥。
- meta 只记录最近成功时间、相对文件名和最近错误摘要；UI 展示前还要核对文件确实存在。
- 提供 local-only 的“打开备份目录”；renderer 不得传路径，main 只打开预定目录。
- 本批不实现恢复覆盖。设置页必须明确“备份已生成且可用 SQLite 独立打开”；
  不得用“可一键恢复”等文案暗示不存在的恢复流程。

### 3.8 R4：启动失败与业务 UI 分树

`openDatabase()` 不再返回含糊的 `Boot | null`，改成判别结果：

```ts
type BootResult =
  | { ok: true; boot: Boot }
  | { ok: false; failure: StartupFailure }
```

`StartupFailure` 至少包含稳定 code、可读摘要、数据库路径、`startup-check.json` 路径；原始异常写诊断文件，不经远程传输。

主进程无论数据库是否打开成功，都安装最小 IPC dispatcher，使本机 renderer 可调用：

- `app.startupStatus`
- `app.openDataDirectory`
- `app.openStartupReport`
- `app.quit`

这些是 Electron 壳能力，不放进远程 `remote-allowed` 方法集合。preload 仍只暴露 `request + subscribe`，不得扩成任意 shell API。
最小 dispatcher 仍必须复用现有 trusted-window、sender URL 和 frame 校验；“数据库没开”不等于 IPC 来源校验可以省略。

renderer 结构固定为：

```text
App
 └─ RemoteGate
     └─ StartupGate
         ├─ loading
         ├─ fatal startup screen
         └─ QueryClientProvider + AppInner
```

启动失败时绝不挂载 `useItems`、同步、远程设置或任何业务 mutation。错误页持续存在，不能三秒后变空列表。

开发态直接在普通浏览器打开原型时，StartupGate 使用显式 mock-ready 状态；正式构建无 preload
仍应进入 fatal，不得因本次重构破坏现有 mock/DevPanel 开发路径或重新引入生产假数据 fallback。

窗口规则同时修正：

- 没有 tray 时，点关闭必须真关闭，随后 `window-all-closed` 退出。
- 有 tray 且正常启动时才拦截关闭并隐藏。
- second-instance 统一调用 `showMainWindow()`，隐藏窗口必须 `show + focus`。

### 3.9 R5：LWW 的值与版本分别收敛

远端版本戳严格大于本地时：

1. **版本列永远更新**，无论业务值是否相同。
2. 业务值不同才更新业务值。
3. 远端版本戳等于或小于本地时，值和戳都不动。

具体字段：

| register | 版本列 | 同值新戳行为 |
| --- | --- | --- |
| text/photos | `updated_at_ms` | 至少推进 `updated_at_ms`；photos 仍遵守 presence |
| status | `status_updated_at_ms` | 推进戳；目标为非终态时清闭环字段 |
| due | `due_updated_at_ms` | 推进戳，即使日期相同或本来就是空 |
| remind | `remind_updated_at_ms` | 推进戳，即使 instant 相同或本来就是空 |

任何路径把事项变成 `OPEN` 或 `FOLLOW_UP` 时，都必须清空：

```text
result
closed_at_ms
closed_by
```

本地 `toggleDone/setStatus` 和手机上行 ingest 共用同一语义。不得只修 SQL ingest 而遗漏 domain，或反过来。

### 3.10 R6：照片以“受控引用 → 缓存 → transport URL”呈现

数据库继续只存照片引用，不存二进制。新增不依赖 Electron 的 `PhotoCacheService`，输入只能是经过 `checkPhoto()` 归一后的引用。

```text
手机云端原图
  └─ WebDAV 二进制 GET（受控 /工地记录/{ref}）
      └─ <userData>/照片/{ref}.partial
          ├─ 大小/图片签名/根目录检查失败 → 删除 partial + 明确错误
          └─ 成功 → 原子改名为 <userData>/照片/{ref}
              ├─ 本机：photo://{ref}
              └─ 远程：已鉴权 /api/photos/{itemId}/{index}
```

要求：

- WebDAV 新增二进制流式下载能力，保留现有 JSON `get()`；禁止把图片先转字符串或一次性 base64 塞进 RPC。
- 照片远端路径只能由规范引用拼成 `/工地记录/{ref}`，不能沿用事项同步目录
  `/工地记录/待办`，也不能让调用者传完整 URL。
- 已缓存照片始终可读；未缓存照片只有在同步已启用且凭据完整时才联网 GET。
  `dryRunOnly` 只禁止 PUT，不禁止这个只读 GET；同步关闭或配置不全时返回明确 offline/unconfigured 状态。
- 单文件上限 50 MiB，下载过程中计数并可中止；同一引用并发请求合并，跨引用并发上限 3。
- 缓存写同目录 `.partial` 后原子改名；引用文件名不可被响应头覆盖。
- 至少识别 JPEG / PNG / WebP；未知或损坏内容返回 `UNSUPPORTED_IMAGE`，不落正式缓存。
- 本机 `photo://` 保留两道路径守卫；已有缓存直接读，缺缓存时调用 `PhotoCacheService`。
- 远程照片 endpoint 必须复用现有 session、来源、Host 守卫；URL 只收 `itemId + index`，服务端从数据库取引用，不接受 raw path。
- renderer 引入统一 `PhotoThumb/PhotoImage` 状态：loading、ready、offline、missing、unsupported、retry；正式构建不得再 import `PHOTO_TINTS` 作为生产照片。
- 列表缩略图使用 lazy loading，不能打开应用就并发拉完全部原图；正文列表失败不受照片失败影响。
- 19 条 `附件/历史/...` 引用不符合远程命名空间：保留数据库引用，显示“历史附件，仅有引用，未找到原文件”，不反复请求、不擅自删除或改写。
- 本机多选导出：参数只收 `itemId + indices`，先确保缓存，再由 main 选择目录并复制；返回逐张成功/失败。
- 远程查看和当前图片下载走已鉴权 endpoint；多选时浏览器逐张同源下载并报告部分失败，不新增原生依赖或手写不受测试保护的 ZIP 实现。

---

## 四、Luna 实施顺序

### 任务 A · 建回归基线

只加测试，不改行为：

1. 桌面复现：第一轮 1 个下行事件，第二轮手机未拉取时变 0，pending 也为 0。
2. 桌面复现：`+08:00` 已到提醒查不到。
3. 桌面复现：清 due/remind/repeat 为 NO_CHANGE，priority normal 为 INTERNAL。
4. 桌面复现：同值戳 300 未保存，旧异值戳 200 倒灌；手机撤销闭环残留三字段。
5. renderer/主进程测试复现：DB open failure 后出现空列表、close 被隐藏。
6. UI/服务测试复现：备份状态为硬编码；照片正式后端只得到占位块。

测试必须先红。若测试一开始就绿，说明复现路径不对，先查原因。

同时建立 renderer 测试脚本：保留现有 `node --test` core 套件，新增 Vitest 套件，
再让顶层 `npm test` 串起两者。测试依赖只能放 devDependencies。

### 任务 B · R0 手机 ACK 能力（先手机仓）

预计修改点：

- `ItemPoolSyncCodec.kt`：capability、`delivery_id`、`acked_delivery_id`。
- `ItemPoolSyncRuntime.kt`：三态 apply result、ACK 持久化、重复 delivery 处理、ACK 触发 dirty。
- `SettingsRepository.kt` / `AppContainer.kt`：生产 ACK store 接线。
- 对应 codec/runtime/settings 测试和双端金标 fixture。

必须先做到：新版手机能读取旧下行；收到带 delivery ID 的完整批次后 durable ACK；ACK 上行失败后能重发。

### 任务 C · R0 桌面 pending delivery（再桌面仓）

预计修改点：

- `core/src/sync/protocol.ts`：能力与 ACK 解析。
- `core/src/sync/export.ts`：只组装事件，不提前投递；merged 本地结清。
- `core/src/sync/engine.ts`：pending 状态机、ACK 事务、无事件不 PUT。
- `main/src/sync-scheduler.ts` / `sync-settings.ts`：能力状态、写闸、诊断状态。
- `core/src/rpc.ts` / 设置页 / 托盘：显示“等待手机确认”与“手机版本不支持可靠下行”。
- fake WebDAV、重启恢复、乱序 ACK、双仓 fixture 测试。

完成后把 `delivered` 的注释、设计文档和测试名全部改成“手机已确认”，不得留下“PUT 成功即 delivered”的旧叙述。

### 任务 D · R2 清除语义与 priority 编码

按 §3.6 实施，覆盖本机 IPC 与远程 HTTP JSON 两条 transport。验收不是只看 domain 单测，必须从 RPC 发真实 `null`。

### 任务 E · R1 提醒 instant

按 §3.5 实施。先修纯解析与查询，再接 RPC/ingest/renderer 规范化。
不要用机器本地 `new Date(y,m,d,h,m)` 解释无 offset 的手机时间或 `datetime-local` 输入。

### 任务 F · R5 LWW 与闭环字段

按 §3.9 实施。四个 register 分别测试，不要抽象成一个“通用 LWW”后只覆盖其中一个。

### 任务 G · R4 启动失败树

按 §3.8 实施，并顺手消除 `App.tsx` 因启动早退产生的 Hook 顺序 lint 错误；不要求本任务清理无关旧脚本 lint。

### 任务 H · R3 生产备份与真实设置状态

预计新增：

- core backup service（路径、互斥、partial、verify、retention）。
- main backup scheduler 与 local-only shell facade。
- `backup.status` / `backup.run` 或等价窄契约。
- 设置页真实数据目录、真实条数/大小、最近自动/手动备份和错误状态。

“重新导入”“从备份恢复”本批不实现：按钮必须移除或明确禁用并写“尚未实现”，不能继续表现成可点击操作。
同时提供真实的“打开备份目录”，并在文档中写明手工恢复必须先退出应用、保留当前库，
但 Luna 不执行覆盖恢复。

### 任务 I · R6 照片链路

顺序固定：

1. binary WebDAV + PhotoCacheService 单测；
2. 本机 `photo://` 真图和错误态；
3. 远程鉴权 endpoint；
4. renderer 缩略图、查看器、重试；
5. 本机/远程导出；
6. 19 条历史引用状态。

不要先把色块换成 `<img>` 再补下载器；那只会把“假成功”换成大量 404。

### 任务 J · 文档与最终联调

同步回写：

- 桌面 `docs/architecture/00-总体规划.md`、`docs/architecture/01-架构-进程分工与传输壳.md`。
- 上位契约 `D:\CCSwitch\claude\site-windows-r2\设计\契约\03-同步协议（现行）.md`。
- 手机 `设计文档.md` 的事项池同步章节和验收清单。
- 两仓金标 fixture；不能只改测试断言而不更新协议说明。

---

## 五、必须具备的自动化验收

### 5.1 R0 桌面测试矩阵

- 首次 PUT 后 outbox 仍 `delivered=0`。
- 未收到 ACK 的第二轮 PUT 与第一轮 `delivery_id`、events、payload 字节语义一致，绝不变空。
- 重启新 engine/scheduler 后从 meta 恢复同一 delivery。
- PUT 失败、超时、进程在 PUT 前后退出都不丢 pending。
- 匹配 ACK 才能事务性结清；错 ACK、旧 ACK、缺 ACK 均不结清。
- ACK 事务中任一步失败，pending 和全部 row 状态回滚。
- pending 期间产生的新事件保持未投递，ACK 后进入下一批。
- 只有 merged 行可在远程 ACK 前本地结清；gated 行保持 pending。
- peer 无 `downlink_ack_v1` 时真实模式 0 PUT；dry-run 仍能报告本该发送内容。
- 空队列不 PUT 空下行。

### 5.2 R0 手机测试矩阵

- 旧下行无 delivery ID：兼容应用，不 ACK。
- 新 delivery 全部 applied：持久 ACK + dirty。
- 全部为幂等 no-op：仍 ACK。
- 部分 applied 后进程中止：重放收敛并 ACK。
- 任一 rejected/malformed：不 ACK，本轮 PARTIAL。
- ACK 上行失败、应用重启、再次拉同一 delivery：业务不重复，ACK 重新进入上行。
- 上行始终声明 capability，并在存在 ACK 时输出准确 `acked_delivery_id`。

### 5.3 R0 双仓端到端

用同一份 fixture 完成：

```text
PC 造 delivery
→ 手机 codec 解析并 runtime 应用
→ 手机造带 ACK 的上行
→ PC ingest/engine 消费 ACK
→ outbox delivered=1、pending 消失
```

再跑一次同样的下行，手机业务库 hash 不变，但 ACK 仍可重发。

### 5.4 R1 提醒测试

至少覆盖：

- `Z`、`+08:00`、`-08:00` 指向同一 instant 时结果相同。
- 已到 1 分钟会弹，未来 1 分钟不弹。
- 无 offset 分钟格式按 `+08:00`，与机器时区无关。
- 夏令时地区机器运行不改变业务结果。
- 一天 grace 的上下边界。
- 旧 raw remind_at 与新 UTC remind_at 都能去重。
- 非法日期/时刻经 RPC 和 ingest 都被拒，数据库不写半条。

### 5.5 R2 清除与 priority 测试

- IPC/HTTP 两条链均验证 `null` 清 due/remind/repeat。
- 清 due/remind 后 value 为 NULL、版本戳严格增加、下行 presence 表达为显式清空。
- 清 repeat 不产生同步事件。
- priority `high → normal → high` 单条和 batch 均成功；DB 中 normal 恒为 NULL。
- 缺键保持原值；`priority:null`、错误枚举、非法日期仍 BAD_PARAMS。

### 5.6 R3 备份测试

- 活跃 WAL 下备份可打开且 `integrity_check=ok`。
- backup API 失败、验证失败、rename 失败均不留下正式假备份。
- 自动目录只保留最近 14 份，手动目录不被自动清理。
- 文件名碰撞不覆盖旧备份。
- 并发点击只运行一次。
- 跨北京日界触发一次，不因多次 focus 重复。
- 设置页路径、条数、大小、最近成功时间全部来自 main；不存在时如实显示。

### 5.7 R4 启动失败测试

- schema 不匹配、损坏库、权限拒绝分别进入持久错误页。
- 错误页不调用 `items.list`，不显示业务空状态，不允许 mutation。
- “打开数据目录/报告”只打开 main 预定路径，renderer 不能传任意路径。
- 没有 tray 时关闭窗口后进程退出。
- 正常启动仍保持关闭到托盘。
- 窗口隐藏后 second-instance 能重新显示。

### 5.8 R5 LWW 测试

- 本地值 A@100，远端 A@300 后本地戳为 300；随后 B@200 不能覆盖。
- status、due、remind 各自独立覆盖上述序列。
- photos 缺键仍是无断言，但 text/photos register 的新戳按协议推进。
- 远端非终态胜出时三个闭环字段全 NULL。
- 本地 DONE→OPEN / DONE→FOLLOW_UP 同样清三个字段。
- 等戳和旧戳不改变值、不倒退戳。

### 5.9 R6 照片测试

- 合法引用成功下载、命中缓存不二次 GET。
- 反斜杠、`..`、协议头、错日期、错记录目录、解析后越根全部拒绝。
- 超 50 MiB、中断、半截响应、非图片、rename 失败只留明确错误，不留正式缓存。
- 同引用并发只发一个 GET；全局并发不超过 3。
- 本机协议返回真实图片字节与正确 MIME。
- 远程未登录 401；登录后只能按已有 itemId/index 读，不能传路径穿越。
- UI loading/offline/missing/retry 可见，事项正文不被照片失败阻塞。
- 19 条历史引用不触发 WebDAV GET。
- 导出逐张报告成功/失败，文件名不接受远端注入。

---

## 六、全量门禁与人工验收

### 6.1 桌面仓

最终至少运行并记录退出码：

```powershell
npm run typecheck
npm test
npm run build
npm run lint
```

当前 lint 有既有错误。Luna 必须保存开工前基线，最终做到：

- 本批触及文件没有新 error；
- `App.tsx` 条件 Hook 错误随 StartupGate 重构消失；
- 无关旧脚本 error 若未修，必须如实列出，不能声称 lint 通过。

另需运行 fake WebDAV 的 R0 双轮/ACK 回归、临时库 backup 独立打开与完整性复核、打包态照片协议 smoke。

### 6.2 手机仓

使用纯 ASCII Gradle 用户目录，至少运行：

```powershell
$env:GRADLE_USER_HOME='D:\CCSwitch\gradle-home-ascii'
.\gradlew.bat :app:testDebugUnitTest --rerun-tasks
.\gradlew.bat :app:lintDebug --rerun-tasks
.\gradlew.bat :app:assembleDebug --rerun-tasks
```

不运行真实 Pan123 smoke，不安装生产手机。真机/模拟器只做本地 fixture 重放时，必须使用测试账号与废弃目录。

### 6.3 人工验收场景

1. PC 新建、改截止、撤销闭环、删除各一条；手机离线 30 分钟后再同步，四类变化全部到达。
2. PC 在等待 ACK 时连续重启两次，手机最终仍只得到一次语义效果。
3. 设置 `09:00+08:00` 提醒，在太平洋时区 Windows 上按同一 instant 弹出。
4. 截止、提醒、重复和高优先级逐一设置再清除，重启后仍是清除状态。
5. 人为指向 schema 错误的临时库，界面明确报错，关闭后进程退出。
6. 自动备份生成后，用独立只读连接打开，条数与时间线可读；连续制造 16 天文件，只清最旧两份自动备份。
7. 正常云端照片、本地缓存命中、断网未缓存、19 条历史引用四种状态逐一目验。

---

## 七、明确不接受的“伪修复”

- 把 PC 同步间隔从 2 分钟改成 20 分钟。
- PUT 成功后延迟若干分钟再标 delivered。
- 保留最近 N 个事件但没有手机 ACK。
- 遇到旧手机仍按旧逻辑真写，只在日志里警告。
- 清字段改成空串但不抬版本戳。
- 放宽 schema CHECK 让数据库存 `'normal'` 两种表示。
- 把所有提醒字符串先截前 19 位比较。
- DB 打不开时返回 `[]` 或自动新建空库。
- 继续显示“每日备份已开启”，但只运行 selfcheck probe。
- 照片 404 时退回渐变色块且不告诉用户。
- 直接复制 WAL 活库、把 `data.db` 放云盘或把照片 base64 塞进 items JSON。
- 为远程多图导出引入原生压缩 addon，或手写无测试 ZIP 后声称完成。

---

## 八、Luna 交付格式

最终答复必须按下面顺序：

1. **完成状态**：R0–R6 逐项写完成/未完成，不得合并一句“已完成”。
2. **两仓改动**：分别列桌面、手机的文件和行为。
3. **协议变化**：给出 capability、delivery、ACK 的最终 JSON 示例。
4. **数据安全**：说明 pending、backup、partial 文件和失败回滚如何工作。
5. **验证证据**：每条命令、退出码、测试数量；人工项列已做/未做。
6. **剩余风险**：真实云盘、真机、历史照片等未验证项。
7. **工作区状态**：两仓 `git status --short`，明确无关文件未动。

做不完时必须停在一个可运行、可回滚的边界，并明确下一步；不得把红线删掉、把按钮隐藏或把测试跳过来制造“完成”。

---

## 九、需求追踪矩阵

| 审查发现 | 设计章节 | 实施任务 | 核心验收 |
| --- | --- | --- | --- |
| 下行 1→0 丢事件 | §3.1–3.4 | B/C | §5.1–5.3 |
| offset 提醒错时 | §3.5 | E | §5.4 |
| 清除失败 / normal INTERNAL | §3.6 | D | §5.5 |
| 假备份 / 假路径 | §3.7 | H | §5.6 |
| DB 失败伪装空库 | §3.8 | G | §5.7 |
| LWW 倒灌 / 闭环残留 | §3.9 | F | §5.8 |
| 照片占位 | §3.10 | I | §5.9 |

当且仅当本表七行全部有实现证据和验收结果，本批才能标为完成。

---

## 十、作者交叉检查记录

2026-08-25，作者在初稿后按“范围完整性、跨端一致性、失败安全、可执行性、验收闭环”五个维度重新通读并做结构检查：

- **范围完整性**：审查报告的 1 个 P0 + 6 个 P1 均有唯一 R0–R6、实施任务和自动化验收，追踪矩阵 7/7 闭合。
- **跨端一致性**：确认 R0 不能单仓修；补了旧任务单红线的唯一授权例外、手机先行的 capability 握手和双仓 fixture 往返。
- **失败安全**：pending 在 PUT 前持久化、ACK 才 delivered；backup 先 partial 后验证改名；DB 失败不进业务树；照片失败不影响事项正文。
- **可执行性**：补齐 dry-run 稳定 ID、renderer 提醒时区、备份重试/恢复边界、开发 mock 启动路径、照片远端根路径与联网条件。
- **验收闭环**：授权 renderer 测试栈并把它并入 `npm test/build`；桌面、手机、双仓和人工验收均有明确出口。
- **结构检查**：Markdown code fence 成对，R0–R6、任务 A–J、关键 wire/meta 名称与修订记录均存在；未发现未决 `TODO/TBD`。

仍有一个实施前置而非设计缺口：桌面仓当前无 Git `HEAD`。因此本文件可以交给 Luna 阅读，
但在用户或上层 agent 建立可回滚基线前，Luna 必须按 §2.1 停在只读预检，不得开始源码修改。

本记录只证明设计文档已交叉检查，**不代表 R0–R6 代码已经实现或通过测试**。

---

## 十一、修订记录

| 版本 | 日期 | 改动 |
| --- | --- | --- |
| r1 | 2026-08-25 | 建单：覆盖审查报告 P0/P1 七项；P0 定为双仓 durable ACK；提醒采用兼容解析避免存量数据迁移；明确备份、启动失败、LWW、照片链路与 Luna 交付门禁 |
| r2 | 2026-08-25 | 作者交叉检查修订：明确旧“线格式不动”红线的唯一例外与发布握手；dry-run delivery 改稳定 hash；补 renderer 时区、非法提醒诊断、备份重试/恢复边界、mock 启动路径、照片根路径与联网条件；授权并强制新增 renderer 测试门禁 |
