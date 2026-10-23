/* 本机界面偏好与窗口状态 —— `<userData>/ui-state.json`
 *
 * 这是桌面外壳的偏好，**不是业务数据**：
 *   · 只有 main 进程写它；renderer 只能经 `app.setUiState` 提交白名单字段
 *   · 不进业务库、不产生同步事件、远程碰不到（它走 IPC 特判，不在 rpc registry）
 *   · 坏了只丢「上次窗口在哪、看的哪一页」这种小事，绝不能拖垮启动
 *
 * 文件形状（version 字段是将来改格式的唯一凭据）：
 *
 *   { "version": 1,
 *     "window": { "x": 80, "y": 40, "width": 1440, "height": 900, "maximized": false },
 *     "prefs":  { "page": "all", "view": "WORK_TASK", "indexCollapsed": false } }
 *
 * v3 外观底座（P1 批次 3）起：
 *   · page 换成 v3 的页面：myday / calendar / all / stats / find / settings。
 *     旧文件里的 `list` 还读得出来，由界面按 view 落到「我的一天」或「全部事项」下的对应项；
 *     新界面不再写 `list`，写了就报错
 *   · indexCollapsed：索引栏收起
 *
 * P1 批次 4 起：
 *   · domain 是「当前看着哪一边」：work / daily / all，没存过由界面当 work
 *   · view 里的 `today` 从 1.6 段 2 起重新启用为「今天」视图；更早的
 *     `myday` 仍读得出来，由界面落到「今天」；新界面不再写 `myday`
 *
 * 1.6 段 2 起：
 *   · 打开闪记默认进「全部事项 → 今天」；页面与视图都写了白名单，旧文件里的
 *     `myday` / `today` / 不认识的视图由 renderer 的 resolveNav 统一落到「今天」
 *
 * 1.4.4 B1 起：
 *   · 深色主题取消，`theme` 字段删掉。旧文件里的 `theme`（light / dark / system）读取时**静默丢掉**，
 *     其余字段照常加载；下次落盘时自然不再写出。补丁里带 `theme` 也按「不认识的键」剔除，不报错——
 *     报 BAD_PARAMS 会让整次保存失败，那是拿一个已经不存在的设置拖累页面、视图这些真偏好。
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseCheckupPrefs, type CheckupPrefs } from '../../core/src/domain/checkup-prefs.ts'
import { parseAssistPrefs, type AssistPrefs } from '../../core/src/domain/assist-prefs.ts'
import { RpcError } from '../../core/src/errors.ts'

export const UI_STATE_VERSION = 1

const PAGES = new Set(['myday', 'calendar', 'all', 'stats', 'find', 'settings'])
/** 只在读旧文件时认；界面拿到后自己换算成新页面，不会再写回来。 */
const LEGACY_PAGES = new Set(['list', 'quad'])
const MYDAY_VIEWS = new Set(['list', 'quad'])
const VIEWS = new Set(['today', 'plan', 'all', 'SITE_ISSUE', 'WORK_TASK', 'WORK_NOTE'])
/** 撤掉的「我的一天」：旧文件里还读得出来，界面落到「今天」；写入不收。 */
const LEGACY_VIEWS = new Set(['myday'])
const DOMAINS = new Set(['work', 'daily', 'all'])

/* 待办表格的本机偏好（1.6 · 段 1 / 段 2）：按视图分桶，形状与 renderer 的
 * app/src/lib/table-prefs.ts 一致。两边各自校验，坏字段逐项回落默认值，
 * 不让一个列宽把整次偏好保存拖垮。 */
const TABLE_VIEWS = new Set(['WORK_TASK', 'today'])
const TABLE_COLUMNS = new Set([
  'check', 'title', 'type', 'status', 'due', 'plan', 'level', 'priority',
  'steps', 'remind', 'tags', 'domain', 'note', 'project',
])
const TABLE_HIDABLE = new Set([
  'type', 'status', 'due', 'plan', 'level', 'priority', 'steps', 'remind', 'tags', 'note', 'project',
])
const TABLE_GROUPS = new Set(['none', 'due', 'status', 'domain'])

export interface TableSortPrefs {
  key: string
  dir: 1 | -1
}

export interface TableViewPrefs {
  hidden?: string[]
  widths?: Record<string, number>
  /** null = 明确不排序；缺省 = 默认按截止升序 */
  sort?: TableSortPrefs | null
  group?: 'none' | 'due' | 'status' | 'domain'
}

export type TablePrefs = Record<string, TableViewPrefs>

