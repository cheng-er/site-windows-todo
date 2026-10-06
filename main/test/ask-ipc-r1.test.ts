import { afterEach, expect, test, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { captureSignal } from '@core/capture/request-signal.ts'
import { createIpcTransport } from '../../app/src/lib/ipc-transport'

const { handlers, listeners } = vi.hoisted(() => ({ handlers: new Map<string, Function>(), listeners: new Map<string, Function>() }))
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, f: Function) => handlers.set(name, f), on: (name: string, f: Function) => listeners.set(name, f) } }))
import { installIpc, trustWindow } from '../src/ipc'

let nextWindow = 9200
const windows: EventEmitter[] = [], jobs: { method: string; signal: AbortSignal; finish: () => void }[] = []
afterEach(() => {
  windows.forEach(win => win.emit('closed')); jobs.forEach(job => job.finish()); windows.length = 0; jobs.length = 0
  delete (window as any).api; handlers.clear(); listeners.clear(); vi.restoreAllMocks()
})
function setup() {
  const web = Object.assign(new EventEmitter(), { id: nextWindow++, mainFrame: { url: 'file:///isolated/ask.html' } })
  const win = Object.assign(new EventEmitter(), { webContents: web }); windows.push(win); trustWindow(win as any)
  installIpc({ rpc: { dispatch: (method: string) => new Promise<void>(finish => jobs.push({ method, signal: captureSignal()!, finish })) } as any,
    startup: {} as any, uiState: {} as any, devUrl: undefined, windows: () => [] })
  const event = { sender: web, senderFrame: web.mainFrame }
  return { win, event, run: (requestId: string, method: string) => handlers.get('app:rpc')!(event, { requestId, method, params: {} }) as Promise<unknown>,
    cancel: (id: string) => listeners.get('capture:cancel-recognition')!(event, id) }
}
async function started() { await Promise.resolve(); await Promise.resolve() }

for (const methods of [['ask.run', 'capture.recognize'], ['capture.recognize', 'ask.run']]) {
  test(`R2I01-IPC-R06/R09-${methods[0]} 同窗跨方法撞号返回 BAD_PARAMS，跨窗可复用`, async () => {
    const first = setup(), second = setup(), a = first.run('same', methods[0]!); await started()
    const rejected = first.run('same', methods[1]!); await started()
    expect(jobs).toHaveLength(1); expect(await rejected).toMatchObject({ ok: false, code: 'BAD_PARAMS' })
    expect(jobs[0]!.signal.aborted).toBe(false)
    const b = second.run('same', methods[1]!); await started(); expect(jobs).toHaveLength(2)
    first.cancel('same'); expect(jobs.map(job => job.signal.aborted)).toEqual([true, false])
    jobs.forEach(job => job.finish()); await Promise.all([a, b])
  })
}
test('R2I02 真实取消通道立即释放编号，旧请求未结束时另一方法可登记', async () => {
  const s = setup(), old = s.run('same', 'ask.run'); await started(); s.cancel('same')
  const fresh = s.run('same', 'capture.recognize'); await started()
  expect(jobs).toHaveLength(2); expect(jobs.map(job => job.signal.aborted)).toEqual([true, false])
  jobs[0]!.finish(); await old; s.win.emit('closed'); expect(jobs[1]!.signal.aborted).toBe(true)
  jobs[1]!.finish(); await expect(fresh).resolves.toMatchObject({ ok: true })
})
test('R2I03-IPC-R11 真实 transport 将相同调用方编号变成不同 UUID，取消只作用于自己', async () => {
  const s = setup(), ids: string[] = []
  ;(window as any).api = {
    request: (method: string, params: unknown, requestId: string) => {
      ids.push(requestId); return handlers.get('app:rpc')!(s.event, { method, params, requestId })
    },
    cancelCaptureRecognition: (id: string) => s.cancel(id),
  }
  const ask = new AbortController(), recognize = new AbortController()
  const a = createIpcTransport(ask.signal).send('ask.run', {}, 'same')
  const rejected = expect(a).rejects.toMatchObject({ name: 'AbortError' })
  const b = createIpcTransport(recognize.signal).send('capture.recognize', {}, 'same')
  await started(); expect(ids).toHaveLength(2); expect(ids[0]).not.toBe(ids[1])
  for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i)
  expect(jobs.map(job => job.signal.aborted)).toEqual([false, false])
  ask.abort(); expect(jobs.map(job => job.signal.aborted)).toEqual([true, false])
  jobs.forEach(job => job.finish()); await Promise.all([rejected, b])
})
