import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import App from '../src/App'
import { DelayDialog } from '../src/components/DelayDialog'
import { ConfirmDialog, Popover } from '../src/components/Popover'
import { PhotoViewer } from '../src/components/PhotoViewer'
import { setToday, today } from '../src/lib/date'
import { createMockTransport } from '../src/lib/mock-transport'
import { escDepth } from '../src/lib/esc-stack'
import ReminderApp from '../src/reminder/ReminderApp'
import type { Item } from '../src/types'
import type { ReminderCardView } from '@core/reminder-card.ts'

const item: Item = {
  id: 'regfix-1', type: 'WORK_TASK', status: 'OPEN', text: '回归事项', domain: 'work',
  businessDate: '2026-09-30', myDayDate: '2026-09-30', dueAt: '2026-09-30',
  createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
  photos: [], tags: [], timeline: [],
}
const noop = () => {}
const req = { id: item.id, newDue: '2026-10-01' }
let scroll: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-09-30T08:00:00+08:00'))
  setToday('2026-09-30')
  scroll = vi.fn()
  Element.prototype.scrollIntoView = scroll
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
})
afterEach(async () => {
  await act(async () => { cleanup() })
  delete window.api
  setToday(null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('I-1 快速新建', () => {
  test('我的一天已聚焦新建框再次快捷新建，切全部后重新滚入完整焦点圈', async () => {
    const transport = createMockTransport({ scenario: 'normal', net: 'instant', today })
    for (let i = 0; i < 55; i++) await transport.send('items.create', { type: 'WORK_TASK', text: `未安排 ${i}`, domain: 'work' })
    let quickAdd: (() => void) | undefined
    window.api = {
      request: async (method, params) => {
        if (method === 'app.startupStatus') return { ok: true, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
        if (method === 'app.getUiState') return { ok: true, value: { prefs: { page: 'all', view: 'all', domain: 'all' }, warning: null } }
        if (method === 'app.setUiState') return { ok: true, value: {} }
        try { return { ok: true, value: await transport.send(method, params) } }
        catch (e) { return { ok: false, code: 'ERR', message: String(e) } }
      },
      subscribe: cb => transport.onChange(cb),
      onQuickAdd: cb => { quickAdd = cb; return () => { quickAdd = undefined } },
    }
    await act(async () => { render(<App />) })
    const input = screen.getByRole('textbox', { name: '添加待办' })
    act(() => { input.focus() })
    expect(document.activeElement).toBe(input)
    scroll.mockClear()
    await act(async () => { quickAdd!() })
    expect(within(screen.getByRole('navigation', { name: '页面' })).getByRole('button', { name: '全部事项' })).toHaveAttribute('aria-current', 'page')
    expect(document.activeElement).toBe(input)
    expect(scroll.mock.instances).toContain(input.closest('.newl'))
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' })
  })
})

function background() {
  render(<button type="button">打开弹窗</button>)
  const opener = screen.getByRole('button', { name: '打开弹窗' })
  opener.focus()
  return opener
}
const tab = (shiftKey = false) => fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey })

describe('I-2 共用模态焦点', () => {
  test('日期弹层交接延期弹窗后，关闭回到最初的安排日打开者', () => {
    const opener = background()
    const view = render(<Popover anchor={new DOMRect(0, 0, 100, 20)} onClose={noop}><button>明天</button></Popover>)
    act(() => { screen.getByRole('button', { name: '明天' }).focus() })
    view.rerender(<DelayDialog item={item} req={req} onCancel={noop} onConfirm={noop} />)
    expect(document.activeElement).toBe(screen.getByRole('textbox'))
    view.unmount()
    expect(document.activeElement).toBe(opener)
  })

  test('照片模态也使用共用圈定，原有方向键与 Esc 分层保持', () => {
    const opener = background(), onIndex = vi.fn(), onClose = vi.fn()
    const view = render(<PhotoViewer item={{ ...item, photos: ['a.png', 'b.png'] }} index={0}
      onIndex={onIndex} onClose={onClose} onExport={noop} />)
    const dlg = screen.getByRole('dialog', { name: '照片查看器' })
    expect(dlg).toHaveAttribute('aria-modal', 'true')
    expect(dlg.contains(document.activeElement)).toBe(true)
    expect(opener.closest('[inert]')).not.toBeNull()
    const stops = [...dlg.querySelectorAll<HTMLButtonElement>('button')]
    act(() => { stops.at(-1)!.focus() })
    tab(); expect(document.activeElement).toBe(stops[0])
    tab(true); expect(document.activeElement).toBe(stops.at(-1))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' })
    expect(onIndex).toHaveBeenLastCalledWith(1)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    view.unmount()
    expect(document.activeElement).toBe(opener)
    expect(opener.closest('[inert]')).toBeNull()
  })

  test('延期未填原因：Tab 从说明到取消后环回原因，Shift+Tab 从首项环回取消', () => {
    const opener = background()
    render(<DelayDialog item={item} req={req} onCancel={noop} onConfirm={noop} />)
    const dlg = screen.getByRole('alertdialog')
    expect(document.activeElement).toBe(within(dlg).getByRole('textbox'))
    tab()
    expect(document.activeElement).toBe(within(dlg).getByRole('button', { name: '取消' }))
    tab()
    expect(document.activeElement).toBe(dlg.querySelector('.chs button'))
    tab(true)
    expect(document.activeElement).toBe(within(dlg).getByRole('button', { name: '取消' }))
    expect(opener.closest('[inert]')).not.toBeNull()
    expect(dlg.contains(document.activeElement)).toBe(true)
  })

  test('延期填原因解锁后，确定延期参与环绕，禁用和 inert 日期不入序列', () => {
    background()
    render(<DelayDialog item={item} req={req} onCancel={noop} onConfirm={noop} />)
    const dlg = screen.getByRole('alertdialog')
    fireEvent.change(within(dlg).getByRole('textbox'), { target: { value: '现场协调' } })
    const confirm = within(dlg).getByRole('button', { name: '确定延期' })
    expect(confirm).not.toBeDisabled()
    act(() => { confirm.focus() })
    tab()
    expect(document.activeElement).toBe(dlg.querySelector('.chs button'))
    tab(true)
    expect(document.activeElement).toBe(confirm)
  })

  test.each(['删除这条事项？', '删除选中的 3 条事项？', '删除步骤？'])('%s 使用相同 Tab 圈定与背景 inert，关闭归还打开者', title => {
    const opener = background()
    const modal = render(<ConfirmDialog title={title} onConfirm={noop} onCancel={noop} />)
    const dlg = screen.getByRole('alertdialog', { name: title })
    const confirm = within(dlg).getByRole('button', { name: '删除' })
    const cancel = within(dlg).getByRole('button', { name: '取消' })
    expect(dlg).toHaveAttribute('aria-modal', 'true')
    expect(document.activeElement).toBe(confirm)
    expect(opener.closest('[inert]')).not.toBeNull()
    tab(); expect(document.activeElement).toBe(cancel)
    tab(true); expect(document.activeElement).toBe(confirm)
    modal.unmount()
    expect(document.activeElement).toBe(opener)
    expect(opener.closest('[inert]')).toBeNull()
  })

  test('重渲染换取消回调不覆盖打开者，预存 inert 在关闭后保留', () => {
    const opener = background()
    const preexisting = document.createElement('aside')
    preexisting.setAttribute('inert', '')
    document.body.appendChild(preexisting)
    try {
      const modal = render(<DelayDialog item={item} req={req} onCancel={() => {}} onConfirm={noop} />)
      modal.rerender(<DelayDialog item={item} req={req} onCancel={() => {}} onConfirm={noop} />)
      modal.unmount()
      expect(document.activeElement).toBe(opener)
      expect(preexisting).toHaveAttribute('inert')
      expect(opener.closest('[inert]')).toBeNull()
    } finally { preexisting.remove() }
  })

  test('叠放模态只圈定最上层，Esc 仍逐层退出并归还下层焦点', () => {
    const opener = background()
    const firstCancel = vi.fn(), secondCancel = vi.fn()
    const first = render(<ConfirmDialog title="下层" onCancel={firstCancel} onConfirm={noop} />)
    const lower = screen.getByRole('alertdialog', { name: '下层' })
    const lowerFocus = document.activeElement
    const second = render(<ConfirmDialog title="上层" onCancel={secondCancel} onConfirm={noop} />)
    const upper = screen.getByRole('alertdialog', { name: '上层' })
    expect(escDepth()).toBe(2)
    expect(lower.closest('[inert]')).not.toBeNull()
    tab(); expect(upper.contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(secondCancel).toHaveBeenCalledTimes(1)
    expect(firstCancel).not.toHaveBeenCalled()
    second.unmount()
    expect(document.activeElement).toBe(lowerFocus)
    expect(lower.closest('[inert]')).toBeNull()
    expect(opener.closest('[inert]')).not.toBeNull()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(firstCancel).toHaveBeenCalledTimes(1)
    first.unmount()
    expect(document.activeElement).toBe(opener)
    expect(escDepth()).toBe(0)
  })
})

function reminderApi(view: ReminderCardView) {
  window.api = {
    request: async method => method === 'reminders.state'
      ? { ok: true, value: view }
      : { ok: true, value: { prefs: { page: 'all', view: 'all' }, warning: null } },
    subscribe: () => () => {},
    onReminderCard: () => () => {},
    reportReminderHeight: noop,
  }
}
describe('G-1 提醒日期统一', () => {
  test.each([
    ['2027-01-02', '2027/1/2'], ['2025-12-31', '2025/12/31'], ['2026-10-02', '10/2'],
  ])('提醒卡安排日和截止日 %s 显示为 %s', async (date, label) => {
    reminderApi({
      kind: 'due', cardId: 'date-due', nth: 1, moreCount: 0, everyMin: 5, maxTimes: 3, snooze: [],
      item: { itemId: item.id, text: item.text, type: item.type, status: item.status, domain: 'work', planDate: date, dueAt: date,
        remindAt: '2026-09-30 08:00:00', remindMs: Date.now(), closable: true },
    })
    await act(async () => { render(<ReminderApp />) })
    if (date < '2026-09-30') expect(document.querySelector('.overdue')).toHaveTextContent(/^逾期 \d+ 天$/)
    else expect(screen.getByText(`${label} 截止`)).toBeInTheDocument()
  })

  test('F1 合并卡非今天提醒直接显示本机月日与时间', async () => {
    reminderApi({ kind: 'missed', snooze: ['10 分钟后'], cardId: 'date-missed', rows: [{ itemId: item.id, text: item.text, type: item.type, domain: 'work', done: false,
      remindAt: '2025-12-31 09:00:00', remindMs: Date.parse('2025-12-31T09:00:00+08:00'), over24h: true }] })
    await act(async () => { render(<ReminderApp />) })
    const local = new Date(Date.parse('2025-12-31T09:00:00+08:00'))
    expect(document.querySelector('.mrow .at')).toHaveTextContent(`${local.getMonth() + 1}月${local.getDate()}日 ${String(local.getHours()).padStart(2, '0')}:00`)
  })

  test('早上汇总只列未到期旧安排，不生成截止红字（F-S4）', async () => {
    reminderApi({ kind: 'morning', cardId: 'date-morning', morningAt: '08:00', summary: {
      todayCount: 0, dueTodayCount: 0, overdueCount: 0, remindTimes: [], carried: [{ itemId: item.id, text: item.text, dueAt: '2027-01-02' }],
    } })
    await act(async () => { render(<ReminderApp />) })
    expect(document.querySelector('.nrow')).toHaveTextContent(item.text)
    expect(document.querySelector('.nrow .red')).toBeNull()
    expect(document.querySelector('.mnote')).toHaveTextContent('今天没有到期和定时提醒的事')
  })
})
