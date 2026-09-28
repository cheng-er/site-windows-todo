/* 输入法确认候选不是新建 / 提交（B3 / M2、M5）
 *
 * 原任务单：“中文输入法确认候选不能触发新建或提交”。
 * 详情的标题、步骤早就防了；底部“添加”框是最高频的入口却漏了。
 * 同类的“回车即保存”框（清单名、模板名）一并用同一条判定（lib/ime.ts）。
 *
 * 两种组词信号都要挡：标准的 isComposing，以及只给 keyCode=229 的兼容路径。
 * 组词结束后的普通 Enter 恰好新建一次。
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import App from '../src/App'
import { today } from '../src/lib/date'
import { createMockTransport } from '../src/lib/mock-transport'

let transport: ReturnType<typeof createMockTransport>
let calls: string[] = []

beforeEach(() => {
  Element.prototype.scrollIntoView = function () {}
  transport = createMockTransport({ scenario: 'normal', net: 'instant', today })
  calls = []
  window.api = {
    request: async (method: string, params: unknown) => {
      calls.push(method)
      if (method === 'app.startupStatus') return { ok: true as const, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
      if (method === 'app.getUiState') return { ok: true as const, value: { prefs: {}, warning: null } }
      if (method === 'app.setUiState') return { ok: true as const, value: {} }
      try { return { ok: true as const, value: await transport.send(method, params) } }
      catch (e) { return { ok: false as const, code: 'ERR', message: String((e as Error).message ?? e) } }
    },
    subscribe: cb => transport.onChange(cb),
    onFocusItem: () => () => {},
    onQuickAdd: () => () => {},
  }
})
afterEach(() => { delete window.api })

const count = (m: string) => calls.filter(c => c === m).length
const ready = async () => { render(<App />); await screen.findByText('补测 B 区 3 层混凝土回弹') }
const composeEnter = (el: HTMLElement, how: 'flag' | '229') =>
  fireEvent.keyDown(el, how === 'flag' ? { key: 'Enter', isComposing: true, keyCode: 229 } : { key: 'Enter', keyCode: 229 })

describe('底部“添加”框', () => {
  test.each(['flag', '229'] as const)('组词中按 Enter（%s）：不新建、不清空；组词结束后 Enter 恰好新建一次', async how => {
    await ready()
    const input = document.querySelector<HTMLInputElement>('.composer input')!
    act(() => input.focus())
    fireEvent.compositionStart(input)
    fireEvent.change(input, { target: { value: '复核钢筋隐蔽' } })
    composeEnter(input, how)
    fireEvent.compositionEnd(input)
    await act(async () => {})
    expect(count('items.create')).toBe(0)
    expect(input.value).toBe('复核钢筋隐蔽')

    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(count('items.create')).toBe(1))
    await screen.findByText('复核钢筋隐蔽')
  })
})

describe('同类“回车即保存”的名字框', () => {
  test('保存的清单名：组词中 Enter 不保存', async () => {
    await ready()
    fireEvent.click(screen.getByRole('button', { name: '筛选', exact: true }))
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '待办', exact: true }))
    fireEvent.click(within(dialog).getByRole('button', { name: '存为清单' }))
    const name = within(dialog).getByLabelText('清单名称')
    fireEvent.change(name, { target: { value: '本周验收' } })
    composeEnter(name, 'flag')
    composeEnter(name, '229')
    await act(async () => {})
    expect(count('filters.save')).toBe(0)
    fireEvent.keyDown(name, { key: 'Enter' })
    await waitFor(() => expect(count('filters.save')).toBe(1))
  })

  test('模板名：组词中 Enter 不保存', async () => {
    await ready()
    fireEvent.click(screen.getByRole('button', { name: '多选', exact: true }))
    const row = document.querySelector<HTMLElement>('.row[data-item-id]')!
    fireEvent.click(row)
    fireEvent.click(screen.getByRole('button', { name: '存为模板' }))
    const name = screen.getByLabelText('模板名')
    fireEvent.change(name, { target: { value: '周检模板' } })
    composeEnter(name, 'flag')
    composeEnter(name, '229')
    await act(async () => {})
    expect(count('templates.save')).toBe(0)
    fireEvent.keyDown(name, { key: 'Enter' })
    await waitFor(() => expect(count('templates.save')).toBe(1))
  })
})
