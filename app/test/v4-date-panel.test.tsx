import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { useState } from 'react'
import { Popover } from '../src/components/Popover'
import { DatePanel, MonthGrid } from '../src/components/pickers'
import { DetailPane } from '../src/components/DetailPane'
import { ItemRow } from '../src/components/ItemRow'
import { changeClock, changePlan, dateDraft, writeDateDraft, writeEditedDateDraft } from '../src/lib/date-model'
import { businessReminderInstant } from '@core/domain/date.ts'
import { setToday } from '../src/lib/date'
import { inDayDone, inDayTodo, whenChip } from '../src/lib/item'
import type { Item } from '../src/types'

const DAY = '2026-10-02'
const original = { myDayDate: '2026-10-06', remindAt: '2026-10-06T18:30:00+08:00', dueAt: '2026-10-09' }
beforeEach(() => { setToday(DAY); vi.spyOn(Date, 'now').mockReturnValue(Date.parse(DAY + 'T08:00:00+08:00')) })
afterEach(() => { cleanup(); setToday(null); vi.restoreAllMocks() })
const mount = (item = original) => {
  const commit = vi.fn(() => true), cancel = vi.fn()
  render(<DatePanel item={item} onCommit={commit} onCancel={cancel} />)
  return { commit, cancel }
}
const date = (n: number) => document.querySelector<HTMLButtonElement>(`[data-day="2026-10-${String(n).padStart(2, '0')}"]`)!
const flush = async () => { await act(async () => {}) }

describe('d111 返工1 M2 只校验本次要写入的提醒', () => {
  test.each(['2026-10-03T19:30:00+08:00', null])('M2 外部提醒更新为 %s，只改截止放行且不覆盖提醒', async remindAt => {
    vi.mocked(Date.now).mockReturnValue(Date.parse(DAY + 'T15:00:00+08:00'))
    const saved = { myDayDate: DAY, remindAt: DAY + 'T09:00:00+08:00', dueAt: null }
    const latest = { ...saved, remindAt }
    const ports = { plan: vi.fn(async () => true), reminder: vi.fn(async () => true), due: vi.fn(async () => true), delay: vi.fn() }
    const commit = vi.fn((draft, edit) => writeEditedDateDraft(latest, draft, edit, ports))
    const props = { initialMode: 'due' as const, onCommit: commit, onCancel() {} }
    const view = render(<DatePanel {...props} item={saved} />)
    view.rerender(<DatePanel {...props} item={latest} />)
    fireEvent.click(date(5))
    expect(screen.getByRole('button', { name: '完成' })).toBeEnabled()
    expect(screen.queryByText('这个钟点已经过了')).toBeNull()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' }); await flush()
    expect(commit).toHaveBeenCalledTimes(1)
    expect(commit.mock.lastCall![1].edited.has('remindAt')).toBe(false)
    expect(ports.due).toHaveBeenCalledExactlyOnceWith('2026-10-05')
    expect(ports.plan).not.toHaveBeenCalled(); expect(ports.reminder).not.toHaveBeenCalled()
  })

  test('M2 反例：外部更新后本次改出另一个过时提醒仍拦截', async () => {
    vi.mocked(Date.now).mockReturnValue(Date.parse(DAY + 'T15:00:00+08:00'))
    const saved = { myDayDate: DAY, remindAt: DAY + 'T09:00:00+08:00', dueAt: null }
    const commit = vi.fn()
    const view = render(<DatePanel item={saved} onCommit={commit} onCancel={() => {}} />)
    view.rerender(<DatePanel item={{ ...saved, remindAt: '2026-10-03T19:30:00+08:00' }} onCommit={commit} onCancel={() => {}} />)
    fireEvent.click(screen.getByRole('radio', { name: '自定义' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '08:59' } })
    fireEvent.blur(screen.getByRole('textbox'))
    fireEvent.pointerDown(document.body); await flush()
    expect(screen.getByRole('button', { name: '完成' })).toBeDisabled()
    expect(commit).not.toHaveBeenCalled()
  })

  test('M2 反例：提醒卡初始草稿提出的新过时提醒仍校验，改回原值放行', async () => {
    vi.mocked(Date.now).mockReturnValue(Date.parse(DAY + 'T15:00:00+08:00'))
    const saved = { myDayDate: DAY, remindAt: DAY + 'T09:00:00+08:00', dueAt: null }
    const commit = vi.fn()
    render(<DatePanel item={saved} initialDraft={changeClock(dateDraft(saved), '08:59')} onCommit={commit} onCancel={() => {}} />)
    fireEvent.pointerDown(document.body); await flush()
    expect(screen.getByRole('button', { name: '完成' })).toBeDisabled()
    expect(commit).not.toHaveBeenCalled()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '09:00' } })
    fireEvent.blur(screen.getByRole('textbox'))
    fireEvent.click(screen.getByRole('button', { name: '完成' })); await flush()
    expect(commit).toHaveBeenCalledTimes(1)
  })
})

