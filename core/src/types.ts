/* 领域类型 —— 跨进程契约的事实源
 *
 * 从 `app/src/types.ts` 迁来。之前那份在 renderer 里，main 反过来依赖 renderer 是倒的
 * （`docs/architecture/01-架构-进程分工与传输壳.md` §2.3）。现在 app 与 main 都从这里 import。
 *
 * 命名跟着 `site-windows-r2\设计\契约\item-pool-contract.json` 的常量走——协议锁死的字段不改名，
 * 免得接同步时还要翻译一层。
 */

/** 三类型（CR-099 永久定版，不增减） */
export type CanonicalType = 'SITE_ISSUE' | 'WORK_TASK' | 'WORK_NOTE'

/** 三状态（CR-099 永久定版）。终态只有 DONE。 */
export type CanonicalStatus = 'OPEN' | 'FOLLOW_UP' | 'DONE'

/** 问题分类：SITE_ISSUE 必填，其余两类恒空。走同步。 */
export type IssueCategory = '安全' | '质量' | '进度' | '协调'

/** 严重度：电脑本地字段，不同步 */
export type Severity = 'high' | 'mid' | 'low'

/** 优先级：电脑本地字段，不同步 */
export type Priority = 'high' | 'normal'

/** 归属：'work' 工程 / 'daily' 日常。同步 v2 使用独立版本与 domain 出箱事件。
 *  问题（SITE_ISSUE）一律是 'work'，库里的列级 CHECK 兜底。 */
export type ItemDomain = 'work' | 'daily'

/** 重复规则：规则本身不同步，但它推进出的 due 会作为 due 事件下行 */
export type RepeatRule =
  | { kind: 'daily' }
  | { kind: 'weekly' }
  | { kind: 'monthly' }
  | { kind: 'yearly' }
  | { kind: 'custom'; everyDays: number }

export interface Step {
  id: string
  text: string
  done: boolean
}

/** 时间线动作。**必须与 `core/schema/001-init.sql` 的 timeline.action 注释一致。**
 *  原型漏了 'remind'（schema 认这个值），2026-08-22 补上；
 *  'delay' 是 P1 批次 4 阶段 B 的延期记录（本地审计，不同步）。 */
export type TimelineAction = 'create' | 'status' | 'note' | 'append_photo' | 'due' | 'remind' | 'delay'

export interface TimelineEntry {
  id: string
  atMs: number
  action: TimelineAction
  content: string
}

/** 上行事件类型（协议 1.1） */
export type SyncEvent = 'create' | 'due' | 'close' | 'status' | 'promote' | 'remind' | 'delete' | 'domain' | 'my_day'

export interface Item {
  id: string
  type: CanonicalType
  status: CanonicalStatus
  text: string

  /** YYYY-MM-DD，业务日期 */
  businessDate: string
  /** 'pc' | 'sj' */
  createdBy: string
  createdAtMs: number
  updatedAtMs: number
  /** 本机展示/排序用的更新时间，由既有审计与字段版本推导；不落列、不同步。 */
  localUpdatedAtMs?: number
  /** 本机 RPC 读取 DONE 时附带的条件撤销令牌；不落库、不参与同步或文件导出。 */
  doneToken?: DoneToken

  /* ── 版本戳：三个，各管各的 ───────────────────────────────────
   * 协议做字段级 LWW，每个可独立变更的同步字段都有自己的版本戳。
   * **改哪个字段就抬哪个戳**，别一起动，也别一起不动。
   *
   * 典型错法（原型犯过）：重复规则推进 dueAt 却不抬 dueUpdatedAtMs——
   * 手机端一个旧 due 值就能在 LWW 里赢过这次推进，现象是「日期偶尔自己变回来」。 */

  /** 生命周期版本，独立于 updatedAtMs。内容编辑不得抬升它。 */
  statusUpdatedAtMs: number
  /** YYYY-MM-DD */
  dueAt?: string
  dueUpdatedAtMs?: number
  /** ISO8601 */
  remindAt?: string
  remindUpdatedAtMs?: number

  photos: string[]
  note?: string

  // ── 问题专有（category 走同步，severity 不走）──
  category?: IssueCategory
  severity?: Severity

  // ── 所有可完成事项（仅电脑端）──
  steps?: Step[]

  // ── 待办专有 ──
  repeat?: RepeatRule

  // ── 闭环（走同步）──
  result?: string
  closedAtMs?: number
  closedBy?: string

  // ── 电脑本地，不同步 ──
  priority?: Priority
  /** 手动标的「紧急」（schema v4）。四象限里截止日之外的另一条紧急来源；
   *  不改截止日、不抬任何同步戳、不进发件箱，手机端也收不到。 */
  manualUrgent: boolean
  tags: string[]
  // ── 同步 v2：归属、安排日各有独立版本与出箱事件 ──
  /** 安排日：同步 v2 用 my_day 事件下行；加到今天的标记次日自动失效 */
  myDayDate?: string
  /** 归属：工程 / 日常。创建和修改遵循领域规则，按独立版本同步。 */
  domain: ItemDomain
  domainUpdatedAtMs?: number
  domainUpdatedBy?: 'pc' | 'sj'
  domainAsserted?: number
  myDayUpdatedAtMs?: number
  myDayUpdatedBy?: 'pc' | 'sj'
  myDayAsserted?: number
  myDayOutboundPaused?: number

