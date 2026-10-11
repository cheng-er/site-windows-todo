/* r2 更新：原 r1 的 0 次开合目标已撤回；保留装配与跨日断言，按 200ms 合并等待。 */
/* 开合广播去重 + 恢复校准业务日（1.4.3 D 批-2 返工 r1 —— 终验 I1/I2）
 *
 * 走真实装配：
 *   · 真 WidgetService（main/src/widget-service.ts——注入式设计，本身不碰 Electron）；
 *   · main.ts 的真实 onVisibility 装配语句：从源文件切片执行
 *     `widgetSvc = startWidget({ … onVisibility: () => { tray?.refresh();
 *        if (boot) broadcastChange(BrowserWindow.getAllWindows(), boot.bump()) } })`
 *     ——main/src/main.ts 第 302–315 行，打法同 main/test/widget-service.test.ts 末尾；
 *     broadcastChange 本体在 ipc.ts:302（同一份 revision 推到每个窗的
 *     webContents.send('app:changed', rev)），这里照它的契约复刻；
 *   · 真组件 WidgetApp（jsdom 整页）；
 *   · 窗口是逻辑桩：webContents.send 按 widget-preload.ts 的分法把
 *     'app:changed' 交给 onChanged、'widget:theme' 交给 onTheme——
 *     等价于真实 IPC 经 preload 的类型放行（数字 / 字符串各过各的检）。
 *
 * 覆盖两种到达顺序：
 *   · 事件先到（autoDoc）：桩窗 show/hide 同步派发 document 可见性事件，
 *     服务的 app:changed 开合广播后到；
 *   · 广播先到：桩窗只翻 isVisible，文档事件由用例在服务返回后手动派发——
 *     app:changed 开合广播先到，visibilitychange 后到。
 */
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import WidgetApp from '../src/widget/WidgetApp'
import { installFakeBridge, type WidgetBridge, type Envelope } from '../src/widget/bridge'
import { businessToday, msToNextBusinessDay } from '../src/widget/logic'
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
let changeCb: ((n: number) => void) | null = null
let themeCb: ((p: string) => void) | null = null

