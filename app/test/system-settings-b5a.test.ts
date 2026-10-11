import { expect, test, vi } from 'vitest'
import { createClient } from '@core/client.ts'
import { systemSettings } from '../src/lib/system-settings'
import { loadUiPrefs, saveUiPrefs } from '../src/lib/ui-prefs'

test('B5b 有类型客户端发送正确方法/参数，写 RPC 带幂等键，悬停和关闭偏好沿既有读口', async () => {
  const send = vi.fn(async (method: string) => method === 'app.setUiState' ? { closeAction: 'quit' } : { supported: true })
  const api = systemSettings(createClient({ send, onChange: () => () => {} }))
  await api.getAutostart(); await api.setAutostart(true)
  await api.getWidget(); await api.configureWidget({ opacity: 0.7, hoverOpaque: false })
  await api.hoverWidget(true); await api.getUiState()
  expect(await api.setCloseAction('quit')).toEqual({ closeAction: 'quit' })
  expect(send.mock.calls.map(c => c[0])).toEqual([
    'app.autostart.get', 'app.autostart.set', 'widget.settings', 'widget.configure', 'widget.hover', 'app.getUiState', 'app.setUiState',
  ])
  const calls = send.mock.calls as unknown as [string, unknown, string | undefined][]
  expect(calls[1]![1]).toEqual({ on: true })
  expect(calls[1]![2]).toEqual(expect.any(String))
  expect(calls[3]![1]).toEqual({ opacity: 0.7, hoverOpaque: false })
  expect(calls[3]![2]).toEqual(expect.any(String))
  expect(calls[4]![1]).toEqual({ inside: true })
  expect(calls[4]![2]).toBeUndefined()
  expect(calls[6]![1]).toEqual({ closeAction: 'quit' })
})

test('renderer 现有偏好桥保留 closeAction，保存时不会白名单丢弃', async () => {
  const previous = window.api
  const request = vi.fn(async (method: string) => ({ ok: true as const, value: method === 'app.getUiState'
    ? { prefs: { closeAction: 'quit', page: 'all' }, warning: null } : { closeAction: 'tray' } }))
  window.api = { request, onChanged: () => () => {} } as never
  try {
    expect((await loadUiPrefs()).prefs).toMatchObject({ closeAction: 'quit', page: 'all' })
    saveUiPrefs({ closeAction: 'tray' }, vi.fn())
    await Promise.resolve()
    expect(request).toHaveBeenLastCalledWith('app.setUiState', { closeAction: 'tray' })
  } finally { if (previous) window.api = previous; else delete window.api }
})
