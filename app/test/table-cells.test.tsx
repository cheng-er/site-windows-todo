/* 表格单元格的渲染（1.6 · 段 1）：照方向稿 cell() 的每一档。
 * 直接测纯渲染函数，不挂 App；行/列/交互在 table-s1*.test.tsx。 */
import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Item } from '../src/types'
import { setToday } from '../src/lib/date'
import { isCellEditable, isCellEmpty, renderTableCell } from '../src/components/table/columns'

const DAY = '2026-10-17'
const noop = vi.fn()

const item = (patch: Partial<Item> = {}): Item => ({
  id: 'x', type: 'WORK_TASK', status: 'OPEN', text: '事项',
  businessDate: DAY, createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
  photos: [], tags: [], manualUrgent: false, domain: 'work', timeline: [], steps: [],
  ...patch,
})

const draw = (it: Item, key: Parameters<typeof renderTableCell>[1], opts: Partial<Parameters<typeof renderTableCell>[2]> = {}) =>
  render(<div>{renderTableCell(it, key, { onOpen: noop, onPhoto: noop, ...opts })}</div>).container

beforeEach(() => setToday(DAY))
afterEach(() => { setToday(null); noop.mockClear() })

describe('状态', () => {
  test('未处理：灰空心圆点，不加底色', () => {
    const c = draw(item(), 'status')
    const st = c.querySelector('.it-st')!
    expect(st).toHaveClass('open')
    expect(st.querySelector('.dot')).toBeTruthy()
    expect(st.textContent).toBe('未处理')
  })

  test('跟进中：浅底胶囊 + 半实心圆点', () => {
    const c = draw(item({ status: 'FOLLOW_UP' }), 'status')
    expect(c.querySelector('.it-st')).toHaveClass('follow')
    expect(c.querySelector('.it-st')!.textContent).toBe('跟进中')
  })

  test('已完成：勾 + 灰字；问题写「已闭环」', () => {
    const c = draw(item({ status: 'DONE' }), 'status')
    expect(c.querySelector('.it-st')).toHaveClass('done')
    expect(c.querySelector('.it-st')!.textContent).toContain('已完成')
    expect(c.querySelector('.it-st svg')).toBeTruthy()
    const issue = draw(item({ type: 'SITE_ISSUE', status: 'DONE', category: '安全' }), 'status')
    expect(issue.querySelector('.it-st')!.textContent).toContain('已闭环')
  })
})

describe('截止 / 哪天做', () => {
  test('截止写 M/D 周X，今天加「今天」，重复规则带图标与悬停说明', () => {
    const today = draw(item({ dueAt: DAY, repeat: { kind: 'weekly' } }), 'due')
    expect(today.textContent).toContain('10/17')
    expect(today.textContent).toContain('周六')
    expect(today.textContent).toContain('今天')
    expect(today.querySelector('.it-rep')!.getAttribute('title')).toBe('重复：每周')

    const tomorrow = draw(item({ dueAt: '2026-10-18' }), 'due')
    expect(tomorrow.textContent).toContain('明天')
    expect(tomorrow.querySelector('.it-date')).not.toHaveClass('over')
  })

  test('逾期：赭红色类 + 逾期 N 天；只有这一类用红', () => {
    const c = draw(item({ dueAt: '2026-10-15' }), 'due')
    expect(c.querySelector('.it-date')).toHaveClass('over')
    expect(c.textContent).toContain('逾期 2 天')
  })

  test('已完成的行只显示日期，不写今天/逾期，也不带重复图标', () => {
    const c = draw(item({ dueAt: '2026-10-15', status: 'DONE', repeat: { kind: 'daily' } }), 'due')
    expect(c.textContent).toBe('10/15周四')
    expect(c.querySelector('.it-rep')).toBeNull()
    expect(c.querySelector('.it-date')).not.toHaveClass('over')
  })

  test('哪天做写 M/D 周X + 今天/明天，不判逾期', () => {
    const c = draw(item({ myDayDate: '2026-10-18' }), 'plan')
    expect(c.textContent).toContain('10/18')
    expect(c.textContent).toContain('周日')
    expect(c.textContent).toContain('明天')
    expect(c.querySelector('.it-date')).not.toHaveClass('over')
  })
})

