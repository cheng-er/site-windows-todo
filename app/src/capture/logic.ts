/* 随手记小窗的纯逻辑（P1 批次 7）
 *
 * 界面（CaptureApp.tsx）只管画和接键；「识别成什么、改了字段怎么联动、
 * 存什么、恢复什么」都在这里，纯函数、可测。
 *
 * 识别本身**直接用** core/src/capture/parse.ts 的 parseCapture，这里一个规则都不另写——
 * 只把它的草稿翻成界面上的一行，再翻成 items.createDrafts 的参数。
 */

import { parseCapture, captureReminderPlan } from '@core/capture/parse.ts'
import type { CaptureDuplicate, AiCaptureDraft } from '@core/capture/ai.ts'
import { typeForSide, typesForSide } from '@core/domain/item-types.ts'
import {
  businessDateTimeParts, businessReminderInstant, parseReminderInstant, todayKey,
} from '@core/domain/date.ts'
import type {
  CanonicalType, CaptureDraftInput, IssueCategory, ItemDomain,
} from '@core/types.ts'

export type Side = 'work' | 'daily' | 'all'
export type DefaultSide = 'follow' | 'work' | 'daily'

/** 界面上的类型顺序与 Alt+1～3 的键位（任务单 §3.3：待办 / 问题 / 记录） */
export const TYPE_ORDER = typesForSide('all')

/** 能点开改的字段 */
export type RowField = 'type' | 'category' | 'domain' | 'plan' | 'due' | 'remind' | 'date'

/** 小窗里的一条草稿。拿不准的字段在 `why` 里带原因（有原因 = 标黄）。 */
export interface DraftRow {
  original: string
  title: string
  type: CanonicalType
  typeBy: 'user' | 'rule' | 'default'
  typeHint?: string
  category?: IssueCategory
  domain: ItemDomain
  /** 问题一律归工程——锁住 */
  domainLocked: boolean
  domainBy: 'rule' | 'side' | 'user'
  planDate: string | null
  dueAt: string | null
  /** 业务时刻（domain/date.ts 的写法） */
  remindAt: string | null
  /** 记录的日期（只有记录用得上） */
  date: string
  why: Partial<Record<RowField, string>>
  checked: boolean
}

/** 小窗的全部可恢复状态：收起后原样留着，也存进 meta，重启后还在。 */
export interface CaptureState {
  text: string
  type: CanonicalType
  typeManual: boolean
  side: Side
  sideManual: boolean
  phase: 'input' | 'draft'
  /** 草稿。「返回修改」（Esc）回到输入框时**不丢**——原话和识别条件都没变就原样拿回来，改过的字段还在 */
  rows: DraftRow[]
  /** 这批草稿是按什么识别出来的（draftKey）；和眼下的不一样就重新识别 */
  rowsFor: string
  /** 这批草稿的批次 ID（识别出新草稿时生成；返回修改原样拿回时不换）。保存时带上，
   *  main 记下提交过的批次——同一批再来什么都不写（r2 F1）。没草稿时是空串 */
  batchId: string
  ai?: { provider: string; model: string; duplicates: CaptureDuplicate[] }
  /** 跟着这批草稿存盘；只有原话改变才清零。 */
  edited?: boolean
}

export const EMPTY_STATE: CaptureState = {
  text: '', type: 'WORK_TASK', typeManual: false, side: 'work', sideManual: false, phase: 'input', rows: [], rowsFor: '', batchId: '',
}

/** 新批次 ID */
export function newBatchId(): string {
  return `cb-${globalThis.crypto.randomUUID()}`
}

/** 识别的全部输入：原话 + 记到哪边 + 类型（及是否手选）。任何一样变了，旧草稿就不算数。 */
export function draftKey(s: Pick<CaptureState, 'text' | 'side' | 'type' | 'typeManual'>): string {
  return JSON.stringify([s.text.trim(), s.side, s.type, s.typeManual])
}