describe('d111 N8 提醒和已保存值比较', () => {
  test.each(['完成', '回车', '外点'])('N8 提醒改了又改回已保存的过时值，%s允许提交', async entry => {
    vi.mocked(Date.now).mockReturnValue(Date.parse(DAY + 'T15:00:00+08:00'))
    const saved = { myDayDate: DAY, remindAt: DAY + 'T09:00:00+08:00', dueAt: null }
    const commit = vi.fn(() => true)
    render(<DatePanel item={saved} onCommit={commit} onCancel={() => {}} />)
    fireEvent.click(screen.getByRole('radio', { name: '自定义' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '09:00' } })
    fireEvent.blur(screen.getByRole('textbox'))
    expect(screen.queryByText('这个钟点已经过了')).toBeNull()
    expect(screen.getByRole('button', { name: '完成' })).toBeEnabled()
    if (entry === '完成') fireEvent.click(screen.getByRole('button', { name: '完成' }))
    if (entry === '回车') fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' })
    if (entry === '外点') fireEvent.pointerDown(document.body)
    await flush()
    expect(commit).toHaveBeenCalledTimes(1)
    expect(Date.parse(commit.mock.lastCall![0].remindAt)).toBe(Date.parse(saved.remindAt))
  })

  test('N8 反例：改回另一个过时钟点仍拦截，连续点今天也不放行', async () => {
    vi.mocked(Date.now).mockReturnValue(Date.parse(DAY + 'T15:00:00+08:00'))
    const commit = vi.fn()
    render(<DatePanel item={{ myDayDate: DAY, remindAt: DAY + 'T09:00:00+08:00' }} onCommit={commit} onCancel={() => {}} />)
    fireEvent.click(screen.getByRole('radio', { name: '自定义' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '08:59' } })
    fireEvent.blur(screen.getByRole('textbox'))
    expect(screen.getByText('这个钟点已经过了')).toBeInTheDocument()
    for (let n = 0; n < 2; n++) fireEvent.click(screen.getByRole('button', { name: /^今天，/ }))
    fireEvent.pointerDown(document.body); await flush()
    expect(commit).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '完成' })).toBeDisabled()
  })
})

describe('d111 S2 面板外一次点击只提交一次', () => {
  test.each([true, false])('S2 详情日期保存返回 %s，pointerdown 到 click 只提交一次', async ok => {
    const commit = vi.fn(async () => ok)
    const noop = () => {}
    render(<DetailPane item={{ id: 'outside', type: 'WORK_TASK', status: 'OPEN', text: '外点保存', businessDate: DAY,
      createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1, photos: [], tags: [], timeline: [], ...original }}
      drafts={new Map()} onPatch={async () => true} onToggle={noop} onStatus={noop} onPlanDate={noop}
      onDateCommit={commit} onDomain={noop} onDelete={noop} onOpenPhoto={noop} onClose={noop} />)
    fireEvent.click(screen.getByRole('button', { name: /^哪天做：/ }))
    fireEvent.click(date(7))
    const backdrop = document.querySelector('.popover-backdrop')!
    fireEvent.pointerDown(backdrop); await flush()
    fireEvent.pointerUp(backdrop); fireEvent.click(backdrop); await flush()
    expect(commit).toHaveBeenCalledTimes(1)
    if (!ok) {
      expect(screen.getByText('保存失败，草稿保留，请重试')).toBeInTheDocument()
      fireEvent.pointerDown(backdrop); await flush()
      fireEvent.click(backdrop); await flush()
      expect(commit).toHaveBeenCalledTimes(2)
    } else expect(screen.queryByRole('dialog', { name: '哪天做' })).toBeNull()
  })

  test('S2 反例：面板内编辑不提交，完成只提交一次', async () => {
    const { commit } = mount()
    fireEvent.pointerDown(date(7)); fireEvent.click(date(7)); await flush()
    expect(commit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '完成' })); await flush()
    expect(commit).toHaveBeenCalledTimes(1)
  })
})

test('d111 S1 清空草稿只写计划一次，不另写取消提醒；反例仅改钟点仍写提醒', async () => {
  const ports = { plan: vi.fn(async () => true), reminder: vi.fn(async () => true), due: vi.fn(async () => true), delay: vi.fn() }
  await writeDateDraft(original, changePlan(dateDraft(original), null), ports)
  expect(ports.plan).toHaveBeenCalledExactlyOnceWith(null)
  expect(ports.reminder).not.toHaveBeenCalled()
  await writeDateDraft(original, changeClock(dateDraft(original), null), ports)
  expect(ports.reminder).toHaveBeenCalledExactlyOnceWith(null)
})

test.each(['取消', 'Escape'])('d111 S1 编辑计划提醒草稿后%s恢复原值，不提交', async entry => {
  const commit = vi.fn(), cancel = vi.fn()
  const view = render(<DatePanel item={original} onCommit={commit} onCancel={cancel} />)
  // 月历先改计划、再不提醒，仍属于未保存的日期草稿。
  fireEvent.click(date(7)); fireEvent.click(screen.getByRole('radio', { name: '不提醒' }))
  if (entry === '取消') fireEvent.click(screen.getByRole('button', { name: '取消' }))
  else fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  expect(cancel).toHaveBeenCalledOnce(); expect(commit).not.toHaveBeenCalled()
  view.unmount()
  render(<DatePanel item={original} onCommit={commit} onCancel={cancel} />)
  expect(date(6)).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByRole('textbox')).toHaveValue('18:30')
})

