/* 待办表格的本机偏好（1.6 · 段 1 / 段 2）
 *
 * 只存这台电脑的 ui-state.json，不同步。形状按视图分桶：
 *   table.WORK_TASK = { hidden, widths, sort, group }
 *   table.today    = { hidden, widths, sort, group }（「今天」视图的分组固定，group 不参与）
 *
 * **非法值一律回落默认值**：偏好决定的是「表格长什么样」，不是业务数据，
 * 坏一个字段不该让整页打不开。main 侧还有一份同样的白名单（main/src/ui-state.ts），
 * 两边各自校验——跨进程契约不共享类型，宁可重复也不能让坏值漏进来。
 */

/** 表格里能出现的列。勾选列和标题列不能隐藏；归属列只按归属自动出现。 */
export const TABLE_COLUMN_KEYS = [
  'check', 'title', 'type', 'status', 'due', 'plan', 'level', 'priority',
  'steps', 'remind', 'tags', 'domain', 'note', 'project',
] as const
export type TableColumnKey = typeof TABLE_COLUMN_KEYS[number]

/** 可以进「列」菜单的列：勾选、标题固定显示，归属由归属选择决定。 */
export const TABLE_HIDABLE_COLUMNS: readonly TableColumnKey[] = [
  'type', 'status', 'due', 'plan', 'level', 'priority', 'steps', 'remind', 'tags', 'note', 'project',
]

export type TableGroup = 'none' | 'due' | 'status' | 'domain'
export const TABLE_GROUPS: readonly TableGroup[] = ['none', 'due', 'status', 'domain']

export interface TableSort {
  key: TableColumnKey
  /** 1 = 升序，-1 = 降序。空值永远排最后，方向不影响这一点。 */
  dir: 1 | -1
}

export interface TableViewPrefs {
  hidden: TableColumnKey[]
  widths: Partial<Record<TableColumnKey, number>>
  /** null = 明确不要排序（用户点表头第三次取消）；缺省 = 默认按截止升序 */
  sort: TableSort | null
  group: TableGroup
}

export const TABLE_TAG_HIDDEN_BY_DEFAULT: readonly TableColumnKey[] = ['tags']
export const DEFAULT_TABLE_SORT: TableSort = { key: 'due', dir: 1 }

const COLUMN_SET = new Set<string>(TABLE_COLUMN_KEYS)
const HIDE_SET = new Set<string>(TABLE_HIDABLE_COLUMNS)
const GROUP_SET = new Set<string>(TABLE_GROUPS)
/** 现在只有这两个视图；以后接新表格时在这里加，读到不认识的键就丢掉。 */
const TABLE_VIEWS = new Set(['WORK_TASK', 'today'])

export const isTableColumnKey = (v: unknown): v is TableColumnKey =>
  typeof v === 'string' && COLUMN_SET.has(v)

export function defaultTableViewPrefs(): TableViewPrefs {
  return {
    hidden: [...TABLE_TAG_HIDDEN_BY_DEFAULT],
    widths: {},
    sort: { ...DEFAULT_TABLE_SORT },
    group: 'none',
  }
}

/** 宽度只认 60–1200 的整数；拖拽时也按同一区间夹。 */
export const TABLE_MIN_WIDTH = 60
export const TABLE_MAX_WIDTH = 1200
export const clampTableWidth = (n: number): number =>
  Math.max(TABLE_MIN_WIDTH, Math.min(TABLE_MAX_WIDTH, Math.round(n)))

function parseHidden(raw: unknown): TableColumnKey[] {
  if (!Array.isArray(raw)) return [...TABLE_TAG_HIDDEN_BY_DEFAULT]
  const out: TableColumnKey[] = []
  for (const v of raw) {
    // 勾选、标题永远显示；归属不进菜单，也不许被藏起来。
    if (typeof v === 'string' && HIDE_SET.has(v) && !out.includes(v as TableColumnKey)) {
      out.push(v as TableColumnKey)
    }
  }
  return out
}

function parseWidths(raw: unknown): Partial<Record<TableColumnKey, number>> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Partial<Record<TableColumnKey, number>> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isTableColumnKey(key) || key === 'check') continue
    if (typeof value !== 'number' || !Number.isFinite(value)) continue
    out[key] = clampTableWidth(value)
  }
  return out
}

function parseSort(raw: unknown): TableSort | null {
  // 缺省（undefined）走默认；显式 null 是「不排序」，必须保留。
  if (raw === undefined) return { ...DEFAULT_TABLE_SORT }
  if (raw === null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_TABLE_SORT }
  const o = raw as Record<string, unknown>
  if (!isTableColumnKey(o['key']) || o['key'] === 'check') return { ...DEFAULT_TABLE_SORT }
  if (o['dir'] !== 1 && o['dir'] !== -1) return { ...DEFAULT_TABLE_SORT }
  return { key: o['key'], dir: o['dir'] }
}

export function parseTableViewPrefs(raw: unknown): TableViewPrefs | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  return {
    hidden: parseHidden(o['hidden']),
    widths: parseWidths(o['widths']),
    sort: parseSort(o['sort']),
    group: typeof o['group'] === 'string' && GROUP_SET.has(o['group'])
      ? o['group'] as TableGroup : 'none',
  }
}

/** 磁盘 / main 补丁 → 每个视图一份合法偏好；不认识的视图键静默丢掉。 */
export function parseTablePrefs(raw: unknown): Record<string, TableViewPrefs> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, TableViewPrefs> = {}
  for (const [view, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!TABLE_VIEWS.has(view)) continue
    const parsed = parseTableViewPrefs(value)
    if (parsed) out[view] = parsed
  }
  return out
}

/** 组件初始化用：缺字段补默认，不让调用方自己拼。 */
export function tableViewPrefsOrDefault(raw: unknown): TableViewPrefs {
  return parseTableViewPrefs(raw) ?? defaultTableViewPrefs()
}