const tableWidth = (n: number): number => Math.max(60, Math.min(1200, Math.round(n)))

/** 与 renderer 同一套规则：不认识的视图/列、越界宽度、非法排序方向全部丢掉。 */
export function parseTablePrefs(raw: unknown): TablePrefs {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: TablePrefs = {}
  for (const [view, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!TABLE_VIEWS.has(view)) continue
    if (value === null || typeof value !== 'object' || Array.isArray(value)) continue
    const o = value as Record<string, unknown>
    const prefs: TableViewPrefs = {}
    if (Array.isArray(o['hidden'])) {
      prefs.hidden = [...new Set(o['hidden'].filter(
        (k): k is string => typeof k === 'string' && TABLE_HIDABLE.has(k)))]
    }
    if (o['widths'] !== null && typeof o['widths'] === 'object' && !Array.isArray(o['widths'])) {
      const widths: Record<string, number> = {}
      for (const [key, width] of Object.entries(o['widths'] as Record<string, unknown>)) {
        if (!TABLE_COLUMNS.has(key) || key === 'check') continue
        if (typeof width !== 'number' || !Number.isFinite(width)) continue
        widths[key] = tableWidth(width)
      }
      prefs.widths = widths
    }
    if (o['sort'] === null) prefs.sort = null
    else if (o['sort'] !== null && typeof o['sort'] === 'object' && !Array.isArray(o['sort'])) {
      const s = o['sort'] as Record<string, unknown>
      if (typeof s['key'] === 'string' && TABLE_COLUMNS.has(s['key']) && s['key'] !== 'check'
        && (s['dir'] === 1 || s['dir'] === -1)) {
        prefs.sort = { key: s['key'], dir: s['dir'] }
      }
    }
    if (typeof o['group'] === 'string' && TABLE_GROUPS.has(o['group'])) {
      prefs.group = o['group'] as TableViewPrefs['group']
    }
    out[view] = prefs
  }
  return out
}

export type UiPage = 'myday' | 'calendar' | 'all' | 'stats' | 'find' | 'settings'
export type UiView = 'myday' | 'today' | 'plan' | 'all' | 'SITE_ISSUE' | 'WORK_TASK' | 'WORK_NOTE'
export type UiDomain = 'work' | 'daily' | 'all'

/** 本机偏好。接入开关与窗口几何由 main 专用入口写，其余字段可由 renderer 提交。 */
export interface UiPrefs {
  agentAccessEnabled?: boolean
  dateTimezone?: 'beijing' | 'local'
  /** 主窗口关闭：默认收进托盘；quit 走正常退出守卫。 */
  closeAction?: 'tray' | 'quit'
  /** 读出来时可能是旧值 `list`；写入只收新页面 */
  page?: UiPage | 'list' | 'quad'
  mydayView?: 'list' | 'quad'
  /** 读出来时可能是旧值 `today`；写入只收还在的视图 */
  view?: UiView
  indexCollapsed?: boolean
  /** 「开始使用」卡片点过「知道了」，不再显示。 */
  startCardDismissed?: boolean
  /** 当天体检的忽略和隐藏状态；只在本机持久化。 */
  checkup?: CheckupPrefs
  /** 页边 AI 助手的当日缓存（结果、采纳顺序、忽略）；只在本机持久化，按天失效。 */
  assist?: AssistPrefs
  /** 当前看着哪一边：工程 / 日常 / 全部。没存过 = 工程。 */
  domain?: UiDomain
  /** 待办表格的本机偏好，按视图分桶（table.WORK_TASK / table.myday）。 */
  table?: TablePrefs
}

export interface WindowState {
  x?: number
  y?: number
  width: number
  height: number
  maximized: boolean
}

export interface UiState {
  version: number
  window: WindowState
  prefs: UiPrefs
}

export interface Rect { x: number; y: number; width: number; height: number }

/** 与 createWindow 里的 minWidth/minHeight 同源——恢复的尺寸不许比它小。 */
export const MIN_WINDOW = { width: 1024, height: 640 }

export function defaultUiState(): UiState {
  return { version: UI_STATE_VERSION, window: { width: 1440, height: 900, maximized: false }, prefs: {} }
}

/** renderer 补丁的白名单校验。
 *  字段类型/枚举不对 → BAD_PARAMS；不认识的字段直接剔除——
 *  多一个键不该让整个保存失败，但错值必须报出来，不能静默存进去。 */
