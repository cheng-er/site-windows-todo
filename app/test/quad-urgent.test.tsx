/* 四象限 v4 · 「重要且紧急」放得进去
 *
 * 钉住的行为（任务单 quad-urgent）：
 *   · 自动紧急放宽到「截止日在后天及以前（含逾期）」；没截止日也能手动标紧急；
 *   · 体检规则 3 只对真正落在第 2 格的事项出；
 *   · 四格间上下左右都能拖：一次落下只发一次 patch（priority 与 manualUrgent 一起）；
 *     自动紧急的移不出紧急列，落了只弹提示、一个 patch 都不发；
 *   · 行内「标紧急 / 取消紧急」与右键「标为紧急 / 取消紧急」同一套显示规则。
 */

import { describe, expect, test } from 'vitest'

import { addDays } from '../src/lib/date'
import { autoUrgent, isUrgent, myDaySort, quadrant } from '../src/lib/item'
import { quadCheckup, quadDrop, urgentToggle } from '../src/lib/quad'

import type { Item } from '../src/types'

const T = '2026-10-15'
const mkItem = (id: string, patch: Partial<Item> = {}): Item => ({
  id, text: id, type: 'WORK_TASK', status: 'OPEN', createdBy: 'pc',
  businessDate: T, createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
  photos: [], tags: [], timeline: [], domain: 'work', manualUrgent: false, ...patch,
})

describe('规则（纯函数）', () => {
  test('quadrant：t+2 截止 → 紧急、t+3 → 不紧急、逾期 → 紧急、无截止 + 手动标 → 紧急', () => {
    const q = (p: Partial<Item>) => quadrant(mkItem('x', p), T)
    expect(q({ dueAt: addDays(T, 2) })).toBe(3)
    expect(q({ dueAt: addDays(T, 2), priority: 'high' })).toBe(1)
    expect(q({ dueAt: addDays(T, 3) })).toBe(4)
    expect(q({ dueAt: addDays(T, 3), priority: 'high' })).toBe(2)
    expect(q({ dueAt: addDays(T, -5) })).toBe(3)
    expect(q({ dueAt: T, priority: 'high' })).toBe(1)
    expect(q({})).toBe(4)
    expect(q({ manualUrgent: true })).toBe(3)
    expect(q({ manualUrgent: true, priority: 'high' })).toBe(1)
    expect(q({ manualUrgent: true, dueAt: addDays(T, 10) })).toBe(3)
    /* 旧对象没有这个字段（undefined）当未标 */
    expect(quadrant({ ...mkItem('old'), manualUrgent: undefined } as unknown as Item, T)).toBe(4)
  })

  test('autoUrgent / isUrgent 分得开：手动标不算自动；截止临近算自动', () => {
    expect(autoUrgent(mkItem('a', { dueAt: addDays(T, 2) }), T)).toBe(true)
    expect(autoUrgent(mkItem('a', { dueAt: addDays(T, 3) }), T)).toBe(false)
    expect(autoUrgent(mkItem('a', { manualUrgent: true }), T)).toBe(false)
    expect(isUrgent(mkItem('a', { manualUrgent: true }), T)).toBe(true)
    expect(isUrgent(mkItem('a'), T)).toBe(false)
  })

  test('「我的一天」组序跟着变：手动紧急的排在不紧急前面', () => {
    const list = [mkItem('plain'), mkItem('manual', { manualUrgent: true }), mkItem('important', { priority: 'high' })]
    expect(myDaySort(list, T).map(it => it.id)).toEqual(['important', 'manual', 'plain'])
  })

  test('quadCheckup 规则 3 新边界：t+2 不出、t+3 出、手动紧急不出', () => {
    const unplanned = (p: Partial<Item>) => quadCheckup([mkItem('f', { priority: 'high', ...p })], T)
      .filter(x => x.kind === 'unplanned').length
    expect(unplanned({ dueAt: addDays(T, 2) })).toBe(0)
    expect(unplanned({ dueAt: addDays(T, 3) })).toBe(1)
    expect(unplanned({ dueAt: addDays(T, 7) })).toBe(1)
    expect(unplanned({ dueAt: addDays(T, 8) })).toBe(0)
    expect(unplanned({ dueAt: addDays(T, 3), manualUrgent: true })).toBe(0)
    expect(unplanned({ dueAt: addDays(T, 3), myDayDate: addDays(T, 1) })).toBe(0)
    /* 规则 1 按新四格数：手动紧急的重要事项算进第 1 格 */
    const six = Array.from({ length: 6 }, (_, i) => mkItem(`m${i}`, { priority: 'high', manualUrgent: true }))
    expect(quadCheckup(six, T).map(x => x.kind)).toEqual(['over5'])
  })

  test('quadDrop：进紧急列设标记、出紧急列清标记、自动紧急拒绝、对角一次两字段', () => {
    const plain = mkItem('p'), manual = mkItem('m', { manualUrgent: true })
    const auto = mkItem('a', { dueAt: T }), both = mkItem('b', { dueAt: T, manualUrgent: true })
    expect(quadDrop(plain, 3, T)).toEqual({ kind: 'move', patch: { manualUrgent: true } })
    expect(quadDrop(plain, 1, T)).toEqual({ kind: 'move', patch: { priority: 'high', manualUrgent: true } })
    expect(quadDrop(plain, 2, T)).toEqual({ kind: 'move', patch: { priority: 'high' } })
    expect(quadDrop(plain, 4, T)).toEqual({ kind: 'stay' })
    expect(quadDrop(manual, 4, T)).toEqual({ kind: 'move', patch: { manualUrgent: false } })
    expect(quadDrop(manual, 2, T)).toEqual({ kind: 'move', patch: { priority: 'high', manualUrgent: false } })
    /* 已经紧急的进紧急列：不动标记，只改优先级 */
    expect(quadDrop(auto, 1, T)).toEqual({ kind: 'move', patch: { priority: 'high' } })
    expect(quadDrop(manual, 1, T)).toEqual({ kind: 'move', patch: { priority: 'high' } })
    /* 自动紧急往不紧急列：整次拒绝，什么都不改；手动标记也在的顺带清掉，格子不变、优先级不改 */
    expect(quadDrop(auto, 4, T)).toEqual({ kind: 'locked', patch: null })
    expect(quadDrop({ ...auto, priority: 'high' }, 4, T)).toEqual({ kind: 'locked', patch: null })
    expect(quadDrop(both, 4, T)).toEqual({ kind: 'locked', patch: { manualUrgent: false } })
    expect(quadDrop({ ...both, priority: 'high' }, 2, T)).toEqual({ kind: 'locked', patch: { manualUrgent: false } })
  })

  test('urgentToggle：手动标了 → 取消；没标且不自动 → 标上；自动且没手动 → 不给入口', () => {
    expect(urgentToggle(mkItem('m', { manualUrgent: true }), T)).toBe(false)
    expect(urgentToggle(mkItem('b', { manualUrgent: true, dueAt: T }), T)).toBe(false)
    expect(urgentToggle(mkItem('p', { dueAt: addDays(T, 3) }), T)).toBe(true)
    expect(urgentToggle(mkItem('a', { dueAt: addDays(T, 2) }), T)).toBeNull()
  })
})