describe('最终验收返工2：R-N1 / Fable N3', () => {
  test.each(['25:00', ''])('R-N1 非法钟点 %j 重选自定义仍保留输入与有效草稿，所有入口不能提交', async raw => {
    const commit = vi.fn(), changed = vi.fn()
    render(<DatePanel item={original} onCommit={commit} onCancel={() => {}} onDraftChange={changed} />)
    const input = screen.getByRole('textbox', { name: '提醒钟点，24 小时制' })
    fireEvent.change(input, { target: { value: raw } }); fireEvent.blur(input)
    fireEvent.click(screen.getByRole('radio', { name: '自定义' }))
    expect(screen.getByRole('textbox')).toHaveValue(raw)
    expect(screen.getByRole('radio', { name: '自定义' })).toHaveAttribute('aria-checked', 'true')
    expect(changed).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '完成' })).toBeDisabled()
    fireEvent.keyDown(input, { key: 'Enter' }); fireEvent.pointerDown(document.body)
    fireEvent.click(screen.getByRole('button', { name: '完成' })); await flush()
    expect(commit).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: '19:15' } }); fireEvent.blur(input)
    fireEvent.click(screen.getByRole('button', { name: '完成' })); await flush()
    expect(commit).toHaveBeenCalledWith(expect.objectContaining({ planDate: original.myDayDate,
      dueAt: original.dueAt, remindAt: businessReminderInstant(original.myDayDate, 19, 15) }), expect.any(Object))
  })

  test('R-N1 键盘选回自定义、改日期和截止不能抹掉非法钟点；明确不提醒才可保存', async () => {
    const { commit } = mount()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '25:00' } })
    fireEvent.keyDown(screen.getByRole('radio', { name: '14:00' }), { key: 'ArrowRight' })
    expect(screen.getByRole('textbox')).toHaveValue('25:00')
    fireEvent.click(date(7))
    expect(screen.getByRole('textbox')).toHaveValue('25:00')
    fireEvent.click(screen.getByRole('button', { name: /^截止日10\/9/ })); fireEvent.click(date(8))
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' }); await flush()
    expect(commit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /^哪天做10\/7/ }))
    fireEvent.click(screen.getByRole('radio', { name: '不提醒' }))
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByRole('button', { name: '完成' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: '完成' })); await flush()
    expect(commit).toHaveBeenCalledWith(expect.objectContaining({ planDate: '2026-10-07', remindAt: null, dueAt: '2026-10-08' }), expect.any(Object))
  })

  test.each([undefined, original.myDayDate])('Fable N3 已过例外提醒（计划 %s）的琥珀块可取消提醒，保留计划截止', async myDayDate => {
    const changed = vi.fn(), commit = vi.fn()
    render(<DatePanel item={{ ...original, myDayDate, remindAt: '2026-10-01T18:30:00+08:00' }}
      onCommit={commit} onCancel={() => {}} onDraftChange={changed} />)
    const warning = within(document.querySelector('.dp-warn.amber') as HTMLElement)
    expect(warning.queryByRole('button', { name: /^就定在/ })).toBeNull()
    if (myDayDate) expect(warning.getByRole('button', { name: '对齐到这天' })).toBeEnabled()
    fireEvent.click(warning.getByRole('button', { name: '不提醒' }))
    expect(commit).not.toHaveBeenCalled()
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ planDate: myDayDate ?? null, remindAt: null, dueAt: original.dueAt }))
    fireEvent.click(screen.getByRole('button', { name: '完成' })); await flush()
    expect(commit).toHaveBeenCalledWith(expect.objectContaining({ planDate: myDayDate ?? null, remindAt: null, dueAt: original.dueAt }), expect.any(Object))
  })

  test('Fable N3 反例：未来孤立提醒仍可采纳日期，异日提醒仍可对齐', () => {
    mount({ ...original, myDayDate: undefined } as unknown as typeof original)
    expect(screen.getByRole('button', { name: '就定在 10/6' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: '就定在 10/6' }))
    expect(screen.getByRole('textbox')).toHaveValue('18:30')
    cleanup(); mount({ ...original, remindAt: '2026-10-05T18:30:00+08:00' })
    fireEvent.click(screen.getByRole('button', { name: '对齐到这天' }))
    expect(screen.getByRole('textbox')).toHaveValue('18:30')
    expect(screen.queryByText(/不在这天/)).toBeNull()
  })
})

