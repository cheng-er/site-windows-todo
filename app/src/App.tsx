import { Fragment, lazy, Suspense, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query'
import './styles/tokens.css'
import './styles/app.css'
import './styles/views.css'
import './styles/shapes.css'
import './styles/v3.css'
import './styles/date-panel.css'
import { writeEditedDateDraft, DATE_FIELDS, sameDateField, type DateDraft, type DateEditContext } from './lib/date-model'
import { daySummaryParts } from './lib/day-summary'

import type { CanonicalStatus, Item } from './types'
import { closable } from './types'
import { setToday, syncToday, today as todayKey, todayIsOverridden, unsyncToday } from './lib/date'
import { businessDateTimeParts, parseReminderInstant } from '@core/domain/date.ts'
import type { DatabaseUpgradeBlock, DatabaseUpgradeResult } from '@core/db-upgrade-result.ts'
import { typesForSide } from '@core/domain/item-types.ts'
import { delayOf, doneWord, inDayTodo, isInMyDay, reminderDay, DOMAIN_LABEL, type DelayRecord, type DomainSel } from './lib/item'
import { filterForSide, isEmptyFilter, matches, type Filter } from './lib/filter'
import { type Scenario } from './mock/data'
import { type NetMode } from './lib/mock-transport'
import { createBackend } from './lib/backend'
import { hasBridge, onFocusItem, onOpenMyDay, onQuickAdd, onUiWarning } from './lib/ipc-transport'

import {
  useActions, useChangeSubscription, useDelays, useItems, useSavedFilters, useTemplates,
  useReminderSettings, useUnansweredReminders,
  REMINDER_SETTINGS_KEY, ITEMS_KEY, DELAYS_KEY, FILTERS_KEY, TEMPLATES_KEY, REMINDER_UNANSWERED_KEY, type ReminderSettingsView,
} from './lib/queries'
import { useSyncUi } from './lib/sync-ui'
import { useRemoteUi } from './lib/remote-ui'
import { checkSession, isRemotePage } from './lib/http-transport'
import { restoreCheckupPrefs, urgentToggle, type QuadPatch } from './lib/quad'
import { rpcErrorText } from './lib/errors'
import {
  adoptMydayOrder, aiWrite, mydayGlossState, mydayGlossVisible, mydayOrderIds,
  restoreAssistPrefs, useAiAvail, useAssistVersion, type ToastFn, type ToastTone,
} from './lib/assist'
import type { AssistPick } from '@core/domain/assist-prefs.ts'
import { loadUiPrefs, saveUiPrefs, type UiPrefsSnapshot } from './lib/ui-prefs'
import { startupMark, observeFirstContent, reportStartup, perfRequest } from './lib/perf'
import { RemoteLogin } from './components/RemoteLogin'

import { Sidebar } from './components/Sidebar'
import { AllIndex } from './components/IndexPane'
import { EmptyState } from './components/EmptyState'
import { TbContext } from './components/TbContext'
import { TbSlot } from './components/TbSlot'
import { ToastStack } from './components/ToastStack'
import { Icon } from './components/icons'
import { detailLayout, detailWidth, NARROW_QUERY, PAGE_LABEL, resolveNav, showsDetail, type AllView, type Page, type MydayView } from './lib/nav'
import { MydayHeader } from './components/MydayHeader'
import { CalendarView } from './components/CalendarView'
import { QuadView } from './components/QuadView'
import { FindView } from './components/FindView'
import { StatsView } from './components/StatsView'
import { SettingsDialog, type SettingsSection } from './components/SettingsDialog'
import { StartCard } from './components/StartCard'
import { useSettingsShortcut } from './lib/use-settings-shortcut'
import { ListPane } from './components/ListPane'
import { ItemTable } from './components/table/ItemTable'
import type { TableViewPrefs } from './lib/table-prefs'
import { MydayGloss } from './components/MydayGloss'
import { VIEW_TITLE, composeType } from './lib/list-view'
import { DetailPane, type DraftStore } from './components/DetailPane'
import { dismissAllLayers, escDepth } from './lib/esc-stack'
import { ItemMenu, SEP, type MenuAction } from './components/ItemMenu'
import { type MenuAt } from './components/ItemRow'
import { ConfirmDialog, Popover } from './components/Popover'
import { installRingReveal } from './lib/focus-ring'
import { useMyDayPools } from './hooks/useMyDayPools'
import { useDayRollover } from './hooks/useDayRollover'
import { useSelectionReconcile } from './hooks/useSelectionReconcile'

import { DatePanel } from './components/pickers'
import { DelayDialog, type DelayRequest } from './components/DelayDialog'
import { PhotoViewer } from './components/PhotoViewer'
import { SystemShapes } from './components/SystemShapes'
import logoUrl from './assets/check-ring-32.svg'

/* DevPanel 与系统形态稿**只在开发模式加载**（`01-架构` §5.4）。
 *
 * 用 lazy + 条件渲染而不是简单的 `{DEV && <DevPanel/>}`：
 * 后者留着顶层 import，模块照样进 bundle，正式版里仍然带着一份
 * 只有开发时才用的代码（实测打包产物里能搜到「状态开关」四个字）。
 * lazy 让它成为独立 chunk，`import.meta.env.DEV` 为 false 时根本不去取。 */
const DevPanel = lazy(() => import('./components/DevPanel').then(m => ({ default: m.DevPanel })))

/* QueryClient 建在模块级：它是缓存本身，跟着组件重建会把缓存一起丢掉。
 * retry 关掉——写方法已经带幂等键，但**读方法自动重试会掩盖真实的故障**，
 * 而我们恰恰要在 DevPanel 切「必失败」时看到失败。 */
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
})

/** Called by the entry script, before React mounts. Never prefetch remote/login data. */
let initialStartup: ReturnType<typeof requestStartup> | undefined
function requestStartup() {
  return Promise.all([window.api!.request('app.startupStatus', {}), loadUiPrefs()])
}
function prepareStartup(): void {
  if (initialStartup || !hasBridge() || isRemotePage()) return
  initialStartup = requestStartup()
  const reads = [
    [ITEMS_KEY, 'items.list'], [DELAYS_KEY, 'items.delays'], [FILTERS_KEY, 'filters.list'],
    [TEMPLATES_KEY, 'templates.list'], [REMINDER_UNANSWERED_KEY, 'reminders.unanswered'],
  ] as const
  for (const [queryKey, method] of reads) {
    void queryClient.fetchQuery({ queryKey, staleTime: Infinity, queryFn: async () => {
      const finish = perfRequest(method)
      const result = await window.api!.request(method, {})
      finish(result.ok ? result.value : undefined, result.ok)
      const [status] = await initialStartup!
      if (!status.ok || !(status.value as StartupStatus).ok || !result.ok) throw new Error('Startup prefetch discarded')
      return result.value
    } }).catch(() => {
      // A refused database must not leave speculative errors/data in the business cache.
      // On a successful startup normal hooks still report a genuine request failure.
      queryClient.removeQueries({ queryKey, type: 'inactive' })
    })
  }
}

prepareStartup()

export default function App() {
  return <RemoteGate><StartupGate /></RemoteGate>
}

type StartupStatus = {
  ok: boolean
  code: string
  summary: string
  dbPath: string
  reportPath: string
  /** R4 细分：损坏 / 被占用 / 不是闪记数据 / 通用。 */
  failureKind?: 'corrupt' | 'busy' | 'notadb' | 'generic'
  /** 底部小字的原始码（SQLITE_CORRUPT 等）。 */
  failureDetail?: string
  /** 存在的升级报告路径；没有就不显示「打开升级报告」。 */
  upgradeReportPath?: string
  /** schema 版本拒开才有：专门说明 + 迁移命令。其他打开失败没有。 */
  migration?: { found: number; expected: number; commands: string[] }
  upgradeBlocked?: DatabaseUpgradeBlock
}

const EMPTY_UI: UiPrefsSnapshot = { prefs: {}, warning: null }

/** matchMedia 的 hook 版（v4 §5.4：窄窗断点 JS 侧判断详情宽度 400 / 360）。
 *  jsdom 没有 matchMedia，退化为宽屏（false），不影响生产路径。 */
function useMedia(query: string): boolean {
  const [on, setOn] = useState(
    () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches,
  )
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const m = window.matchMedia(query)
    const sync = () => setOn(m.matches)
    sync()
    m.addEventListener('change', sync)
    return () => m.removeEventListener('change', sync)
  }, [query])
  return on
}

/** 详情关掉（或定位落空）后焦点去哪：原行还在就回原行，不在就落列表容器。 */
function focusRowOrList(id: string | null): void {
  if (id) {
    const row = document.querySelector<HTMLElement>(`.sheet [data-item-id="${CSS.escape(id)}"]`)
    // 表格的行是 <tr>，focus() 不会落在行上；焦点交给整张表（表格是游走网格）。
    if (row?.tagName === 'TR') { row.closest<HTMLElement>('.item-table')?.focus(); return }
    if (row) { row.focus(); return }
  }
  const el = document.querySelector<HTMLElement>('.listpane-rows')
    ?? document.querySelector<HTMLElement>('.item-table')
    ?? document.querySelector<HTMLElement>('.calview')
    ?? document.querySelector<HTMLElement>('.quad-view')
    ?? document.querySelector<HTMLElement>('.find-search input')
  el?.focus()
}

function StartupGate() {
  const remote = isRemotePage()
  /* **开发态不再整体绕过自检。**
   *
   * 原先的条件是 `import.meta.env.DEV || remote`，后果是 `npm run dev` 起的
   * Electron 会在数据库根本打不开的情况下照样进业务界面——而 R4 的出口判据
   * 恰恰是「打开失败必须停在持久错误页」。**验不到的红线等于没有红线。**
   *
   * 该绕过的只有「没有 main 可问」这一种：纯浏览器 mock 壳（vite 单跑，
   * 没有 contextBridge），以及远程页（它自己有登录闸，自检由本机窗口负责）。
   * 只要 bridge 在，无论开发态还是打包态，一律问 main。 */
  const bypass = remote || (!hasBridge() && import.meta.env.DEV)
  const [status, setStatus] = useState<StartupStatus | null>(
    bypass
      ? { ok: true, code: 'READY', summary: '开发/远程后端已就绪', dbPath: '', reportPath: '' }
      : null,
  )
  /* 界面偏好（主题/页面/列表）跟启动状态一起拿：
   * 主题要在 AppInner 第一帧之前就铺到 documentElement 上，
   * 不然深色用户每次启动都闪一下白屏。 */
  const [ui, setUi] = useState<UiPrefsSnapshot | null>(bypass ? EMPTY_UI : null)

  useEffect(() => {
    if (bypass) return
    if (!hasBridge() || !window.api) {
      setStatus({
        ok: false,
        code: 'PRELOAD_UNAVAILABLE',
        summary: '应用界面组件未能加载，请尝试重启应用。',
        dbPath: '',
        reportPath: '',
      })
      return
    }
    let alive = true
    void (initialStartup ?? requestStartup()).then(([env, uiSnap]) => {
      startupMark('renderer.startup-prefs-return')
      reportStartup()
      if (!alive) return
      if (!env.ok) {
        setStatus({
          ok: false,
          code: env.code,
          summary: env.message,
          dbPath: '',
          reportPath: '',
        })
        return
      }
      restoreCheckupPrefs(uiSnap.prefs.checkup)
      restoreAssistPrefs(uiSnap.prefs.assist)
      setUi(uiSnap)
      setStatus(env.value as StartupStatus)
    })
    return () => { alive = false }
  }, [bypass])

  useEffect(() => {
    if (!status || status.ok) return
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => { startupMark('renderer.startup-failure-painted'); reportStartup() })
    })
    return () => cancelAnimationFrame(frame)
  }, [status])

  /* 启动中（1.4.4 B3 · I2）：先画窗口骨架——侧栏、标题栏带、主区骨架条，不再整页白底一行字。
   * 骨架只是形状，没有可点的东西；标题栏带和侧栏顶照常是拖动区（§5.5）。 */
  if (status === null) return <StartupSkeleton />
  if (!status.ok) return <StartupFailureScreen status={status} />
  return (
    <QueryClientProvider client={queryClient}>
      <AppInner initialUi={ui ?? EMPTY_UI} />
    </QueryClientProvider>
  )
}

/** 启动骨架（I2）：结构与正式外壳同一套类名，尺寸由同一份令牌决定，打开后不跳位。
 *  不挂 .app-shell——那是「业务外壳已经起来」的标记（测试和截图都拿它判就绪）。 */
