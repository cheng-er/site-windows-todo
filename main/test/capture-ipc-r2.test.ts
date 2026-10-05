import { EventEmitter } from 'node:events'
import { beforeEach, expect, test, vi } from 'vitest'
import { captureSignal } from '@core/capture/request-signal.ts'
const handlers = vi.hoisted(() => new Map<string, (...args: any[]) => any>())
vi.mock('electron', () => ({ ipcMain: { on: vi.fn(), handle: (key: string, fn: (...args: any[]) => any) => handlers.set(key, fn) } }))
import { installIpc, trustWindow } from '../src/ipc'

beforeEach(() => handlers.clear())
function harness() {
  const wc = Object.assign(new EventEmitter(), { id: 99, mainFrame: { url: 'file:///capture.html' } })
  const win = Object.assign(new EventEmitter(), { webContents: wc })
  let signal!: AbortSignal, finish!: () => void
  const dispatch = vi.fn(() => { signal = captureSignal()!; return new Promise<void>(r => { finish = r }) })
  trustWindow(win as any)
  installIpc({ rpc: { dispatch } as any, startup: {} as any, uiState: {} as any, devUrl: undefined, windows: () => [] })
  const invoke = (id: string) => handlers.get('app:rpc')!({ sender: wc, senderFrame: wc.mainFrame }, { method: 'capture.recognize', params: {}, requestId: id })
  return { wc, win, invoke, dispatch, get signal() { return signal }, finish: () => finish() }
}
test('m3 IPC 运行路径拒绝超过128字的requestId，不发AI', async () => {
  const h = harness(); const job = h.invoke('x'.repeat(129)); await Promise.resolve(); await Promise.resolve()
  // 旧实现会运行；先释放假任务，避免失败留下悬挂。
  if (h.dispatch.mock.calls.length) h.finish()
  expect(await job).toMatchObject({ ok: false, code: 'BAD_PARAMS' }); expect(h.dispatch).not.toHaveBeenCalled(); h.win.emit('closed')
})
for (const event of ['render-process-gone', 'did-start-navigation', 'will-navigate'] as const) {
  test(`m4 ${event} 中止窗口识别，子框架导航不影响`, async () => {
    const h = harness(), job = h.invoke('request'); await Promise.resolve(); await Promise.resolve()
    if (event === 'did-start-navigation') { h.wc.emit(event, {}, 'file:///child', false, false); expect(h.signal.aborted).toBe(false); h.wc.emit(event, {}, 'file:///capture.html', false, true) }
    else h.wc.emit(event, {}, 'file:///capture.html')
    const aborted = h.signal.aborted; h.finish(); await job; h.win.emit('closed'); expect(aborted).toBe(true)
  })
}
