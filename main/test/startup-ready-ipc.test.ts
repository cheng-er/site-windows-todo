import { EventEmitter } from 'node:events'
import { expect, test, vi } from 'vitest'
const handlers = vi.hoisted(() => new Map<string, (...args: never[]) => Promise<unknown>>())
vi.mock('electron', () => ({ ipcMain: { on: vi.fn(), handle: (channel: string, fn: (...args: never[]) => Promise<unknown>) => handlers.set(channel, fn) } }))
import { installIpc, RPC_CHANNEL, trustWindow, type StartupStatusView } from '../src/ipc.ts'

test.each([
  { ok: true, code: 'READY' },
  { ok: false, code: 'SCHEMA_VERSION', migration: { found: 2, expected: 4, commands: [] } },
  { ok: false, code: 'DB_UPGRADE_BLOCKED' },
  { ok: false, code: 'DB_OPEN_FAILED' },
])('开库期间 startupStatus 等待最终 $code，首批查询不会越过拒开闸门', async status => {
  let resolve!: () => void
  const ready = new Promise<void>(r => { resolve = r })
  let settled = false
  const wc = Object.assign(new EventEmitter(), { id: 101, mainFrame: { url: 'file:///index.html' } })
  trustWindow(Object.assign(new EventEmitter(), { webContents: wc }) as never)
  const dispatch = vi.fn(() => ['item'])
  installIpc({ ready, get rpc() { return settled && status.ok ? { dispatch } as never : null },
    startup: { status: () => status as StartupStatusView } as never,
    uiState: { load: () => ({ prefs: {} }), save: vi.fn() }, devUrl: undefined, windows: () => [] })
  const call = (method: string) => handlers.get(RPC_CHANNEL)!({ sender: wc, senderFrame: wc.mainFrame } as never, { method, params: {} } as never)
  const answered = vi.fn()
  const state = call('app.startupStatus').then(answered)
  const items = call('items.list')
  await Promise.resolve()
  expect(answered).not.toHaveBeenCalled(); expect(dispatch).not.toHaveBeenCalled()
  expect(await call('app.getUiState')).toEqual({ ok: true, value: { prefs: {} } })
  settled = true; resolve(); await state
  expect(answered).toHaveBeenCalledWith({ ok: true, value: status })
  expect(await items).toMatchObject(status.ok ? { ok: true, value: ['item'] } : { ok: false, code: 'STARTUP_FAILURE' })
  expect(dispatch).toHaveBeenCalledTimes(status.ok ? 1 : 0)
})
