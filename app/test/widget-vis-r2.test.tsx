/* r2：真 WidgetService + 从 main.ts 切片执行的装配 + 从 ipc.ts 转译执行的广播。
 * 逻辑窗口仅模拟 IPC 与 DOM 事件，覆盖事件先到、广播先到及失联；不启动原生窗口。
 */
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import WidgetApp from '../src/widget/WidgetApp'
import { installFakeBridge, type WidgetBridge, type Envelope } from '../src/widget/bridge'
import { businessToday } from '../src/widget/logic'
import type { Item } from '../src/types'
import type { WidgetSettingsView } from '@core/types.ts'
import { openDb, type Db } from '@core/db.ts'
import {
  WidgetService,
  type WidgetBounds, type WidgetWindowLike, type WidgetWinHandlers,
} from '../../main/src/widget-service.ts'
import type { Rect } from '../../main/src/ui-state.ts'

const AREA: Rect = { x: 0, y: 0, width: 1920, height: 1040 }
const SCHEMA = readFileSync(join(__dirname, '../../core/schema/001-init.sql'), 'utf8')

let seq = 0
function item(p: Partial<Item> & { text: string }): Item {
  return {
    id: p.id ?? `it-${++seq}`,
    type: 'WORK_TASK', status: 'OPEN', businessDate: '2026-01-31',
    createdBy: 'pc', createdAtMs: Date.now() + seq, updatedAtMs: Date.now(),
    statusUpdatedAtMs: Date.now(), photos: [], tags: [], domain: 'work', timeline: [],
    ...p,
  }
}

function makePrefs(patch: Partial<WidgetSettingsView> = {}): WidgetSettingsView {
  return {
    accelerator: 'Ctrl+Alt+D', status: 'ok',
    view: 'month', domain: 'work', pinned: false, open: true, theme: 'light',
    ...patch,
  }
}

/* ── 假桥：call 计数，onChanged/onTheme 由桩窗 webContents.send 喂 ── */
let calls: { method: string; params?: unknown }[] = []
let items: Item[] = []
let listReply: (() => Promise<Envelope>) | null = null
let changeCb: ((n: number) => void) | null = null
let themeCb: ((p: string) => void) | null = null

function installBridge(prefs: WidgetSettingsView): void {
  const bridge: WidgetBridge = {
    call: async (method, params): Promise<Envelope> => {
      calls.push({ method, params })
      switch (method) {
        case 'widget.settings': return { ok: true, value: prefs }
        case 'items.list': return listReply ? listReply() : { ok: true, value: items }
        case 'widget.configure': return { ok: true, value: prefs }
        default: return { ok: false, code: 'FORBIDDEN', message: '不在白名单' }
      }
    },
    openItem: () => {},
    openMain: () => {},
    onChanged: cb => { changeCb = cb; return () => { changeCb = null } },
    onTheme: cb => { themeCb = cb; return () => { themeCb = null } },
  }
  installFakeBridge(bridge)
}

const listCalls = (): number => calls.filter(c => c.method === 'items.list').length
const flush = async (): Promise<void> => { await act(async () => { await Promise.resolve() }) }
const tick = async (ms = 250): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

function docVis(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  document.dispatchEvent(new Event('visibilitychange'))
}

/* ── 逻辑桩窗口：send 按 preload 分法路由；autoDoc 时 show/hide 同步派文档事件 ── */
class StubWin implements WidgetWindowLike {
  visible = false
  destroyed = false
  bounds: Required<WidgetBounds>
  constructor(public h: WidgetWinHandlers, b: Required<WidgetBounds>, public autoDoc: boolean) {
    this.bounds = { ...b }
  }
  isDestroyed(): boolean { return this.destroyed }
  isVisible(): boolean { return this.visible }
  show(): void { this.visible = true; if (this.autoDoc) docVis('visible') }
  showInactive(): void { this.visible = true; if (this.autoDoc) docVis('visible') }
  hide(): void { this.visible = false; if (this.autoDoc) docVis('hidden') }
  focus(): void { /* 桩不聚焦 */ }
  getBounds(): Rect { return { ...this.bounds } }
  setBounds(b: WidgetBounds): void { this.bounds = { ...this.bounds, ...b } }
  setAlwaysOnTop(): void {}
  setOpacity(): void {}
  webContents = {
    send: (ch: string, payload?: unknown): void => {
      /* widget-preload.ts：app:changed 放行数字、widget:theme 放行字符串 */
      if (ch === 'app:changed' && typeof payload === 'number') changeCb?.(payload)
      else if (ch === 'widget:theme' && typeof payload === 'string') themeCb?.(payload)
    },
  }
}