describe('最终验收返工3：N5 只校验本次编辑涉及的提醒', () => {
  const rang = { myDayDate: DAY, remindAt: DAY + 'T09:00:00+08:00', dueAt: null }

  test.each(['明天', '月历回车', '完成'])('N5 截止模式没动过的过时提醒不拦%s且不写提醒', async entry => {
    vi.mocked(Date.now).mockReturnValue(Date.parse(DAY + 'T15:00:00+08:00'))
    const commit = vi.fn(() => true)
    render(<DatePanel item={rang} initialMode="due" onCommit={commit} onCancel={() => {}} />)
    expect(screen.queryByText('这个钟点已经过了')).toBeNull()
    expect(screen.getByRole('button', { name: '完成' })).toBeEnabled()
    if (entry === '明天') fireEvent.click(screen.getByRole('button', { name: /^明天，/ }))
    if (entry === '月历回车') fireEvent.keyDown(date(5), { key: 'Enter' })
    if (entry === '完成') fireEvent.click(screen.getByRole('button', { name: '完成' }))
    await flush()
    expect(commit).toHaveBeenCalledTimes(1)
    const [submitted, ctx] = commit.mock.lastCall!
    expect(submitted.dueAt).toBe(entry === '明天' ? '2026-10-03' : entry === '月历回车' ? '2026-10-05' : null)
    expect(submitted.remindAt).toBe(rang.remindAt)
    expect(ctx.edited.has('remindAt')).toBe(false)
    expect(screen.queryByText('这个钟点已经过了')).toBeNull()
  })

  test('N5 哪天做模式：过时的例外提醒没动过，只改截止可提交', async () => {
    vi.mocked(Date.now).mockReturnValue(Date.parse(DAY + 'T15:00:00+08:00'))
    const commit = vi.fn(() => true)
    render(<DatePanel item={{ myDayDate: DAY, remindAt: '2026-10-01T09:00:00+08:00', dueAt: null }} onCommit={commit} onCancel={() => {}} />)
    const warning = within(document.querySelector('.dp-warn.amber') as HTMLElement)
    expect(warning.getByRole('button', { name: '对齐到这天' })).toBeEnabled()
    expect(warning.getByRole('button', { name: '不提醒' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '完成' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: '添加截止日' }))
    fireEvent.click(date(8))
    fireEvent.click(screen.getByRole('button', { name: '完成' })); await flush()
    expect(commit).toHaveBeenCalledTimes(1)
    const [submitted, ctx] = commit.mock.lastCall!
    expect(submitted).toMatchObject({ planDate: DAY, remindAt: '2026-10-01T09:00:00+08:00', dueAt: '2026-10-08' })
    expect(ctx.edited.has('remindAt')).toBe(false)
  })

  test('N5 反例：改哪天做把提醒平移到已过时刻，拦截并显红字', async () => {
    vi.mocked(Date.now).mockReturnValue(Date.parse(DAY + 'T15:00:00+08:00'))
    const commit = vi.fn(() => true)
    render(<DatePanel item={{ myDayDate: '2026-10-03', remindAt: '2026-10-03T14:00:00+08:00', dueAt: null }} onCommit={commit} onCancel={() => {}} />)
    expect(screen.getByRole('button', { name: '完成' })).toBeEnabled()
    fireEvent.click(date(2))
    expect(screen.getByText('这个钟点已经过了')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '完成' })).toBeDisabled()
    fireEvent.keyDown(date(2), { key: 'Enter' }); await flush()
    expect(commit).not.toHaveBeenCalled()
    fireEvent.click(date(3))
    fireEvent.click(screen.getByRole('button', { name: '完成' })); await flush()
    expect(commit).toHaveBeenCalledWith(expect.objectContaining({ planDate: '2026-10-03', remindAt: businessReminderInstant('2026-10-03', 14, 0) }), expect.any(Object))
  })

  test('N5 反例：「对齐到这天」得到已过钟点要拦截', async () => {
    vi.mocked(Date.now).mockReturnValue(Date.parse(DAY + 'T15:00:00+08:00'))
    const commit = vi.fn(() => true)
    render(<DatePanel item={{ myDayDate: DAY, remindAt: '2026-10-01T09:00:00+08:00', dueAt: null }} onCommit={commit} onCancel={() => {}} />)
    expect(screen.getByRole('button', { name: '完成' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: '对齐到这天' }))
    expect(screen.getByText('这个钟点已经过了')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '完成' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '完成' })); await flush()
    expect(commit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('radio', { name: '不提醒' }))
    fireEvent.click(screen.getByRole('button', { name: '完成' })); await flush()
    expect(commit).toHaveBeenCalledWith(expect.objectContaining({ remindAt: null }), expect.any(Object))
  })

  test('N5 反例：自定义输入已过钟点要拦截', async () => {
    vi.mocked(Date.now).mockReturnValue(Date.parse(DAY + 'T15:00:00+08:00'))
    const commit = vi.fn(() => true)
    render(<DatePanel item={{ myDayDate: DAY, remindAt: null, dueAt: null }} onCommit={commit} onCancel={() => {}} />)
    fireEvent.click(screen.getByRole('radio', { name: '自定义' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '14:59' } })
    expect(screen.getByText('这个钟点已经过了')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '完成' })).toBeDisabled()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' }); await flush()
    expect(commit).not.toHaveBeenCalled()
  })

  test('N5 反例：编辑过的提醒已过时，截止模式也显红字并禁用', async () => {
    vi.mocked(Date.now).mockReturnValue(Date.parse(DAY + 'T15:00:00+08:00'))
    const commit = vi.fn(() => true)
    render(<DatePanel item={{ myDayDate: '2026-10-03', remindAt: '2026-10-03T14:00:00+08:00', dueAt: '2026-10-06' }} onCommit={commit} onCancel={() => {}} />)
    fireEvent.click(date(2))
    fireEvent.click(within(screen.getByRole('group', { name: '改哪一个日期' })).getByRole('button', { name: /^截止/ }))
    expect(screen.getByRole('dialog', { name: '截止日' })).toBeInTheDocument()
    expect(screen.getByText('这个钟点已经过了')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '完成' })).toBeDisabled()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' }); await flush()
    expect(commit).not.toHaveBeenCalled()
  })
})

