/* 界面偏好（renderer 侧）—— `<userData>/ui-state.json` 的读写口
 *
 * main 是唯一写者，这里只是提交方：
 *   · 启动时 `loadUiPrefs` 拿一次（含一次性诊断，比如文件损坏提示）
 *   · 之后 `saveUiPrefs` **立即提交** page/view/indexCollapsed 几个白名单字段——
 *     防抖窗口内退出 = 静默丢偏好而界面已显示新值，那是假持久化
 *
 * 不在 Electron 里跑（浏览器预览、单测）时全部静默降级成空偏好——
 * 有没有桥不该影响业务界面能不能用。
 *
 * v3（P1 批次 3）：page 换成新页面，旧文件里的 `list`
 * 只读不写，由 lib/nav.ts 的 resolveNav 落到新页面；indexCollapsed 是索引栏收起。
 *
 * 1.4.4 B1：深色主题取消，`theme` 字段删掉。旧文件里还存着 `theme`（light / dark / system）时
 * 静默丢掉，其余字段照常加载——sanitizePrefs 只认白名单，不认识的键一律不带出来。
 */

import { parseCheckupPrefs, type CheckupPrefs } from '@core/domain/checkup-prefs.ts'
import { parseAssistPrefs, type AssistPrefs } from '@core/domain/assist-prefs.ts'
import { hasBridge } from './ipc-transport'
import { today } from './date'
import { parseTablePrefs, type TableViewPrefs } from './table-prefs'

export interface UiPrefs {
  dateTimezone?: 'beijing' | 'local'
  closeAction?: 'tray' | 'quit'
  checkup?: CheckupPrefs
  /** 页边 AI 助手的当日缓存（P2 线 D1）：结果、采纳顺序、忽略。 */
  assist?: AssistPrefs
  page?: 'myday' | 'quad' | 'calendar' | 'all' | 'stats' | 'find' | 'settings' | 'list'
  /** 我的一天的本机视图，四象限仍看全部未完成。 */
  mydayView?: 'list' | 'quad'
  /** `today` 是 1.6 段 2 的「今天」视图；旧文件里的 `myday` 由 resolveNav 落到它。 */
  view?: 'myday' | 'today' | 'plan' | 'all' | 'SITE_ISSUE' | 'WORK_TASK' | 'WORK_NOTE'
  indexCollapsed?: boolean
  /** 「开始使用」卡片点过「知道了」，不再显示（1.4.3 B 批）。 */
  startCardDismissed?: boolean
  /** 当前看着哪一边。没存过 = 工程。 */
  domain?: 'work' | 'daily' | 'all'
  /** 表格视图的本机偏好，按视图分桶：table.WORK_TASK / table.today。 */
  table?: Record<string, TableViewPrefs>
}

export interface UiPrefsSnapshot {
  prefs: UiPrefs
  warning: string | null
}

const EMPTY: UiPrefsSnapshot = { prefs: {}, warning: null }

/** 启动读一次。失败一律回默认——偏好不该决定界面能不能打开。 */
export async function loadUiPrefs(): Promise<UiPrefsSnapshot> {
  if (!hasBridge() || !window.api) return EMPTY
  try {
    const env = await window.api.request('app.getUiState', {})
    if (!env.ok) return EMPTY
    const v = env.value as { prefs?: unknown; warning?: unknown } | null
    return {
      prefs: sanitizePrefs(v?.prefs),
      warning: typeof v?.warning === 'string' ? v.warning : null,
    }
  } catch {
    return EMPTY
  }
}

type StringKey = 'dateTimezone' | 'page' | 'view' | 'domain' | 'mydayView' | 'closeAction'

const VALID: Record<StringKey, ReadonlySet<string>> = {
  dateTimezone: new Set(['beijing', 'local']),
  closeAction: new Set(['tray', 'quit']),
  page: new Set(['myday', 'quad', 'calendar', 'all', 'stats', 'find', 'settings', 'list']),
  view: new Set(['myday', 'today', 'plan', 'all', 'SITE_ISSUE', 'WORK_TASK', 'WORK_NOTE']),
  domain: new Set(['work', 'daily', 'all']),
  mydayView: new Set(['list', 'quad']),
}

/* main 已经校验过一遍，但 renderer 拿它来驱动状态，自己再滤一层：
 * 往后的代码只需要考虑合法值，不用每次消费都判断。 */
function sanitizePrefs(raw: unknown): UiPrefs {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const src = raw as Record<string, unknown>
  const out: UiPrefs = {}
  for (const key of Object.keys(VALID) as StringKey[]) {
    const v = src[key]
    if (typeof v === 'string' && VALID[key].has(v)) {
      ;(out as Record<string, string>)[key] = v
    }
  }
  const checkup = parseCheckupPrefs(src['checkup'])
  if (checkup) out.checkup = checkup
  const assist = parseAssistPrefs(src['assist'], today())
  if (assist) out.assist = assist
  const table = parseTablePrefs(src['table'])
  if (Object.keys(table).length) out.table = table
  if (typeof src['indexCollapsed'] === 'boolean') out.indexCollapsed = src['indexCollapsed']
  if (typeof src['startCardDismissed'] === 'boolean') out.startCardDismissed = src['startCardDismissed']
  return out
}

/* 失败提示去抖：连切几次页面不该连刷几条 toast——失败一次报一次，
 * 恢复成功后清零，下次再失败再报。 */
let failWarned = false

/** 提交偏好补丁。**立即发，不攒**——理由见文件头注释。
 *  main 侧是同步落盘：返回 ok:false 就是真的没写进去。 */
export function saveUiPrefs(patch: UiPrefs, fail: (message: string) => void): void {
  const clean = sanitizePrefs(patch)
  /* 旧值只读不写：新界面不会产生它们，万一混进来也不往 main 送 */
  if (clean.page === 'list' || clean.page === 'quad') delete clean.page
  if (clean.view === 'myday') delete clean.view
  if (Object.keys(clean).length === 0) return
  if (!hasBridge() || !window.api) return
  void (async () => {
    try {
      const env = await window.api!.request('app.setUiState', clean)
      if (!env.ok) {
        /* 界面只给一句人话（A53）；校验细节留在日志里 */
        console.warn('ui 偏好未保存：', env.code, env.message)
        if (!failWarned) { failWarned = true; fail('设置没能保存，请重试。') }
        return
      }
      failWarned = false
    } catch (e) {
      console.warn('ui 偏好保存异常：', e)
      if (!failWarned) { failWarned = true; fail('设置没能保存，请重试。') }
    }
  })()
}