export function parsePrefsPatch(raw: unknown): UiPrefs {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new RpcError('BAD_PARAMS', '偏好补丁必须是对象')
  }
  const src = raw as Record<string, unknown>
  const out: UiPrefs = {}
  if ('dateTimezone' in src) {
    if (src['dateTimezone'] !== 'beijing' && src['dateTimezone'] !== 'local') throw new RpcError('BAD_PARAMS', '日期时区只认 beijing / local')
    out.dateTimezone = src['dateTimezone']
  }
  if ('closeAction' in src) {
    if (src['closeAction'] !== 'tray' && src['closeAction'] !== 'quit') {
      throw new RpcError('BAD_PARAMS', 'closeAction 只认 tray / quit')
    }
    out.closeAction = src['closeAction']
  }
  if ('page' in src) {
    if (typeof src['page'] !== 'string' || !PAGES.has(src['page'])) {
      throw new RpcError('BAD_PARAMS', 'page 只认 myday / calendar / all / stats / find / settings')
    }
    out.page = src['page'] as UiPage
  }
  if ('mydayView' in src) {
    if (typeof src['mydayView'] !== 'string' || !MYDAY_VIEWS.has(src['mydayView'])) {
      throw new RpcError('BAD_PARAMS', 'mydayView 只认 list / quad')
    }
    out.mydayView = src['mydayView'] as 'list' | 'quad'
  }
  if ('view' in src) {
    if (typeof src['view'] !== 'string' || !VIEWS.has(src['view'])) {
      throw new RpcError('BAD_PARAMS', 'view 不是内置列表')
    }
    out.view = src['view'] as UiView
  }
  if ('indexCollapsed' in src) {
    if (typeof src['indexCollapsed'] !== 'boolean') {
      throw new RpcError('BAD_PARAMS', 'indexCollapsed 只认 true / false')
    }
    out.indexCollapsed = src['indexCollapsed']
  }
  if ('startCardDismissed' in src) {
    if (typeof src['startCardDismissed'] !== 'boolean') {
      throw new RpcError('BAD_PARAMS', 'startCardDismissed 只认 true / false')
    }
    out.startCardDismissed = src['startCardDismissed']
  }
  if ('checkup' in src) {
    const checkup = parseCheckupPrefs(src['checkup'])
    if (!checkup) throw new RpcError('BAD_PARAMS', 'checkup 必须含有效业务日、忽略列表和隐藏状态')
    out.checkup = checkup
  }
  if ('assist' in src) {
    const assist = parseAssistPrefs(src['assist'])
    if (!assist) throw new RpcError('BAD_PARAMS', 'assist 偏好形状不对')
    out.assist = assist
  }
  if ('domain' in src) {
    if (typeof src['domain'] !== 'string' || !DOMAINS.has(src['domain'])) {
      throw new RpcError('BAD_PARAMS', 'domain 只认 work / daily / all')
    }
    out.domain = src['domain'] as UiDomain
  }
  if ('table' in src) out.table = parseTablePrefs(src['table'])
  return out
}