describe('A 日期面板', () => {
  test('月历只改草稿；完成按最终草稿，截止独立；无障碍名称与焦点', async () => {
    const { commit } = mount()
    expect(screen.getByRole('dialog', { name: '哪天做' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: '改哪一个日期' })).toBeInTheDocument()
    expect(date(6)).toHaveFocus()
    expect(date(6)).toHaveAccessibleName('10月6日 周二，哪天做')
    fireEvent.click(date(10))
    expect(commit).not.toHaveBeenCalled()
    expect(screen.getByRole('status')).toHaveTextContent('早于哪天做')
    fireEvent.click(screen.getByRole('button', { name: '完成' }))
    await flush()
    expect(commit).toHaveBeenCalledWith(expect.objectContaining({ planDate: '2026-10-10', remindAt: businessReminderInstant('2026-10-10', 18, 30), dueAt: original.dueAt }), expect.any(Object))
  })
  test('取消和 Esc 放弃；外面点击完成；快捷立即完成', async () => {
    const { commit, cancel } = mount()
    fireEvent.click(date(7)); fireEvent.keyDown(date(7), { key: 'Escape' })
    expect(cancel).toHaveBeenCalledOnce(); expect(commit).not.toHaveBeenCalled()
    fireEvent.pointerDown(document.body); await flush()
    expect(commit).toHaveBeenCalledOnce()
    cleanup()
    const quick = mount()
    fireEvent.click(screen.getByRole('button', { name: /^明天，/ })); await flush()
    expect(quick.commit).toHaveBeenCalledWith(expect.objectContaining({ planDate: '2026-10-03' }), expect.any(Object))
  })
  test('Q3 以后再说连提醒取消；没有日子提醒禁用', async () => {
    const { commit } = mount()
    fireEvent.click(screen.getByRole('button', { name: '以后再说，提醒也取消' })); await flush()
    expect(commit).toHaveBeenCalledWith(expect.objectContaining({ planDate: null, remindAt: null, dueAt: original.dueAt }), expect.any(Object))
    cleanup(); render(<DatePanel item={{}} onCommit={() => {}} onCancel={() => {}} />)
    within(screen.getByRole('radiogroup', { name: '提醒' })).getAllByRole('radio').forEach(b => expect(b).toBeDisabled())
    expect(screen.getByRole('radiogroup')).toHaveAccessibleDescription('先选哪天做，提醒就在那天响')
  })
  test.each(['off-plan', 'no-plan'])('§3 例外 %s：不亮/置灰，动作只改草稿，直接选钟点也对齐', async kind => {
    const item = { ...original, myDayDate: kind === 'no-plan' ? undefined : original.myDayDate, remindAt: '2026-10-05T09:00:00+08:00' }
    const commit = vi.fn(), draftChange = vi.fn(); render(<DatePanel item={item} onCommit={commit} onDraftChange={draftChange} onCancel={() => {}} />)
    const radios = screen.getAllByRole('radio')
    expect(radios.every(b => b.getAttribute('aria-checked') === 'false')).toBe(true)
    if (kind === 'no-plan') radios.forEach(b => expect(b).toBeDisabled())
    fireEvent.click(screen.getByRole('button', { name: kind === 'no-plan' ? '就定在 10/5' : '对齐到这天' }))
    expect(commit).not.toHaveBeenCalled()
    const aligned = draftChange.mock.lastCall![0]
    expect(aligned.planDate).toBe(kind === 'no-plan' ? '2026-10-05' : original.myDayDate)
    expect(Date.parse(aligned.remindAt)).toBe(Date.parse((kind === 'no-plan' ? '2026-10-05' : original.myDayDate) + 'T09:00:00+08:00'))
    expect(aligned.dueAt).toBe(original.dueAt); expect(screen.queryByText(/不在这天|还没定哪天做/)).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: '14:00' }))
    fireEvent.click(screen.getByRole('button', { name: '完成' })); await flush()
    expect(commit).toHaveBeenCalledWith(expect.objectContaining({ remindAt: businessReminderInstant(kind === 'no-plan' ? '2026-10-05' : original.myDayDate, 14, 0), dueAt: original.dueAt }), expect.any(Object))
  })
  test('键盘方向跨月、Page、Home/End、Space 草稿、Enter 完成；六行与单 Tab 停点', async () => {
    const { commit } = mount()
    expect(screen.getAllByRole('row')).toHaveLength(7)
    expect(screen.getAllByRole('gridcell').filter(e => e.tabIndex === 0)).toHaveLength(1)
    fireEvent.keyDown(date(6), { key: 'ArrowLeft' }); expect(date(5)).toHaveFocus()
    fireEvent.keyDown(date(5), { key: 'ArrowDown' }); expect(date(12)).toHaveFocus()
    fireEvent.keyDown(date(12), { key: 'End' }); expect(date(18)).toHaveFocus()
    fireEvent.keyDown(date(18), { key: 'Home' }); expect(date(12)).toHaveFocus()
    fireEvent.keyDown(date(12), { key: 'PageDown' }); expect(screen.getByRole('grid', { name: '2026 年 11 月' })).toBeInTheDocument()
    const focused = document.activeElement!
    fireEvent.keyDown(focused, { key: 'PageUp' }); expect(date(12)).toHaveFocus()
    fireEvent.keyDown(date(12), { key: ' ' }); expect(commit).not.toHaveBeenCalled()
    fireEvent.keyDown(date(12), { key: 'Enter' }); await flush(); expect(commit).toHaveBeenCalledOnce()
    cleanup()
    render(<MonthGrid value="2026-10-31" onPick={() => {}} />)
    fireEvent.keyDown(date(31), { key: 'ArrowRight' })
    expect(document.activeElement).toHaveAttribute('data-day', '2026-11-01')
  })
  test('提醒 radiogroup 箭头选择，自定义不抢焦点；合法输入回车完成；非法和过时阻止完成', async () => {
    const { commit } = mount({ ...original, remindAt: undefined } as unknown as typeof original)
    const radios = screen.getAllByRole('radio')
    radios[0].focus(); fireEvent.keyDown(radios[0], { key: 'ArrowRight' })
    expect(radios[1]).toHaveFocus(); expect(radios[1]).toHaveAttribute('aria-checked', 'true')
    fireEvent.keyDown(radios[1], { key: 'ArrowRight' }); fireEvent.keyDown(radios[2], { key: 'ArrowRight' })
    expect(radios[3]).toHaveFocus()
    const input = screen.getByRole('textbox', { name: '提醒钟点，24 小时制' })
    fireEvent.change(input, { target: { value: '9999' } }); expect(screen.getByRole('button', { name: '完成' })).toBeDisabled()
    fireEvent.keyDown(input, { key: 'Enter' }); expect(commit).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: '930' } }); fireEvent.blur(input)
    expect(input).toHaveValue('09:30'); fireEvent.keyDown(input, { key: 'Enter' }); await flush()
    expect(commit).toHaveBeenCalledWith(expect.objectContaining({ remindAt: businessReminderInstant('2026-10-06', 9, 30) }), expect.any(Object))
    cleanup(); vi.mocked(Date.now).mockReturnValue(Date.parse(DAY + 'T15:00:00+08:00'))
    render(<DatePanel item={{ myDayDate: DAY }} onCommit={commit} onCancel={() => {}} />)
    expect(screen.getByRole('radio', { name: '9:00' })).toBeDisabled(); expect(screen.getByRole('radio', { name: '14:00' })).toBeDisabled()
    fireEvent.click(screen.getByRole('radio', { name: '自定义' })); fireEvent.change(screen.getByRole('textbox'), { target: { value: '14:59' } })
    expect(screen.getByText('这个钟点已经过了')).toBeInTheDocument(); expect(screen.getByRole('button', { name: '完成' })).toBeDisabled()
  })
  test('Q4 沙漏、Q5 提醒版截止只读，没有截止模式和清除入口', () => {
    render(<DatePanel item={original} readonlyDue confirmLabel="确定改日" onCommit={() => {}} onCancel={() => {}} />)
    expect(screen.queryByRole('group', { name: '改哪一个日期' })).toBeNull()
    expect(screen.queryByRole('button', { name: '清除截止日' })).toBeNull()
    expect(screen.getByText(/要改到主窗口/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '确定改日' })).toBeInTheDocument()
    expect(document.querySelector('.dp-foot svg')).toBeTruthy()
  })
})

