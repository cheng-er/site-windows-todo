/* 领域类型 —— 跨进程契约的事实源
 *
 * 从 `app/src/types.ts` 迁来。之前那份在 renderer 里，main 反过来依赖 renderer 是倒的
 * （`设计\01-架构` §2.3）。现在 app 与 main 都从这里 import。
 *
 * 命名跟着 `设计\契约\item-pool-contract.json` 的常量走——协议锁死的字段不改名，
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

/** 归属：'work' 工程 / 'daily' 日常。电脑本地字段，不同步（schema v2 起）。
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
export type SyncEvent = 'create' | 'due' | 'close' | 'status' | 'promote' | 'remind' | 'delete'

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

  // ── 待办专有 ──
  steps?: Step[]
  repeat?: RepeatRule

  // ── 闭环（走同步）──
  result?: string
  closedAtMs?: number
  closedBy?: string

  // ── 电脑本地，不同步 ──
  priority?: Priority
  tags: string[]
  /** 加进「我的一天」的那一天；次日自动失效 */
  myDayDate?: string
  /** 归属：工程 / 日常。本批只读，创建与修改都还不开放选择。 */
  domain: ItemDomain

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

/* ── 找回页搜索（P1 批次 5）───────────────────────────────────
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
