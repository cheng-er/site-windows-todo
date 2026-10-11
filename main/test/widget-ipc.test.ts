/* 桌面组件 IPC 白名单测试（P4）——照 capture-ipc-r2.test.ts 的打法，
 * ipcMain 用 mock 收 handler，sender 用 EventEmitter 桩。
 *
 * 守的是任务单「安全与边界」：
 *   · widget:call 只认「登记过的组件窗 + 主 frame + URL 对」——三道同 trustWindow；
 *   · 白名单外的方法一律 FORBIDDEN，不解释差哪一条；
 *   · 打开条目 / 叫出主窗 是 send 通道，sender 校验一样严；
 *   · 数据库拒开态 → STARTUP_FAILURE，组件页拿到的是信封不是崩溃。
 */

import { EventEmitter } from 'node:events'
import { beforeEach, expect, test, vi } from 'vitest'

const handlers = vi.hoisted(() => new Map<string, (...args: never[]) => unknown>())
const listeners = vi.hoisted(() => new Map<string, (...args: never[]) => unknown>())
vi.mock('electron', () => ({
  ipcMain: {
    on: (key: string, fn: (...args: never[]) => unknown) => listeners.set(key, fn),
    handle: (key: string, fn: (...args: never[]) => unknown) => handlers.set(key, fn),
  },
}))

import { captureAiRequests, installIpc, RPC_CHANNEL, trustWindow, trustWidgetWindow } from '../src/ipc'
import { captureSignal } from '@core/capture/request-signal.ts'
import { WidgetService, WIDGET_CALL_CHANNEL, WIDGET_OPEN_ITEM_CHANNEL, WIDGET_OPEN_MAIN_CHANNEL } from '../src/widget-service'
import { Rpc } from '@core/rpc.ts'

beforeEach(() => { handlers.clear(); listeners.clear() })

interface StubWin {
  wc: EventEmitter & { id: number; mainFrame: { url: string } }
  win: EventEmitter
}

function fakeWin(id: number, url = 'file:///w/widget.html'): StubWin {
  const wc = Object.assign(new EventEmitter(), { id, mainFrame: { url } })
  const win = Object.assign(new EventEmitter(), { webContents: wc })
  return { wc: wc as StubWin['wc'], win }
}

const evt = (s: StubWin) => ({ sender: s.wc, senderFrame: s.wc.mainFrame })

function harness(opts: { widget?: StubWin; rpc?: { dispatch: (...a: unknown[]) => unknown } | null } = {}) {
  const dispatch = vi.fn((m: string) => `ok:${m}`)
  const rpc = opts.rpc === undefined ? { dispatch } : opts.rpc
  /* 主窗：普通 trusted；组件窗：trustWidgetWindow */
  const main = fakeWin(1, 'file:///index.html')
  trustWindow(main.win as never)
  const widget = opts.widget ?? fakeWin(2)
  if (!opts.widget) trustWidgetWindow(widget.win as never)
  const focusItem = vi.fn()
  const showMain = vi.fn()
  installIpc({
    rpc: rpc as never,
    startup: {} as never,
    uiState: {} as never,
    devUrl: undefined,
    windows: () => [],
    focusCapturedItem: focusItem,
    showMainWindow: showMain,
  })
  const callWidget = (s: StubWin, method: string, params?: unknown) =>
    handlers.get(WIDGET_CALL_CHANNEL)!(evt(s) as never, { method, params } as never)
  const sendOpenItem = (s: StubWin, id: unknown) =>
    listeners.get(WIDGET_OPEN_ITEM_CHANNEL)!(evt(s) as never, id as never)
  const sendOpenMain = (s: StubWin) =>
    listeners.get(WIDGET_OPEN_MAIN_CHANNEL)!(evt(s) as never)
  /* 面向主窗的通道——组件 sender 在这些上必须一律吃 FORBIDDEN/不动作（r2-I1） */
  const callAppRpc = (s: StubWin, method: string, params?: unknown) =>
    handlers.get(RPC_CHANNEL)!(evt(s) as never, { method, params } as never)
  const sendCancelRecognition = (s: StubWin, requestId: unknown) =>
    listeners.get('capture:cancel-recognition')!(evt(s) as never, requestId as never)
  const sendCaptureOpenItem = (s: StubWin, id: unknown) =>
    listeners.get('capture:open-item')!(evt(s) as never, id as never)
  return { main, widget, dispatch, focusItem, showMain,
    callWidget, sendOpenItem, sendOpenMain, callAppRpc, sendCancelRecognition, sendCaptureOpenItem }
}

