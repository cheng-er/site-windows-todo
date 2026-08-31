import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query'
import './styles/tokens.css'
import './styles/app.css'
import './styles/views.css'
import './styles/shapes.css'

import type { CanonicalStatus, Item, ViewKey } from './types'
import { closable } from './types'
import { setToday, today as todayKey } from './lib/date'
import { isInMyDay } from './lib/item'
import { matches, type Filter } from './lib/filter'
import { type Scenario } from './mock/data'
import { type NetMode } from './lib/mock-transport'
import { createBackend } from './lib/backend'
import { hasBridge, onFocusItem, onQuickAdd } from './lib/ipc-transport'

import { useActions, useChangeSubscription, useItems, useSavedFilters, useTemplates } from './lib/queries'
import { useSyncUi } from './lib/sync-ui'
import { useRemoteUi } from './lib/remote-ui'
import { checkSession, isRemotePage } from './lib/http-transport'
import { RemoteLogin } from './components/RemoteLogin'

import { Sidebar, type Page } from './components/Sidebar'
import { CalendarView } from './components/CalendarView'
import { StatsView } from './components/StatsView'
import { SettingsView } from './components/SettingsView'
import { ListPane, VIEW_TITLE, composeType } from './components/ListPane'
import { DetailPane } from './components/DetailPane'
import { ConfirmDialog } from './components/Popover'
import { PhotoViewer } from './components/PhotoViewer'
import { SystemShapes } from './components/SystemShapes'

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

export default function App() {
  return <RemoteGate><StartupGate /></RemoteGate>
}

type StartupStatus = {
  ok: boolean
  code: string
  summary: string
  dbPath: string
  reportPath: string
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

  useEffect(() => {
    if (bypass) return
    if (!hasBridge() || !window.api) {
      setStatus({
        ok: false,
        code: 'PRELOAD_UNAVAILABLE',
        summary: '主进程接口未注入，业务数据未加载。',
        dbPath: '',
        reportPath: '',
      })
      return
    }
    let alive = true
    void window.api.request('app.startupStatus', {}).then(env => {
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
      setStatus(env.value as StartupStatus)
    })
    return () => { alive = false }
  }, [bypass])

  if (status === null) return <div className="app startup-loading">正在检查本地数据…</div>
  if (!status.ok) return <StartupFailureScreen status={status} />
  return (
    <QueryClientProvider client={queryClient}>
      <AppInner />
    </QueryClientProvider>
  )
}

