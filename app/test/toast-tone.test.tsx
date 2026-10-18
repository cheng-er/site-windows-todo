/* 提示条语气由调用处显式给（整理批 T2-3）：tone: 'error' 才画 `.toast.err`，不传就是中性。
 *
 * 以前按文案里的几个词猜（isFailureText），已删除。这里挑的文案都不含旧正则里的词，
 * 红不红只能来自 tone：
 *   · 标记完成被服务端拒（INTERNAL）→ useActions 的失败路径传 tone: 'error'，
 *     文案是通用句「操作没有完成，请重试。」→ 有 .err；
 *   · main 推来的提示（偏好文件损坏、正在升级）→ 通道里没有语气，按中性显示 → 没有 .err；
 *   · 通知定位落空 → 对账 hook 不传 tone → 没有 .err。
 * 只假 Date、固定业务日；其余计时器照常走，页面的异步加载不受影响。
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from '../src/App'
import { today } from '../src/lib/date'
import { createMockTransport } from '../src/lib/mock-transport'

const GENERIC = '操作没有完成，请重试。'
const WARN_BROKEN = '界面偏好文件损坏，已按默认值打开'
const WARN_UPGRADE = '正在升级，请稍候'
const NOTICE_MISSING = '这条事项已不在列表中（可能已删除）'

let warn: ((m: string) => void) | null = null
let notice: ((id: string) => void) | null = null
let rejectToggle = false

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 3, 15, 10, 0, 0))
  Element.prototype.scrollIntoView = function () {}
  rejectToggle = false
  const transport = createMockTransport({ scenario: 'normal', net: 'instant', today })
  window.api = {
    request: async (method: string, params: unknown) => {
      if (method === 'app.startupStatus') return { ok: true as const, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
      if (method === 'app.getUiState') return { ok: true as const, value: { prefs: { page: 'all', view: 'all' }, warning: null } }
      if (method === 'app.setUiState') return { ok: true as const, value: {} }
      if (method === 'items.toggleDone' && rejectToggle) {
        return { ok: false as const, code: 'INTERNAL', message: 'T2_TEST_TOGGLE_DENIED' }
      }
      try { return { ok: true as const, value: await transport.send(method, params) } }
      catch (e) { return { ok: false as const, code: 'ERR', message: String((e as Error).message ?? e) } }
    },
    subscribe: cb => transport.onChange(cb),
    onFocusItem: cb => { notice = cb; return () => { notice = null } },
    onQuickAdd: () => () => {},
    onUiWarning: cb => { warn = cb; return () => { warn = null } },
  }
})
afterEach(() => {
  delete window.api
  warn = null
  notice = null
  vi.useRealTimers()
})

const ready = async () => {
  render(<App />)
  await screen.findByText('补测 B 区 3 层混凝土回弹')
  await waitFor(() => { if (!warn || !notice) throw new Error('提示通道未订阅') })
}

const toastOf = async (text: string): Promise<HTMLElement> => {
  const el = (await screen.findByText(text)).closest<HTMLElement>('.toast')
  expect(el, `「${text}」不在提示条里`).toBeTruthy()
  return el!
}

test('tone: error 渲染出 .toast.err（标记完成被拒，走 useActions 的失败路径）', async () => {
  expect(today()).toBe('2026-04-15')
  await ready()
  rejectToggle = true
  const complete = (await screen.findAllByRole('button', { name: '标记完成', exact: true }))[0]!
  fireEvent.click(complete)
  const el = await toastOf(GENERIC)
  expect(el).toHaveClass('toast', 'err')
  expect(screen.queryByText(/T2_TEST_TOGGLE_DENIED/)).toBeNull()
})

test('不传 tone 就没有 .err：main 推来的提示按中性显示', async () => {
  await ready()
  act(() => warn!(WARN_BROKEN))
  act(() => warn!(WARN_UPGRADE))
  for (const text of [WARN_BROKEN, WARN_UPGRADE]) {
    const el = await toastOf(text)
    expect(el).toHaveClass('toast')
    expect(el).not.toHaveClass('err')
  }
  expect(document.querySelector('.toast.err')).toBeNull()
})

test('不传 tone 就没有 .err：通知定位落空', async () => {
  await ready()
  act(() => notice!('ghost-id-not-in-list'))
  const el = await toastOf(NOTICE_MISSING)
  expect(el).toHaveClass('toast')
  expect(el).not.toHaveClass('err')
  expect(document.querySelector('.toast.err')).toBeNull()
})
