/* 通知定位要收掉组件内部的弹层（B2 / R3）
 *
 * App 自己的菜单、查看器、确认框在通知时一并清掉了；
 * 但筛选弹层（ListPane 内部）和日期弹层（DetailItem 内部）是组件自己的状态，
 * 目标 id 不变时详情也不会重挂载——这些弹层会连同遮罩一起留在定位结果上面。
 *
 * 做法是统一弹层管理：所有弹层本来就在 esc-stack 挂了关闭回调，
 * 通知时按栈把它们全部关掉。不重建 App、不清草稿。
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import App from '../src/App'
import { today } from '../src/lib/date'
import { createMockTransport } from '../src/lib/mock-transport'
import { escDepth } from '../src/lib/esc-stack'
import type { Item } from '../src/types'

let noticeCb: ((id: string) => void) | null = null
let transport: ReturnType<typeof createMockTransport>

beforeEach(() => {
  Element.prototype.scrollIntoView = function () {}
  transport = createMockTransport({ scenario: 'normal', net: 'instant', today })
  window.api = {
    request: async (method: string, params: unknown) => {
      if (method === 'app.startupStatus') return { ok: true as const, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
      if (method === 'app.getUiState') return { ok: true as const, value: { prefs: { page: 'all', view: 'all' }, warning: null } }
      if (method === 'app.setUiState') return { ok: true as const, value: {} }
      try { return { ok: true as const, value: await transport.send(method, params) } }
      catch (e) { return { ok: false as const, code: 'ERR', message: String((e as Error).message ?? e) } }
    },
    subscribe: cb => transport.onChange(cb),
    onFocusItem: cb => { noticeCb = cb; return () => { noticeCb = null } },
    onQuickAdd: () => () => {},
  }
})
afterEach(() => { delete window.api; noticeCb = null })

const ready = async () => {
  render(<App />)
  await screen.findByText('补测 B 区 3 层混凝土回弹')
  await waitFor(() => { if (!noticeCb) throw new Error('onFocusItem 未订阅') })
}
const openIssue = async () => (await transport.send('items.list', {}) as Item[])
  .find(i => i.type === 'SITE_ISSUE' && i.status === 'OPEN')!
const titleValue = () => (screen.getByLabelText('标题') as HTMLTextAreaElement).value

describe('通知收掉组件内部弹层', () => {
  test('筛选弹层开着：弹层和遮罩都收掉，目标详情出现', async () => {
    await ready()
    const target = await openIssue()
    fireEvent.click(screen.getByRole('button', { name: '筛选', exact: true }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    act(() => noticeCb!(target.id))
    await waitFor(() => expect(titleValue()).toBe(target.text))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.querySelector('.popover-backdrop')).toBeNull()
    expect(escDepth()).toBe(0)
  })

  test('同一事项的日期弹层开着，再来它的通知：日期弹层收掉，详情和草稿不受影响', async () => {
    await ready()
    const row = [...document.querySelectorAll<HTMLElement>('.row[data-item-id]')].find(row => row.textContent?.includes('补测 B 区 3 层混凝土回弹'))!
    const id = row.dataset.itemId!
    act(() => noticeCb!(id))
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeTruthy())
    const note = screen.getByPlaceholderText('添加备注') as HTMLTextAreaElement
    act(() => note.focus())
    fireEvent.change(note, { target: { value: '还没保存的备注' } })
    fireEvent.click(screen.getByRole('button', { name: /^截止日：/ }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    act(() => noticeCb!(id))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.querySelector('.popover-backdrop')).toBeNull()
    expect((screen.getByPlaceholderText('添加备注') as HTMLTextAreaElement).value).toBe('还没保存的备注')
  })

  test('详情里的删除确认框开着：收掉，不删除', async () => {
    await ready()
    const target = await openIssue()
    const row = [...document.querySelectorAll<HTMLElement>('.row[data-item-id]')].find(row => row.textContent?.includes('补测 B 区 3 层混凝土回弹'))!
    fireEvent.click(row)
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    act(() => noticeCb!(target.id))
    await waitFor(() => expect(titleValue()).toBe(target.text))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    const left = await transport.send('items.list', {}) as Item[]
    expect(left.some(i => i.id === row.dataset.itemId)).toBe(true)
  })

  test('弹层开着、目标已不存在：弹层收掉，给提示，焦点不留在已关掉的弹层里', async () => {
    await ready()
    fireEvent.click(screen.getByRole('button', { name: '筛选', exact: true }))
    const dialog = screen.getByRole('dialog')
    within(dialog).getAllByRole('button')[0].focus()
    act(() => noticeCb!('no-such-item'))
    await screen.findByText('这条事项已不在列表中（可能已删除）')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement && document.contains(document.activeElement)).toBe(true)
    expect(document.activeElement?.closest('[role="dialog"]')).toBeNull()
    /* 落在 body 上也满足上面两条——必须明确落到还能用的控件上（第三轮复检 C1） */
    await waitFor(() => expect(document.activeElement).not.toBe(document.body))
  })

  /* 第三轮复检 C1：日期弹层的触发控件长在详情里。通知目标不存在时，
   * 原详情连同触发控件一起卸掉，弹层没处还焦点，原先会掉到 body。
   * M4：触发控件已不存在时用明确的替代焦点——落回列表。未保存的备注不能丢。 */
  test('日期弹层开着、目标已不存在：弹层和详情收掉，给提示，焦点落回列表，草稿不丢', async () => {
    await ready()
    const row = [...document.querySelectorAll<HTMLElement>('.row[data-item-id]')].find(row => row.textContent?.includes('补测 B 区 3 层混凝土回弹'))!
    const id = row.dataset.itemId!
    act(() => noticeCb!(id))
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeTruthy())
    const note = screen.getByPlaceholderText('添加备注') as HTMLTextAreaElement
    act(() => note.focus())
    fireEvent.change(note, { target: { value: '还没保存的备注' } })
    fireEvent.click(screen.getByRole('button', { name: /^截止日：/ }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    act(() => noticeCb!('no-such-item'))
    await screen.findByText('这条事项已不在列表中（可能已删除）')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.querySelector('.popover-backdrop')).toBeNull()
    expect(document.querySelector('.detailpane')).toBeNull()
    await waitFor(() => expect(document.activeElement).not.toBe(document.body))
    expect(document.activeElement?.closest('.listpane-rows')).toBeTruthy()
    /* 草稿：重新打开原事项，备注还在（卸载时交稿，或留在会话存档里） */
    fireEvent.click(document.querySelector<HTMLElement>(`.row[data-item-id="${id}"]`)!)
    await waitFor(() => expect((screen.getByPlaceholderText('添加备注') as HTMLTextAreaElement).value).toBe('还没保存的备注'))
  })
})