function installBridge(prefs: WidgetSettingsView): void {
  const bridge: WidgetBridge = {
    call: async (method, params): Promise<Envelope> => {
      calls.push({ method, params })
      switch (method) {
        case 'widget.settings': return { ok: true, value: prefs }
        case 'items.list': return { ok: true, value: items }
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
const flush = async (): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(250) }) }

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
let rev = 0
interface Assembly {
  svc: WidgetService
  win: StubWin
  db: Db
  /** 业务数据变化广播（与主进程 broadcastChange 同一条通道） */
  broadcast(): void
}

function assemble(autoDoc: boolean): Assembly {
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
    { refresh: () => {} },                                        // tray（只用到 refresh）
    { db, bump: () => ++rev },                                    // boot（bump 与 svcRevisionBump 同源递增）
    undefined,                                                    // DEV_URL
    { isRegistered: () => false },                                // globalShortcut
    { state: { prefs: { theme: 'light' } } },                     // uiState
    { shouldUseDarkColors: false },                               // nativeTheme
    /* broadcastChange 桩：ipc.ts:302 契约——同一份 revision 推到每个窗 */
    (wins: StubWin[], n: number) => { for (const w of wins) w.webContents.send('app:changed', n) },
    { getAllWindows: () => (win ? [win] : []) },
  ) as WidgetService
  return {
    svc, get win() { return win }, db,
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
  calls = []
  return a
}

beforeEach(() => {
  vi.useFakeTimers()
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

describe('真实装配的开合广播去重（I1-r1）', () => {
  for (const order of ['事件先到', '广播先到'] as const) {
    const autoDoc = order === '事件先到'
    test(`无业务变化 hide→show：最多 1 次 items.list（${order}）`, async () => {
      const a = await setup(autoDoc)
      try {
        act(() => a.svc.hide())
        if (!autoDoc) act(() => docVis('hidden'))
        await flush()
        act(() => a.svc.toggle())
        if (!autoDoc) act(() => docVis('visible'))
        await flush()
        await flush()
        expect(listCalls()).toBe(1)
      } finally { a.svc.dispose(); a.db.close() }
    })
    test(`隐藏期间 5 次变化→恢复恰好 1 次 items.list（${order}）`, async () => {
      const a = await setup(autoDoc)
      try {
        act(() => a.svc.hide())
        if (!autoDoc) act(() => docVis('hidden'))
        await flush()
        for (let i = 0; i < 5; i++) {
          items = [...items, item({ text: `藏时新增 ${i}` })]
          act(() => a.broadcast())
        }
        await flush()
        expect(listCalls()).toBe(0)
        act(() => a.svc.toggle())
        if (!autoDoc) act(() => docVis('visible'))
        await flush()
        await flush()
        expect(listCalls()).toBe(1)
      } finally { a.svc.dispose(); a.db.close() }
    })
    test(`可见时每次变化照常刷新（${order}）`, async () => {
      const a = await setup(autoDoc)
      try {
        act(() => a.broadcast())
        await flush()
        act(() => a.broadcast())
        await flush()
        expect(listCalls()).toBe(2)
      } finally { a.svc.dispose(); a.db.close() }
    })
    test(`✕/设置关与托盘开的组合开合：无业务变化最多 1 次（${order}）`, async () => {
      const a = await setup(autoDoc)
      try {
        /* 设置页/组件 ✕ 关 → 托盘（快捷键）开 */
        act(() => a.svc.configure({ open: false }))
        if (!autoDoc) act(() => docVis('hidden'))
        await flush()
        act(() => a.svc.toggle())
        if (!autoDoc) act(() => docVis('visible'))
        await flush()
        expect(listCalls()).toBe(1)
      } finally { a.svc.dispose(); a.db.close() }
    })
  }
})

describe('恢复可见时校准业务日（I2-r1）', () => {
  for (const dirty of [false, true]) {
    test(`墙上时间跨两天后恢复：今天与跟随选日校准（隐藏时${dirty ? '有' : '无'}广播）`, async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-01-31T23:59:00+08:00'))
      const a = await setup(true)
      try {
        act(() => a.svc.hide())
        await flush()
        if (dirty) act(() => a.broadcast())
        await flush()
        const base = listCalls()
        /* 休眠/定时器暂停：墙上时间走了两天，已排定的午夜回调还没执行 */
        vi.setSystemTime(new Date('2026-02-02T10:00:00+08:00'))
        act(() => a.svc.toggle())
        await flush()
        await flush()
        expect(document.querySelector('.mg .d.t')?.getAttribute('aria-label')).toContain('2026-02-02')
        /* 跟着「今天」的选中日与月历游标一起前移 */
        expect(document.querySelector('.mg .d.on')?.getAttribute('aria-label')).toContain('2026-02-02')
        expect(document.querySelector('.mh b')?.textContent).toContain('2 月')
        expect(listCalls()).toBe(base + 1)
      } finally { a.svc.dispose(); a.db.close() }
    })
  }

  test('手动选过的日期：恢复后今天换、选中与游标不动', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-31T10:00:00+08:00'))
    const a = await setup(true)
    try {
      const pick = [...document.querySelectorAll('.mg .d')]
        .find(el => el.getAttribute('aria-label') === '2026-01-15')
      fireEvent.click(pick!)
      act(() => a.svc.hide())
      await flush()
      vi.setSystemTime(new Date('2026-02-02T10:00:00+08:00'))
      act(() => a.svc.toggle())
      await flush()
      await flush()
      /* 「今天」照常校准——游标停在 1 月，新今天 02-02 不在当前格子范围
       * （Jan 格到 Feb 1 为止）→ .d.t 不存在；若没校准，.d.t 会留在 01-31 */
      expect(document.querySelector('.mg .d.t')).toBeNull()
      /* 手动选中的日子与月历游标保持不动 */
      expect(document.querySelector('.mg .d.on')?.getAttribute('aria-label')).toContain('2026-01-15')
      expect(document.querySelector('.mh b')?.textContent).toContain('1 月')
    } finally { a.svc.dispose(); a.db.close() }
  })

  test('隐藏期间午夜定时器正常执行：跨月今天无需校准也正确（对照）', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-31T23:59:00+08:00'))
    const a = await setup(true)
    try {
      act(() => a.svc.hide())
      await flush()
      const base = listCalls()
      await act(async () => { vi.advanceTimersByTime(msToNextBusinessDay(Date.now()) + 100); await Promise.resolve() })
      act(() => a.svc.toggle())
      await flush()
      expect(document.querySelector('.mg .d.t')?.getAttribute('aria-label')).toContain('2026-02-01')
      expect(listCalls()).toBe(base + 1)
    } finally { a.svc.dispose(); a.db.close() }
  })
})