/** 磁盘上的文件 → 合法 UiState。坏值逐字段丢弃，不连坐。 */
export function sanitizeState(raw: unknown): UiState {
  const st = defaultUiState()
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return st
  const o = raw as Record<string, unknown>
  if (o['version'] !== UI_STATE_VERSION) return st

  const w = o['window']
  if (w !== null && typeof w === 'object' && !Array.isArray(w)) {
    const win = w as Record<string, unknown>
    if (typeof win['width'] === 'number' && Number.isFinite(win['width']) && win['width'] > 0) {
      st.window.width = Math.round(win['width'])
    }
    if (typeof win['height'] === 'number' && Number.isFinite(win['height']) && win['height'] > 0) {
      st.window.height = Math.round(win['height'])
    }
    if (typeof win['x'] === 'number' && Number.isFinite(win['x'])) st.window.x = Math.round(win['x'])
    if (typeof win['y'] === 'number' && Number.isFinite(win['y'])) st.window.y = Math.round(win['y'])
    if (typeof win['maximized'] === 'boolean') st.window.maximized = win['maximized']
  }

  const p = o['prefs']
  if (p !== null && typeof p === 'object' && !Array.isArray(p)) {
    const prefs = p as Record<string, unknown>
    if (prefs['dateTimezone'] === 'beijing' || prefs['dateTimezone'] === 'local') st.prefs.dateTimezone = prefs['dateTimezone']
    if (typeof prefs['agentAccessEnabled'] === 'boolean') st.prefs.agentAccessEnabled = prefs['agentAccessEnabled']
    if (prefs['closeAction'] === 'tray' || prefs['closeAction'] === 'quit') st.prefs.closeAction = prefs['closeAction']
    if (typeof prefs['page'] === 'string' && (PAGES.has(prefs['page']) || LEGACY_PAGES.has(prefs['page']))) {
      st.prefs.page = prefs['page'] as UiPage | 'list' | 'quad'
    }
    if (typeof prefs['mydayView'] === 'string' && MYDAY_VIEWS.has(prefs['mydayView'])) {
      st.prefs.mydayView = prefs['mydayView'] as 'list' | 'quad'
    }
    if (typeof prefs['view'] === 'string' && (VIEWS.has(prefs['view']) || LEGACY_VIEWS.has(prefs['view']))) {
      st.prefs.view = prefs['view'] as UiView
    }
    if (typeof prefs['indexCollapsed'] === 'boolean') st.prefs.indexCollapsed = prefs['indexCollapsed']
    if (typeof prefs['startCardDismissed'] === 'boolean') st.prefs.startCardDismissed = prefs['startCardDismissed']
    const checkup = parseCheckupPrefs(prefs['checkup'])
    if (checkup) st.prefs.checkup = checkup
    const assist = parseAssistPrefs(prefs['assist'])
    if (assist) st.prefs.assist = assist
    if (typeof prefs['domain'] === 'string' && DOMAINS.has(prefs['domain'])) st.prefs.domain = prefs['domain'] as UiDomain
    const table = parseTablePrefs(prefs['table'])
    if (Object.keys(table).length) st.prefs.table = table
  }
  return st
}

/** 窗口矩形与显示器工作区矩形的可见交叠。 */
function overlap(a: Rect, b: Rect): { w: number; h: number } {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return { w: Math.max(0, w), h: Math.max(0, h) }
}

/** 把保存的窗口状态约束回当前可用工作区。
 *
 *  判定顺序（每条都对着一类真实翻车现场）：
 *
 *   1. **先选工作区，再谈位置。** 选「与保存矩形交叠最大」的那块屏——
 *      左/上侧副屏坐标是负的，拿主屏的 0 起点当合法范围会把
 *      完全正常的副屏位置误判成离屏。负坐标只在「交叠最大的屏
 *      就是它所在的屏」这个前提下才安全保留。
 *   2. **完全离屏（交叠为零）→ 丢位置交给系统。** 显示器拔了、
 *      分辨率变了，硬还原坐标等于把窗口藏起来。
 *   3. **尺寸夹进目标工作区。** 工作区比最小窗还小时优先「完整可操作」——
 *      宁可窗口小一圈，也不让标题栏/关闭按钮冒出屏幕外。
 *   4. **位置整体钳进同一工作区。** 不是「交叠够就放行」——
 *      上沿露 10px 的旧判定会让标题栏和 ✕ 按钮悬在屏幕外。
 *      钳位区间本身是 [area.x, area.x+area.width-w]，负值照常有。
 *   5. maximized 单独记：最大化时坐标无所谓，系统恢复时自己摆。
 */
export function fitBoundsToDisplays(saved: WindowState, workAreas: Rect[], primary?: Rect): WindowState {
  return fitWithArea(saved, workAreas, primary).bounds
}

/** 桌面组件等辅助小窗的矩形纠正——与主窗同一份规则，
 *  只是最小尺寸归各窗自己（组件最小 300×360，不能按主窗的 1024×640 撑）。
 *  返回纯矩形；没有 x/y 时（初次摆放）只收尺寸。 */
export function fitRectToAreas(
  rect: { x?: number; y?: number; width: number; height: number },
  workAreas: Rect[],
  min: { width: number; height: number },
  primary?: Rect,
): { x?: number; y?: number; width: number; height: number } {
  const saved: WindowState = { ...rect, maximized: false }
  const { bounds } = fitWithArea(saved, workAreas, primary, min)
  const out: { x?: number; y?: number; width: number; height: number } = {
    width: bounds.width, height: bounds.height,
  }
  if (bounds.x !== undefined) out.x = bounds.x
  if (bounds.y !== undefined) out.y = bounds.y
  return out
}

/** fitBoundsToDisplays 的本体，外加「窗口实际会落在哪块工作区」——
 *  最小尺寸必须按同一块算（B5），否则尺寸按小副屏夹、最小尺寸按大主屏算，二者打架。
 *  没存位置或完全离屏时，窗口由系统摆到主屏；传了 primary 就按主屏算。
 *  `min` 默认主窗最小尺寸；小窗（桌面组件）要传自己的，否则被撑大。 */
