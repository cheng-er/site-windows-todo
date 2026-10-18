import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import App from '../src/App'
import { createMockTransport } from '../src/lib/mock-transport'
import { today } from '../src/lib/date'
import type { UiPrefs } from '../src/lib/ui-prefs'
import type { Item } from '../src/types'

afterEach(() => { delete window.api })

async function mount(prefs: UiPrefs = {}) {
  const transport = createMockTransport({ scenario: 'normal', net: 'instant', today })
  let focus: ((id: string) => void) | undefined
  let open: (() => void) | undefined
  const calls: string[] = []
  window.api = {
    request: async (method, params) => {
      calls.push(method)
      if (method === 'app.startupStatus') return { ok: true, value: { ok: true, code: 'READY' } }
      if (method === 'app.getUiState') return { ok: true, value: { prefs, warning: null } }
      if (method === 'app.setUiState') return { ok: true, value: {} }
      try { return { ok: true, value: await transport.send(method, params) } }
      catch { return { ok: false, code: 'UNKNOWN_METHOD', message: '未配置' } }
    },
    subscribe: cb => transport.onChange(cb),
    onFocusItem: cb => { focus = cb; return () => { focus = undefined } },
    onOpenAll: cb => { open = cb; return () => { open = undefined } },
  }
  Element.prototype.scrollIntoView = vi.fn()
  const view = render(<App />)
  await waitFor(() => expect(focus).toBeTypeOf('function'))
  return { ...view, calls, transport, focus: (id: string) => act(() => focus!(id)), open: () => act(() => open!()) }
}

test.each([undefined, 'myday', 'quad', 'calendar', 'stats'] as const)('实际恢复 %s 只显示保留导航并落到待办表格', async page => {
  const h = await mount(page ? { page, view: 'WORK_NOTE' } : {})
  expect(await screen.findByRole('grid', { name: '待办' })).toBeInTheDocument()
  const nav = within(screen.getByRole('navigation', { name: '页面' }))
  for (const name of ['我的一天', '四象限', '日历', '统计']) expect(nav.queryByRole('button', { name })).toBeNull()
  expect(nav.getByRole('button', { name: '全部事项' })).toHaveAttribute('aria-current', 'page')
  expect(screen.queryByRole('button', { name: /^有截止|清单|存成清单/ })).toBeNull()
  expect(h.calls.filter(method => /^(filters|templates)\./.test(method))).toEqual([])
  fireEvent.click(nav.getByRole('button', { name: '设置' }))
  expect(within(screen.getByRole('navigation', { name: '设置分组' })).queryByRole('button', { name: '模板' })).toBeNull()
})

test('通知跨归属定位事项，关闭设置并清除筛选；汇总打开全部事项', async () => {
  const h = await mount({ page: 'find', domain: 'work' })
  const target = (await h.transport.send('items.list', {}) as Item[]).find(item => item.domain === 'daily')!
  fireEvent.click(screen.getByRole('button', { name: '设置' }))
  h.focus(target.id)
  await waitFor(() => expect(document.querySelector('.detailpane')).toHaveTextContent(target.text))
  expect(screen.queryByRole('dialog', { name: '常规' })).toBeNull()
  expect(document.querySelector(`[data-item-id="${target.id}"]`)).toHaveClass('notice-flash')
  h.open()
  expect(within(screen.getByRole('navigation', { name: '全部事项' })).getByRole('button', { name: /^全部/ })).toHaveAttribute('aria-current', 'true')
})