test.each(['items.list', 'items.undoDone', 'widget.hover'])('组件窗调白名单方法 %s → 进同一个 registry', async (method) => {
  const h = harness()
  const params = method === 'items.undoDone' ? { id: 'item', token: { updatedAtMs: 1, statusUpdatedAtMs: 1 } } : undefined
  const env = await h.callWidget(h.widget, method, params) as { ok: boolean; value: unknown }
  expect(env).toMatchObject({ ok: true, value: `ok:${method}` })
  expect(h.dispatch).toHaveBeenCalledWith(method, params, 'local', undefined)
})

test('r3 主窗同一 RPC：不等待回包连续读写，真实 WidgetService 在 handler 返回前已按顺序取快照', async () => {
  const meta = new Map<string, string>()
  const widget = new WidgetService({
    db: {
      get: (_sql: string, key: string) => meta.has(key) ? { v: meta.get(key) } : undefined,
      run: (_sql: string, key: string, value: string) => { meta.set(key, value) },
    } as never,
    createWin: () => { throw Error('本例不建窗口') },
    workAreas: () => [], primaryArea: () => ({ x: 0, y: 0, width: 800, height: 600 }),
    register: () => true, unregister: () => {},
  })
  const changed = vi.fn()
  const rpc = new Rpc({ items: { revision: 0 }, widget } as never, changed)
  const h = harness({ rpc })
  const before = h.callAppRpc(h.main, 'widget.settings')
  const first = h.callAppRpc(h.main, 'widget.configure', { opacity: .6, pinned: true })
  expect(widget.settings()).toMatchObject({ opacity: .6, pinned: true })
  const middle = h.callAppRpc(h.main, 'widget.settings')
  const second = h.callAppRpc(h.main, 'widget.configure', { opacity: .9, pinned: false })
  expect(widget.settings()).toMatchObject({ opacity: .9, pinned: false })
  const after = h.callAppRpc(h.main, 'widget.settings')
  expect(changed).toHaveBeenCalledTimes(2) // dispatch 已完成才有 IPC await
  const result = await Promise.all([before, first, middle, second, after])
  expect(result).toMatchObject([
    { ok: true, value: { opacity: 1, pinned: false } },
    { ok: true, value: { opacity: .6, pinned: true } },
    { ok: true, value: { opacity: .6, pinned: true } },
    { ok: true, value: { opacity: .9, pinned: false } },
    { ok: true, value: { opacity: .9, pinned: false } },
  ])
})

test.each(['items.create', 'sync.configure', 'remote.configure', 'app.quit', 'app.autostart.get', 'app.autostart.set', '__proto__'])(
  '白名单外的方法（%s）→ FORBIDDEN，不碰 dispatch',
  async (method) => {
    const h = harness()
    const env = await h.callWidget(h.widget, method) as { ok: boolean; code: string }
    expect(env).toMatchObject({ ok: false, code: 'FORBIDDEN' })
    expect(h.dispatch).not.toHaveBeenCalled()
  })

