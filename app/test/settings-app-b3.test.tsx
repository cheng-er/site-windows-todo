import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from '../src/App'
import { setToday, today } from '../src/lib/date'
import { createMockTransport } from '../src/lib/mock-transport'
import { pushEscape } from '../src/lib/esc-stack'
import { LIST_MIN } from '../src/lib/nav'
import type { UiPrefs } from '../src/lib/ui-prefs'

let calls: string[]
let saves: UiPrefs[]
async function ready(prefs: UiPrefs = { page: 'all' }) {
  const transport = createMockTransport({ scenario: 'normal', net: 'instant', today })
  calls = []
  saves = []
  window.api = {
    request: async (method, params) => {
      calls.push(method)
      if (method === 'app.startupStatus') return { ok: true, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
      if (method === 'app.getUiState') return { ok: true, value: { prefs, warning: null } }
      if (method === 'app.setUiState') { saves.push(params as UiPrefs); return { ok: true, value: {} } }
      if (method === 'sync.settings') return { ok: true, value: { enabled: false } }
      try { return { ok: true, value: await transport.send(method, params) } }
      catch (e) { return { ok: false, code: 'ERR', message: String(e) } }
    },
    subscribe: cb => transport.onChange(cb),
    onFocusItem: () => () => {}, onQuickAdd: () => () => {},
  }
  render(<App />)
  await waitFor(() => expect(calls).toContain('items.list'))
  await waitFor(() => expect(document.querySelector('.app-shell')).toBeTruthy())
}
const opener = () => screen.getByRole('button', { name: '设置' })
const dialog = () => screen.getByRole('dialog')

beforeEach(() => {
  setToday('2026-09-29')
  Element.prototype.scrollIntoView = function () {}
})
afterEach(() => {
  cleanup()
  delete window.api
  setToday(null)
  vi.restoreAllMocks()
})

test('设置入口保留原页与上下文，记住分组、恢复焦点，提醒查询随对话框启用', async () => {
  await ready()
  expect(calls).not.toContain('reminders.settings')
  const button = opener()
  button.focus()
  fireEvent.click(button)
  expect(dialog()).toHaveAttribute('data-section', 'general')
  expect(document.querySelector('.app-shell')).toHaveClass('page-all')
  expect(document.querySelector('.side-ctx')).toBeTruthy()
  await waitFor(() => expect(calls).toContain('reminders.settings'))
  fireEvent.click(within(dialog()).getByRole('button', { name: '备份与数据' }))
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(button)
  fireEvent.click(button)
  expect(dialog()).toHaveAttribute('data-section', 'backup')
  expect(saves.some(s => s.page === 'settings')).toBe(false)
  expect(saves.some(s => 'settingsSection' in s)).toBe(false)
})

test('同步状态行指定打开同步，普通入口随后仍记住同步', async () => {
  await ready()
  const sync = await screen.findByRole('button', { name: /打开同步设置/ })
  sync.focus()
  fireEvent.click(sync)
  expect(dialog()).toHaveAttribute('data-section', 'sync')
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(document.activeElement).toBe(sync)
  fireEvent.click(opener())
  expect(dialog()).toHaveAttribute('data-section', 'sync')
})

test('输入框中 Ctrl+, 保留搜索，菜单占用 Esc 栈时让位', async () => {
  await ready({ page: 'find' })
  const input = screen.getByRole('textbox', { name: '搜索事项' })
  fireEvent.change(input, { target: { value: '回弹' } })
  input.focus()
  const release = pushEscape(() => {})
  try {
    fireEvent.keyDown(input, { key: ',', ctrlKey: true })
    expect(screen.queryByRole('dialog')).toBeNull()
  } finally { release() }
  fireEvent.keyDown(input, { key: ',', ctrlKey: true })
  expect(dialog()).toHaveAttribute('data-section', 'general')
  expect(input).toHaveValue('回弹')
  expect(document.querySelector('.app-shell')).toHaveClass('page-find')
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(document.activeElement).toBe(input)
})

test('旧 settings 偏好回到我的一天，不自动打开设置', async () => {
  expect(LIST_MIN).not.toHaveProperty('settings')
  await ready({ page: 'settings', view: 'WORK_TASK' })
  expect(document.querySelector('.app-shell')).toHaveClass('page-myday')
  expect(screen.getByRole('button', { name: '我的一天' })).toHaveAttribute('aria-current', 'page')
  expect(screen.queryByRole('dialog')).toBeNull()
})