function StartupSkeleton() {
  return (
    <div className="app startup-skel" role="status" aria-label="正在打开数据">
      <nav className="side" aria-hidden="true">
        <div className="side-tb"><b>闪记</b></div>
        <div className="skel-side">{Array.from({ length: 6 }, (_, i) => <i key={i} />)}</div>
      </nav>
      <div className="work">
        <div className="maincol">
          <header className="tb" aria-hidden="true" />
          <div className="mainwrap">
            <div className="sheet">
              <div className="skeleton" aria-hidden="true">{Array.from({ length: 6 }, (_, i) => <i key={i} />)}</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/* ── 拒开页视图解析（4.3 各状态）────────────────────────────
 * 页面只画「标题 + 一句说明 + 按钮 + 底栏错误代码 + 可折叠详细信息」，
 * 状态判断全部收进 refusalView()，好让测试不点按钮也能验状态。 */

type RefusalAction =
  | 'upgrade'        // 备份并升级 / 重试 / 正在升级…
  | 'backupDir'      // 打开备份目录
  | 'upgradeReport'  // 打开升级报告
  | 'dataDir'        // 打开数据目录
  | 'report'         // 打开诊断报告
  | 'relaunch'       // 重新启动
  | 'wait'           // 继续等待（仅收起耗时提示）
  | 'forceQuit'      // 强制退出
  | 'quit'           // 退出

interface RefusalView {
  /** 卡片大标题——说发生了什么，不含英文代码。 */
  title: string
  /** 一句说明：数据动没动、下一步做什么。 */
  lede: string
  /** 底栏「错误代码」前的补充小字（如「数据版本 2，需要 3」）。 */
  codeExtra?: string
  actions: RefusalAction[]
  /** 有没有要展示的「详细信息」——没有内容时底栏也不出开关。 */
  hasDetail: boolean
}

/** 升级结果 → 卡片换成的状态（R5-d/e/f/g/h 与 R7 本次态）。
 *  合并操作指引优先使用结构化原因；兼容其余已有失败结果。 */
function upgradeOutcome(result: DatabaseUpgradeResult): 'blocked' | 'sidecar-needs-review' | 'sidecar-retryable' | 'sidecar' | 'report-failed' | 'not-started' | 'unverifiable' | 'incomplete' | 'done' {
  if (result.ok) return 'done'
  if (result.blocked) return 'blocked'
  if (result.failureReason === 'SIDECAR_NEEDS_REVIEW') return 'sidecar-needs-review'
  if (result.failureReason === 'SIDECAR_RETRYABLE') return 'sidecar-retryable'
  const msg = result.message
  if (msg.includes('伴随文件') || msg.includes('临时文件')) return 'sidecar'
  if (msg.includes('报告没能写完') || msg.includes('报告写入失败')) return 'report-failed'
  if (msg.startsWith('没有开始升级')) return 'not-started'
  if (result.schemaVersion === null) return 'unverifiable'
  return 'incomplete'
}

/** 合并重试说明由服务直接给出；其余数据状态由版本、步骤生成。 */
function upgradeStateText(result: DatabaseUpgradeResult, status: StartupStatus): string {
  if (result.ok) return '升级完成，正在重新打开…'
  if (result.blocked?.schemaVersion != null) return `升级未完成，数据库当前为第 ${result.blocked.schemaVersion} 版。`
  if (result.failureReason === 'SIDECAR_RETRYABLE') return result.message
  if (upgradeOutcome(result) === 'not-started') return '没有开始升级，数据未改动。请确认当前数据版本后再试。'
  if (result.schemaVersion === null) return '当前版本无法复核，请保留数据并查看报告。'
  /* 2→3、3→4 同一口径：本次先升过前面几步的说「已升到」，一步没成的说「数据未改动」 */
  const stepFrom = result.failedStep === '2→3' ? 2 : result.failedStep === '3→4' ? 3 : null
  if (stepFrom !== null && result.schemaVersion === stepFrom) {
    return (status.migration?.found ?? stepFrom) < stepFrom && result.completedVersion === stepFrom
      ? `已升到第 ${stepFrom} 版，第 ${stepFrom}→${stepFrom + 1} 步失败；库仍为第 ${stepFrom} 版，可用命令或再次点按钮继续。`
      : `升级未完成，数据库仍为第 ${stepFrom} 版，数据未改动；可再次点按钮重试。`
  }
  return `升级未完成，数据库当前为第 ${result.schemaVersion} 版。`
}

function refusalView(
  status: StartupStatus,
  blocked: DatabaseUpgradeBlock | undefined,
  result: DatabaseUpgradeResult | null,
  busy: boolean,
  forceAsk: boolean,
  fetchFailed: boolean,
): { view: RefusalView; outcome: ReturnType<typeof upgradeOutcome> | null } {
  const migration = status.migration
  // 能「备份并升级」的旧库：比本版旧的（现为第 1、2、3 版），与主进程 canUpgradeDatabase 一致
  const oldSchema = !!migration && migration.found >= 1 && migration.found < migration.expected
  /* 「打开升级报告」按钮只信主进程核验过的路径：blocked.reportPath 是标记里
   * 读出的原始值，没经过 userData 白名单，只能进详细信息，不能驱动按钮。 */
  const reportPath = result?.reportPath ?? status.upgradeReportPath ?? null

  /* 升级流程进行中的三个样子：等待 / 耗时较长（>10min 可强制退出）/ 完成待重启 */
  if (result?.ok) {
    return { outcome: 'done', view: {
      title: '升级完成', lede: upgradeStateText(result, status),
      actions: [], hasDetail: result.backupPaths.length > 0,
    } }
  }
  if (busy && forceAsk) {
    return { outcome: null, view: {
      title: '升级耗时较长',
      lede: '可以继续等待，也可以强制退出：未提交的升级步骤会回滚，已完成的步骤会保留；备份可能尚未完整，请核对后再恢复。重新打开闪记可确认当前版本并再试。',
      actions: ['wait', 'forceQuit'], hasDetail: true,
    } }
  }
  if (busy) {
    return { outcome: null, view: {
      title: '正在升级数据', lede: '正在备份并升级，请不要关闭闪记。',
      actions: ['upgrade', 'quit'], hasDetail: true,
    } }
  }

  /* R5-i：请求没走到结果层，无法判断升级是否发生 */
  if (fetchFailed) {
    return { outcome: null, view: {
      title: '无法确认升级结果',
      lede: '请退出后重新打开闪记，确认当前状态。',
      actions: ['quit', 'dataDir'], hasDetail: false,
    } }
  }

  /* 升级被阻止（启动即拦 / 本次升级后被拦） */
  if (blocked) {
    const unreadable = blocked.schemaVersion === null
    const session = !!result?.blocked
    return { outcome: 'blocked', view: {
      title: unreadable ? '无法确认上次升级的状态' : '升级已停止',
      lede: unreadable
        ? '为了安全，闪记已停止升级。请从备份恢复，或打开诊断报告查看情况。'
        : `${session ? '本次' : '上次'}升级没有通过检查。为了避免进一步改动，闪记已停止升级。请从备份恢复。`,
      actions: unreadable ? ['dataDir', 'report', 'quit'] : ['backupDir', ...(reportPath ? ['upgradeReport' as const] : []), 'quit'],
      hasDetail: true,
    } }
  }

  /* 本次升级后的失败结果（R5-d/e/f/g/h） */
  if (result) {
    const outcome = upgradeOutcome(result)
    switch (outcome) {
      case 'sidecar-needs-review': return { outcome, view: {
        title: '请保留数据并联系维护者',
        lede: '日志异常，不能自动合并。请保留数据目录，不要删除任何文件，把升级报告交给维护者。',
        actions: [...(reportPath ? ['upgradeReport' as const] : []), 'dataDir', 'quit'], hasDetail: true } }
      case 'sidecar-retryable': return { outcome, view: {
        title: '日志合并未完成，可以重试', lede: upgradeStateText(result, status),
        actions: ['upgrade', ...(reportPath ? ['upgradeReport' as const] : []), 'dataDir', 'quit'], hasDetail: true } }
      case 'sidecar': return { outcome, view: {
        title: '请先完全退出闪记',
        lede: '数据文件旁边有未合并的临时文件，通常说明闪记或旧版程序还在运行。请从托盘退出所有闪记，重新打开后再升级。闪记不会删除这些文件。',
        actions: ['quit', 'dataDir'], hasDetail: true } }
      case 'report-failed': return { outcome, view: {
        title: '升级报告没有写完',
        lede: `${result.completedVersion === 3 || result.message.includes('已升级到') || result.message.includes('已是') ? '升级已完成' : '升级未完成'}，但报告没能保存。没有自动重启，请退出后重新打开闪记，确认当前状态。`,
        actions: ['quit'], hasDetail: true } }
      case 'not-started': return { outcome, view: {
        title: '升级没有开始', lede: upgradeStateText(result, status),
        actions: ['upgrade', 'report', 'quit'], codeExtra: undefined, hasDetail: true } }
      case 'unverifiable': return { outcome, view: {
        title: '无法确认数据当前版本', lede: '请不要再次升级。保留数据，并打开升级报告查看情况。',
        actions: [...(reportPath ? ['upgradeReport' as const] : []), 'dataDir', 'quit'], hasDetail: true } }
      default: return { outcome, view: {
        title: '升级没有完成', lede: upgradeStateText(result, status),
        actions: ['upgrade', ...(reportPath ? ['upgradeReport' as const] : []), 'quit'], hasDetail: true } }
    }
  }

  /* 版本拒开 */
  if (oldSchema) {
    return { outcome: null, view: {
      title: '需要升级数据',
      lede: '这份数据来自旧版闪记。升级时每一步都会先备份，某一步失败时那一步不会改动数据。',
      codeExtra: `数据版本 ${migration.found}，需要 ${migration.expected}`,
      actions: ['upgrade', 'dataDir', 'quit'], hasDetail: true } }
  }
  if (migration && migration.found > migration.expected) {
    return { outcome: null, view: {
      title: '需要更新闪记',
      lede: '这份数据由更新版本的闪记创建，当前版本无法打开。数据没有改动，请安装最新版闪记后再打开。',
      codeExtra: `数据版本 ${migration.found}，当前支持 ${migration.expected}`,
      actions: ['quit', 'dataDir'], hasDetail: true } }
  }

  /* R4 细分 + 通用 + R3（启动状态本身没取到） */
  if (status.code === 'PRELOAD_UNAVAILABLE') {
    return { outcome: null, view: {
      title: '闪记没有正常启动',
      lede: '界面组件未能加载，数据未受影响。请从托盘退出闪记后重新打开。',
      actions: [], hasDetail: false } }
  }
  if (!status.dbPath) {
    return { outcome: null, view: {
      title: '无法读取启动状态',
      lede: '数据未受影响。请退出后重新打开闪记；如果反复出现，请打开诊断报告。',
      actions: ['relaunch', 'report', 'quit'], hasDetail: false } }
  }
  switch (status.failureKind) {
    case 'corrupt': return { outcome: null, view: {
      title: '数据文件已损坏', lede: '闪记没有修改这份数据。请从最近的备份恢复。',
      actions: ['backupDir', 'report', 'quit'], hasDetail: true } }
    case 'busy': return { outcome: null, view: {
      title: '数据文件正被其他程序使用',
      lede: '可能有另一个闪记或旧版程序在运行。请先关闭它们，再重新打开闪记。',
      actions: ['relaunch', 'quit'], hasDetail: true } }
    case 'notadb': return { outcome: null, view: {
      title: '这不是闪记的数据文件',
      lede: '数据目录里的 data.db 不是闪记创建的，闪记没有修改它。',
      actions: ['dataDir', 'quit'], hasDetail: true } }
    default: return { outcome: null, view: {
      title: '数据文件无法打开',
      lede: '闪记没有修改这份数据。可以从最近的备份恢复，或打开诊断报告查看情况。',
      actions: ['backupDir', 'report', 'quit'], hasDetail: true } }
  }
}

function StartupFailureScreen({ status }: { status: StartupStatus }) {
  const [message, setMessage] = useState('')
  const [upgradeResult, setUpgradeResult] = useState<DatabaseUpgradeResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const [forceAvailable, setForceAvailable] = useState(false)
  const [waitDismissed, setWaitDismissed] = useState(false)
  const [detailOpen, setDetailOpen] = useState(false)
  const [manualOpen, setManualOpen] = useState(false)
  const [fetchFailed, setFetchFailed] = useState(false)
  useEffect(() => {
    if (!busy || upgradeResult?.ok) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      try {
        const response = await window.api?.request('app.canForceQuitUpgrade', undefined)
        if (!cancelled) setForceAvailable(response?.ok === true && response.value === true)
      } catch {
        if (!cancelled) setForceAvailable(false)
      }
      // 定时器只安排查询，可用状态完全由主进程退出闸判定。
      if (!cancelled) timer = setTimeout(() => { void poll() }, 1000)
    }
    void poll()
    return () => { cancelled = true; clearTimeout(timer) }
  }, [busy, upgradeResult?.ok])
  const busyRef = useRef(false)
  useEffect(() => onUiWarning(setMessage), [])
  const upgrade = async () => {
    if (!window.api || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setForceAvailable(false)
    setWaitDismissed(false)
    setAttempted(true)
    setMessage('')
    setUpgradeResult(null)
    setFetchFailed(false)
    try {
      const response = await window.api.request('app.upgradeDatabase', undefined)
      if (response.ok) {
        const result = response.value as DatabaseUpgradeResult
        console.warn('升级结果原始诊断：', result.message)
        setUpgradeResult(result)
        if (result.ok) return // 重启期间继续禁用，显示完成状态。
      } else setMessage(rpcErrorText(response))
    } catch {
      setFetchFailed(true)
    }
    busyRef.current = false
    setForceAvailable(false)
    setBusy(false)
  }
  const call = async (method: string, okText = '已发送请求') => {
    if (!window.api) return
    let result
    try { result = await window.api.request(method, {}) }
    catch (error) { setMessage(rpcErrorText(error)); return }
    /* 复制通道就算路由成功也可能回报 copied:false（状态过期没有命令可写）——
     * 那句「已复制」不能是假话。 */
    if (result.ok && result.value && typeof result.value === 'object' && 'copied' in result.value && !(result.value as { copied: boolean }).copied) {
      setMessage('没有可复制的命令')
      return
    }
    if (result.ok && result.value && typeof result.value === 'object' && 'opened' in result.value && !(result.value as { opened: boolean }).opened) {
      setMessage('没能打开，请从数据目录里找')
      return
    }
    setMessage(result.ok ? okText : rpcErrorText(result))
  }

  const blocked = upgradeResult?.blocked ?? status.upgradeBlocked
  const forceAsk = busy && !upgradeResult && forceAvailable && !waitDismissed
  const { view, outcome } = refusalView(status, blocked, upgradeResult, busy, forceAsk, fetchFailed)
  const migration = status.migration
  // 能「备份并升级」的旧库：比本版旧的（现为第 1、2、3 版），与主进程 canUpgradeDatabase 一致
  const oldSchema = !!migration && migration.found >= 1 && migration.found < migration.expected
  const reportPath = upgradeResult?.reportPath ?? status.upgradeReportPath ?? null
  const backupPaths = blocked?.backupPaths ?? upgradeResult?.backupPaths ?? []
  /* 手动升级仍需尝试过、有命令且未被阻止；日志合并指引不走 CLI。 */
  const manualEntry = !!oldSchema && !blocked && attempted && !busy && (migration?.commands.length ?? 0) > 0
    && outcome !== 'sidecar-needs-review' && outcome !== 'sidecar-retryable'

  const ACTION_LABEL: Record<RefusalAction, string> = {
    upgrade: upgradeResult?.ok ? '升级完成，正在重新打开…'
      : busy ? '正在升级…'
      : upgradeResult && !upgradeResult.ok ? '重试' : '备份并升级',
    backupDir: '打开备份目录', upgradeReport: '打开升级报告', dataDir: '打开数据目录',
    report: '打开诊断报告', relaunch: '重新启动', wait: '继续等待',
    forceQuit: '强制退出', quit: '退出',
  }
  const run: Record<RefusalAction, () => void> = {
    upgrade: () => void upgrade(),
    backupDir: () => void call('app.openBackupDirectory'),
    upgradeReport: () => void call('app.openUpgradeReport'),
    dataDir: () => void call('app.openDataDirectory'),
    report: () => void call('app.openStartupReport'),
    relaunch: () => void call('app.relaunch', '正在重新启动…'),
    wait: () => setWaitDismissed(true),
    forceQuit: () => void call('app.forceQuitUpgrade'),
    quit: () => void call('app.quit'),
  }

  return (
    <div className="app startup-failure" role="alert">
      <div className="solo-tb">
        <img className="logo" src={logoUrl} width={18} height={18} alt="" draggable={false} />
        <b>闪记</b>
      </div>
      <div className={`startup-card rf${detailOpen ? ' rf-open' : ''}`}>
        <h1>{view.title}</h1>
        <p className="rf-lede">{view.lede}</p>
        {/* 本次升级返回的结果第一行是实况（已提交/未通过核验等），在阻止态下也如实显示；
            换行后面的原始原因留在「详细信息」里。 */}
        {blocked && upgradeResult && !upgradeResult.ok && upgradeResult.message && (
          <p className="rf-lede">{upgradeStateText(upgradeResult, status)}</p>
        )}
        <div className="startup-actions">
          {view.actions.map((a, i) => (
            <button key={a} type="button"
              className={`b lg${i === 0 ? ' pri' : ''}${a === 'quit' || a === 'forceQuit' ? ' ghost' : ''}`}
              disabled={a === 'upgrade' ? busy || upgradeResult?.ok === true : a === 'quit' ? busy : undefined}
              onClick={run[a]}>
              {ACTION_LABEL[a]}
            </button>
          ))}
        </div>
        {message && <div className="startup-message" role="status">{message}</div>}
        <div className="rf-foot">
          <span className="rf-code">
            {view.codeExtra && <>{view.codeExtra} · </>}错误代码 <code>{status.code}</code>
            {status.failureDetail && <> · <code>{status.failureDetail}</code></>}
          </span>
          {view.hasDetail && (
            <button type="button" className="rf-more" aria-expanded={detailOpen}
              onClick={() => setDetailOpen(o => !o)}>
              详细信息<Icon name="chevD" size="xs" />
            </button>
          )}
        </div>
        {view.hasDetail && (
          <div className="rf-detail">
            <dl className="rf-dl">
              {status.dbPath && <><dt>数据文件</dt><dd>{status.dbPath}</dd></>}
              {status.reportPath && <><dt>诊断报告</dt><dd>{status.reportPath}</dd></>}
              {backupPaths.map(path => <Fragment key={path}><dt>备份位置</dt><dd>{path}</dd></Fragment>)}
              {reportPath && <><dt>升级报告</dt><dd>{reportPath}</dd></>}
              {blocked?.message && <><dt>原因</dt><dd>{blocked.message}</dd></>}
              {upgradeResult?.message && upgradeResult.message !== upgradeStateText(upgradeResult, status)
                && <><dt>诊断信息</dt><dd>{upgradeResult.message}</dd></>}
            </dl>
            {manualEntry && (
              <button type="button" className="rf-manual" aria-expanded={manualOpen}
                onClick={() => setManualOpen(o => !o)}>
                手动升级（高级）<small>不经过界面，自己用命令迁移</small><Icon name="chevD" size="xs" />
              </button>
            )}
            {manualEntry && manualOpen && (
              <ol className="startup-steps">
                <li>完全退出闪记（包括托盘图标）。</li>
                <li>在项目目录{migration!.commands.length > 1 ? '依次' : ''}运行迁移命令：
                  <span className="startup-cmdrow">
                    <code className="startup-cmd">{migration!.commands.join('\n')}</code>
                    <button type="button" className="b sm" onClick={() => void call('app.copyMigrationCommand', '已复制命令')}>复制命令</button>
                  </span>
                </li>
                <li>再打开闪记。若已升到第 2 版，只需执行最后一条命令；备份路径须为全新路径。</li>
              </ol>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * 远程浏览器的登录闸。**本机窗口原样穿过**——
 * `isRemotePage()` 判的是「没有 contextBridge ＋ 页面是 https」，
 * Electron 窗口两条都不满足。
 *
 * 放在 `AppInner` 外面而不是里面：里面有几十个 hook，
 * 而登录与否会切换整棵树，夹在 hooks 中间早退会破坏 hooks 顺序。
 */
function RemoteGate({ children }: { children: React.ReactNode }) {
  const remote = isRemotePage()
  const [authed, setAuthed] = useState<boolean | null>(remote ? null : true)

  useEffect(() => {
    if (!remote) return
    void checkSession().then(setAuthed)
  }, [remote])

  if (!remote) return <>{children}</>
  /* 还在问服务器。**这一帧不能渲染登录页**——
   * 已登录的人每次刷新都闪一下登录框，看着像被登出了。 */
  if (authed === null) return <div className="app" />
  if (!authed) return <RemoteLogin onDone={() => setAuthed(true)} />
  return <>{children}</>
}

function AppInner({ initialUi }: { initialUi: UiPrefsSnapshot }) {
  useEffect(() => {
    startupMark('renderer.app-inner-mount')
    return observeFirstContent()
  }, [])
  /* M6：主题/页面/内置列表从 ui-state.json 恢复。
   * 值在 StartupGate 已经校验过一遍，这里只管取默认。 */
  const initialNav = resolveNav(initialUi.prefs)
  const [view, setView] = useState<AllView>(initialNav.view)
  const [page, setPage] = useState<Page>(initialNav.page)
  const [mydayView, setMydayView] = useState<MydayView>(initialNav.mydayView)
  const isQuad = page === 'myday' && mydayView === 'quad'
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('general')
  const [indexCollapsed, setIndexCollapsed] = useState(initialUi.prefs.indexCollapsed ?? false)
  /* 「开始使用」卡片的关闭态：存 ui-prefs，点过「知道了」就不再出现（5.3）。 */
  const [startCardDismissed, setStartCardDismissed] = useState(initialUi.prefs.startCardDismissed ?? false)
  /* v4：量 `.work`（侧栏右边那一整段，含详情），不量 `.mainwrap`——
   * 详情停靠后 mainwrap 会变窄，量它会让 inline/drawer 来回翻（§5.4）。 */
  const [workWidth, setWorkWidth] = useState(0)
  const workRef = useRef<HTMLDivElement>(null)
  const mainwrapRef = useRef<HTMLDivElement>(null)
  const [tbHost, setTbHost] = useState<HTMLElement | null>(null)
  const narrow = useMedia(NARROW_QUERY)
  const searchRef = useRef<HTMLInputElement>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [dateEditorId, setDateEditorId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query)
  /* AI 写（P2 线 D1）的 toast 多两样：副文案「按 AI 建议」和「撤销」按钮——
   * 撤销按钮要多给几秒，3200ms 不够找到按钮。 */
  const [toasts, setToasts] = useState<{ id: number; text: string; sub?: string; undo?: () => void; tone?: ToastTone }[]>([])
  const toastId = useRef(0)

  const [filter, setFilter] = useState<Filter>({})
  const [savedId, setSavedId] = useState<string | null>(null)

  const [selecting, setSelecting] = useState(false)
  const [checkedIds, setChecked] = useState<Set<string>>(new Set())
  /**
   * 全局快捷键按下的次数。计数器不是布尔——布尔要「用完置回」，
   * 而且连按两次时第二次会因为值没变被丢掉。
   */
  const [quickAddNonce, setQuickAdd] = useState(0)
  const [confirmingBatch, setConfirmingBatch] = useState(false)
  const [confirmingItem, setConfirmingItem] = useState<string | null>(null)
  const [menu, setMenu] = useState<{ ids: string[]; at: MenuAt; anchor?: HTMLButtonElement } | null>(null)
  const [viewer, setViewer] = useState<{ itemId: string; index: number } | null>(null)
  const [shapes, setShapes] = useState(false)
  /* 通知定位来的那条：滚动到位 + 行上闪一下。与 selectedId 分开记——
   * 用户也可能正好选中了同一条，那不算「通知定位」。 */
  const [flashId, setFlashId] = useState<string | null>(null)
  /* 详情文本框的失败草稿存档（R1）：会话级、按 `事项id:字段` 隔离。
   * 放在 App 而不是 DetailPane——关详情、切条目都只是卸载组件，
   * 存档必须活得比组件久，「没保存成功的字」才不会跟着丢。 */
  const [draftStore] = useState<DraftStore>(() => new Map())

  // ── DevPanel ──
  const [scenario, setScenario] = useState<Scenario>('normal')
  const [net, setNet] = useState<NetMode>('instant')
  const [todayOverride, setTodayOverride] = useState(todayKey())
  /* 「今天」被人为钉过（DevPanel 选的、测试 setToday 注入的）就永远以它为准，
   * 跨零点校准不再跟着墙上时间走。todayIsOverridden 只认人工覆写——
   * render 里的 syncToday 是 App 自身镜像，不在这个口径里。 */
  const manualToday = useRef(todayIsOverridden())
  /* render 期间与 syncToday 同一拍同步进 ref：createBackend 的 today 闭包
   * 永远读到最新业务日，日切不用为了刷这个闭包去重建整个 client。 */
  const todayRef = useRef(todayOverride)
  /* 归属（P1 批次 4）：工程 / 日常 / 全部。`all` 是「两边一起看」，
   * 库里的归属只有 work/daily 两个值。默认工程，缺偏好按工程走。 */
  const [domain, setDomain] = useState<DomainSel>(initialUi.prefs.domain ?? 'work')
  /* 「我的一天」正在看哪一天：null = 跟着今天走（日期翻篇自动跟上），
   * 点了月历/日志是具体那天，「回到今天」置回 null。 */
  const [myDaySel, setMyDaySel] = useState<string | null>(null)
  /* 行右键「改日…」的目标。菜单本体关掉之后弹层还要活着，所以单独存。 */
  const [planPick, setPlanPick] = useState<{ id: string; at: MenuAt } | null>(null)
  /* 截止日延期请求按顺序确认；取消清空待确认请求。 */
  const [delayQueue, setDelayQueue] = useState<(DelayRequest & { conflict?: boolean })[]>([])

  useEffect(() => {
    const node = workRef.current
    if (!node) return
    const measure = () => setWorkWidth(node.clientWidth || window.innerWidth)
    measure()
    window.addEventListener('resize', measure)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(node)
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure) }
  }, [])

  /* 焦点圈画在外层容器上的输入框：拿到焦点时整块滚进视口（返工 r2 · F2，见 lib/focus-ring） */
  useEffect(() => installRingReveal(document), [])

  /* 后端在这里选。scenario / net 一变就换一个 —— 换的是 transport，
   * 组件一行不动，这是 §2.1 那个「renderer 只依赖一个接口」的直接好处。
   * 「今天」不进依赖：日切只换日期不该重建 client（IPC 会重订阅、
   * HTTP 会重开 SSE）。mock 的 today 走 todayRef，照样读到新日期。 */
  const backend = useMemo(
    () => createBackend({ scenario, net, today: () => todayRef.current }),
    [scenario, net])

  const qc = useQueryClient()

  const backupQuery = useQuery({
    queryKey: ['backup-status'],
    queryFn: () => backend.client!.request<import('./components/SettingsView').BackupStatusView>('backup.status'),
    enabled: !import.meta.env.DEV && !isRemotePage(),
    staleTime: 5_000,
  })
  /* `backup.run` **失败时也是正常 resolve**（`core/src/backup.ts` 返回
   * `{ ok:false, error }`，不抛）——所以只 `.then()` 就报「已生成」是错的：
   * 备份根本没生成，用户却以为有了。**必须看返回值里的 `ok`。**
   * `.catch()` 只兜 RPC 层本身的失败（备份未接入、通道断了）。 */
  const runBackup = () => {
    void backend.client!.mutate<{ ok: boolean; error?: string }>('backup.run')
      .then(r => {
        if (!r.ok) console.warn('备份失败原始诊断：', r.error)
        if (r.ok) toast('备份已生成')
        else toast('备份没有完成，请重试。', { tone: 'error' })
      })
      .catch(() => toast('备份失败，请查看设置页状态', { tone: 'error' }))
      /* 成功要刷新「上次备份」，失败要刷新出 `lastError`——两条路都得刷。 */
      .finally(() => { void qc.invalidateQueries({ queryKey: ['backup-status'] }) })
  }
  const openBackupDirectory = () => {
    void backend.client!.request('backup.openDirectory')
      .catch(() => toast('无法打开备份目录', { tone: 'error' }))
  }

  useChangeSubscription(backend.client!, qc)
  const itemsQuery = useItems(backend.client!)
  const items = useMemo(() => itemsQuery.data ?? [], [itemsQuery.data])
  const loading = itemsQuery.isPending
  /* 载入失败（1.4.4 B3 · I1）：查询出错且手里没有可信的旧数据——和空库分开，不能说「还没有事项」。
   * 返工 r1：缓存里是空数组（先成功拉到空库、之后重拉失败）也算没有旧数据——空缓存不能当成「确实是空库」，
   * 否则会一直挂着「开始使用」卡。缓存里有旧事项时照旧显示旧数据，只弹 toast 说失败。 */
  const loadFailed = itemsQuery.isError && !(itemsQuery.data && itemsQuery.data.length > 0)
  /* 本地延期记录（详情的「延期记录」节 + 统计的「延期原因」共用一路）。 */
  const delaysQ = useDelays(backend.client!)
  const delays = useMemo(() => delaysQ.data ?? [], [delaysQ.data])

  /* 提醒（批次 6）：「没回应」标记集与设置。reminders.* 全是 local-only——
   * 只有本机 ipc 通道才有这两扇门；远程页/假数据下保持空集，小标不出现。 */
  const unansweredQ = useUnansweredReminders(backend.client!, backend.kind === 'ipc')
  const unansweredIds = useMemo(() => new Set(unansweredQ.data ?? []), [unansweredQ.data])
  const reminderSettingsQ = useReminderSettings(
    backend.client!, backend.kind === 'ipc' && settingsOpen)

  /* 归属池：我的一天/全部/日历/统计/搜索都从它出（任务单 §3.3）。
   * `all` 是「两边一起看」；问题只能是工程，日常下天然没有它。
   * 放在 handle* 之前——新建、改安排日都要拿它。 */
  const domItems = useMemo(
    () => (domain === 'all' ? items : items.filter(it => (it.domain ?? 'work') === domain)),
    [items, domain])
  /* 首次使用（T12）：全库没有任何事项才算——所有归属、含已完成、不分类型。
   * 列表还在载入时不动用这个判定，免得首帧闪一下新手空态。 */
  const firstUse = !loading && !loadFailed && items.length === 0
  /* 当前归属为空：全库有东西、这一边没有——空态给切换入口，不说「没有事项」 */
  const domainEmpty = !firstUse && domain !== 'all' && domItems.length === 0
  const myDay = myDaySel ?? todayOverride
  /* I1：.mainwrap 是所有页共用的滚动容器——换页/换视图时把滚动位置归零，
   * 不然上一页滚到哪儿，新页面就停在哪儿。useLayoutEffect 保证绘制前完成，
   * 用户看不到「先停在旧位置再跳回顶」的一帧。 */
  useLayoutEffect(() => {
    if (mainwrapRef.current) mainwrapRef.current.scrollTop = 0
  }, [page, view, mydayView, savedId, myDay, domain])
  /* 我的一天各池（要做/四象限/顺延/新建/做完/记录/归属小字）：见 hooks/useMyDayPools */
  const { mydayTodo, quadItems, mydayCarried, mydayNew, mydayDone, mydayLogs, mydayRemain } =
    useMyDayPools({ domItems, items, myDay, todayOverride })

  /* 1.4.4 B3：侧栏的迷你月历与「记录」日志撤掉——看别的日子走日历页（点日期回到我的一天），
   * 记录在「全部事项」里按类型筛出。 */

  /* 导语：只在看「今天」时出现（任务单 §3.4-3）。 */
  const mydayLede = useMemo(() => {
    const t = todayOverride
    if (myDay !== t) return null
    const { hour } = businessDateTimeParts(Date.now())
    const hello = hour < 11 ? '早上好' : hour < 13 ? '中午好' : hour < 18 ? '下午好' : '晚上好'
    const open = mydayTodo
    const k = open.filter(it => it.dueAt === t).length
    const overdue = open.filter(it => it.dueAt && it.dueAt < t).length
    const nowMs = Date.now()
    let next: number | null = null
    for (const it of domItems) {
      /* 「下一条提醒」只算没做完的——已完成事项留着的提醒实际不会再响（终验 D3） */
      if (!it.remindAt || it.status === 'DONE' || !closable(it.type)) continue
      const inst = parseReminderInstant(it.remindAt)
      if (inst === null || inst <= nowMs || businessDateTimeParts(inst).date !== t) continue
      if (next === null || inst < next) next = inst
    }
    const p = next === null ? null : businessDateTimeParts(next)
    const summary = daySummaryParts(k, overdue, p ? [`${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`] : [])
    /* 1.4.4 B3：导语里只有「已逾期」用赭红，「今天截止」是普通字色 */
    const deadlines = summary.deadlines ? <>{k > 0 ? `${k} 件今天截止` : null}{k > 0 && overdue > 0 ? '、' : null}
      {overdue > 0 ? <em>{overdue} 件已逾期</em> : null}</> : null
    const tail = summary.reminders ? `${summary.reminders}。` : ''
    /* 5.2 导语分三态：首次使用只问候；今天没排事明说；都有做完的才说「都做完了」 */
    if (items.length === 0) return `${hello}。`
    if (open.length === 0 && mydayDone.length === 0) return `${hello}。今天还没有安排。${tail}`
    if (open.length === 0) return `${hello}。今天的事都做完了。${tail}`
    return <>{hello}。还剩 {open.length} 件，{deadlines}
      {summary.reminders && <>{summary.deadlines ? '；' : ''}{summary.reminders}</>}
      {!summary.deadlines && !summary.reminders && summary.text}。</>
  }, [domItems, items, myDay, todayOverride, mydayTodo, mydayDone])

  // DevPanel 场景/网络切换：client 身份已变，固定 queryKey 会被 staleTime: Infinity 判为新鲜，
  // 不能依赖订阅首次 resubscribe 的隐式失效（时序上仍可能用旧 queryFn）。显式失效当前 active 查询，
  // 并清理旧场景的选中态，避免右栏残留。
  const prevClientRef = useRef(backend.client)
  useEffect(() => {
    if (prevClientRef.current !== backend.client) {
      void qc.invalidateQueries({ queryKey: ['items'] })
      void qc.invalidateQueries({ queryKey: ['filters'] })
      void qc.invalidateQueries({ queryKey: ['templates'] })
      setSelectedId(cur => (cur ? null : cur))
      prevClientRef.current = backend.client
    }
  }, [backend.client, qc])

  // 必须在 render 期间同步设置，不能放 effect 里：
  // effect 在 render 之后才跑，下面的 useMemo 会先拿旧的"今天"算一遍，
  // 界面就要闪一帧旧分组。syncToday 只是 App 自身镜像，不是人工覆写——
  // 卸载要清掉，不然重挂会把自己写过的值当成注入的「今天」，校准不装。
  syncToday(todayOverride)
  todayRef.current = todayOverride
  useEffect(() => () => { unsyncToday() }, [])

  /* 日切校准：业务日跟着本机墙上时间走（零点定时器、30s 兜底、可见/聚焦、主进程换日广播），
   * manualToday 钉住的「今天」不动。见 hooks/useDayRollover。 */
  useDayRollover({ client: backend.client, manualToday, todayRef, onDayChange: setTodayOverride })

  /* 缓存里依赖业务日的只有「近 7 天/近 30 天」这一族搜索：items.search 的
   * queryKey 由查询条件组成、不含日期（FindView），窗口跨零点即过期。
   * 其余查询（items/filters/templates/delays/reminders.*）都不按日期切片，
   * 日切不需要也不允许碰它们。
   * 先 cancelQueries 再 invalidateQueries：首次搜索还在途时，光失效
   * 只会让 refetch 复用在途 promise，旧日回包落进新日缓存还标成
   * 新鲜，之后不再补查（终验 I1）。取消走 revert 路径恢复请求前状态；
   * 首次请求恢复为 pending、无数据无错误，等取消落定再失效，活跃查询才按新日
   * 真正重发一次。 */
  useEffect(() => {
    const dateScoped = (q: { queryKey: readonly unknown[] }) =>
      q.queryKey[0] === 'items.search' && q.queryKey[4] !== 'all'
    void qc.cancelQueries({ predicate: dateScoped }, { revert: true })
      .then(() => qc.invalidateQueries({ predicate: dateScoped }))
  }, [qc, todayOverride])

  const toast = useCallback<ToastFn>((text, opts) => {
    const id = ++toastId.current
    setToasts(t => [...t, { id, text, sub: opts?.sub, undo: opts?.undo, tone: opts?.tone }])
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), opts?.undo ? 6500 : 3200)
  }, [])
  /* 只有一句话的失败回调（偏好落盘、设置页迟到的失败、旁注/体检的偏好写入）：报错语气的 toast。 */
  const toastError = useCallback((text: string) => toast(text, { tone: 'error' }), [toast])

  /* 提醒设置写入：mutate 直接把最新设置视图喂回缓存，省一次拉取；
   * 本地门面不该败，败了就提示一声。 */
  const onReminderConfigure = useCallback((patch: Record<string, unknown>) => {
    void backend.client!.mutate<ReminderSettingsView>('reminders.configure', patch)
      .then(v => qc.setQueryData(REMINDER_SETTINGS_KEY, v))
      .catch(e => toast(rpcErrorText(e, '提醒设置没能保存'), { tone: 'error' }))
  }, [backend.client, qc, toast])

  /* 界面偏好落盘：防抖合并，写失败也要让用户知道「没记住」而不是假记住。
   * 启动值不写回；旧 quad 页例外，需要一次回写规范化后的页面和视图。 */
  const persistedRef = useRef({ page: initialUi.prefs.page === 'quad' ? 'quad' : page, view, indexCollapsed, domain, mydayView, startCardDismissed })
  useEffect(() => {
    const prev = persistedRef.current
    if (prev.page === page && prev.view === view
      && prev.indexCollapsed === indexCollapsed && prev.domain === domain && prev.mydayView === mydayView
      && prev.startCardDismissed === startCardDismissed) return
    persistedRef.current = { page, view, indexCollapsed, domain, mydayView, startCardDismissed }
    saveUiPrefs({ page, view, indexCollapsed, domain, mydayView, startCardDismissed }, toastError)
  }, [page, view, indexCollapsed, domain, mydayView, startCardDismissed, toastError])

  /* 表格偏好：按视图分桶存，第 2 段 add `myday` 时不用再动这一层。
   * ref 里带全量 table 映射——main 的补丁是按顶层字段合并的，
   * 只交当前视图会把另一个视图的偏好冲掉。 */
  const tablePrefsRef = useRef<Record<string, TableViewPrefs>>(initialUi.prefs.table ?? {})
  const saveTablePrefs = useCallback((viewKey: string, prefs: TableViewPrefs) => {
    const next = { ...tablePrefsRef.current, [viewKey]: prefs }
    tablePrefsRef.current = next
    saveUiPrefs({ table: next }, toastError)
  }, [toastError])

  /* 日常归属下问题不出现：停在「问题」视图时切归属，一并挪到「全部」，
   * 不然那页只剩一个空壳入口还被藏着。 */
  useEffect(() => {
    if (view === 'SITE_ISSUE' && !typesForSide(domain).includes(view)) setView('all')
  }, [domain, view])

  /* 偏好文件损坏/写不进磁盘：启动时提示一次，不重复刷。
   * main 推来的提示（含「正在升级」）文案混着几类，通道里没有语气字段，按中性显示、不传 tone。 */
  const warnedRef = useRef(false)
  useEffect(() => {
    if (!warnedRef.current && initialUi.warning) {
      warnedRef.current = true
      toast(initialUi.warning)
    }
  }, [initialUi.warning, toast])

  /* 运行期间窗口位置/大小写不进磁盘：main 当场推过来（B6）。
   * 「只报一次、写成功后复位」由 main 的 UiStateStore 管，这里来一条弹一条。 */
  useEffect(() => onUiWarning(toast), [toast])

  /* 点了提醒通知 → main 让界面定位到那一条（阶段 2e）。
   * 先切回列表页再选中：用户可能正停在统计或设置页，
   * 只 setSelectedId 的话什么都不会发生，那比不响应更让人困惑。
   * 多选/搜索/筛选/弹层一并清掉——它们都可能把目标行挤出结果集，
   * 弹层（菜单/查看器/确认框）开着还会把定位遮在后面。
   * 组件内部的弹层（列表的筛选、详情的日期选择器）App 够不着，
   * 统一走 esc-stack 按栈全部关掉（B2）。 */
  useEffect(() => onFocusItem(id => {
    dismissAllLayers()
    noticeId.current = id
    setPage('all')
    setView('all')
    setSavedId(null)
    setQuery('')
    setFilter({})
    setSelecting(false)
    setChecked(new Set())
    setMenu(null)
    setViewer(null)
    setConfirmingItem(null)
    setConfirmingBatch(false)
    setSelectedId(id)
    setFlashId(id)
  }), [])

  /* 全局快捷键 `Ctrl+Alt+N` → 光标进「添加」框。
   *
   * **先把视图切到能添加的状态再计数**：搜索中、多选中
   * 根本没有添加框，只 bump 计数的话快捷键看着毫无反应——
   * 那比不做还糟，用户不会知道是视图的问题。 */
  useEffect(() => onQuickAdd(() => {
    setPage('all')
    setSelecting(false)
    setChecked(new Set())
    setQuery('')
    setQuickAdd(n => n + 1)
  }), [])

  /* 早上汇总卡「打开我的一天」→ 切到我的一天页（批次 6）。
   * 窗口要不要拉起归 main 管；这里只把视图摆对、把弹层清掉。 */
  useEffect(() => onOpenMyDay(() => {
    dismissAllLayers()
    setPage('myday')
    setMydayView('list')
    setMyDaySel(null)
    setQuery('')
    setSelecting(false)
    setChecked(new Set())
  }), [])

  /* 「打开这条」是清除没回应标记的第一条路径（§3.2）：详情打开即算看到了，
   * 标记当场清掉，托盘小点跟着退。清不掉不追——标记还在，下次打开再清。 */
  useEffect(() => {
    if (backend.kind !== 'ipc' || !selectedId || !unansweredIds.has(selectedId)) return
    void backend.client!.mutate('reminders.clearUnanswered', { ids: [selectedId] })
      .catch(() => undefined)
  }, [backend.kind, backend.client, selectedId, unansweredIds])

  /** 通知定位的目标 id。选中集被结果集对账清掉时，只有它能换来一句提示。 */
  const noticeId = useRef<string | null>(null)

  /* 关详情：焦点还给刚才那一行；行已不在屏上就落回列表容器（M4）。 */
  const closeDetail = useCallback(() => {
    setSelectedId(cur => {
      if (cur) requestAnimationFrame(() => focusRowOrList(cur))
      return null
    })
  }, [])

  /* Esc 分层（冒泡层）：弹层（弹窗/菜单/查看器）在捕获阶段就把 Esc 吃掉了
   * ——见 lib/esc-stack.ts。能落到这里的只剩「退多选 → 关详情」。 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (selecting) { setSelecting(false); setChecked(new Set()); return }
      if (selectedId) closeDetail()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [selecting, selectedId, closeDetail])

  /* Ctrl/⌘+F → 搜索页并把光标放进搜索框。全局可用，不抢输入框的正字。
   * **模态开着时让位**：弹层/菜单/查看器在 esc-stack 里挂了号，
   * 这时全局抢焦点会把「框内搜索/菜单键盘流」打断。 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || (e.key !== 'f' && e.key !== 'F')) return
      if (escDepth() > 0) return
      e.preventDefault()
      setPage('find')
      requestAnimationFrame(() => {
        const input = searchRef.current
        input?.focus()
        input?.select()
      })
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  /* 乐观更新 ＋ **只回滚受影响的那几条** ＋ 用 main 返回的权威 Item 对账。
   * 为什么不能用整份快照回滚，见 lib/queries.ts 里 useItemMutation 的注释。 */
  const act = useActions(backend.client!, toast)
  const pendingIds = act.pendingIds
  // 稳定回调：避免 ListPane 每次 render 都产生新函数导致 memo 失效
  const actRef = useRef(act)
  useEffect(() => { actRef.current = act })
  /* 再点同一行 = 关详情（M1）；焦点留在行上，是点击目标自带的，不用搬。
   * 键盘路径走 handleNavigate——幂等选中，不带「开关」语义，
   * 否则方向键顶到边界再按一下会把详情关掉。 */
  const handleSelect = useCallback((id: string) => setSelectedId(cur => cur === id ? null : id), [])
  const handleNavigate = useCallback((id: string) => setSelectedId(id), [])
  const handleToggle = useCallback((id: string) => { void actRef.current.toggleDone([id]) }, [])
  const handleQuadPriority = useCallback((id: string, priority: 'high' | 'normal') => {
    void actRef.current.patch(id, { priority }, '修改优先级')
  }, [])
  /* 四象限换格 / 紧急切换：一次 patch，priority 与 manualUrgent 一起（四象限 v4） */
  const handleQuadPatch = useCallback((id: string, p: QuadPatch) => {
    const label = p.priority === undefined ? (p.manualUrgent ? '标为紧急' : '取消紧急')
      : p.manualUrgent === undefined ? '修改优先级' : '换格'
    void actRef.current.patch(id, p, label)
  }, [])
  const handleCheck = useCallback((id: string) => setChecked(c => {
    const n = new Set(c)
    if (n.has(id)) n.delete(id); else n.add(id)
    return n
  }), [])
  const handleCheckAll = useCallback((ids: string[]) => setChecked(new Set(ids)), [])
  const handleOpenPhoto = useCallback((item: Item, index: number) => setViewer({ itemId: item.id, index }), [])
  const handleCreate = useCallback((text: string) => {
    void actRef.current.create({
      type: composeType(page === 'myday' ? 'myday' : view, domain),
      text,
      /* 我的一天页新建的排进「正在看的那天」——看着明天建，就是排明天。 */
      ...(page === 'myday' ? { myDayDate: myDay } : {}),
    },
    /* 新建事项归当前归属；「全部」视图下归工程（任务单 §3.3） */
    domain === 'all' ? 'work' : domain)
  }, [page, view, myDay, domain])
  /* 改安排日（详情「安排日」行 / 右键「改日…」/ 右键加入移出 / 批量加到今天共用）。
   * 提醒在原安排日那天的由 core 平移过去；**在别的日子的不动**——
   * 按任务单弹一句「提醒在 M/D，没跟着挪」，不静默跳过。 */
  const warnUnmovedReminders = useCallback((ids: string[]) => {
    const unmoved = [...new Set(items
      .filter(it => ids.includes(it.id))
      .map(it => {
        const rd = reminderDay(it)
        return rd !== null && rd !== it.myDayDate ? rd : null
      })
      .filter((d): d is string => d !== null))]
    if (unmoved.length) {
      toast(`提醒在 ${unmoved.map(d => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`).join('、')}，没跟着挪`)
    }
  }, [items, toast])
  const handlePlanDate = useCallback((ids: string[], date: string | null) => {
    if (date !== null) warnUnmovedReminders(ids)
    return actRef.current.setPlanDate(ids, date)
  }, [warnUnmovedReminders])
  /* 新记首次加入只写安排日，保留原截止日（包括已过期的截止日）。 */
  const handleAddNew = useCallback((ids: string[]) => {
    handlePlanDate(ids, myDay)
  }, [handlePlanDate, myDay])

  /* 哪天做独立于截止；只有真的往后挪截止才走延期说明。 */
  const requestPlanDate = useCallback(async (ids: string[], date: string | null): Promise<boolean> => {
    const changed = ids.filter(id => {
      const item = items.find(it => it.id === id)
      return (item?.myDayDate ?? null) !== date || (date === null && !!item?.remindAt)
    })
    if (changed.length && !await handlePlanDate(changed, date)) return false
    return true
  }, [items, handlePlanDate])
  const commitDates = useCallback(async (item: Item, draft: DateDraft, edit: DateEditContext) => {
    // 直接读取已保存事项，避免未刷新或失败回滚后的查询缓存误判成功步骤。
    const saved = await backend.client!.request<Item>('items.get', { id: item.id })
    const ok = await writeEditedDateDraft(saved, draft, edit, {
      plan: date => handlePlanDate([item.id], date),
      reminder: remindAt => actRef.current.patch(item.id, { remindAt }, '修改提醒'),
      due: dueAt => actRef.current.patch(item.id, { dueAt }, '修改截止'),
      delay: newDue => setDelayQueue(q => [...q, { id: item.id, newDue, conflict: edit.changedElsewhere.has('dueAt') }]),
    })
    if (ok) for (const field of DATE_FIELDS) {
      if (edit.edited.has(field) && edit.changedElsewhere.has(field) && sameDateField(field, edit.saved, draft)) {
        const name = field === 'planDate' ? '哪天做' : field === 'remindAt' ? '提醒' : '截止日'
        toast(`${name}已在别处改过，已按你这次的修改保存`)
      }
    }
    return ok
  }, [backend.client, handlePlanDate, toast])
  const handleQuadPlan = useCallback((id: string, date: string | null) => {
    requestPlanDate([id], date)
  }, [requestPlanDate])

  /* 「都挪到今天」只改计划；到期条目已经在要做池。 */
  const handleCarryAll = useCallback(() => {
    requestPlanDate(mydayCarried.map(it => it.id), todayOverride)
  }, [mydayCarried, todayOverride, requestPlanDate])

  /* 延期弹窗：确认就调 `items.delay`。新调用只改截止日并留下延期记录，
   * 不在这一笔里改安排日或提醒。然后队列前进一格；取消 = 这一条和后面排着的都不挪。 */
  const handleDelayConfirm = useCallback((args: { toDue: string | null; reason: string | null; note: string }) => {
    const req = delayQueue[0]
    if (!req) return
    void actRef.current.delay(req.id, {
      trigger: 'due',
      toDue: args.toDue,
      reason: args.reason,
      note: args.note,
    }).then(ok => { if (ok && req.conflict) toast('截止日已在别处改过，已按你这次的修改保存') })
    setDelayQueue(q => q.slice(1))
  }, [delayQueue, toast])

  /* 队列里指着的事没了（被删/切场景）——整条收掉，别对着空弹窗。 */
  useEffect(() => {
    setDelayQueue(q => q.filter(r => items.some(i => i.id === r.id)))
  }, [items])

  const handleFilter = useCallback((f: Filter) => { setFilter(f); setSavedId(null) }, [])
  const handleToggleSelecting = useCallback(() => { setSelecting(v => !v); setChecked(new Set()) }, [])
  const handleSetSelecting = useCallback((value: boolean) => {
    setSelecting(value)
    if (!value) setChecked(new Set())
  }, [])
  const handleSaveFilter = useCallback((name: string) => {
    void actRef.current.saveFilter({ name, filter })
    setFilter({})
  }, [filter])

  /* 保存的筛选现在落库了（阶段 2c）——重开还在。
   * 之前是 useState，关掉应用就没了。 */
  const syncUi = useSyncUi(backend.client!, toast)
  const remoteUi = useRemoteUi(backend.client!, toast)
  const savedQuery = useSavedFilters(backend.client!)
  const templates = useTemplates(backend.client!)
  const saved = useMemo(() => savedQuery.data ?? [], [savedQuery.data])

  // 查询本身失败（比如 DevPanel 切了「必失败」）也要说话，不能只显示一个空列表。
  // 1.4.4 B3 · I1：手里没有数据时由列表区的出错态说（带重试）；
  // 已有旧数据（非空）、只是重拉失败时列表照旧，弹一句 toast；空缓存走出错态（返工 r1）。
  useEffect(() => {
    if (itemsQuery.isError && itemsQuery.data && itemsQuery.data.length > 0) {
      const e = itemsQuery.error
      toast(rpcErrorText(e, '载入失败'), { tone: 'error' })
    }
    // toast 每次 render 都是新函数，不进依赖表，否则每帧都弹
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsQuery.isError, itemsQuery.error])
  const itemsError = itemsQuery.error
  const loadError = useMemo(() => {
    if (!loadFailed) return null
    /* 返工 r1（设计方裁定）：界面上只给中文原因，不带错误码（1.4.3 T13）。
     * 原始诊断（码、英文原文）由 rpcErrorText 写进日志（console.warn → 渲染进程日志）。 */
    return {
      reason: rpcErrorText(itemsError, '操作没有完成，请重试。'),
      onRetry: () => { void itemsQuery.refetch() },
      retrying: itemsQuery.isFetching,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refetch 引用稳定
  }, [loadFailed, itemsError, itemsQuery.isFetching])

  // ── 视图筛选 ──
  // 不 memo 的话每次 render 都是新对象，下面 visible 的 useMemo 等于失效
  const activeFilter = useMemo(
    () => filterForSide(savedId ? saved.find(f => f.id === savedId)?.filter ?? {} : filter, domain),
    [savedId, saved, filter, domain])

  const visible = useMemo(() => {
    const t = todayOverride
    let pool: Item[]

    if (page === 'find' || isQuad) {
      /* 搜索页的命中走 items.search（FindView 自管），四象限视图直接分格——
       * 都不经 visible。给归属池兜底，对账范围由 detailScope 定。 */
      pool = domItems
    } else if (page === 'myday') {
      /* 清单要做池含当天截止/逾期；四象限仍看归属下全部未完成。 */
      pool = mydayTodo
    } else if (savedId) {
      pool = domItems
    } else {
      switch (view) {
        case 'plan':  pool = domItems.filter(it => it.status !== 'DONE' && !!it.dueAt); break
        case 'all':   pool = domItems; break
        default:      pool = domItems.filter(it => it.type === view)
      }
    }
    return page === 'find' ? pool : pool.filter(it => matches(it, activeFilter, t))
  }, [domItems, page, isQuad, view, activeFilter, savedId, todayOverride, mydayTodo])

  /* 选中对账用的范围。我的一天页上日志行点得开详情——
   * 只拿「要做」当范围会把它反手关掉；便签/做完了算进去留着余地。 */
  const detailScope = useMemo(() => {
    if (isQuad) return domItems
    if (page === 'myday') {
      const editing = domItems.filter(it => it.id === dateEditorId)
      return [...visible, ...mydayNew, ...mydayCarried, ...mydayDone, ...mydayLogs, ...editing]
    }
    /* 搜索页命中可能来自任何字段（含已做完的）、日历行完成即出格——
     * 对账范围都给归属池，别把开着详情的事项反手关掉。 */
    if (page === 'calendar' || page === 'find') return domItems
    return visible
  }, [page, isQuad, visible, mydayNew, mydayCarried, mydayDone, mydayLogs, domItems, dateEditorId])

  const counts = useMemo(() => ({
      plan:  domItems.filter(it => it.status !== 'DONE' && !!it.dueAt).length,
      all:   domItems.length,
      SITE_ISSUE: domItems.filter(it => it.type === 'SITE_ISSUE' && it.status !== 'DONE').length,
      WORK_TASK:  domItems.filter(it => it.type === 'WORK_TASK' && it.status !== 'DONE').length,
      WORK_NOTE:  domItems.filter(it => it.type === 'WORK_NOTE').length,
    } as Record<string, number>), [domItems])

  const tags = useMemo(
    () => [...new Set(domItems.flatMap(it => it.tags))].sort(),
    [domItems])

  const selected = items.find(it => it.id === selectedId) ?? null
  const viewerItem = viewer ? items.find(it => it.id === viewer.itemId) ?? null : null
  const checkedList = [...checkedIds]

  const title = savedId ? (saved.find(f => f.id === savedId)?.name ?? '清单') : view === 'all' ? '全部事项' : VIEW_TITLE[view]
  /* 1.6 段 1：「全部事项 → 待办」换成表格。清单（savedId）仍是列表——
   * 规格说其他视图外观行为不变，保存的筛选不算「待办」视图。 */
  const tableMode = page === 'all' && view === 'WORK_TASK' && !savedId

  /* 多选态没有详情：进入多选统一收掉选中项，退出也不自动重开——
   * 「多选+详情」是个二义性界面（批量操作对着哪一条？），不收会留脏关联。 */
  useEffect(() => {
    if (selecting) setSelectedId(null)
  }, [selecting])

  const canShowDetail = showsDetail(page)
  const detailOpen = canShowDetail && selected !== null && !selecting
  const layout = detailLayout(workWidth, page, narrow, mydayView)

  /* 选中与结果集对账（M4）+ 对账关掉详情后的替代焦点：见 hooks/useSelectionReconcile。
   * 两段 effect 的先后（替代焦点在前、对账在后）由 hook 内部保证。 */
  useSelectionReconcile({
    selectedId, setSelectedId, page, loading, query, deferredQuery,
    scope: detailScope, noticeId, toast, refocus: focusRowOrList,
  })

  /* 通知定位的行：滚到视口中央 + 闪烁提示。visible 进依赖是因为
   * 数据可能此刻才到——行渲染出来之前谈不上滚过去。 */
  useEffect(() => {
    if (!flashId) return
    const el = document.querySelector<HTMLElement>(
      `.listpane-rows [data-item-id="${CSS.escape(flashId)}"], .item-table [data-item-id="${CSS.escape(flashId)}"]`)
    if (el) el.scrollIntoView({ block: 'center' })
    const t = setTimeout(() => setFlashId(null), 1800)
    return () => clearTimeout(t)
  }, [flashId, visible])

  /* ── 事项右键菜单（M5）─────────────────────────────────
   * 动作全部复用现有 act.*，不在菜单里再造一套业务规则。
   * **作用域永远是「这一条」**——批量操作归批量工具栏（BatchBar），
   * 右键菜单混进批量分支只会两头出错：用户对着一条右键，
   * 却看见「删除 5 条」是惊吓，不是便利。
   * 右键不碰勾选集、也不切多选态——它只决定菜单对着谁。 */
  const openItemMenu = useCallback((id: string, at: MenuAt) => {
    if (!selecting) setSelectedId(id)
    setMenu({ ids: [id], at })
  }, [selecting])

  const closeMenu = useCallback(() => setMenu(null), [])

  const menuActions = useMemo<MenuAction[]>(() => {
    if (!menu) return []
    const it = items.find(i => i.id === menu.ids[0])
    if (!it) return []

    /* pending 中的条目禁用一切会再写它的动作——
     * 上一次写入还没落库，再发一笔只会制造「点了没反应/回滚乱跳」。 */
    const pending = pendingIds.has(it.id)
    const pendingHint = '正在保存，稍候'
    const done = it.status === 'DONE'
    const isNote = !closable(it.type)

    const acts: MenuAction[] = [
      { key: 'open', label: '查看详情',
        run: () => { setSelecting(false); setChecked(new Set()); setSelectedId(it.id) } },
    ]
    /* 记录（WORK_NOTE）不进闭环——整组状态动作都不出现，
     * 放一个灰掉的「标记完成」是拿假入口教育用户。 */
    if (!isNote) {
      const w = doneWord(it.type)
      acts.push({ key: 'done', label: done ? `撤销${w}` : `标记${w}`,
        disabled: pending, disabledHint: pendingHint,
        run: () => act.toggleDone([it.id]) })
      if (!done) {
        acts.push({ key: 'follow', label: '改成跟进中',
          disabled: pending || it.status === 'FOLLOW_UP',
          disabledHint: pending ? pendingHint : '已经是跟进中',
          run: () => act.setStatus([it.id], 'FOLLOW_UP') })
      }
      /* 按正在看的日子安排，只有改截止才算延期。 */
      const menuDay = page === 'myday' && mydayView === 'list' ? myDay : todayOverride
      const dayWord = menuDay === todayOverride ? '今天' : '这天'
      acts.push({ key: 'myday', label: `${isInMyDay(it, menuDay) ? '移出' : '加到'}${dayWord}`,
        disabled: pending, disabledHint: pendingHint,
        run: async () => {
          const removing = isInMyDay(it, menuDay)
          if (await requestPlanDate([it.id], removing ? null : menuDay) && removing
            && it.dueAt && it.dueAt <= todayOverride
            && inDayTodo({ ...it, myDayDate: undefined }, menuDay, todayOverride)) {
            toast('已移出；截止已到，仍会列在要做里')
          }
        } })
      /* 「改日」弹的是和详情「安排日」同一个 DatePanel。
       * 菜单本体先关（ItemMenu 的 run 在 onClose 之后），弹层另存 planPick。 */
      acts.push({ key: 'plan', label: '改日…',
        disabled: pending, disabledHint: pendingHint,
        run: () => setPlanPick({ id: it.id, at: menu.at }) })
    }
    if (!isNote) acts.push({ key: 'prio', label: it.priority === 'high' ? '取消高优先级' : '标记为高优先级',
      disabled: pending, disabledHint: pendingHint,
      run: () => void act.patch(it.id,
        { priority: it.priority === 'high' ? 'normal' : 'high' }, '修改优先级') })
    /* 紧急切换，显示规则同四象限行内按钮：截止在后天及以前且没手动标的，不给入口 */
    const urgentNext = isNote ? null : urgentToggle(it, todayOverride)
    if (urgentNext !== null) acts.push({ key: 'urgent', label: urgentNext ? '标为紧急' : '取消紧急',
      disabled: pending, disabledHint: pendingHint,
      run: () => void act.patch(it.id, { manualUrgent: urgentNext }, urgentNext ? '标为紧急' : '取消紧急') })
    acts.push(SEP)
    acts.push({ key: 'multi', label: '多选这条',
      run: () => { setSelecting(true); setChecked(new Set([it.id])) } })
    acts.push({ key: 'del', label: '删除…', danger: true,
      disabled: pending, disabledHint: pendingHint,
      run: () => setConfirmingItem(it.id) })
    return acts
    // act 每次 render 都变，但动作只在菜单打开的那一瞬间被点——
    // 用最新 act 闭包构建即可；菜单随 state 变化自然重建。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu, items, pendingIds, page, mydayView, myDay, todayOverride, requestPlanDate, toast])

  const menuTitle = menu
    ? (items.find(i => i.id === menu.ids[0])?.text ?? '').slice(0, 40)
    : undefined

  /* 切换页/视图/清单时一并清掉：旧详情、多选勾选、搜索词——
   * 哪一个留下来都会让详情栏指着不属于当前结果集的条目。 */
  const clearInteraction = useCallback(() => {
    setSelectedId(null)
    setSelecting(false)
    setChecked(new Set())
  }, [])

  /* 设置覆盖当前页面，分组只保存在本次运行的内存中。 */
  const openSettings = useCallback(() => {
    setSettingsOpen(true)
  }, [])
  const closeSettings = useCallback(() => setSettingsOpen(false), [])

  /* 同步状态行指定打开「与手机同步」。 */
  const openSyncSettings = useCallback(() => {
    setSettingsSection('sync')
    openSettings()
  }, [openSettings])

  useSettingsShortcut(openSettings)

  /* 右键「改日…」的目标条目——条目没了（被删/切场景）就不弹 */
  const planPickItem = planPick ? items.find(i => i.id === planPick.id) ?? null : null
  /* 延期弹窗当前这一条。队首事项的条目没了由上面的清队列 effect 兜底。 */
  const delayReq = delayQueue[0] ?? null
  const delayItem = delayReq ? items.find(i => i.id === delayReq.id) ?? null : null
  /* 详情「延期记录」节：这条的延期记录按时间倒序（§3.5）。 */
  const selectedDelays = useMemo(() => delays
    .filter(d => d.itemId === selectedId)
    .map(d => ({ atMs: d.atMs, rec: delayOf(d.content) }))
    .filter((d): d is { atMs: number; rec: DelayRecord } => d.rec !== null)
    .sort((a, b) => b.atMs - a.atMs), [delays, selectedId])

  const batchTasks = async (op: 'status' | 'priority', arg: { status?: CanonicalStatus; priority?: 'high' | 'normal' }) => {
    const ids = checkedList.filter(id => items.some(it => it.id === id && closable(it.type)))
    if (!ids.length) return
    const count = await act.batch(ids, op, arg)
    if (count !== null && ids.length < checkedList.length) toast(`已处理 ${count} 条，记录不参与`)
  }
  /* **set 不是 toggle**：按钮叫「加到今天」，用 toggle 会把已经在里面的踢出去。
   * 批量只改哪天做，不动截止。列表和表格共用这一份。 */
  const batchMyDay = async () => {
    const planned = checkedList.filter(id => items.some(it => it.id === id && closable(it.type)))
    if (planned.length && await requestPlanDate(planned, todayOverride)) {
      toast(`已加 ${planned.length} 条${planned.length < checkedList.length ? '，记录不参与安排' : ''}`)
    }
  }
  /* 只带模板需要的三个字段过去。**不把整条 Item 塞进模板**——
   * 那会把 id、时间戳、时间线一起存进去，下次应用时全是陈的。 */
  const batchSaveTemplate = (name: string) => {
    act.saveTemplate(name, items.filter(i => checkedIds.has(i.id))
      .map(i => ({ type: i.type, text: i.text, ...(i.category ? { category: i.category } : {}) })))
    setChecked(new Set())
  }

  /* ── 页边 AI 旁注（P2 线 D1）────────────────────────────
   * 只在「我的一天 · 清单 · 今天」出现；右栏放不下时折进页头（fold）。
   * client 只给本机壳：远程页/假后端里 gloss 一律当「没配好」。 */
  const glossClient = backend.kind === 'ipc' ? backend.client : null
  /* 先探可用性：没回包前 AI 一个像素都不画（I-2）；变更广播触发重取。 */
  const aiAvail = useAiAvail(glossClient)
  const mydayIds = useMemo(() => mydayTodo.map(it => it.id), [mydayTodo])
  useAssistVersion()
  const aiOrder = new Map(mydayOrderIds(myDay, domain).map((id, i) => [id, i + 1] as const))
  /* 号码和「取消 1 2 3 标记」只在确认 deep 可用时交给列表（R1-I1）：
   * 可用性没回来或是 false，一个号码都不画；缓存留着，重开 AI 即恢复。 */
  const aiOrderShown = aiAvail?.deep === true ? aiOrder : undefined

  const glossOn = page === 'myday' && !isQuad && myDay === todayOverride
  /* .has-rail 只在旁注真的会渲染时挂（I-2）：可用性没确认/知道了/待办<3 都不挂。
   * sheet 720 + 28 间距 + 232 旁注 + 一点余量；详情停靠时 .work 要让出详情宽 */
  const glossVisible = glossOn && aiAvail?.deep === true
    && mydayGlossVisible(mydayGlossState(myDay, domain, mydayIds))
  const railFits = glossVisible
    && workWidth - (detailOpen && layout === 'inline' ? detailWidth(narrow) : 0) >= 1008

  const handleAiAddToday = useCallback((pick: AssistPick, attr: { provider: string; model: string }) => {
    const it = items.find(i => i.id === pick.id)
    if (!it || !glossClient) return
    void aiWrite(glossClient, attr, 'items.batch', { ids: [pick.id], op: 'myDay' }, '加到今天', it.text, toast)
  }, [items, glossClient, toast])

  const glossProps = {
    client: glossClient, day: myDay, domain, todoIds: mydayIds, items: domItems,
    onAddToday: handleAiAddToday,
    /* 旁注只拿它报偏好写入失败（知道了 / 采纳顺序） */
    toast: toastError,
  }
  const aiNote = glossOn && !railFits ? <MydayGloss variant="fold" {...glossProps} /> : null

  /* 非列表页的载入态 / 出错态（列表页由 ListPane 自己画） */
  const pageBlock = loading
    ? <div className="skeleton" role="status" aria-label="正在载入">{Array.from({ length: 6 }, (_, i) => <i key={i} />)}</div>
    : loadError
      ? <EmptyState tone="error" title="没能载入事项" hint={loadError.reason}
          action={{ label: loadError.retrying ? '正在重试…' : '重试', onClick: loadError.onRetry, disabled: loadError.retrying }} />
      : null

  const mydayHeader = <MydayHeader view={mydayView} day={myDay} isToday={myDay === todayOverride} count={quadItems.length}
    onView={v => { if (v !== mydayView) { setMydayView(v); clearInteraction() } }} onBackToday={() => setMyDaySel(null)} />

  /* 详情内容两种放法共用：普通页面按 .work 宽度停靠/抽屉；表格页浮在表格上方（规格 12），
   * 不挤压表格。把这个节点单独拿出来，两种外壳不会各写一份 prop。 */
  const detailPane = selected ? (
    <DetailPane
      item={selected}
      onPatch={(patch, label, options) => act.patch(selected.id, patch, label, options)}
      onToggle={() => act.toggleDone([selected.id])}
      onStatus={s => act.setStatus([selected.id], s)}
      onPlanDate={d => requestPlanDate([selected.id], d)}
      onDateEditing={setDateEditorId}
      onDateCommit={(draft, edit) => commitDates(selected, draft, edit)}
      onDateWarning={toast}
      onDomain={d => act.setDomain([selected.id], d)}
      /* 截止日往后改/清空 → 延期弹窗（§3.5 due 支路） */
      onDelay={newDue => setDelayQueue(q => [...q, { id: selected.id, newDue }])}
      onDelete={() => act.remove([selected.id])}
      onOpenPhoto={i => setViewer({ itemId: selected.id, index: i })}
      onClose={closeDetail}
      onMenu={anchor => {
        const rect = anchor.getBoundingClientRect()
        setMenu({ ids: [selected.id], at: { x: rect.left, y: rect.bottom }, anchor })
      }}
      menuOpen={menu?.ids[0] === selected.id}
      drafts={draftStore}
      delays={selectedDelays}
      unanswered={unansweredIds.has(selected.id)}
    />
  ) : null

  return (
    <TbContext.Provider value={tbHost}>
    <div className={`app app-shell page-${page}${page === 'myday' ? ` view-${mydayView}` : ''}${indexCollapsed ? ' side-collapsed' : ''}${detailOpen && !tableMode && layout === 'inline' ? ' detail-inline' : ''}`}>
      {/* v4 §5.1：图标栏 + 索引栏并成一根侧栏；上下文段只「全部」「我的一天」有 */}
      <Sidebar
        page={page} onPage={p => { setPage(p); setQuery(''); clearInteraction() }}
        domain={domain} onDomain={setDomain}
        /* I3：载入中（以及载入失败）不显示计数——空值不当真值显示成「0」 */
        domainCounts={page === 'myday' && !isQuad && !loading && !loadFailed ? mydayRemain : null}
        mydayCount={loading || loadFailed ? undefined : mydayTodo.length}
        collapsed={indexCollapsed} onToggleCollapsed={() => setIndexCollapsed(v => !v)}
        ctx={page === 'all' ? (
          <AllIndex view={view} savedId={savedId} counts={counts} saved={saved}
            hideIssue={!typesForSide(domain).includes('SITE_ISSUE')}
            onView={v => { setView(v); setSavedId(null); setQuery(''); clearInteraction() }}
            onSaved={id => { setSavedId(id); setQuery(''); clearInteraction() }}
            onDeleteSaved={id => { act.deleteFilter(id); if (savedId === id) setSavedId(null) }}
            canSaveFilter={!isEmptyFilter(filter)} suggestedName={title}
            onSaveFilter={handleSaveFilter} />
        ) : null}
        sync={syncUi.settings} syncStatus={syncUi.status}
        onOpenSync={openSyncSettings}
        onOpenSettings={openSettings} />
      <div className="work" ref={workRef}>
        <div className="maincol">
          {/* 标题栏带：页头由当前页用 TbSlot 传送进来（§5.2） */}
          <header className="tb" ref={setTbHost} />
          <div className={`mainwrap${railFits ? ' has-rail' : ''}${tableMode ? ' table-wide' : ''}`} ref={mainwrapRef}>
            <div className={`sheet${tableMode ? ' table-sheet' : ''}`}>
      {page === 'myday' && mydayHeader}
      {/* 日历 / 四象限 / 统计 / 搜索结果：载入中给骨架条，载入失败给同一个出错态（I1） */}
      {pageBlock && (page === 'calendar' || page === 'stats') && (
        <TbSlot><h1 className="tb-title">{PAGE_LABEL[page]}</h1></TbSlot>
      )}
      {pageBlock && (page === 'calendar' || page === 'stats' || isQuad) && pageBlock}
      {!pageBlock && page === 'calendar' && <CalendarView items={domItems}
        selectedId={selectedId} onSelect={setSelectedId}
        onOpenDay={d => { setPage('myday'); setMydayView('list'); setMyDaySel(d === todayOverride ? null : d); setQuery(''); clearInteraction() }} />}
      {!pageBlock && isQuad && <QuadView
        items={quadItems} domain={domain} onDates={commitDates}
        client={glossClient}
        selectedId={selectedId} pendingIds={pendingIds}
        onSelect={handleSelect} onNavigate={handleNavigate} onToggle={handleToggle}
        onMenu={openItemMenu}
        onPriority={handleQuadPriority}
        onPatch={handleQuadPatch}
        onPlan={handleQuadPlan}
        toast={toast} />}
      {!pageBlock && page === 'stats' && <StatsView items={domItems} domain={domain} delays={delays} />}
      {page === 'find' && (
        /* v4 S2：「搜索」标题和说明进标题栏带；内容区只剩搜索框 */
        <TbSlot>
          <h1 className="tb-title">搜索</h1>
          <span className="tb-sub">全部事项</span>
        </TbSlot>
      )}
      {page === 'find' && <div className="find-head">
        <label className="find-search"><Icon name="search" size="s" />
          <input ref={searchRef} value={query} onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              if (e.key !== 'Escape') return
              e.stopPropagation()
              if (query) setQuery(''); else e.currentTarget.blur()
            }} aria-label="搜索事项" placeholder="搜索全部事项" />
        </label></div>}
      {page === 'find' && pageBlock}
      {!pageBlock && page === 'find' && <FindView
        client={backend.client!} items={items} stamp={itemsQuery.dataUpdatedAt}
        firstUse={firstUse}
        query={deferredQuery} domain={domain} onDomain={setDomain}
        selectedId={selectedId} pendingIds={pendingIds}
        onSelect={handleSelect} onNavigate={handleNavigate}
        onToggle={handleToggle} onMenu={openItemMenu} />}
      {tableMode && <ItemTable
        viewKey="WORK_TASK"
        title={title}
        items={visible}
        domain={domain}
        tags={tags}
        filter={activeFilter}
        editorFilter={savedId ? {} : filter}
        hideIssue={!typesForSide(domain).includes('SITE_ISSUE')}
        selectedId={selectedId}
        pendingIds={pendingIds}
        loading={loading}
        loadError={loadError}
        selecting={selecting}
        checkedIds={checkedIds}
        flashId={flashId}
        unansweredIds={unansweredIds}
        quickAddNonce={quickAddNonce}
        prefs={tablePrefsRef.current['WORK_TASK']}
        onSavePrefs={saveTablePrefs}
        onNavigate={handleNavigate}
        onToggle={handleToggle}
        onCreate={handleCreate}
        onFilter={handleFilter}
        onSaveFilter={handleSaveFilter}
        onToggleSelecting={handleToggleSelecting}
        onSetSelecting={handleSetSelecting}
        onCheck={handleCheck}
        onCheckAll={handleCheckAll}
        onMenu={openItemMenu}
        onOpenPhoto={handleOpenPhoto}
        onPatch={(id, patch, label) => act.patch(id, patch, label)}
        onStatus={(id, s) => act.setStatus([id], s)}
        onDomain={(id, d) => act.setDomain([id], d)}
        onDates={commitDates}
        onBatchStatus={s => batchTasks('status', { status: s })}
        onBatchPriority={p => batchTasks('priority', { priority: p ?? 'normal' })}
        onBatchMyDay={batchMyDay}
        onBatchDelete={() => setConfirmingBatch(true)}
        onBatchSaveTemplate={batchSaveTemplate}
        domainEmpty={!savedId && domainEmpty ? {
          text: `${DOMAIN_LABEL[domain]}这边还没有事项`,
          action: `去「${DOMAIN_LABEL[domain === 'work' ? 'daily' : 'work']}」看看`,
          onSwitch: () => setDomain(domain === 'work' ? 'daily' : 'work'),
        } : null}
      />}
      {!tableMode && ((page === 'myday' && !isQuad) || page === 'all') && <ListPane
        variant={page}
        view={page === 'myday' ? 'myday' : view}
        title={page === 'myday' ? '我的一天' : title}
        items={visible}
        hideIssue={!typesForSide(domain).includes('SITE_ISSUE')}
        myday={page === 'myday' ? {
          day: myDay,
          isToday: myDay === todayOverride,
          lede: mydayLede,
          firstUse,
          /* 「开始使用」卡片：首次使用且没点过「知道了」时挂上去（5.3）。
           * 快捷键由卡片自己读 capture.settings / widget.settings。 */
          onboard: firstUse && !startCardDismissed ? (
            <StartCard
              client={backend.kind === 'ipc' ? backend.client : null}
              onOpenCaptureSettings={() => { setSettingsSection('capture'); openSettings() }}
              onOpenSync={openSyncSettings}
              onOpenWidget={() => {
                void backend.client?.mutate('widget.configure', { open: true })
                  .catch(() => toast('桌面组件没能打开', { tone: 'error' }))
              }}
              onDismiss={() => setStartCardDismissed(true)}
            />
          ) : null,
          carried: mydayCarried,
          newItems: mydayNew,
          onAddNew: handleAddNew,
          onCarryAll: handleCarryAll,
          onCarry: id => requestPlanDate([id], todayOverride),
          doneList: mydayDone,
          logs: mydayLogs,
          aiNote,
          /* 「知道了」之后号码还在（M-4）：lede 后面挂个取消入口；
           * 同样只在 deep 确认可用时出现（R1-I1）。 */
          aiOrderCount: aiOrderShown?.size ?? 0,
          onClearAiOrder: () => adoptMydayOrder(myDay, domain, null, toastError),
        } : undefined}
        query={deferredQuery}
        filter={activeFilter}
        editorFilter={savedId ? {} : filter}
        tags={tags}
        selectedId={selectedId}
        pendingIds={pendingIds}
        loading={loading}
        loadError={loadError}
        selecting={selecting}
        checkedIds={checkedIds}
        flashId={flashId}
        unansweredIds={unansweredIds}
        aiOrder={page === 'myday' ? aiOrderShown : undefined}
        onSelect={handleSelect}
        onNavigate={handleNavigate}
        onToggle={handleToggle}
        onCreate={handleCreate}
        onFilter={handleFilter}
        onSaveFilter={handleSaveFilter}
        onToggleSelecting={handleToggleSelecting}
        onSetSelecting={handleSetSelecting}
        onCheck={handleCheck}
        onCheckAll={handleCheckAll}
        onOpenPhoto={handleOpenPhoto}
        onMenu={openItemMenu}
        onBatchStatus={s => batchTasks('status', { status: s })}
        onBatchPriority={p => batchTasks('priority', { priority: p ?? 'normal' })}
        onBatchMyDay={batchMyDay}
        onBatchDelete={() => setConfirmingBatch(true)}
        onBatchSaveTemplate={batchSaveTemplate}
        quickAddNonce={quickAddNonce}
        domainEmpty={page === 'all' && !savedId && domainEmpty ? {
          text: `${DOMAIN_LABEL[domain]}这边还没有事项`,
          action: `去「${DOMAIN_LABEL[domain === 'work' ? 'daily' : 'work']}」看看`,
          onSwitch: () => setDomain(domain === 'work' ? 'daily' : 'work'),
        } : null}
      />}
            </div>
            {/* AI 旁注的右栏形态：sheet 旁边的窄栏；放不下时走 myday.aiNote 的折叠条 */}
            {railFits && <MydayGloss variant="rail" {...glossProps} />}
          </div>
        </div>
      {/* 详情按 .work 宽度决定停靠（细线分隔）或贴右抽屉（§5.4）。
          待办表格例外：浮在表格上方、不挤压表格，所以没有遮罩、也没有 inline 停靠。 */}
      {detailOpen && !tableMode && layout === 'drawer' && (
        <div className="detail-backdrop" onClick={closeDetail} aria-hidden="true" />
      )}
      {detailOpen && selected && (
        tableMode
          ? <aside className="detail-host peek" style={{ width: detailWidth(narrow) }}>{detailPane}</aside>
          : <aside className={`detail-host ${layout}`}>{detailPane}</aside>
      )}
      </div>

      {settingsOpen && <SettingsDialog
        section={settingsSection} onSectionChange={setSettingsSection} onClose={closeSettings}
        templates={templates.data ?? []}
        onTemplateApply={id => act.applyTemplate(id, domain)} onTemplateDelete={act.deleteTemplate}
        remote={remoteUi.status} onRemoteConfigure={remoteUi.configure}
        sync={syncUi.settings} syncStatus={syncUi.status}
        onSyncConfigure={syncUi.configure} onSyncNow={syncUi.runNow}
        onAcknowledge={syncUi.acknowledge}
        onAbandonPendingDelivery={syncUi.abandonPendingDelivery}
        onExport={act.exportFile}
        backup={backupQuery.data ?? null} onBackup={runBackup}
        onOpenBackupDirectory={openBackupDirectory}
        /* 数据完整性四条都是 local-only：远程页拿不到这个 client，入口整组不出现。 */
        dataClient={backend.kind === 'ipc' ? backend.client : null}
        onBackupStatusChanged={() => { void qc.invalidateQueries({ queryKey: ['backup-status'] }) }}
        reminder={reminderSettingsQ.data ?? null} onReminderConfigure={onReminderConfigure}
        captureClient={backend.kind === 'ipc' ? backend.client : null}
        aiClient={backend.kind === 'ipc' ? backend.client : null}
        /* 1.4.4 B5b：开机自启、关闭方式只在本机窗口可调 */
        systemClient={backend.kind === 'ipc' ? backend.client : null}
        /* 设置关掉后才落定的失败（如补发的不透明度尾值）走全局提示 */
        onNotice={toastError}
      />}

      {viewerItem && (
        <PhotoViewer
          item={viewerItem}
          index={Math.min(viewer!.index, viewerItem.photos.length - 1)}
          onIndex={i => setViewer(v => (v ? { ...v, index: i } : v))}
          onClose={() => setViewer(null)}
          onExport={list => viewerItem && act.exportPhotos(viewerItem.id, list)}
        />
      )}

      {menu && menuActions.length > 0 && (
        <ItemMenu
          x={menu.at.x}
          y={menu.at.y}
          title={menuTitle}
          actions={menuActions}
          anchor={menu.anchor}
          onClose={closeMenu}
        />
      )}

      {planPick && planPickItem && (
        <Popover anchor={new DOMRect(planPick.at.x, planPick.at.y, 0, 0)} width={288} className="dp-pop"
          onClose={() => setPlanPick(null)} onOutside={false}>
          <DatePanel item={planPickItem} onCancel={() => setPlanPick(null)}
            onCommit={async (draft, edit) => { const ok = await commitDates(planPickItem, draft, edit); if (ok) setPlanPick(null); return ok }} />
        </Popover>
      )}

      {/* 延期弹窗：队列一次一条；取消即整队作废（§3.5）。 */}
      {delayReq && delayItem && (
        /* key 跟着队首走：换到下一条时原因/说明/已选日子全部归零，
         * 上一条写的东西不能漏进下一条的延期记录。 */
        <DelayDialog
          key={`${delayReq.id}:${delayQueue.length}`}
          item={delayItem}
          req={delayReq}
          queueRest={delayQueue.length - 1}
          onCancel={() => setDelayQueue([])}
          onConfirm={handleDelayConfirm}
        />
      )}

      {confirmingBatch && (
        <ConfirmDialog
          title={`删除选中的 ${checkedIds.size} 条？`}
          body="删除后无法撤销，手机端也会同步删除。如果只是做完了，用「完成 / 闭环」即可，之后随时可以撤销。"
          confirmText={`删除 ${checkedIds.size} 条`}
          onConfirm={() => { setConfirmingBatch(false); act.batch(checkedList, 'delete'); setChecked(new Set()) }}
          onCancel={() => setConfirmingBatch(false)}
        />
      )}

      {confirmingItem && (
        <ConfirmDialog
          title="删除这一条？"
          body="删除后无法撤销，手机端也会同步删除。如果只是做完了，标记完成即可，之后随时可以撤销。"
          onConfirm={() => { setConfirmingItem(null); act.remove([confirmingItem]); setSelectedId(cur => cur === confirmingItem ? null : cur) }}
          onCancel={() => setConfirmingItem(null)}
        />
      )}

      <ToastStack>
        {/* 报错语气（tone: 'error'）的提示条左边红色，其余中性（修复单 8-2）。AI 写的多一行副文案和撤销。 */}
          {toasts.map(t => (
            <div key={t.id} className={`toast${t.tone === 'error' ? ' err' : ''}`}>
              <span className="tt">{t.text}</span>
              {t.sub && <span className="ts">{t.sub}</span>}
              {t.undo && (
                <button type="button" className="tu"
                  onClick={() => { setToasts(x => x.filter(y => y.id !== t.id)); t.undo!() }}>撤销</button>
              )}
            </div>
          ))}
      </ToastStack>

      {import.meta.env.DEV && (
        <Suspense fallback={null}>
          <DevPanel
            scenario={scenario} onScenario={setScenario}
            net={net} onNet={setNet}
            today={todayOverride} onToday={d => { manualToday.current = true; setToday(d); setTodayOverride(d) }}
            onShapes={() => setShapes(true)}
          />
        </Suspense>
      )}

      {import.meta.env.DEV && shapes && <SystemShapes onClose={() => setShapes(false)} />}
    </div>
    </TbContext.Provider>
  )
}
