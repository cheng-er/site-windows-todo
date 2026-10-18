import { expect, test, vi } from 'vitest'

const exposed = vi.hoisted(() => ({ api: {} as Record<string, unknown> }))
const channels = vi.hoisted(() => new Set<string>())
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (_name: string, api: Record<string, unknown>) => { exposed.api = api } },
  ipcRenderer: { on: vi.fn(), invoke: vi.fn(), send: vi.fn() },
  ipcMain: { on: (name: string) => { channels.add(name) }, handle: (name: string) => { channels.add(name) } },
}))
import '../src/preload.ts'
import { installIpc } from '../src/ipc.ts'

test('随手记和截图的桥、取消和打开事项 IPC 均不再暴露，桌面组件通道保留', () => {
  installIpc({ rpc: null, startup: {} as never, uiState: {} as never, devUrl: undefined, windows: () => [] })
  expect(Object.keys(exposed.api).filter(name => /capture/i.test(name))).toEqual([])
  expect([...channels].filter(name => name.startsWith('capture:') || name.startsWith('capture-shot:'))).toEqual([])
  expect(channels).toEqual(new Set(['app:rpc', 'widget:call', 'widget:open-item', 'widget:open-main']))
  for (const method of ['request', 'subscribe', 'onQuickAdd', 'onReminderCard', 'reportReminderHeight']) {
    expect(exposed.api[method]).toBeTypeOf('function')
  }
})
