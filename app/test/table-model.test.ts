/* 待办表格的纯逻辑（1.6 · 段 1）：排序、分组、列宽、偏好清洗。
 * 这些是验收点，抽成纯函数单测，不依赖 App 和 DOM。 */
import { describe, expect, test } from 'vitest'
import type { Item } from '../src/types'
import {
  compareTableItems, dueBucketOf, groupTableItems, resolveTableWidths,
  sortTableItems, tableSortLabel, remindText, DEFAULT_CLOSED_GROUPS,
  todayPools, todayQuickCounts, filterTodayPools, groupTodayItems, todayProgress,
} from '../src/lib/table-model'
import {
  DEFAULT_TABLE_SORT, TABLE_COLUMN_KEYS, defaultTableViewPrefs, parseTablePrefs,
  parseTableViewPrefs, tableViewPrefsOrDefault,
} from '../src/lib/table-prefs'

const DAY = '2026-10-17'

const item = (patch: Partial<Item> & { id: string; text: string }): Item => ({
  type: 'WORK_TASK', status: 'OPEN', businessDate: DAY, createdBy: 'pc',
  createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
  photos: [], tags: [], manualUrgent: false, domain: 'work', timeline: [], steps: [],
  ...patch,
})

describe('排序：升序 → 降序 → 取消，空值永远最后', () => {
  const items = [
    item({ id: 'over', text: '逾期', dueAt: '2026-10-15' }),
    item({ id: 'none1', text: '没有截止日 A' }),
    item({ id: 'tomorrow', text: '明天', dueAt: '2026-10-18' }),
    item({ id: 'none2', text: '没有截止日 B' }),
    item({ id: 'today', text: '今天', dueAt: DAY }),
  ]

  test('升序：日期从早到晚，空值在最后', () => {
    expect(sortTableItems(items, { key: 'due', dir: 1 }).map(i => i.id))
      .toEqual(['over', 'today', 'tomorrow', 'none1', 'none2'])
  })

  test('降序：日期从晚到早，空值仍在最后（方向不影响空值位置）', () => {
    expect(sortTableItems(items, { key: 'due', dir: -1 }).map(i => i.id))
      .toEqual(['tomorrow', 'today', 'over', 'none1', 'none2'])
  })

  test('取消排序：原顺序原样返回', () => {
    expect(sortTableItems(items, null)).toBe(items)
  })

  test('同值保持原顺序（稳定排序）', () => {
    const same = [
      item({ id: 'a', text: 'A', dueAt: DAY }),
      item({ id: 'b', text: 'B', dueAt: DAY }),
      item({ id: 'c', text: 'C', dueAt: DAY }),
    ]
    expect(sortTableItems(same, { key: 'due', dir: 1 }).map(i => i.id)).toEqual(['a', 'b', 'c'])
    expect(sortTableItems(same, { key: 'due', dir: -1 }).map(i => i.id)).toEqual(['a', 'b', 'c'])
  })

  test('各列比较器都认空值最后：标题、状态、优先级、步骤、提醒、标签、归属、备注', () => {
    const a = item({
      id: 'a', text: '甲', status: 'FOLLOW_UP', priority: 'high', dueAt: DAY,
      remindAt: `${DAY}T09:00:00+08:00`, tags: ['安全'], domain: 'work', note: '有备注',
      steps: [{ id: 's1', text: '一', done: true }],
    })
    const b = item({ id: 'b', text: '乙', status: 'OPEN', domain: 'daily' })
    for (const key of ['title', 'status', 'priority', 'steps', 'remind', 'tags', 'domain', 'note'] as const) {
      expect(compareTableItems(a, b, key, 1)).not.toBe(0)
      expect(compareTableItems(b, a, key, 1)).toBe(-compareTableItems(a, b, key, 1))
    }
  })

  test('表头排序文字：截止 ↑ / 无', () => {
    const label = (k: string) => k === 'due' ? '截止' : k
    expect(tableSortLabel({ key: 'due', dir: 1 }, label)).toBe('截止 ↑')
    expect(tableSortLabel({ key: 'due', dir: -1 }, label)).toBe('截止 ↓')
    expect(tableSortLabel(null, label)).toBe('无')
  })
})