/** 默认记到：跟着主窗口就取主窗口当前那一边；主窗口在「全部」时交给识别模块。 */
export function initialSide(setting: DefaultSide, mainDomain: Side | undefined): Side {
  if (setting === 'work' || setting === 'daily') return setting
  return mainDomain ?? 'work'
}

/** 业务日与钟点（+08:00，和 core 同一口径） */
function clockOf(nowMs: number): { today: string; now: string } {
  const p = businessDateTimeParts(nowMs)
  return { today: todayKey(nowMs), now: `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}` }
}

export function fromDraft(d: AiCaptureDraft, today: string): DraftRow {
  const why: DraftRow['why'] = {}
  if (d.typeUnsure) why.type = d.typeReason
  if (d.categoryUnsure) why.category = d.categoryReason
  if (d.domainUnsure) why.domain = d.domainReason
  if (d.planDateUnsure) why.plan = d.planDateReason
  if (d.dueUnsure) why.due = d.dueReason
  if (d.remindUnsure) why.remind = d.remindReason
  if (d.dateUnsure) why.date = d.dateReason
  const [h, m] = (d.remind?.time ?? '0:0').split(':').map(Number)
  return normalizeRowDates({
    original: d.original,
    title: d.title,
    type: d.type,
    typeBy: d.typeBy,
    ...(d.typeHint ? { typeHint: d.typeHint } : {}),
    ...(d.category ? { category: d.category } : {}),
    domain: d.domain,
    domainLocked: d.domainLocked,
    domainBy: d.domainBy,
    planDate: d.planDate,
    dueAt: d.due,
    remindAt: d.remind ? businessReminderInstant(d.remind.date, h!, m!) : null,
    date: d.date ?? d.planDate ?? today,
    why,
    checked: true,
  })
}

/** 识别：交给 parseCapture，结果翻成草稿行。 */
export function recognize(
  text: string,
  opts: { side: Side; type: CanonicalType; typeManual: boolean },
  nowMs: number,
): DraftRow[] {
  const c = clockOf(nowMs)
  return parseCapture(text, { ...c, side: opts.side, type: opts.type, typeManual: opts.typeManual })
    .map(d => fromDraft(d, c.today))
}

/** 2026-10-02 日期改版：随手记里的提醒恒跟哪天做，截止独立。 */
export function normalizeRowDates(row: DraftRow): DraftRow {
  const ms = row.remindAt ? parseReminderInstant(row.remindAt) : null
  if (ms === null || row.type === 'WORK_NOTE') return row
  const p = businessDateTimeParts(ms)
  const { planDate, reason } = captureReminderPlan(row.planDate, p.date)
  return { ...row, planDate, remindAt: businessReminderInstant(planDate, p.hour, p.minute),
    why: reason ? { ...row.why, plan: reason } : row.why }
}
function followRemind(row: DraftRow, base: string | null): DraftRow {
  if (!base) return { ...row, remindAt: null }
  if (!row.remindAt) return row
  const ms = parseReminderInstant(row.remindAt)
  if (ms === null) return row
  const p = businessDateTimeParts(ms)
  return { ...row, remindAt: businessReminderInstant(base, p.hour, p.minute) }
}

export type RowEdit =
  | { field: 'title'; value: string }
  | { field: 'plan' | 'due' | 'remind'; value: string | null }
  | { field: 'date'; value: string }
  | { field: 'domain'; value: ItemDomain }
  | { field: 'category'; value: IssueCategory }
  | { field: 'checked'; value: boolean }