describe('优先级 / 步骤 / 提醒 / 标签 / 归属 / 备注', () => {
  test('优先级只有高显示旗子 + 高；普通留空', () => {
    expect(draw(item({ priority: 'high' }), 'priority').textContent).toBe('高')
    expect(draw(item({ priority: 'normal' }), 'priority').textContent).toBe('')
  })

  test('步骤写已勾/总数 + 36px 进度条；没有步骤留空', () => {
    const c = draw(item({ steps: [
      { id: 's1', text: '一', done: true },
      { id: 's2', text: '二', done: false },
    ] }), 'steps')
    expect(c.textContent).toBe('1/2')
    expect(c.querySelector('.it-bar i')?.getAttribute('style')).toContain('50%')
    expect(draw(item(), 'steps').textContent).toBe('')
  })

  test('提醒写「今天 16:00」或「M/D HH:mm」', () => {
    expect(draw(item({ remindAt: `${DAY}T16:00:00+08:00` }), 'remind').textContent).toBe('今天 16:00')
    expect(draw(item({ remindAt: '2026-10-20T09:05:00+08:00' }), 'remind').textContent).toBe('10/20 09:05')
    expect(draw(item(), 'remind').textContent).toBe('')
  })

  test('标签是小色块；归属写工程 / 日常', () => {
    const c = draw(item({ tags: ['安全', '防水'] }), 'tags')
    expect([...c.querySelectorAll('.it-tag')].map(t => t.textContent)).toEqual(['安全', '防水'])
    expect(draw(item(), 'domain').textContent).toBe('工程')
    expect(draw(item({ domain: 'daily' }), 'domain').textContent).toBe('日常')
  })

  test('备注只显示第一行，全文进 title；空备注留空', () => {
    const c = draw(item({ note: '第一行\n第二行' }), 'note')
    expect(c.textContent).toBe('第一行')
    expect(c.querySelector('.it-note')!.getAttribute('title')).toBe('第一行\n第二行')
    expect(draw(item({ note: '' }), 'note').textContent).toBe('')
  })

  test('标题带照片张数、提醒没回应标记和「打开」按钮', () => {
    const c = draw(item({ photos: ['a', 'b', 'c'] }), 'title', { unanswered: true })
    expect(c.querySelector('.it-ph')!.textContent).toContain('3')
    expect(c.querySelector('.mark-unans')!.textContent).toBe('提醒没回应')
    expect(c.querySelector('.it-open')!.textContent).toContain('打开')
  })
})

describe('可编辑与空格子', () => {
  test('未完成行除勾选外都可编辑；已完成行只留标题和备注', () => {
    const live = item()
    expect(isCellEditable(live, 'check')).toBe(false)
    for (const key of ['title', 'status', 'due', 'plan', 'priority', 'steps', 'remind', 'tags', 'domain', 'note'] as const) {
      expect(isCellEditable(live, key)).toBe(true)
    }
    const done = item({ status: 'DONE' })
    expect(isCellEditable(done, 'title')).toBe(true)
    expect(isCellEditable(done, 'note')).toBe(true)
    for (const key of ['status', 'due', 'plan', 'priority', 'steps', 'remind', 'tags', 'domain'] as const) {
      expect(isCellEditable(done, key)).toBe(false)
    }
  })

  test('空值格子：截止/哪天做/优先级/步骤/提醒/标签/备注为空才算空', () => {
    const empty = item()
    for (const key of ['due', 'plan', 'priority', 'steps', 'remind', 'tags', 'note'] as const) {
      expect(isCellEmpty(empty, key)).toBe(true)
    }
    expect(isCellEmpty(empty, 'title')).toBe(false)
    expect(isCellEmpty(empty, 'status')).toBe(false)
    expect(isCellEmpty(empty, 'domain')).toBe(false)
  })
})