test('主窗（trusted 但不是组件窗）调 widget:call → FORBIDDEN', async () => {
  const h = harness()
  const env = await h.callWidget(h.main, 'items.list') as { ok: boolean; code: string }
  expect(env).toMatchObject({ ok: false, code: 'FORBIDDEN' })
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('没登记过的窗口调 widget:call → FORBIDDEN', async () => {
  const h = harness()
  const stranger = fakeWin(77)
  const env = await h.callWidget(stranger, 'items.list') as { ok: boolean; code: string }
  expect(env).toMatchObject({ ok: false, code: 'FORBIDDEN' })
})

test('组件窗被导航走（URL 不对）→ FORBIDDEN', async () => {
  const h = harness()
  h.widget.wc.mainFrame.url = 'https://evil.example/'
  const env = await h.callWidget(h.widget, 'items.list') as { ok: boolean; code: string }
  expect(env).toMatchObject({ ok: false, code: 'FORBIDDEN' })
})

test('数据库拒开态（rpc=null）→ STARTUP_FAILURE 信封，不是崩溃', async () => {
  const h = harness({ rpc: null })
  const env = await h.callWidget(h.widget, 'items.list') as { ok: boolean; code: string }
  expect(env).toMatchObject({ ok: false, code: 'STARTUP_FAILURE' })
})

test('widget:open-item 只认组件窗；坏 id 不进主窗', () => {
  const h = harness()
  h.sendOpenItem(h.main, 'it-1')
  expect(h.focusItem).not.toHaveBeenCalled()
  h.sendOpenItem(h.widget, 'it-1')
  expect(h.focusItem).toHaveBeenCalledTimes(1)
  h.sendOpenItem(h.widget, '')
  h.sendOpenItem(h.widget, '  x'.repeat(100))
  expect(h.focusItem).toHaveBeenCalledTimes(1)
})

test('widget:open-main 只认组件窗', () => {
  const h = harness()
  h.sendOpenMain(h.main)
  expect(h.showMain).not.toHaveBeenCalled()
  h.sendOpenMain(h.widget)
  expect(h.showMain).toHaveBeenCalledTimes(1)
})

test('组件窗关掉后 sender 资格同步注销', async () => {
  const h = harness()
  h.widget.win.emit('closed')
  const env = await h.callWidget(h.widget, 'items.list') as { ok: boolean; code: string }
  expect(env).toMatchObject({ ok: false, code: 'FORBIDDEN' })
})

/* ── r2-I1：组件窗不得碰面向主窗的通道 ─────────────────────────
 * 组件的业务面只有 widget:call 白名单五个方法；app:rpc 与两个随手记
 * 通道对组件 sender 一律 FORBIDDEN/不动作。主窗能力不变。 */

test.each(['items.create', 'items.toggleDone', 'items.undoDone', 'sync.configure', 'app.quit'])(
  '组件 sender 调 app:rpc 的 %s → FORBIDDEN，不碰 dispatch',
  async (method) => {
    const h = harness()
    const env = await h.callAppRpc(h.widget, method) as { ok: boolean; code: string }
    expect(env).toMatchObject({ ok: false, code: 'FORBIDDEN' })
    expect(h.dispatch).not.toHaveBeenCalled()
  })

test.each(['app.startupStatus', 'app.getUiState', 'app.setUiState'])(
  '组件 sender 调 app:rpc 的壳层方法 %s → FORBIDDEN',
  async (method) => {
    const h = harness()
    const env = await h.callAppRpc(h.widget, method, {}) as { ok: boolean; code: string }
    expect(env).toMatchObject({ ok: false, code: 'FORBIDDEN' })
  })

test('组件 sender 走 app:rpc 冒充 AI 识别 → FORBIDDEN，不发任务', async () => {
  const h = harness()
  const env = await h.callAppRpc(h.widget, 'capture.recognize', {}) as { ok: boolean; code: string }
  expect(env).toMatchObject({ ok: false, code: 'FORBIDDEN' })
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('主窗 sender 调 app:rpc 照常用——能力不因组件存在而收回', async () => {
  const h = harness()
  const env = await h.callAppRpc(h.main, 'items.create', { text: 'x' }) as { ok: boolean; value: unknown }
  expect(env).toMatchObject({ ok: true, value: 'ok:items.create' })
  expect(h.dispatch).toHaveBeenCalledWith('items.create', { text: 'x' }, 'local', undefined)
})

test('组件 sender 发 capture:open-item → 不动作；主窗发 → 照样定位', () => {
  const h = harness()
  h.sendCaptureOpenItem(h.widget, 'it-1')
  expect(h.focusItem).not.toHaveBeenCalled()
  h.sendCaptureOpenItem(h.main, 'it-1')
  expect(h.focusItem).toHaveBeenCalledTimes(1)
})

test('组件 sender 发 capture:cancel-recognition → 不能取消（哪怕表里真有它的号）', async () => {
  const h = harness()
  let sig: AbortSignal | null = null
  void captureAiRequests.run(h.widget.wc.id, 'req-1', () => {
    sig = captureSignal()!
    return new Promise<never>(() => {})
  }, 'capture.recognize')
  await Promise.resolve(); await Promise.resolve()   // action 在微任务里才拿 signal
  h.sendCancelRecognition(h.widget, 'req-1')
  expect(sig!.aborted).toBe(false)
  /* 对照：主窗对自己名下的请求照样取消得了 */
  let sig2: AbortSignal | null = null
  void captureAiRequests.run(h.main.wc.id, 'req-2', () => {
    sig2 = captureSignal()!
    return new Promise<never>(() => {})
  }, 'capture.recognize')
  await Promise.resolve(); await Promise.resolve()
  h.sendCancelRecognition(h.main, 'req-2')
  expect(sig2!.aborted).toBe(true)
})