/** 改一个字段。改过的字段不再算拿不准（去掉原因）。 */
export function editRow(row: DraftRow, e: RowEdit): DraftRow {
  const drop = (k: keyof DraftRow['why']): DraftRow['why'] => {
    const why = { ...row.why }
    delete why[k]
    return why
  }
  switch (e.field) {
    case 'title': return { ...row, title: e.value }
    case 'checked': return { ...row, checked: e.value }
    case 'category': return { ...row, category: e.value, why: drop('category') }
    case 'domain':
      /* 问题一律归工程：锁着的改不动 */
      if (row.domainLocked) return row
      return { ...row, domain: e.value, domainBy: 'user', why: drop('domain') }
    case 'date': return { ...row, date: e.value, why: drop('date') }
    case 'remind':
      return normalizeRowDates({ ...row, remindAt: e.value, why: drop('remind') })
    case 'plan': {
      const next = { ...row, planDate: e.value, why: drop('plan') }
      return followRemind(next, e.value)
    }
    case 'due': return { ...row, dueAt: e.value, why: drop('due') }
  }
}

/** 改类型。选了问题：锁工程、分类默认用识别出的（识别模块按原话再判一次）。 */
export function retype(row: DraftRow, type: CanonicalType, nowMs: number, side: Side = 'all'): DraftRow {
  if (!typesForSide(side).includes(type)) return row
  const why = { ...row.why }
  delete why.type
  if (type === 'SITE_ISSUE') {
    let category = row.category
    if (!category) {
      const d = parseCapture(row.original, { ...clockOf(nowMs), side: 'work', type, typeManual: true })[0]
      category = d?.category ?? '质量'
      if (d?.categoryUnsure) why.category = d.categoryReason
    }
    delete why.domain
    return { ...row, type, typeBy: 'user', typeHint: undefined, category, domain: 'work', domainLocked: true, domainBy: 'rule', why }
  }
  delete why.category
  const { category: _drop, ...rest } = row
  void _drop
  return {
    ...rest, type, typeBy: 'user', typeHint: undefined, domainLocked: false,
    date: type === 'WORK_NOTE' ? (row.planDate ?? row.date) : row.date,
    why,
  }
}

/** 草稿行 → items.createDrafts 的一条。记录只带日期（主窗口里记录没有安排日/截止/提醒）。 */
export function toDraftInput(row: DraftRow): CaptureDraftInput {
  const text = row.title.trim() || row.original
  if (row.type === 'WORK_NOTE') return { type: row.type, text, domain: row.domain, businessDate: row.date }
  return {
    type: row.type,
    text,
    ...(row.type === 'SITE_ISSUE' && row.category ? { category: row.category } : {}),
    domain: row.type === 'SITE_ISSUE' ? 'work' : row.domain,
    planDate: row.planDate,
    dueAt: row.dueAt,
    remindAt: row.remindAt,
  }
}

/* ── 录制 ─────────────────────────────────────────────────── */

export interface KeyLike {
  code: string
  key: string
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
}

/** 按键 → 组合键写法（'Ctrl+Alt+Space'）。只按了修饰键或别的键时返回 null（还没录完）。
 *  合不合格由 core 的 captureShortcutProblem 一处判断。
 *  平时按物理键位（code）认；code 是空的时候按 key 认——实机上别的软件的系统热键
 *  吞掉「按下」、只放过「松开」时，那一下松开就是这样（code 空、key 是 'y'）。 */
export function comboFromKey(e: KeyLike): string | null {
  let key: string | null = null
  const c = e.code
  if (/^Key[A-Z]$/.test(c)) key = c.slice(3)
  else if (/^Digit[0-9]$/.test(c)) key = c.slice(5)
  else if (/^F(?:[1-9]|1[0-9]|2[0-4])$/.test(c)) key = c
  else if (c === 'Space') key = 'Space'
  else if (!c) {
    const k = e.key
    if (/^[a-zA-Z0-9]$/.test(k)) key = k.toUpperCase()
    else if (/^F(?:[1-9]|1[0-9]|2[0-4])$/.test(k)) key = k
    else if (k === ' ') key = 'Space'
  }
  if (!key || e.metaKey) return null
  const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean)
  return [...mods, key].join('+')
}

/* ── 存盘与恢复 ─────────────────────────────────────────────── */

const STATE_VERSION = 1