describe('写入顺序、延期与各池子', () => {
  test.each([null, '2026-10-12', '2026-10-01', original.dueAt])('§2 截止 %s：往后/清除延期，往前直接写，不动计划提醒', async dueAt => {
    const ports = { plan: vi.fn(async () => true), reminder: vi.fn(async () => true), due: vi.fn(async () => true), delay: vi.fn() }
    await writeDateDraft(original, { ...dateDraft(original), dueAt }, ports)
    expect(ports.plan).not.toHaveBeenCalled(); expect(ports.reminder).not.toHaveBeenCalled()
    expect(ports.delay).toHaveBeenCalledTimes(dueAt === null || dueAt === '2026-10-12' ? 1 : 0)
    expect(ports.due).toHaveBeenCalledTimes(dueAt === '2026-10-01' ? 1 : 0)
  })
  test('截止延期取消前其他日期已写；先计划后提醒；计划失败停止，保留待重试', async () => {
    const calls: string[] = []
    const ports = { plan: vi.fn(async () => { calls.push('plan'); return true }), reminder: vi.fn(async () => { calls.push('remind'); return true }), due: vi.fn(async () => true), delay: vi.fn(() => { calls.push('delay') }) }
    const draft = { ...changeClock(changePlan(dateDraft(original), '2026-10-10'), '14:00'), dueAt: '2026-10-12' }
    expect(await writeDateDraft(original, draft, ports)).toBe(true)
    expect(calls).toEqual(['plan', 'remind', 'delay'])
    ports.plan.mockResolvedValue(false); ports.reminder.mockClear(); ports.delay.mockClear()
    expect(await writeDateDraft(original, draft, ports)).toBe(false)
    expect(ports.reminder).not.toHaveBeenCalled(); expect(ports.delay).not.toHaveBeenCalled()
  })
  const item = (p: Partial<Item>): Item => ({ id: 'i', type: 'WORK_TASK', status: 'OPEN', text: 'i', businessDate: DAY, createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: Date.parse(DAY + 'T09:00:00+08:00'), domain: 'work', photos: [], tags: [], timeline: [], ...p })
  test.each([
    [{ myDayDate: DAY }, DAY, true], [{ dueAt: DAY }, DAY, true], [{ dueAt: '2026-10-01', myDayDate: '2026-10-10' }, DAY, true],
    [{ dueAt: '2026-10-03' }, DAY, false], [{ dueAt: '2026-10-03' }, '2026-10-03', true], [{ dueAt: DAY }, '2026-10-03', false],
    [{ dueAt: '2026-10-01' }, '2026-10-01', false], [{ myDayDate: '2026-10-01' }, '2026-10-01', true], [{ dueAt: DAY, status: 'DONE' }, DAY, false], [{ dueAt: DAY, type: 'WORK_NOTE' }, DAY, false],
  ] as const)('D 要做正反例', (patch, day, expected) => expect(inDayTodo(item(patch), day, DAY)).toBe(expected))
  test.each([[{ dueAt: DAY }, true], [{ dueAt: '2026-10-03' }, false], [{ myDayDate: DAY, statusUpdatedAtMs: 1 }, true], [{ dueAt: DAY, statusUpdatedAtMs: 1 }, false]] as const)('做完了按状态业务日', (patch, expected) => expect(inDayDone(item({ ...patch, status: 'DONE' }), DAY)).toBe(expected))
  test('E 正常合并，例外两枚/孤立提醒，所看当天隐去无提醒计划', () => {
    expect(whenChip(item({ ...original }), '2026-10-06').map(c => c.label)).toEqual(['18:30'])
    expect(whenChip(item({ myDayDate: DAY } ), DAY)).toEqual([])
    expect(whenChip(item({ myDayDate: DAY })).map(c => c.label)).toEqual(['今天'])
    expect(whenChip(item({ ...original, remindAt: '2026-10-05T09:00:00+08:00' })).map(c => c.label)).toEqual(['10/6 周二', '10/5 9:00'])
    expect(whenChip(item({ remindAt: original.remindAt })).map(c => c.label)).toEqual(['10/6 18:30'])
  })
})