  timeline: TimelineEntry[]
}

/* ── 模板（阶段 5）────────────────────────────────────────────
 * 固定检查清单一键建多条。**只留建条目需要的三个字段**——
 * 不存 id / 时间戳 / 时间线，那些下次应用时全是陈的。 */
export interface TemplateRow {
  type: CanonicalType
  text: string
  category?: IssueCategory
}

export interface Template {
  id: string
  name: string
  rows: TemplateRow[]
}

export const TYPE_LABEL: Record<CanonicalType, string> = {
  SITE_ISSUE: '问题',
  WORK_TASK: '待办',
  WORK_NOTE: '记录',
}

export const STATUS_LABEL: Record<CanonicalStatus, string> = {
  OPEN: '未处理',
  FOLLOW_UP: '跟进中',
  DONE: '已闭环',
}

export const SEVERITY_LABEL: Record<Severity, string> = {
  high: '高', mid: '中', low: '低',
}

export const ISSUE_CATEGORIES: IssueCategory[] = ['安全', '质量', '进度', '协调']
export const CANONICAL_TYPES: CanonicalType[] = ['SITE_ISSUE', 'WORK_TASK', 'WORK_NOTE']
export const CANONICAL_STATUSES: CanonicalStatus[] = ['OPEN', 'FOLLOW_UP', 'DONE']

/** 记录不参与闭环——它没有圆圈，状态在界面上不显示 */
export const closable = (t: CanonicalType): boolean => t !== 'WORK_NOTE'

/* ── 筛选（电脑本地，不同步）───────────────────────────────────
 * 从 `app/src/lib/filter.ts` 迁来。挪进 core 的理由和 Item 一样：
 * 服务端要校验它的形状——存进库的 JSON 若是畸形的，
 * 下次载入时会在 renderer 里炸，而且现场离出错点很远。 */

export interface Filter {
  types?: CanonicalType[]
  statuses?: CanonicalStatus[]
  categories?: IssueCategory[]
  severities?: Severity[]
  priority?: Priority
  /** 'has' 有截止 · 'none' 无截止 · 'overdue' 已逾期 */
  due?: 'has' | 'none' | 'overdue'
  tag?: string
}

export interface SavedFilter {
  id: string
  name: string
  filter: Filter
  sortOrder: number
}

/** 批量操作。**只有这四种**——它们对应界面上那四个按钮，不做通用批量。 */
export type BatchOp = 'status' | 'priority' | 'myDay' | 'delete'

/* ── 搜索页搜索（P1 批次 5）───────────────────────────────────
 * `items.search` 的参数与返回。这条是 local-only：时间线是本地审计数据，
 * 不该从远程（阶段 4 浏览器）翻得到。
 * 口径和 `items.list({search})` 无关——那条只搜标题/备注/标签，
 * 是给远程列表筛选用的旧口径；这条搜五处。 */

/** 命中位置 */
export type SearchField = 'title' | 'step' | 'note' | 'tag' | 'timeline'

/** 一条命中：事项 + 命中在哪个位置 + 命中的那一句 */
export interface SearchHit {
  /** 事项本体；timeline 一律为空数组——每条命中只带片段，不背整条时间线 */
  item: Item
  field: SearchField
  /** 命中句的片段，≤80 字，截断处带 … */
  snippet: string
  /** 时间线命中时给条目的 atMs，meta 行要显示它发生在哪天 */
  atMs?: number
}

/** 时间范围：'all' 不限 · '7d' 近 7 天 · '30d' 近 30 天。
 *  筛的是**命中的位置**的日期——一条近 7 天动过的旧事项照样能命中。 */
export type SearchSince = 'all' | '7d' | '30d'

export interface SearchParams {
  q: string
  /** 'work' | 'daily' | 'all' */
  domain: ItemDomain | 'all'
  types?: CanonicalType[]
  since?: SearchSince
  /** 默认不含已闭环 */
  includeDone?: boolean
}

export interface SearchResult {
  hits: SearchHit[]
  /** 另一边归属的命中**事项**数（同一条多位置命中算一件）；domain='all' 时恒 0 */
  otherCount: number
}

/* ── 随手记（P1 批次 7）────────────────────────────────────────
 * 小窗识别出草稿、用户确认后，勾选的几条经 `items.createDrafts`
 * 在**一个事务**里建好。该方法仅允许本机调用；归属、安排日按同步 v2 的独立版本出箱。 */