export function serializeState(s: CaptureState): string {
  return JSON.stringify({ v: STATE_VERSION, ...s })
}

const TYPES = new Set<string>(typesForSide('all'))
const isStr = (v: unknown): v is string => typeof v === 'string'
const isStrOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string'

function validRow(r: unknown): r is DraftRow {
  if (!r || typeof r !== 'object') return false
  const o = r as Record<string, unknown>
  return isStr(o['original']) && isStr(o['title']) && TYPES.has(o['type'] as string)
    && (o['domain'] === 'work' || o['domain'] === 'daily') && typeof o['domainLocked'] === 'boolean'
    && isStrOrNull(o['planDate']) && isStrOrNull(o['dueAt']) && isStrOrNull(o['remindAt'])
    && isStr(o['date']) && typeof o['checked'] === 'boolean'
    && !!o['why'] && typeof o['why'] === 'object'
}

/** 从 meta 里拿回来的串 → 状态。任何一处不对就整个不要（回 null），不拿半截数据去画界面。 */
export function restoreState(raw: string | null | undefined): CaptureState | null {
  if (!raw) return null
  let o: Record<string, unknown>
  try {
    const v: unknown = JSON.parse(raw)
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null
    o = v as Record<string, unknown>
  } catch {
    return null
  }
  if (o['v'] !== STATE_VERSION) return null
  const side = o['side']
  const phase = o['phase']
  const rows = o['rows']
  if (!isStr(o['text']) || !TYPES.has(o['type'] as string) || typeof o['typeManual'] !== 'boolean'
    || (side !== 'work' && side !== 'daily' && side !== 'all') || typeof o['sideManual'] !== 'boolean'
    || (phase !== 'input' && phase !== 'draft') || !Array.isArray(rows) || !rows.every(validRow)) {
    return null
  }
  return stateForSide({
    text: o['text'], type: o['type'] as CanonicalType, typeManual: o['typeManual'],
    side, sideManual: o['sideManual'], phase: rows.length ? phase : 'input', rows: rows.map(normalizeRowDates),
    rowsFor: isStr(o['rowsFor']) ? o['rowsFor'] : '',
    /* 旧存盘没有批次：有草稿就补一个新的，保存照样能拦重复 */
    batchId: isStr(o['batchId']) && o['batchId'] ? o['batchId'] : rows.length ? newBatchId() : '',
    ...(validAi(o['ai'], rows.length) ? { ai: o['ai'] } : {}),
    ...(o['edited'] === true ? { edited: true } : {}),
  }, side)
}

/** 切边、跟随主窗口和恢复存盘共用；保留用户修改、时间字段、勾选与批次。 */
export function stateForSide(state: CaptureState, side: Side): CaptureState {
  const type = typeForSide(state.type, side).type
  const rows = state.rows.map(row => {
    const normalized = typeForSide(row.type, side === 'daily' ? side : row.domain)
    if (normalized.type === row.type) return row
    const { category: _category, ...rest } = row
    void _category
    const why = { ...row.why }
    delete why.category
    delete why.domain
    return { ...rest, ...normalized, typeBy: 'default' as const, domain: 'daily' as const,
      domainLocked: false, domainBy: 'side' as const, why }
  })
  return { ...state, side, type, rows,
    rowsFor: state.rowsFor === draftKey(state) ? draftKey({ ...state, side, type }) : state.rowsFor }
}

function validAi(v: unknown, count: number): v is NonNullable<CaptureState['ai']> {
  if (!v || typeof v !== 'object') return false
  const a = v as NonNullable<CaptureState['ai']>
  return isStr(a.provider) && !!a.provider && isStr(a.model) && !!a.model && Array.isArray(a.duplicates)
    && a.duplicates.every(d => d && Number.isInteger(d.draftIndex) && d.draftIndex >= 0 && d.draftIndex < count
      && (d.kind === 'batch' ? Number.isInteger(d.earlierIndex) && d.earlierIndex >= 0 && d.earlierIndex < d.draftIndex
        : d.kind === 'existing' && isStr(d.itemId) && isStr(d.title)))
}

