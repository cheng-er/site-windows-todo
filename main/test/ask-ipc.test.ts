import { expect, test, vi, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'
import { captureSignal } from '@core/capture/request-signal.ts'

const { handlers, listeners } = vi.hoisted(() => ({ handlers: new Map<string, Function>(), listeners: new Map<string, Function>() }))
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, f: Function) => handlers.set(name, f), on: (name: string, f: Function) => listeners.set(name, f) } }))
import { installIpc, trustWindow } from '../src/ipc'
afterEach(() => { vi.restoreAllMocks(); handlers.clear(); listeners.clear() })
function setup() {
  const web = Object.assign(new EventEmitter(), { id: 888, mainFrame: { url: 'file:///isolated/ask.html' } })
  const win = Object.assign(new EventEmitter(), { webContents: web }); trustWindow(win as any)
  let signal: AbortSignal | undefined, finish!: () => void
  const jobs: { signal: AbortSignal; finish: () => void }[] = []
  installIpc({ rpc: { dispatch: () => { signal = captureSignal(); return new Promise<void>(r => { finish = r; jobs.push({ signal: signal!, finish: r }) }) } } as any,
    startup: {} as any, uiState: {} as any, devUrl: undefined, windows: () => [] })
  const event = { sender: web, senderFrame: web.mainFrame }
  return { win, web, event, jobs, signal: () => signal, finish: () => finish(), run: (id?: string, method = 'ask.run') => handlers.get('app:rpc')!(event, { method, params: { text: '闭水', side: 'work' }, requestId: id }) }
}
test('D2M01 ask.run经真实IPC取消通道中止同一信号，窗口关闭也中止', async () => {
  for (const mode of ['cancel', 'closed', 'navigate', 'gone']) {
    const s = setup(), pending = s.run('ask1'); await Promise.resolve(); await Promise.resolve(); expect(s.signal()?.aborted).toBe(false)
    if (mode === 'cancel') listeners.get('capture:cancel-recognition')!(s.event, 'ask1')
    if (mode === 'closed') s.win.emit('closed')
    if (mode === 'navigate') s.web.emit('will-navigate')
    if (mode === 'gone') s.web.emit('render-process-gone')
    expect(s.signal()?.aborted).toBe(true); s.finish(); await pending; s.win.emit('closed')
  }
})
test('D2M02 ask.run缺少请求ID拒绝，非可信取消不能中止', async () => {
  const s = setup(); expect(await s.run()).toMatchObject({ ok: false, code: 'BAD_PARAMS' })
  const pending = s.run('ask2'); await Promise.resolve(); await Promise.resolve()
  listeners.get('capture:cancel-recognition')!({ sender: s.web, senderFrame: { url: 'file:///evil' } }, 'ask2')
  expect(s.signal()?.aborted).toBe(false); s.win.emit('closed'); s.finish(); await pending
})
for (const methods of [['capture.recognize', 'ask.run'], ['ask.run', 'capture.recognize']]) {
  test(`A2I01-${methods[0]} 真实IPC传方法隔离，关窗整窗取消`, async () => {
    const s = setup(), a = s.run('recognize', methods[0]); await Promise.resolve(); await Promise.resolve()
    const b = s.run('ask', methods[1]); await Promise.resolve(); await Promise.resolve()
    expect(s.jobs.map(job => job.signal.aborted)).toEqual([false, false])
    s.win.emit('closed'); expect(s.jobs.map(job => job.signal.aborted)).toEqual([true, true])
    s.jobs.forEach(job => job.finish()); await Promise.all([a, b])
  })
}