/** 一条要保存的草稿。日期一律 YYYY-MM-DD，提醒是业务时刻（见 domain/date.ts）。 */
export interface CaptureDraftInput {
  type: CanonicalType
  text: string
  /** 问题必填；其余两类不传 */
  category?: IssueCategory
  /** 问题只能是 'work'——违反就整批失败，不悄悄改 */
  domain: ItemDomain
  planDate?: string | null
  dueAt?: string | null
  remindAt?: string | null
  /** 记录的日期（业务日）。不传 = 今天 */
  businessDate?: string
}

/** 小窗没保存的字和草稿（不透明 JSON，形状归小窗管）。main 读写它；
 *  **items.createDrafts 在建事项的同一个事务里删掉它**（r2 F1：保存成功 = 暂存已清，不靠界面）。 */
export const META_CAPTURE_STATE = 'capture_state'
/** 已经提交过的草稿批次 ID（JSON 数组，只留最近 CAPTURE_BATCHES_KEEP 个）。同一批再来什么都不写。 */
export const META_CAPTURE_BATCHES = 'capture_batches'
export const CAPTURE_BATCHES_KEEP = 200

/** 首次启动依次试的默认唤起快捷键（任务单 §3.1），用第一个注册成功的。 */
export const CAPTURE_DEFAULT_SHORTCUTS = [
  'Ctrl+Alt+Space', 'Ctrl+Shift+Space', 'Ctrl+Alt+J', 'Ctrl+Alt+K',
] as const

/** 录制时认的普通键：字母、数字、F1～F24、空格。 */
const CAPTURE_KEY = /^(?:[A-Z]|[0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Space)$/
const CAPTURE_MODS = ['Ctrl', 'Alt', 'Shift'] as const

/**
 * 唤起快捷键的格式规矩——**录制界面和 main 注册前共用这一处**。
 * 必须带 Ctrl 或 Alt，再加一个普通键；修饰键按 Ctrl、Alt、Shift 的顺序写，不重复。
 * 合格返回 null，不合格返回给人看的原因。
 */
export function captureShortcutProblem(accel: string): string | null {
  const parts = accel.split('+')
  const key = parts.pop() ?? ''
  if (!CAPTURE_KEY.test(key)) return '要按一个字母、数字、F1～F24 或空格作为最后一个键'
  let last = -1
  for (const m of parts) {
    const i = (CAPTURE_MODS as readonly string[]).indexOf(m)
    if (i <= last) return '组合键写法不对'
    last = i
  }
  if (!parts.includes('Ctrl') && !parts.includes('Alt')) return '必须带 Ctrl 或 Alt，不然打字时会误触发'
  return null
}

/* ── 桌面组件（P4）───────────────────────────────────────────
 * 小组件的本机偏好。存 main 的 meta 表（widget_prefs / widget_shortcut），
 * 只在本机、不进业务库、不同步——形状与随手记的取舍相同。 */

export type WidgetView = 'quad' | 'month'
export type WidgetDomain = 'work' | 'daily' | 'all'

/** 本机开机自启状态；开发态与非 Windows 平台不支持。 */
export interface AutostartView {
  supported: boolean
  on: boolean
  state: 'off' | 'on' | 'stale' | 'disabledBySystem'
  portable: boolean
}

/** 组件自身偏好（meta `widget_prefs` 的 JSON 形状）。 */
export interface WidgetPrefs {
  /** 上次停留在哪个视图 */
  view: WidgetView
  /** 归属筛选。默认工程，同主界面「没存过 = 工程」的取舍 */
  domain: WidgetDomain
  /** 图钉置顶 */
  pinned: boolean
  /** 上次是否开着——启动按它恢复 */
  open: boolean
  /** 整窗不透明度，0.4–1；旧偏好默认 1。 */
  opacity: number
  /** 悬停恢复全不透明，默认 true。 */
  hoverOpaque: boolean
  /** 记住的位置和大小；没有 = 首摆右下角 */
  bounds?: { x: number; y: number; width: number; height: number }
}

/** `widget.configure` 收的补丁——只许动这几个字段。 */
export interface WidgetPrefsPatch {
  view?: WidgetView
  domain?: WidgetDomain
  pinned?: boolean
  open?: boolean
  opacity?: number
  hoverOpaque?: boolean
}

/** `widget.settings` 返回的视图：偏好 + 快捷键现状。 */
export interface WidgetSettingsView extends WidgetPrefsPatch {
  accelerator: string | null
  status: 'ok' | 'all-taken' | 'taken'
  bounds?: { x: number; y: number; width: number; height: number }
}

/** 组件默认快捷键依次试（Ctrl+Alt+N 与随手记默认组都不沾）。 */
export const WIDGET_DEFAULT_SHORTCUTS = ['Ctrl+Alt+D'] as const

/** 一次完成的权威版本；只用于条件撤销，不持久化、不参与同步。 */
export interface DoneToken {
  /** 审计序号能识别同毫秒、回拨时钟以及修改后恢复原值。 */
  localEditId: number
  /** 事项行摘要覆盖共享/独立版本及等戳照片；不在令牌中携带正文、备注。 */
  itemVersion: string
}

export interface UndoDoneResult {
  outcome: 'restored' | 'conflict'
  item?: Item
  revision: number
}
