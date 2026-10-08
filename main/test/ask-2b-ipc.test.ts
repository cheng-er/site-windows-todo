import { afterEach, expect, test, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { captureSignal } from '@core/capture/request-signal.ts'
import { bindMainRaise } from '../src/main-raise.ts'

const { handlers, listeners } = vi.hoisted(() => ({
  handlers: new Map<string, Function>(),
  listeners: new Map<string, Function>(),
}))
vi.mock('electron', () => ({
  ipcMain: {
    handle: (name: string, f: Function) => { handlers.set(name, f) },
    on: (name: string, f: Function) => { listeners.set(name, f) },
  },
}))
import { installIpc, trustWindow } from '../src/ipc'

afterEach(() => { vi.restoreAllMocks(); handlers.clear(); listeners.clear(); bindMainRaise(null) })

function setup() {
  const web = Object.assign(new EventEmitter(), { id: 888, mainFrame: { url: 'file:///isolated/ask.html' } })
  const win = Object.assign(new EventEmitter(), { webContents: web })
  trustWindow(win as never)
  const jobs: { method: string; signal: AbortSignal; finish: () => void }[] = []
  const focus = vi.fn()
  const present = vi.fn()
  const refocus = vi.fn()
  let selecting = false
  bindMainRaise({ isSelecting: () => selecting, refocusSelectors: refocus, present })
  installIpc({
    rpc: {
      dispatch: (method: string) => new Promise<void>(finish => {
        jobs.push({ method, signal: captureSignal()!, finish })
      }),
    } as never,
    startup: {} as never,
    uiState: {} as never,
    devUrl: undefined,
    windows: () => [],
    focusCapturedItem: focus,
  })
  const event = { sender: web, senderFrame: web.mainFrame }
  return {
    event, jobs, focus, present, refocus,
    setSelecting(value: boolean) { selecting = value },
    run(id: string | undefined, method: string) {
      return handlers.get('app:rpc')!(event, { method, params: { text: '闭水', side: 'work' }, requestId: id })
    },
    open(raw: unknown) { listeners.get('capture:open-item')!(event, raw) },
  }
}

test('2bM1 识别和问答同时在途，取消一个不影响另一个', async () => {
  const s = setup()
  const recognize = s.run('recognize-id', 'capture.recognize')
  await Promise.resolve(); await Promise.resolve()
  const ask = s.run('ask-id', 'ask.run')
  await Promise.resolve(); await Promise.resolve()
  expect(s.jobs.map(job => job.signal.aborted)).toEqual([false, false])
  listeners.get('capture:cancel-recognition')!(s.event, 'ask-id')
  expect(s.jobs[0]!.signal.aborted).toBe(false)
  expect(s.jobs[1]!.signal.aborted).toBe(true)
  s.jobs.forEach(job => job.finish())
  await Promise.all([recognize, ask])
})

test('2bM2 编号不合格统一回通用错误（A54）', async () => {
  const s = setup()
  await expect(s.run(undefined, 'ask.run')).resolves.toMatchObject({ ok: false, code: 'BAD_PARAMS', message: '操作没有完成，请重试。' })
  await expect(s.run(undefined, 'capture.recognize')).resolves.toMatchObject({ ok: false, code: 'BAD_PARAMS', message: '操作没有完成，请重试。' })
})

test('2bM3 打开事项走主窗守卫，非法 id 不唤起', () => {
  const s = setup()
  s.setSelecting(true)
  s.open('item-1')
  expect(s.focus).not.toHaveBeenCalled()
  expect(s.present).not.toHaveBeenCalled()
  expect(s.refocus).toHaveBeenCalled()
  s.setSelecting(false)
  s.present.mockClear(); s.refocus.mockClear()
  s.open('item-1')
  expect(s.present).toHaveBeenCalledTimes(1)
  expect(s.focus).toHaveBeenCalledTimes(1)
  expect(s.focus).toHaveBeenCalledWith('item-1')
  s.focus.mockClear(); s.present.mockClear()
  for (const raw of ['', ' ', 'bad id', 'a\nb', { id: 'item-1' }, 'x'.repeat(129)]) s.open(raw)
  expect(s.focus).not.toHaveBeenCalled()
  expect(s.present).not.toHaveBeenCalled()
})
