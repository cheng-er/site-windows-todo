/* 1.4.4 B1 · 渲染端旧偏好兼容：深色主题取消后，偏好文件里残留的 theme（light / dark / system）
 * 读的时候静默丢掉、其余字段照常；写的时候也不会把它再送回 main。 */
import { afterEach, expect, test, vi } from 'vitest'
import { loadUiPrefs, saveUiPrefs, type UiPrefs } from '../src/lib/ui-prefs'

type Call = { method: string; params: unknown }

function install(prefs: Record<string, unknown>): Call[] {
  const calls: Call[] = []
  window.api = {
    request: async (method: string, params: unknown) => {
      calls.push({ method, params })
      if (method === 'app.getUiState') return { ok: true as const, value: { prefs, warning: null } }
      return { ok: true as const, value: {} }
    },
    subscribe: () => () => {},
    onFocusItem: () => () => {},
    onQuickAdd: () => () => {},
  } as unknown as typeof window.api
  return calls
}

afterEach(() => { delete window.api; vi.restoreAllMocks() })

test.each(['dark', 'system', 'light'])('读：旧文件 theme=%s 静默丢掉，其余字段照常加载、无警告', async theme => {
  install({ theme, page: 'all', view: 'SITE_ISSUE', domain: 'daily', indexCollapsed: true })
  const snap = await loadUiPrefs()
  expect(snap).toEqual({ prefs: { page: 'all', view: 'SITE_ISSUE', domain: 'daily', indexCollapsed: true }, warning: null })
  expect('theme' in snap.prefs).toBe(false)
})

test('写：补丁里混进 theme 也不会送给 main；只有 theme 的补丁整个不发', async () => {
  const calls = install({})
  const fail = vi.fn()
  saveUiPrefs({ theme: 'dark', page: 'stats' } as unknown as UiPrefs, fail)
  saveUiPrefs({ theme: 'system' } as unknown as UiPrefs, fail)
  await vi.waitFor(() => expect(calls.filter(c => c.method === 'app.setUiState')).toHaveLength(1))
  expect(calls.filter(c => c.method === 'app.setUiState').map(c => c.params)).toEqual([{ page: 'stats' }])
  expect(fail).not.toHaveBeenCalled()
})