function StartupFailureScreen({ status }: { status: StartupStatus }) {
  const [message, setMessage] = useState('')
  const call = async (method: string) => {
    if (!window.api) return
    const result = await window.api.request(method, {})
    setMessage(result.ok ? '已发送请求' : result.message)
  }
  return (
    <div className="app startup-failure" role="alert">
      <div className="startup-card">
        <div className="startup-code">{status.code}</div>
        <h1>无法打开工程记录</h1>
        <p>{status.summary}</p>
        {status.dbPath && <p className="startup-path">数据文件：{status.dbPath}</p>}
        {status.reportPath && <p className="startup-path">诊断报告：{status.reportPath}</p>}
        <div className="startup-actions">
          <button onClick={() => void call('app.openDataDirectory')}>打开数据目录</button>
          <button onClick={() => void call('app.openStartupReport')}>打开诊断报告</button>
          <button className="danger" onClick={() => void call('app.quit')}>退出应用</button>
        </div>
        {message && <div className="startup-message">{message}</div>}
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

function AppInner() {
  const [view, setView] = useState<ViewKey>('WORK_TASK')
  const [page, setPage] = useState<Page>('list')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query)
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([])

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
  const [viewer, setViewer] = useState<{ itemId: string; index: number } | null>(null)
  const [shapes, setShapes] = useState(false)

  // ── DevPanel ──
  const [scenario, setScenario] = useState<Scenario>('normal')
  const [net, setNet] = useState<NetMode>('instant')
  const [theme, setTheme] = useState<'light' | 'dark'>('light')
  const [todayOverride, setTodayOverride] = useState(todayKey())

  useEffect(() => { document.documentElement.setAttribute('data-theme', theme) }, [theme])

  /* 后端在这里选。scenario / net 一变就换一个 —— 换的是 transport，
   * 组件一行不动，这是 §2.1 那个「renderer 只依赖一个接口」的直接好处。 */
  const backend = useMemo(
    () => createBackend({ scenario, net, today: () => todayOverride }),
    [scenario, net, todayOverride])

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
        toast(r.ok ? '备份已生成' : `备份失败：${r.error ?? '原因见设置页状态'}`)
      })
      .catch(() => toast('备份失败，请查看设置页状态'))
      /* 成功要刷新「上次备份」，失败要刷新出 `lastError`——两条路都得刷。 */
      .finally(() => { void qc.invalidateQueries({ queryKey: ['backup-status'] }) })
  }
  const openBackupDirectory = () => {
    void backend.client!.request('backup.openDirectory')
      .catch(() => toast('无法打开备份目录'))
  }

  useChangeSubscription(backend.client!, qc)
  const itemsQuery = useItems(backend.client!)
  const items = useMemo(() => itemsQuery.data ?? [], [itemsQuery.data])
  const loading = itemsQuery.isPending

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
  // 界面就要闪一帧旧分组。
  setToday(todayOverride)

  /* 点了提醒通知 → main 让界面定位到那一条（阶段 2e）。
   * 先切回列表页再选中：用户可能正停在统计或设置页，
   * 只 setSelectedId 的话什么都不会发生，那比不响应更让人困惑。 */
  useEffect(() => onFocusItem(id => {
    setPage('list')
    setView('all')
    setSavedId(null)
    setQuery('')
    setSelectedId(id)
  }), [])

  /* 全局快捷键 `Ctrl+Alt+N` → 光标进「添加」框。
   *
   * **先把视图切到能添加的状态再计数**：搜索中、多选中
   * 根本没有添加框，只 bump 计数的话快捷键看着毫无反应——
   * 那比不做还糟，用户不会知道是视图的问题。 */
  useEffect(() => onQuickAdd(() => {
    setPage('list')
    setSelecting(false)
    setChecked(new Set())
    setQuery('')
    setQuickAdd(n => n + 1)
  }), [])

  // Esc 退出多选
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && selecting) { setSelecting(false); setChecked(new Set()) }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [selecting])

  const toast = (text: string) => {
    const id = Date.now() + Math.round(performance.now())
    setToasts(t => [...t, { id, text }])
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), 3200)
  }

  /* 乐观更新 ＋ **只回滚受影响的那几条** ＋ 用 main 返回的权威 Item 对账。
   * 为什么不能用整份快照回滚，见 lib/queries.ts 里 useItemMutation 的注释。 */
  const act = useActions(backend.client!, toast)
  const pendingIds = act.pendingIds
  // 稳定回调：避免 ListPane 每次 render 都产生新函数导致 memo 失效
  const actRef = useRef(act)
  useEffect(() => { actRef.current = act })
  const handleSelect = useCallback((id: string) => setSelectedId(id), [])
  const handleToggle = useCallback((id: string) => { void actRef.current.toggleDone([id]) }, [])
  const handleCheck = useCallback((id: string) => setChecked(c => {
    const n = new Set(c)
    if (n.has(id)) n.delete(id); else n.add(id)
    return n
  }), [])
  const handleCheckAll = useCallback((ids: string[]) => setChecked(new Set(ids)), [])
  const handleOpenPhoto = useCallback((item: Item, index: number) => setViewer({ itemId: item.id, index }), [])
  const handleCreate = useCallback((text: string) => {
    void actRef.current.create({
      type: composeType(view),
      text,
      ...(view === 'myday' ? { myDayDate: todayOverride } : {}),
      ...(view === 'today' ? { dueAt: todayOverride } : {}),
    })
  }, [view, todayOverride])
  const handleFilter = useCallback((f: Filter) => { setFilter(f); setSavedId(null) }, [])
  const handleToggleSelecting = useCallback(() => { setSelecting(v => !v); setChecked(new Set()) }, [])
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

  // 查询本身失败（比如 DevPanel 切了「必失败」）也要说话，不能只显示一个空列表
  useEffect(() => {
    if (itemsQuery.isError) {
      const e = itemsQuery.error
      toast(e instanceof Error ? `载入失败：${e.message}` : '载入失败')
    }
    // toast 每次 render 都是新函数，不进依赖表，否则每帧都弹
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsQuery.isError, itemsQuery.error])

  // ── 视图筛选 ──
  // 不 memo 的话每次 render 都是新对象，下面 visible 的 useMemo 等于失效
  const activeFilter = useMemo(
    () => (savedId ? saved.find(f => f.id === savedId)?.filter ?? {} : filter),
    [savedId, saved, filter])

  const visible = useMemo(() => {
    const t = todayOverride
    const q = deferredQuery.trim().toLowerCase()
    let pool: Item[]

    if (q) {
      pool = items.filter(it =>
        it.text.toLowerCase().includes(q) ||
        (it.note ?? '').toLowerCase().includes(q) ||
        it.tags.some(x => x.toLowerCase().includes(q)))
    } else if (savedId) {
      pool = items
    } else {
      switch (view) {
        case 'myday': pool = items.filter(isInMyDay); break
        case 'today': pool = items.filter(it => it.status !== 'DONE' && it.dueAt && it.dueAt <= t); break
        case 'plan':  pool = items.filter(it => it.status !== 'DONE' && !!it.dueAt); break
        case 'all':   pool = items; break
        default:      pool = items.filter(it => it.type === view)
      }
    }
    return pool.filter(it => matches(it, activeFilter, t))
  }, [items, view, deferredQuery, activeFilter, savedId, todayOverride])

  const counts = useMemo(() => {
    const t = todayOverride
    const alive = (it: Item) => it.status !== 'DONE' || !closable(it.type)
    return {
      myday: items.filter(it => isInMyDay(it) && alive(it)).length,
      today: items.filter(it => it.status !== 'DONE' && it.dueAt && it.dueAt <= t).length,
      plan:  items.filter(it => it.status !== 'DONE' && !!it.dueAt).length,
      all:   items.length,
      SITE_ISSUE: items.filter(it => it.type === 'SITE_ISSUE' && it.status !== 'DONE').length,
      WORK_TASK:  items.filter(it => it.type === 'WORK_TASK' && it.status !== 'DONE').length,
      WORK_NOTE:  items.filter(it => it.type === 'WORK_NOTE').length,
    } as Record<string, number>
  }, [items, todayOverride])

  const tags = useMemo(
    () => [...new Set(items.flatMap(it => it.tags))].sort(),
    [items])

  const selected = items.find(it => it.id === selectedId) ?? null
  const viewerItem = viewer ? items.find(it => it.id === viewer.itemId) ?? null : null
  const checkedList = [...checkedIds]

  const title = savedId ? (saved.find(f => f.id === savedId)?.name ?? '清单') : VIEW_TITLE[view]

  const showsDetail = page === 'list' || page === 'calendar'

  return (
    <div className={`app${showsDetail ? '' : ' no-detail'}`}>
      <Sidebar
        view={view}
        savedId={savedId}
        page={page}
        onPage={p => { setPage(p); setQuery(''); setSelecting(false); setChecked(new Set()) }}
        onView={v => { setPage('list'); setView(v); setSavedId(null); setQuery(''); setChecked(new Set()) }}
        onSaved={id => { setPage('list'); setSavedId(id); setQuery(''); setChecked(new Set()) }}
        counts={counts}
        query={query}
        onQuery={setQuery}
        saved={saved}
        onDeleteSaved={id => {
          act.deleteFilter(id)
          if (savedId === id) setSavedId(null)
        }}
      />

      {page === 'calendar' && (
        <CalendarView items={items} selectedId={selectedId} onSelect={setSelectedId} />
      )}

      {page === 'stats' && <StatsView items={items} />}

      {page === 'settings' && <SettingsView
        templates={templates.data ?? []}
        onTemplateApply={act.applyTemplate}
        onTemplateDelete={act.deleteTemplate}
        remote={remoteUi.status}
        onRemoteConfigure={remoteUi.configure}
        theme={theme} onTheme={setTheme}
        sync={syncUi.settings} syncStatus={syncUi.status}
        onSyncConfigure={syncUi.configure} onSyncNow={syncUi.runNow}
        onAbandonPendingDelivery={syncUi.abandonPendingDelivery}
        onExport={act.exportFile}
        backup={backupQuery.data ?? null}
        onBackup={runBackup}
        onOpenBackupDirectory={openBackupDirectory}
      />}

      {page === 'list' && <ListPane
        view={view}
        title={title}
        items={visible}
        query={deferredQuery}
        filter={savedId ? {} : filter}
        tags={tags}
        selectedId={selectedId}
        pendingIds={pendingIds}
        loading={loading}
        selecting={selecting}
        checkedIds={checkedIds}
        onSelect={handleSelect}
        onToggle={handleToggle}
        onCreate={handleCreate}
        onFilter={handleFilter}
        onSaveFilter={handleSaveFilter}
        onToggleSelecting={handleToggleSelecting}
        onCheck={handleCheck}
        onCheckAll={handleCheckAll}
        onOpenPhoto={handleOpenPhoto}
        onBatchStatus={(s: CanonicalStatus) => act.batch(checkedList, 'status', { status: s })}
        onBatchPriority={p => act.batch(checkedList, 'priority', { priority: p ?? 'normal' })}
        // **set 不是 toggle**：按钮叫「加到今天」，用 toggle 会把已经在里面的踢出去
        onBatchMyDay={() => act.batch(checkedList, 'myDay')}
        onBatchDelete={() => setConfirmingBatch(true)}
        onBatchSaveTemplate={name => {
          /* 只带模板需要的三个字段过去。**不把整条 Item 塞进模板**——
           * 那会把 id、时间戳、时间线一起存进去，下次应用时全是陈的。 */
          act.saveTemplate(name, items.filter(i => checkedIds.has(i.id))
            .map(i => ({ type: i.type, text: i.text, ...(i.category ? { category: i.category } : {}) })))
          setChecked(new Set())
        }}
        quickAddNonce={quickAddNonce}
      />}

      {showsDetail && <DetailPane
        item={selected}
        onPatch={(patch, label) => selected && act.patch(selected.id, patch, label)}
        onToggle={() => selected && act.toggleDone([selected.id])}
        onStatus={s => selected && act.setStatus([selected.id], s)}
        onToggleMyDay={() => selected && act.toggleMyDay([selected.id], todayOverride)}
        onDelete={() => selected && act.remove([selected.id])}
        onOpenPhoto={i => selected && setViewer({ itemId: selected.id, index: i })}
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

      {confirmingBatch && (
        <ConfirmDialog
          title={`删除选中的 ${checkedIds.size} 条？`}
          body="删除不可撤销，会同时从手机端移除。只是做完了的话用批量闭环，那个随时能撤销。"
          confirmText={`删除 ${checkedIds.size} 条`}
          onConfirm={() => { setConfirmingBatch(false); act.batch(checkedList, 'delete'); setChecked(new Set()) }}
          onCancel={() => setConfirmingBatch(false)}
        />
      )}

      <div className="toast-stack" role="status" aria-live="polite">
        {toasts.map(t => <div key={t.id} className="toast">{t.text}</div>)}
      </div>

      {import.meta.env.DEV && (
        <Suspense fallback={null}>
          <DevPanel
            scenario={scenario} onScenario={setScenario}
            net={net} onNet={setNet}
            theme={theme} onTheme={setTheme}
            today={todayOverride} onToday={setTodayOverride}
            onShapes={() => setShapes(true)}
          />
        </Suspense>
      )}

      {import.meta.env.DEV && shapes && <SystemShapes onClose={() => setShapes(false)} />}
    </div>
  )
}