function fitWithArea(saved: WindowState, workAreas: Rect[], primary?: Rect,
  min: { width: number; height: number } = MIN_WINDOW,
): { bounds: WindowState; area: Rect | null } {
  const out: WindowState = { width: saved.width, height: saved.height, maximized: saved.maximized }
  if (workAreas.length === 0) return { bounds: out, area: null }
  const fallback = primary ?? workAreas[0]!

  /* 1+2：选交叠最大的工作区；完全离屏就只留尺寸、丢位置。 */
  const hasPos = saved.x !== undefined && saved.y !== undefined
  let area = fallback
  if (hasPos) {
    const rect: Rect = { x: saved.x!, y: saved.y!, width: saved.width, height: saved.height }
    let best = 0
    for (const a of workAreas) {
      const o = overlap(rect, a)
      const s = o.w * o.h
      if (s > best) { best = s; area = a }
    }
    if (best <= 0) {
      out.width = Math.min(saved.width, area.width)
      out.height = Math.min(saved.height, area.height)
      return { bounds: out, area }
    }
  }

  /* 3：尺寸夹进目标工作区，下限是「工作区与最小窗取小」——
   *  小工作区（任务栏吃掉大半的屏）不该被最小尺寸顶出去。 */
  const minW = Math.min(min.width, area.width)
  const minH = Math.min(min.height, area.height)
  out.width = Math.max(minW, Math.min(saved.width, area.width))
  out.height = Math.max(minH, Math.min(saved.height, area.height))

  /* 4：有交叠才有钳位意义——把窗口整体收进选定工作区，
   *  标题栏与右上角关闭按钮必然留在屏内。 */
  if (hasPos) {
    out.x = Math.min(Math.max(saved.x!, area.x), area.x + area.width - out.width)
    out.y = Math.min(Math.max(saved.y!, area.y), area.y + area.height - out.height)
  }
  return { bounds: out, area }
}

/** createWindow 要的全部几何参数：恢复的矩形 ＋ 最小尺寸。 */
export interface WindowPlan {
  bounds: WindowState
  minWidth: number
  minHeight: number
}

/** 建窗口用的几何。createWindow 直接用它的结果，测试也测它——同一份代码。
 *
 *  坐标、尺寸、最小尺寸**共用同一块目标工作区**（B5）。
 *  以前最小尺寸按「所有屏里最大的工作区」算：窗口存在 800×500 的小副屏上时，
 *  尺寸夹成 800×500，最小尺寸却还是 1024×640——建出来的窗口必然冒出副屏。 */
export function planWindow(saved: WindowState, workAreas: Rect[], primary?: Rect): WindowPlan {
  const { bounds, area } = fitWithArea(saved, workAreas, primary)
  return {
    bounds,
    minWidth: Math.min(MIN_WINDOW.width, area?.width ?? MIN_WINDOW.width),
    minHeight: Math.min(MIN_WINDOW.height, area?.height ?? MIN_WINDOW.height),
  }
}

export interface UiStateView {
  prefs: UiPrefs
  /** 启动时读文件遇到的问题；读一次就清掉，提示只该出现一次 */
  warning: string | null
}

/** 唯一写者。所有更新合并进同一份 state，防抖落盘，flush 可强写。 */
export class UiStateStore {
  readonly #file: string
  #state: UiState
  #warning: string | null = null
  #timer: ReturnType<typeof setTimeout> | null = null
  /** 写失败只提示一次，不在每次 resize 里都刷；写成功后复位，下一次失败再报。 */
  #writeWarned = false
  /** 界面连上之后的实时通道（main 转发给 renderer），返回是否送达。没送达退回 #warning。 */
  #onWriteError: ((message: string) => boolean) | null = null