/* ── 真实装配：main.ts 的 startWidget({…onVisibility…}) 语句切片 ── */
import ts from 'typescript'
const ipcSource = readFileSync(join(__dirname, '../../main/src/ipc.ts'), 'utf8')
const broadcastSource = ipcSource.slice(ipcSource.indexOf('export function broadcastChange('))
const broadcastJs = ts.transpileModule(broadcastSource, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText.replace('export ', '')
const realBroadcast = new Function('CHANGE_CHANNEL', broadcastJs + ';return broadcastChange')('app:changed')
let rev = 0
interface Assembly {
  svc: WidgetService
  win: StubWin
  db: Db
  /** 业务数据变化广播（与主进程 broadcastChange 同一条通道） */
  setMode(mode: 'normal' | 'skip' | 'throw'): void
  broadcast(): void
}

function assemble(autoDoc: boolean): Assembly {
  let mode = 'normal'
  let win!: StubWin
  const db = openDb(':memory:')
  db.exec(SCHEMA)
  const source = readFileSync(join(__dirname, '../../main/src/main.ts'), 'utf8')
  const start = source.indexOf('widgetSvc = startWidget({')
  const end = source.indexOf('const s = loadSettings', start)
  const assemble = new Function(
    'startWidget', 'tray', 'boot', 'DEV_URL', 'globalShortcut', 'uiState', 'nativeTheme', 'broadcastChange', 'BrowserWindow',
    `let widgetSvc=null;${source.slice(start, end)};return widgetSvc`)
  const svc = assemble(
    /* startWidget 桩：widget-window.ts:99–128 的等效物——拿装配参数建 WidgetService 并 start */
    (d: {
      db: Db
      ownedElsewhere?: (a: string) => boolean
      themePref: () => string
      onVisibility?: () => void
    }) => {
      const s = new WidgetService({
        db: d.db,
        createWin: (h: WidgetWinHandlers, b: Required<WidgetBounds>) => {
          win = new StubWin(h, b, autoDoc)
          return win
        },
        workAreas: () => [AREA],
        primaryArea: () => AREA,
        register: () => true,
        unregister: () => {},
        ownedElsewhere: d.ownedElsewhere,
        themePref: d.themePref,
        onVisibility: d.onVisibility,
      })
      s.start()
      return s
    },
    { refresh: () => { if (mode === 'throw') throw new Error('注入 tray.refresh 抛错') } },                                        // tray（只用到 refresh）
    { db, bump: () => ++rev },                                    // boot（bump 与 svcRevisionBump 同源递增）
    undefined,                                                    // DEV_URL
    { isRegistered: () => false },                                // globalShortcut
    { state: { prefs: { theme: 'light' } } },                     // uiState
    { shouldUseDarkColors: false },                               // nativeTheme
    /* broadcastChange 桩：ipc.ts:302 契约——同一份 revision 推到每个窗 */
    (wins: StubWin[], n: number) => { if (mode !== 'skip') realBroadcast(wins, n) },
    { getAllWindows: () => (win ? [win] : []) },
  ) as WidgetService
  return {
    svc, get win() { return win }, db, setMode: m => { mode = m },
    broadcast: () => { win.webContents.send('app:changed', ++rev) },
  }
}

/** 组件挂载 + 服务起好 + 窗开出；返回时 calls 已清零作基线。 */
async function setup(autoDoc: boolean, prefs = makePrefs()): Promise<Assembly> {
  calls = []
  items = [item({ text: '组件里的事', businessDate: businessToday() })]
  installBridge(prefs)
  render(<WidgetApp />)
  /* waitFor 内部用 setTimeout——假时钟下不推进会卡死，这里用纯微任务的 flush */
  for (let i = 0; i < 10 && !document.querySelector('.mg'); i++) await flush()
  expect(document.querySelector('.mg')).not.toBeNull()
  const a = assemble(autoDoc)
  act(() => a.svc.toggle())
  if (!autoDoc) act(() => docVis('visible'))
  await flush()
  await tick()
  calls = []
  return a
}

beforeEach(() => {
  vi.useFakeTimers()
  listReply = null
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
})
afterEach(() => {
  cleanup()
  delete window.widget
  changeCb = null
  themeCb = null
  vi.useRealTimers()
  delete (document as { visibilityState?: string }).visibilityState
})

describe('r2：任何广播都保留，恢复与回声合并', () => {
  for (const mode of ['skip', 'throw'] as const) {
    test(`N1：${mode === 'skip' ? '回声跳过存活组件' : 'tray.refresh() 抛错'}后唯一真实变化必刷新`, async () => {
      const a = await setup(true)
      try {
        act(() => a.svc.hide())
        a.setMode(mode)
        act(() => {
          if (mode === 'throw') expect(() => a.svc.toggle()).toThrow('注入 tray.refresh 抛错')
          else a.svc.toggle()
        })
        await tick(60_000)
        const base = listCalls()
        items = [item({ text: '失联后唯一真实变化', dueAt: businessToday() })]
        act(() => a.broadcast())
        await tick()
        expect(listCalls()).toBe(base + 1)
        expect(document.body.textContent).toContain('失联后唯一真实变化')
      } finally { a.svc.dispose(); a.db.close() }
    })
  }

  test('N1：未接可选 onVisibility 后唯一真实变化必刷新', async () => {
    const a = await setup(true)
    const svc = new WidgetService({ db: a.db, createWin: () => a.win, workAreas: () => [AREA], primaryArea: () => AREA,
      register: () => true, unregister: () => {}, themePref: () => 'light' })
    try {
      act(() => { svc.start(); svc.hide(); svc.toggle() })
      await tick()
      const base = listCalls()
      items = [item({ text: '未接回调的真实变化', dueAt: businessToday() })]
      act(() => a.broadcast())
      await tick()
      expect(listCalls()).toBe(base + 1)
      expect(document.body.textContent).toContain('未接回调的真实变化')
    } finally { svc.dispose(); a.svc.dispose(); a.db.close() }
  })

  for (const autoDoc of [true, false]) {
    for (const count of [0, 5]) {
      test(`${autoDoc ? '文档事件先到' : '广播先到'}：隐藏 ${count} 次真实变化，恢复查询 ${count ? '恰好' : '最多'} 1 次`, async () => {
        const a = await setup(autoDoc)
        try {
          act(() => a.svc.hide())
          if (!autoDoc) act(() => docVis('hidden'))
          for (let i = 0; i < count; i++) {
            items = [item({ text: `隐藏最终${i}`, dueAt: businessToday() })]
            act(() => a.broadcast())
          }
          await tick()
          expect(listCalls()).toBe(0)
          expect(calls).toHaveLength(0)
          act(() => a.svc.toggle())
          if (!autoDoc) act(() => docVis('visible'))
          await tick()
          expect(listCalls()).toBe(1)
          expect(calls.map(c => c.method).sort()).toEqual(['items.list', 'widget.settings'])
          if (count) expect(document.body.textContent).toContain('隐藏最终4')
        } finally { a.svc.dispose(); a.db.close() }
      })
    }
  }

  test('恢复后 150ms 到达回声：200ms 窗口从最后广播起算，只查询一次', async () => {
    const a = await setup(true)
    try {
      a.setMode('skip')
      act(() => a.svc.hide())
      act(() => a.broadcast())
      act(() => a.svc.toggle())
      await tick(150)
      items = [item({ text: '窗口最后变化', dueAt: businessToday() })]
      act(() => a.broadcast())
      await tick(50)
      expect(listCalls()).toBe(0)
      await tick(150)
      expect(listCalls()).toBe(1)
      expect(document.body.textContent).toContain('窗口最后变化')
      await tick()
      expect(listCalls()).toBe(1)
    } finally { a.svc.dispose(); a.db.close() }
  })

  for (const changes of [false, true]) {
    test(`快速显示→隐藏→显示，IPC 排队${changes ? '并交错真实变化' : '无真实变化'}：最终一次查询`, async () => {
      const a = await setup(false)
      try {
        const deliver = a.win.webContents.send
        const queue: [string, unknown][] = []
        a.win.webContents.send = (ch, payload) => { queue.push([ch, payload]) }
        act(() => { a.svc.hide(); docVis('hidden'); a.svc.toggle(); a.svc.hide(); a.svc.toggle() })
        if (changes) {
          items = [item({ text: '快速开合最终数据', dueAt: businessToday() })]
          act(() => a.broadcast())
        }
        act(() => { for (const [ch, payload] of queue) deliver(ch, payload) })
        await tick()
        expect(listCalls()).toBe(0)
        act(() => docVis('visible'))
        await tick()
        expect(listCalls()).toBe(1)
        if (changes) expect(document.body.textContent).toContain('快速开合最终数据')
      } finally { a.svc.dispose(); a.db.close() }
    })
  }

  test('可见变化即时刷新，连续广播串行合并且最后变化后刷新', async () => {
    const a = await setup(true)
    try {
      act(() => a.broadcast())
      await tick()
      expect(listCalls()).toBe(1)
      act(() => a.broadcast())
      items = [item({ text: '可见最后变化', dueAt: businessToday() })]
      act(() => a.broadcast())
      await tick()
      expect(listCalls()).toBe(2)
      expect(document.body.textContent).toContain('可见最后变化')
    } finally { a.svc.dispose(); a.db.close() }
  })

  test('刷新进行中多次广播：不并发，结束后恰好补一次并显示最终数据', async () => {
    const a = await setup(true)
    try {
      let release!: (value: Envelope) => void
      const snapshot = items
      listReply = () => new Promise(resolve => { release = resolve })
      act(() => a.broadcast())
      await tick()
      expect(listCalls()).toBe(1)
      items = [item({ text: '进行中最终变化', dueAt: businessToday() })]
      for (let i = 0; i < 5; i++) act(() => a.broadcast())
      await tick(1000)
      expect(listCalls()).toBe(1)
      listReply = null
      await act(async () => { release({ ok: true, value: snapshot }) })
      await tick()
      expect(listCalls()).toBe(2)
      expect(document.body.textContent).toContain('进行中最终变化')
      await tick()
      expect(listCalls()).toBe(2)
    } finally { a.svc.dispose(); a.db.close() }
  })

  test('合并等待中隐藏：取消查询，dirty 留到下次恢复', async () => {
    const a = await setup(true)
    try {
      items = [item({ text: '等待后隐藏的数据', dueAt: businessToday() })]
      a.setMode('skip')
      act(() => { a.svc.hide(); a.broadcast(); a.svc.toggle() })
      await tick(100)
      act(() => a.svc.hide())
      await tick(1000)
      expect(listCalls()).toBe(0)
      act(() => a.svc.toggle())
      await tick()
      expect(listCalls()).toBe(1)
      expect(document.body.textContent).toContain('等待后隐藏的数据')
    } finally { a.svc.dispose(); a.db.close() }
  })

  test('主题频道只收主题：隐藏期间 dark/light/system 生效且不查库', async () => {
    const a = await setup(true)
    try {
      act(() => a.svc.hide())
      for (const pref of ['dark', 'light', 'system']) {
        act(() => a.win.webContents.send('widget:theme', pref))
        await flush()
        expect(document.documentElement.getAttribute('data-theme')).toBe(pref === 'dark' ? 'dark' : 'light')
      }
      await tick()
      expect(listCalls()).toBe(0)
    } finally { a.svc.dispose(); a.db.close() }
  })
})