describe('分组：逾期 / 今天 / 7 天内 / 以后 / 没有截止日，已完成永远最后', () => {
  const items = [
    item({ id: 'over', text: '逾期', dueAt: '2026-10-16' }),
    item({ id: 'today', text: '今天', dueAt: DAY }),
    item({ id: 'week', text: '本周', dueAt: '2026-10-20' }),
    item({ id: 'later', text: '以后', dueAt: '2026-10-30' }),
    item({ id: 'none', text: '无' }),
    item({ id: 'done', text: '完成', status: 'DONE', dueAt: DAY }),
  ]

  test('截止桶边界：昨天逾期、今天、7 天内本周、再往后以后、空值无', () => {
    expect(dueBucketOf('2026-10-16', DAY)).toBe('over')
    expect(dueBucketOf(DAY, DAY)).toBe('today')
    expect(dueBucketOf('2026-10-18', DAY)).toBe('week')
    expect(dueBucketOf('2026-10-23', DAY)).toBe('week')
    expect(dueBucketOf('2026-10-24', DAY)).toBe('later')
    expect(dueBucketOf(undefined, DAY)).toBe('none')
  })

  test('按截止分组：组序固定、空组不出现、已完成在最后', () => {
    const groups = groupTableItems(items, 'due', { key: 'due', dir: 1 }, DAY)
    expect(groups.map(g => g.label)).toEqual(['逾期', '今天截止', '7 天内', '以后', '没有截止日', '已完成'])
    expect(groups.at(-1)!.done).toBe(true)
    expect(groups.at(-1)!.rows.map(i => i.id)).toEqual(['done'])
    expect(DEFAULT_CLOSED_GROUPS).toContain('done')
  })

  test('不分组也把已完成单独放最后（规格第 6 条）', () => {
    const groups = groupTableItems(items, 'none', { key: 'due', dir: 1 }, DAY)
    expect(groups).toHaveLength(2)
    expect(groups[0]!.label).toBeNull()
    expect(groups[0]!.rows.map(i => i.id)).not.toContain('done')
    expect(groups[1]!).toMatchObject({ key: 'done', label: '已完成', done: true })
  })

  test('按状态分组：跟进中、未处理，已完成最后', () => {
    const groups = groupTableItems([
      item({ id: 'o', text: '未处理', status: 'OPEN' }),
      item({ id: 'f', text: '跟进', status: 'FOLLOW_UP' }),
      item({ id: 'd', text: '完成', status: 'DONE' }),
    ], 'status', null, DAY)
    expect(groups.map(g => g.label)).toEqual(['跟进中', '未处理', '已完成'])
  })

  test('按归属分组：工程、日常、已完成', () => {
    const groups = groupTableItems([
      item({ id: 'w', text: '工程', domain: 'work' }),
      item({ id: 'd', text: '日常', domain: 'daily' }),
      item({ id: 'x', text: '完成', status: 'DONE' }),
    ], 'domain', null, DAY)
    expect(groups.map(g => g.label)).toEqual(['工程', '日常', '已完成'])
  })
})

