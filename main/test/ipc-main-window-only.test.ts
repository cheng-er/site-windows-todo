// @vitest-environment node
/* 拒开页三出口只允许主窗调用（r1 返工 I1）
 *
 * 「打开备份目录 / 打开升级报告 / 重新启动」按窗口角色判定：
 * 随手记（capture.html）、提醒（reminder.html）、桌面组件（widget.html）
 * 一律 FORBIDDEN，回调不被调用；主窗（index.html / dev 根路径）放行。
 * 角色在登记时固定，页面导航不能提权。 */

import { EventEmitter } from 'node:events'
import { beforeEach, expect, test, vi } from 'vitest'

const handlers = vi.hoisted(() => new Map<string, (...args: never[]) => unknown>())
vi.mock('electron', () => ({
  ipcMain: {
    on: () => {},
    handle: (key: string, fn: (...args: never[]) => unknown) => handlers.set(key, fn),
  },
}))

import { installIpc, RPC_CHANNEL, trustWindow, trustWidgetWindow } from '../src/ipc'

beforeEach(() => handlers.clear())

interface StubWin { wc: EventEmitter & { id: number; mainFrame: { url: string } }; win: EventEmitter }
const fakeWin = (id: number, url: string): StubWin => {
  const wc = Object.assign(new EventEmitter(), { id, mainFrame: { url } })
  return { wc, win: Object.assign(new EventEmitter(), { webContents: wc }) }
}
const evt = (s: StubWin) => ({ sender: s.wc, senderFrame: s.wc.mainFrame })

const METHODS = ['app.openBackupDirectory', 'app.openUpgradeReport', 'app.relaunch'] as const

function harness() {
  const dispatch = vi.fn((m: string) => `ok:${m}`)
  const startup = {
    openBackupDirectory: vi.fn(() => ({ opened: true })),
    openUpgradeReport: vi.fn(() => ({ opened: true })),
    relaunch: vi.fn(() => ({ relaunched: true })),
    status: vi.fn(() => ({ ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' })),
  }
  installIpc({
    rpc: { dispatch } as never,
    startup: startup as never,
    uiState: {} as never,
    devUrl: undefined,
    windows: () => [],
  })
  const call = (s: StubWin, method: string) =>
    handlers.get(RPC_CHANNEL)!(evt(s) as never, { method, params: {} } as never)
  return { call, dispatch, startup }
}

const FORBIDDEN = { ok: false, code: 'FORBIDDEN', message: '拒绝' }

test('主窗调三出口 → 放行，回调各调一次', async () => {
  const h = harness()
  const main = fakeWin(1, 'file:///index.html')
  trustWindow(main.win as never)
  for (const m of METHODS) expect(await h.call(main, m)).toMatchObject({ ok: true })
  expect(h.startup.openBackupDirectory).toHaveBeenCalledTimes(1)
  expect(h.startup.openUpgradeReport).toHaveBeenCalledTimes(1)
  expect(h.startup.relaunch).toHaveBeenCalledTimes(1)
})

test.each([
  ['随手记', 'file:///capture.html', 'trusted'] as const,
  ['随手记带参数', 'file:///capture.html?x=1', 'trusted'] as const,
  ['提醒', 'file:///reminder.html', 'trusted'] as const,
  ['提醒带锚点', 'file:///reminder.html#top', 'trusted'] as const,
  ['桌面组件', 'file:///widget.html', 'widget'] as const,
])('%s窗口调三出口 → 一律 FORBIDDEN，回调零次', async (_name, url, role) => {
  const h = harness()
  const win = fakeWin(2, url)
  if (role === 'widget') trustWidgetWindow(win.win as never)
  else trustWindow(win.win as never, url.includes('capture') ? 'capture' : 'reminder')
  for (const m of METHODS) expect(await h.call(win, m)).toEqual(FORBIDDEN)
  expect(h.startup.openBackupDirectory).not.toHaveBeenCalled()
  expect(h.startup.openUpgradeReport).not.toHaveBeenCalled()
  expect(h.startup.relaunch).not.toHaveBeenCalled()
  /* 旁证：非组件小窗的其它业务方法照常进 registry，拒的只是这三个出口；
   * 组件窗整个 app:rpc 都是 FORBIDDEN（r2-I1 既有行为）。 */
  expect(await h.call(win, 'items.list')).toEqual(
    role === 'widget' ? FORBIDDEN : { ok: true, value: 'ok:items.list' })
})

test('dev 态主窗口对象和随手记角色独立于入口页', async () => {
  const dispatch = vi.fn((m: string) => `ok:${m}`)
  installIpc({
    rpc: { dispatch } as never,
    startup: { relaunch: vi.fn(() => ({ relaunched: true })) } as never,
    uiState: {} as never,
    devUrl: 'http://localhost:5173/',
    windows: () => [],
  })
  const call = handlers.get(RPC_CHANNEL)!
  const mainDev = fakeWin(1, 'http://localhost:5173/')
  const captureDev = fakeWin(2, 'http://localhost:5173/capture.html')
  trustWindow(mainDev.win as never, 'main'); trustWindow(captureDev.win as never, 'capture')
  expect(await call(evt(mainDev) as never, { method: 'app.relaunch', params: {} } as never))
    .toMatchObject({ ok: true })
  expect(await call(evt(captureDev) as never, { method: 'app.relaunch', params: {} } as never))
    .toEqual(FORBIDDEN)
})

test.each(['file:///CAPTURE.html', 'file:///%63apture.html', 'file:///index.html'])
('已登记随手记导航到 %s 后，三个出口仍拒绝', async url => {
  const h = harness()
  const capture = fakeWin(143, 'file:///capture.html')
  trustWindow(capture.win as never, 'capture')
  capture.wc.mainFrame.url = url
  for (const method of METHODS) expect(await h.call(capture, method)).toEqual(FORBIDDEN)
  expect(h.startup.openBackupDirectory).not.toHaveBeenCalled()
  expect(h.startup.openUpgradeReport).not.toHaveBeenCalled()
  expect(h.startup.relaunch).not.toHaveBeenCalled()
  capture.win.emit('closed')
})
