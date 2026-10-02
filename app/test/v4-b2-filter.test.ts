import { describe, expect, test } from 'vitest'
import { chipEntries, chips, suggestName, withoutChip, type ChipKey, type Filter } from '../src/lib/filter'

const all: Filter = {
  types: ['SITE_ISSUE', 'WORK_TASK', 'WORK_NOTE'], statuses: ['OPEN', 'FOLLOW_UP', 'DONE'],
  categories: ['安全', '质量'], severities: ['high', 'mid', 'low'],
  priority: 'high', due: 'overdue', tag: '交接',
}
const entries = [
  { key: 'types', label: '问题／待办／记录' },
  { key: 'statuses', label: '未处理／跟进中／已闭环' },
  { key: 'categories', label: '安全／质量' },
  { key: 'severities', label: '严重度高／严重度中／严重度低' },
  { key: 'priority', label: '高优先级' },
  { key: 'due', label: '已逾期' },
  { key: 'tag', label: '#交接' },
]

describe('v4 b2 B4 筛选条件条目', () => {
  test('chipEntries 与旧 chips 的顺序和文字一致，suggestName 保持原文', () => {
    expect(chipEntries(all)).toEqual(entries)
    expect(chips(all)).toEqual(entries.map(c => c.label))
    expect(suggestName(all)).toBe('问题／待办／记录 · 未处理／跟进中／已闭环 · 安全／质量 · 严重度高／严重度中／严重度低 · 高优先级 · 已逾期 · #交接')
  })

  test.each([['has', '有截止'], ['none', '无截止'], ['overdue', '已逾期']] as const)('截止条件 %s 保持原标签', (due, label) => {
    expect(chipEntries({ due })).toEqual([{ key: 'due', label }])
    expect(chips({ due })).toEqual([label])
  })

  test('空数组、空标签和普通优先级不生成小标，空清单默认名不变', () => {
    expect(chipEntries({ types: [], statuses: [], categories: [], severities: [], tag: '', priority: 'normal' })).toEqual([])
    expect(chipEntries({})).toEqual([])
    expect(chips({})).toEqual([])
    expect(suggestName({})).toBe('新清单')
  })

  test.each(entries.map(c => c.key as ChipKey))('withoutChip(%s) 只去掉该条件，不修改输入和其他条件', key => {
    const original: Filter = Object.freeze({ ...all })
    const expected = { ...original }
    delete expected[key]
    const result = withoutChip(original, key)
    expect(result).toEqual(expected)
    expect(result).not.toBe(original)
    expect(original).toEqual(all)
    expect(chipEntries(result)).toEqual(entries.filter(c => c.key !== key))
  })

  test('去掉唯一条件得到空筛选；去掉不存在的条件保留原内容', () => {
    expect(withoutChip({ tag: '交接' }, 'tag')).toEqual({})
    const f: Filter = { types: ['WORK_TASK'] }
    expect(withoutChip(f, 'due')).toEqual(f)
    expect(f).toEqual({ types: ['WORK_TASK'] })
  })
})