describe('「今天」的池子、快捷计数与固定分组', () => {
  const items = [
    item({ id: 'carry', text: '旧安排', myDayDate: '2026-10-16', createdAtMs: 1 }),
    item({ id: 'today', text: '今天', myDayDate: DAY, createdAtMs: 2 }),
    item({ id: 'dueOver', text: '逾期', dueAt: '2026-10-16', createdAtMs: 3 }),
    item({ id: 'fresh', text: '新记', createdAtMs: 4 }),
    item({ id: 'freshHigh', text: '新记高', priority: 'high', createdAtMs: 5 }),
    item({ id: 'issue', text: '问题', type: 'SITE_ISSUE', severity: 'high', category: '安全', createdAtMs: 6 }),
    item({ id: 'follow', text: '跟进', status: 'FOLLOW_UP', createdAtMs: 7 }),
    item({ id: 'done', text: '做完', status: 'DONE', myDayDate: DAY, createdAtMs: 8 }),
    item({ id: 'record', text: '记录', type: 'WORK_NOTE', createdAtMs: 9 }),
    item({ id: 'future', text: '以后', myDayDate: '2026-10-20', createdAtMs: 10 }),
  ]
  const pools = todayPools(items, DAY)

  test('四个池子互斥：旧安排 / 今天 / 今天新记 / 今天做完；记录和以后不进来', () => {
    expect(pools.carried.map(i => i.id)).toEqual(['carry'])
    expect(pools.today.map(i => i.id)).toEqual(['today', 'dueOver'])
    expect(pools.fresh.map(i => i.id)).toEqual(['fresh', 'freshHigh', 'issue', 'follow'])
    expect(pools.done.map(i => i.id)).toEqual(['done'])
  })

  test('快捷计数：全部 7、逾期 1、今天截止 0、跟进 1、高优先或严重 2', () => {
    expect(todayQuickCounts(pools, DAY)).toEqual({ all: 7, over: 1, due: 0, follow: 1, hi: 2 })
  })

  test('快捷筛选只作用在未完成三组；今天做完的保持原样', () => {
    expect(filterTodayPools(pools, 'over', DAY).today.map(i => i.id)).toEqual(['dueOver'])
    expect(filterTodayPools(pools, 'hi', DAY).fresh.map(i => i.id)).toEqual(['freshHigh', 'issue'])
    expect(filterTodayPools(pools, 'hi', DAY).done.map(i => i.id)).toEqual(['done'])
  })

  test('分组顺序固定；组内照传入排序；「今天」空组也保留', () => {
    const groups = groupTodayItems(pools, { key: 'due', dir: 1 })
    expect(groups.map(g => g.label)).toEqual(['之前安排、还没做完', '今天', '今天新记', '今天做完的'])
    expect(groups.map(g => g.action)).toEqual(['全部挪到今天', undefined, '全部加到今天', undefined])
    expect(groups[1]!.rows.map(i => i.id)).toEqual(['dueOver', 'today'])
    expect(groups.at(-1)!.done).toBe(true)
    expect(DEFAULT_CLOSED_GROUPS).toContain('today-done')

    const empty = groupTodayItems({ carried: [], today: [], fresh: [], done: [] }, null)
    expect(empty.map(g => g.key)).toEqual(['today-main', 'today-done'])
  })

  test('进度：已完成 / 视图内全部事项', () => {
    expect(todayProgress(pools)).toEqual({ done: 1, total: 8 })
  })
})