/** 多个字段可重复携带同一原因；按句拆开后保持顺序去重。 */
export function uniqueReasons(values: (string | undefined)[]): string {
  return [...new Set(values.flatMap(v => v?.split('；').map(s => s.trim()).filter(Boolean) ?? []))].join('；')
}

/** 草稿合并：前条已有值优先，只补空格；删除后同步重排查重索引。 */
export function mergeDraftRows(state: CaptureState, earlier: number, later: number): CaptureState {
  const first = state.rows[earlier], second = state.rows[later]
  if (!first || !second || earlier >= later) return state
  const merged = { ...first, why: { ...first.why }, original: `${first.original}\n${second.original}` }
  if (!merged.title.trim() && second.title.trim()) merged.title = second.title
  for (const [field, reason] of [['category', 'category'], ['planDate', 'plan'], ['dueAt', 'due'], ['remindAt', 'remind'], ['date', 'date']] as const) {
    if (!merged[field] && second[field]) {
      Object.assign(merged, { [field]: second[field] })
      delete merged.why[reason]
      if (second.why[reason]) merged.why[reason] = second.why[reason]
    }
  }
  const rows = state.rows.filter((_, i) => i !== later).map((r, i) => i === earlier ? normalizeRowDates(merged) : r)
  const index = (i: number): number => i === later ? earlier : i > later ? i - 1 : i
  const duplicates = state.ai?.duplicates.flatMap<CaptureDuplicate>(d => {
    if (d.kind === 'existing') return [{ ...d, draftIndex: index(d.draftIndex) }]
    const draftIndex = index(d.draftIndex), earlierIndex = index(d.earlierIndex)
    return draftIndex === earlierIndex ? [] : [{ ...d, draftIndex: Math.max(draftIndex, earlierIndex), earlierIndex: Math.min(draftIndex, earlierIndex) }]
  }) ?? []
  return { ...state, rows, ...(state.ai ? { ai: { ...state.ai, duplicates } } : {}) }
}

/** 随手记当前是记下来，还是问。不进可恢复状态，避免问题被存成原话。 */
export type CaptureMode = 'write' | 'ask'

/** 输入框上的普通 Tab 才在写/问之间切换。组词、修饰键、按钮和截图读取都不切换。 */
export function tabSwitchesCaptureMode(input: {
  key: string
  shiftKey: boolean
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  composing: boolean
  target: 'field' | 'button' | 'other'
  reading: boolean
}): boolean {
  if (input.composing) return false
  if (input.key !== 'Tab' || input.shiftKey || input.altKey || input.ctrlKey || input.metaKey) return false
  if (input.target !== 'field') return false
  if (input.reading) return false
  return true
}

/** 输入框上的 Enter。组词忽略；Shift 换行；问提交，写识别。 */
export function fieldEnterAction(input: {
  key: string
  shiftKey: boolean
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  composing: boolean
  target: 'field' | 'button' | 'other'
  reading: boolean
  mode: CaptureMode
}): 'ignore' | 'recognize' | 'ask' | 'newline' {
  if (input.composing) return 'ignore'
  if (input.key !== 'Enter') return 'ignore'
  if (input.target !== 'field' || input.reading || input.altKey || input.ctrlKey || input.metaKey) return 'ignore'
  if (input.shiftKey) return 'newline'
  return input.mode === 'ask' ? 'ask' : 'recognize'
}

/** 问模式和问答进行中不提供截图：截图会把识别结果写进原话。 */
export function shotControl(mode: CaptureMode, asking: boolean, available: boolean): 'hidden' | 'shown' {
  if (!available || mode === 'ask' || asking) return 'hidden'
  return 'shown'
}

export function canSwitchToAsk(reading: boolean): boolean {
  return !reading
}