  constructor(dir: string) {
    this.#file = join(dir, 'ui-state.json')
    this.#state = defaultUiState()
    try {
      const raw = readFileSync(this.#file, 'utf8')
      const parsed: unknown = JSON.parse(raw)
      const version = (parsed as Record<string, unknown>)?.['version']
      if (version !== UI_STATE_VERSION) {
        this.#warning = '界面偏好文件版本不兼容，已按默认值打开'
      } else {
        this.#state = sanitizeState(parsed)
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') {
        /* 第一次启动没有文件 —— 正常，不是损坏 */
      } else {
        this.#warning = '界面偏好文件损坏，已按默认值打开'
        console.warn(`[ui-state] 读取失败: ${e instanceof Error ? e.message : e}`)
      }
    }
  }

  get state(): UiState { return this.#state }

  view(): UiStateView {
    const warning = this.#warning
    this.#warning = null
    return { prefs: { ...this.#state.prefs }, warning }
  }

  /** renderer 提交的偏好补丁。校验在这一层做，调用方拿 RpcError。
   *
   *  **同步落盘，不走防抖。** 偏好是用户「看得见」的设置——
   *  防抖窗口内崩溃或快速退出 = 静默丢偏好，而界面还显示着新值，
   *  那是「假记住了」。窗口几何用防抖是因为拖动会连发几百次事件，
   *  页面/视图切换是低频离散操作，当场写、成败当场报。 */
  savePrefs(patch: unknown): UiPrefs {
    const clean = parsePrefsPatch(patch)
    return this.#savePrefs(clean)
  }

  /** 接入开关只由 AgentAccess 写入，不能绕过监听启停单独改偏好。 */
  saveAgentAccessEnabled(enabled: boolean): void {
    this.#savePrefs({ agentAccessEnabled: enabled })
  }

  #savePrefs(clean: UiPrefs): UiPrefs {
    const before = this.#state
    this.#state = { ...this.#state, prefs: { ...this.#state.prefs, ...clean } }
    const err = this.#write()
    if (err) { this.#state = before; throw new RpcError('INTERNAL', err) }
    return { ...this.#state.prefs }
  }

  /** main 自己写的窗口部分。最大化/最小化时调用方先问清楚再传。 */
  saveWindow(w: Partial<WindowState>): void {
    const cur = this.#state.window
    const next: WindowState = { ...cur }
    if (typeof w.width === 'number' && Number.isFinite(w.width) && w.width > 0) next.width = Math.round(w.width)
    if (typeof w.height === 'number' && Number.isFinite(w.height) && w.height > 0) next.height = Math.round(w.height)
    if (typeof w.x === 'number' && Number.isFinite(w.x)) next.x = Math.round(w.x)
    else if (w.x === null) delete next.x
    if (typeof w.y === 'number' && Number.isFinite(w.y)) next.y = Math.round(w.y)
    else if (w.y === null) delete next.y
    if (typeof w.maximized === 'boolean') next.maximized = w.maximized
    this.#state = { ...this.#state, window: next }
    this.#schedule()
  }

  #schedule(): void {
    if (this.#timer) clearTimeout(this.#timer)
    /* 拖动会连发 move 事件——攒 400ms 写一次，最后一次一定落盘（close/quit 走 flush）。 */
    this.#timer = setTimeout(() => { this.#timer = null; this.flush() }, 400)
  }

  /** 原子写：先写 .tmp 再改名。半写的文件不能让下次启动捡到坏 JSON。
   *  返回失败信息（null=成功）——失败往哪报由调用方决定：
   *  窗口几何见 flush（当场通知界面），偏好写直接抛给 renderer。 */
  #write(): string | null {
    try {
      mkdirSync(dirname(this.#file), { recursive: true })
      const tmp = `${this.#file}.tmp`
      writeFileSync(tmp, JSON.stringify(this.#state, null, 2), 'utf8')
      renameSync(tmp, this.#file)
      this.#writeWarned = false
      return null
    } catch (e) {
      console.warn(`[ui-state] 写入失败: ${e instanceof Error ? e.message : e}`)
      return '界面偏好没能保存到磁盘'
    }
  }

  /** 运行期间窗口几何写失败时，当场通知界面（B6）。main 在窗口建好后接上。 */
  onWriteError(cb: ((message: string) => boolean) | null): void {
    this.#onWriteError = cb
  }

  /** 防抖到点/关闭前的强写。
   *
   *  窗口几何写失败（B6）：界面连着就当场告诉它一次；
   *  没送达（启动早期页面还在加载）就攒进 #warning，界面启动时经 view() 读走。
   *  **不跨进程**：退出前最后一次 flush 失败时界面已经没了，那一次没人能看到——
   *  以前注释说「留给下次启动」，但 #warning 只在内存里，重启就没了，那是空话。 */
  flush(): void {
    if (this.#timer) { clearTimeout(this.#timer); this.#timer = null }
    const err = this.#write()
    if (err && !this.#writeWarned) {
      this.#writeWarned = true
      if (!this.#onWriteError?.(err)) this.#warning = err
    }
  }
}