describe('列宽：标题与备注 1.75 : 1，最小 250 / 150', () => {
  const columns = [
    { key: 'check' as const, width: 36 },
    { key: 'title' as const, flex: 1.75, min: 250 },
    { key: 'status' as const, width: 96 },
    { key: 'due' as const, width: 150 },
    { key: 'plan' as const, width: 116 },
    { key: 'priority' as const, width: 78 },
    { key: 'steps' as const, width: 90 },
    { key: 'remind' as const, width: 112 },
    { key: 'tags' as const, width: 136 },
    { key: 'domain' as const, width: 70 },
    { key: 'note' as const, flex: 1, min: 150 },
  ]

  test('1440 宽：固定列照抄，剩余按 1.75 : 1 分，总数铺满', () => {
    const w = resolveTableWidths(columns, {}, 1440)
    expect(w['check']).toBe(36)
    expect(w['status']).toBe(96)
    expect(w['due']).toBe(150)
    expect(w['plan']).toBe(116)
    expect(w['priority']).toBe(78)
    expect(w['steps']).toBe(90)
    expect(w['remind']).toBe(112)
    expect(w['tags']).toBe(136)
    expect(w['domain']).toBe(70)
    const ratio = w['title'] / w['note']
    expect(ratio).toBeGreaterThan(1.7)
    expect(ratio).toBeLessThan(1.8)
    expect(columns.reduce((sum, c) => sum + w[c.key], 0)).toBe(1440)
  })

  test('窄屏：固定列先占，弹性列退到最小宽度，不压扁内容', () => {
    const w = resolveTableWidths(columns, {}, 700)
    expect(w['title']).toBeGreaterThanOrEqual(250)
    expect(w['note']).toBeGreaterThanOrEqual(150)
  })

  test('刚好放得下的宽度：取整不会凭空多出横向滚动条', () => {
    for (const avail of [1284, 1300, 1440]) {
      const w = resolveTableWidths(columns, {}, avail)
      const total = columns.reduce((sum, c) => sum + w[c.key], 0)
      expect(total).toBe(avail)
      expect(w['title']).toBeGreaterThanOrEqual(250)
      expect(w['note']).toBeGreaterThanOrEqual(150)
    }
  })

  test('用户拖过的列按拖出的宽度，剩余继续分给另一列', () => {
    const w = resolveTableWidths(columns, { title: 400 }, 1440)
    expect(w['title']).toBe(400)
    expect(w['note']).toBe(1440 - 884 - 400)
    const w2 = resolveTableWidths(columns, { note: 300 }, 1440)
    expect(w2['note']).toBe(300)
    expect(w2['title']).toBe(1440 - 884 - 300)
  })
})

describe('偏好清洗：非法值回落默认值', () => {
  test('默认：标签隐藏、截止升序、不分组', () => {
    expect(defaultTableViewPrefs()).toEqual({
      hidden: ['tags'], widths: {}, sort: { key: 'due', dir: 1 }, group: 'none',
    })
    expect(DEFAULT_TABLE_SORT).toEqual({ key: 'due', dir: 1 })
  })

  test('缺省 / 坏值：只留合法列、宽度夹到 60–1200、排序方向只认 ±1', () => {
    const parsed = parseTableViewPrefs({
      hidden: ['tags', 'title', 'check', 'bogus', 'tags'],
      widths: { due: 0, title: 9999, check: 400, bogus: 100, note: Number.NaN },
      sort: { key: 'bogus', dir: 2 },
      group: 'bogus',
    })!
    expect(parsed.hidden).toEqual(['tags'])
    expect(parsed.widths).toEqual({ due: 60, title: 1200 })
    expect(parsed.sort).toEqual({ key: 'due', dir: 1 })
    expect(parsed.group).toBe('none')
  })

  test('显式 null = 不排序；空数组 = 所有可隐藏列都显示', () => {
    const parsed = parseTableViewPrefs({ hidden: [], sort: null })!
    expect(parsed.hidden).toEqual([])
    expect(parsed.sort).toBeNull()
  })

  test('表级解析只认 WORK_TASK / today，别的一律丢掉', () => {
    const table = parseTablePrefs({
      WORK_TASK: { hidden: ['tags'] },
      today: { hidden: [] },
      myday: { hidden: [] },
      SITE_ISSUE: { hidden: ['tags'] },
    })
    expect(Object.keys(table)).toEqual(['WORK_TASK', 'today'])
    const defaults = tableViewPrefsOrDefault(undefined)
    expect(defaults.hidden).toEqual(['tags'])
    expect(defaults.sort).toEqual({ key: 'due', dir: 1 })
    // 所有列 key 都必须是白名单里的值
    expect(TABLE_COLUMN_KEYS).toContain('note')
  })
})

test('提醒文案：今天 16:00 / M/D HH:mm', () => {
  expect(remindText(`${DAY}T16:00:00+08:00`, DAY)).toBe('今天 16:00')
  expect(remindText('2026-10-20T09:05:00+08:00', DAY)).toBe('10/20 09:05')
  expect(remindText(undefined, DAY)).toBe('')
})