test('主窗口 Tab 停点顺序及 Esc 归还真正打开者；选中已过预设仍有一个可用 radio 停点', async () => {
  function Harness() {
    const [open, setOpen] = useState(false)
    return <><button onClick={() => setOpen(true)}>打开日期</button>{open && <Popover anchor={new DOMRect(20, 20, 100, 28)} className="dp-pop" onClose={() => setOpen(false)}>
      <DatePanel item={{ myDayDate: DAY, remindAt: DAY + 'T09:00:00+08:00', dueAt: DAY }} onCommit={() => true} onCancel={() => setOpen(false)} />
    </Popover>}</>
  }
  vi.mocked(Date.now).mockReturnValue(Date.parse(DAY + 'T15:00:00+08:00'))
  render(<Harness />)
  const opener = screen.getByRole('button', { name: '打开日期' }); opener.focus(); fireEvent.click(opener)
  const panel = screen.getByRole('dialog')
  const stops = [...panel.querySelectorAll<HTMLElement>('button,input')].filter(e => !e.hasAttribute('disabled') && e.tabIndex >= 0)
  expect(stops.slice(0, 8).map(e => e.textContent || e.getAttribute('aria-label'))).toEqual(['哪天做10/2 周五', '截止日10/2 周五', '今天10/2 周五', '明天10/3 周六', '下周一10/5', '以后再说提醒也取消', '上个月', '下个月'])
  const radios = screen.getAllByRole('radio').filter(e => e.tabIndex === 0 && !e.hasAttribute('disabled'))
  expect(radios).toHaveLength(1); expect(radios[0]).toHaveAccessibleName('不提醒')
  expect(stops.filter(e => e.getAttribute('role') === 'gridcell')).toHaveLength(1)
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); await flush()
  expect(screen.queryByRole('dialog')).toBeNull(); expect(opener).toHaveFocus()
})

test('§2 新设截止不写计划提醒/延期；不提醒不清计划；无计划不能设置提醒', async () => {
  const ports = { plan: vi.fn(async () => true), reminder: vi.fn(async () => true), due: vi.fn(async () => true), delay: vi.fn() }
  const noDue = { ...original, dueAt: undefined }
  await writeDateDraft(noDue, { ...dateDraft(noDue), dueAt: DAY }, ports)
  expect(ports.due).toHaveBeenCalledWith(DAY); expect(ports.delay).not.toHaveBeenCalled()
  expect(ports.plan).not.toHaveBeenCalled(); expect(ports.reminder).not.toHaveBeenCalled()
  const cleared = changeClock(dateDraft(original), null)
  expect(cleared.planDate).toBe(original.myDayDate); expect(cleared.dueAt).toBe(original.dueAt); expect(cleared.remindAt).toBeNull()
  expect(changeClock(dateDraft({ dueAt: DAY }), '09:00')).toEqual(dateDraft({ dueAt: DAY }))
})

test.each(['09:00', '14:00', '18:30'])('§2 选择提醒 %s：正例在选定哪天响；反例没有日子不能添加，截止始终保留', clock => {
  const chosen = changeClock(dateDraft(original), clock)
  expect(chosen.planDate).toBe(original.myDayDate); expect(chosen.dueAt).toBe(original.dueAt)
  expect(Date.parse(chosen.remindAt!)).toBe(Date.parse(original.myDayDate + 'T' + clock + ':00+08:00'))
  const noPlan = dateDraft({ dueAt: original.dueAt })
  expect(changeClock(noPlan, clock)).toEqual(noPlan)
})

test.each([true, false])('§3 没回应=%s：详情及行尾保持账本标记，正常合并不吞掉它', unanswered => {
  const item: Item = { id: 'unanswered', type: 'WORK_TASK', status: 'OPEN', text: '提醒标记', businessDate: DAY,
    createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1, domain: 'work', photos: [], tags: [], timeline: [], ...original }
  const noop = vi.fn()
  const { container } = render(<>
    <ItemRow item={item} view="all" selected={false} pending={false} selecting={false} checked={false} focusable unanswered={unanswered}
      onSelect={noop} onNavigate={noop} onToggle={noop} onCheck={noop} onCheckRange={noop} onEnterMulti={noop} onMenu={noop} onFocusRow={noop} onOpenPhoto={noop} />
    <DetailPane item={item} unanswered={unanswered} drafts={new Map()} onPatch={async () => true}
      onToggle={noop} onStatus={noop} onDelete={noop} onOpenPhoto={noop} onClose={noop} />
  </>)
  expect(!!container.querySelector('.mark-unans')).toBe(unanswered)
  /* 1.4.4 B3：行尾是文字段——没回应写成「提醒没回应」一段（不染色）；
   * 时间词只取一个，有截止取截止，提醒不再另占一段（提醒钟点在详情里仍在） */
  const unans = container.querySelector('.row .row-meta [data-k="unans"]')
  expect(!!unans).toBe(unanswered)
  if (unans) { expect(unans).toHaveTextContent('提醒没回应'); expect(unans).not.toHaveClass('red') }
  expect(container.querySelector('.row [data-k="due"]')).toBeTruthy()
  expect(container.querySelector('.row [data-k="rm"]')).toBeNull()
  expect(container.querySelector('.pr-rem')?.textContent).toBe('18:30')
})

describe('最终验收返工1：A-I1 / A-G1', () => {
  test.each(['完成', '回车', '外点', '月历回车'])('A-I1 没动过的预设过时提醒不拦%s（返工3 口径）', async entry => {
    vi.mocked(Date.now).mockReturnValue(Date.parse(DAY + 'T15:00:00+08:00'))
    const { commit } = mount({ ...original, myDayDate: DAY, remindAt: DAY + 'T14:00:00+08:00' })
    if (entry === '完成') fireEvent.click(screen.getByRole('button', { name: '完成' }))
    if (entry === '回车') fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' })
    if (entry === '外点') fireEvent.pointerDown(document.body)
    if (entry === '月历回车') fireEvent.keyDown(date(2), { key: 'Enter' })
    await flush(); expect(commit).toHaveBeenCalled()
    expect(screen.queryByText('这个钟点已经过了')).toBeNull()
  })

  test.each(['快捷今天', '月历选日'])('A-I1 改哪天做把提醒带进已过时刻仍拦截（%s）', async entry => {
    vi.mocked(Date.now).mockReturnValue(Date.parse(DAY + 'T15:00:00+08:00'))
    const { commit } = mount({ ...original, myDayDate: '2026-10-03', remindAt: '2026-10-03T14:00:00+08:00' })
    if (entry === '快捷今天') fireEvent.click(screen.getByRole('button', { name: /^今天，/ }))
    else fireEvent.click(date(2))
    await flush(); expect(commit).not.toHaveBeenCalled()
    expect(screen.getByText('这个钟点已经过了')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^明天，/ })); await flush()
    expect(commit).toHaveBeenCalledWith(expect.objectContaining({ planDate: '2026-10-03', remindAt: businessReminderInstant('2026-10-03', 14, 0) }), expect.any(Object))
  })

  test.each(['完成', '回车', '外点', '快捷今天'])('A-I1 等待跨过预设时刻后%s重新校验', async entry => {
    const { commit } = mount({ ...original, myDayDate: DAY, remindAt: DAY + 'T09:00:00+08:00' })
    expect(screen.getByRole('button', { name: '完成' })).toBeEnabled()
    fireEvent.click(screen.getByRole('radio', { name: '14:00' }))
    // 不等待 UI 的一秒刷新，提交入口本身必须读取当前时刻。
    vi.mocked(Date.now).mockReturnValue(Date.parse(DAY + 'T14:00:01+08:00'))
    if (entry === '完成') fireEvent.click(screen.getByRole('button', { name: '完成' }))
    if (entry === '回车') fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' })
    if (entry === '外点') fireEvent.pointerDown(document.body)
    if (entry === '快捷今天') fireEvent.click(screen.getByRole('button', { name: /^今天，/ }))
    await flush(); expect(commit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('radio', { name: '不提醒' })); fireEvent.click(screen.getByRole('button', { name: '完成' })); await flush()
    expect(commit).toHaveBeenCalledWith(expect.objectContaining({ planDate: DAY, remindAt: null }), expect.any(Object))
  })

  test('A-I1 例外提醒没动过不拦提交，改日不挪例外，打开不提交（返工3 口径）', async () => {
    const { commit } = mount({ ...original, remindAt: '2026-10-01T09:00:00+08:00' })
    expect(commit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /^明天，/ })); await flush()
    expect(commit).toHaveBeenCalledWith(expect.objectContaining({ planDate: '2026-10-03', remindAt: '2026-10-01T09:00:00+08:00' }), expect.any(Object))
    cleanup()
    const future = mount({ ...original, remindAt: '2026-10-05T09:00:00+08:00' })
    fireEvent.click(screen.getByRole('button', { name: /^明天，/ })); await flush()
    expect(future.commit).toHaveBeenCalledWith(expect.objectContaining({ planDate: '2026-10-03', remindAt: '2026-10-05T09:00:00+08:00' }), expect.any(Object))
  })

  test.each(['改日', '取消提醒'])('A-G1 18:30 对齐后显示自定义和输入框，再%s按可见草稿保存', async action => {
    const { commit } = mount({ ...original, remindAt: '2026-10-05T18:30:00+08:00' })
    expect(screen.queryByRole('textbox')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '对齐到这天' }))
    expect(screen.getByRole('radio', { name: '自定义' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('textbox')).toHaveValue('18:30'); expect(commit).not.toHaveBeenCalled()
    if (action === '改日') fireEvent.click(date(7))
    else fireEvent.click(screen.getByRole('radio', { name: '不提醒' }))
    fireEvent.click(screen.getByRole('button', { name: '完成' })); await flush()
    expect(commit).toHaveBeenCalledWith(expect.objectContaining({ planDate: action === '改日' ? '2026-10-07' : original.myDayDate,
      remindAt: action === '改日' ? businessReminderInstant('2026-10-07', 18, 30) : null }), expect.any(Object))
    if (action === '取消提醒') expect(screen.queryByRole('textbox')).toBeNull()
  })

  test('A-G1 预设 9:00 对齐后仍选预设，孤立 18:30 采纳后显示自定义', () => {
    mount({ ...original, remindAt: '2026-10-05T09:00:00+08:00' })
    fireEvent.click(screen.getByRole('button', { name: '对齐到这天' }))
    expect(screen.getByRole('radio', { name: '9:00' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.queryByRole('textbox')).toBeNull()
    cleanup(); render(<DatePanel item={{ remindAt: '2026-10-05T18:30:00+08:00' }} onCommit={vi.fn()} onCancel={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '就定在 10/5' }))
    expect(screen.getByRole('radio', { name: '自定义' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('textbox')).toHaveValue('18:30')
  })
})
