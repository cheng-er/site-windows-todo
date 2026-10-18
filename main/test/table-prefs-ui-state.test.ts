// @vitest-environment node
/* 表格偏好在本机 ui-state.json 的白名单（1.6 · 段 1）。
 * renderer 交什么、坏值怎么回落、重启后恢复什么，都由这一层决定。 */
import { expect, test } from 'vitest'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testTempDir } from './temp-dir.ts'
import {
  UiStateStore, parsePrefsPatch, parseTablePrefs, sanitizeState, UI_STATE_VERSION,
} from '../src/ui-state.ts'

const VALID = {
  WORK_TASK: {
    hidden: ['tags'],
    widths: { due: 150, title: 520 },
    sort: { key: 'due', dir: -1 as const },
    group: 'due' as const,
  },
}

function tmp(): string {
  return testTempDir(join(tmpdir(), 'table-prefs-test-'))
}

test('合法表格偏好：写入后重建 store 仍读得出来', () => {
  const dir = tmp()
  try {
    const store = new UiStateStore(dir)
    const saved = store.savePrefs({ table: VALID })
    expect(saved.table).toEqual(VALID)
    expect(new UiStateStore(dir).view().prefs.table).toEqual(VALID)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('非法值逐项回落：未知视图/列、越界宽度、非法排序与分组都丢掉', () => {
  const parsed = parseTablePrefs({
    WORK_TASK: {
      hidden: ['tags', 'title', 'bogus'],
      widths: { due: 0, title: 99999, check: 300, bogus: 100 },
      sort: { key: 'bogus', dir: 2 },
      group: 'bogus',
    },
    today: {
      hidden: [],
      widths: { note: 300 },
      sort: null,
      group: 'status',
    },
    SITE_ISSUE: { hidden: ['tags'] },
  })
  expect(Object.keys(parsed)).toEqual(['WORK_TASK', 'today'])
  expect(parsed['WORK_TASK']).toEqual({
    hidden: ['tags'],
    widths: { due: 60, title: 1200 },
    // 排序整条不合法 → 不写 sort，读取方按默认截止升序
    group: undefined,
  })
  expect(parsed['today']).toEqual({ hidden: [], widths: { note: 300 }, sort: null, group: 'status' })
})

test('补丁里的 table 不做抛错校验：坏值清洗后照样保存，不连坐其他偏好', () => {
  expect(() => parsePrefsPatch({ page: 'all', table: { bad: {} } })).not.toThrow()
  expect(parsePrefsPatch({ page: 'all', table: { bad: {} } })).toEqual({ page: 'all', table: {} })
  expect(parsePrefsPatch({ table: null })).toEqual({ table: {} })
})

test('磁盘上的坏 table 不拖垮其他偏好', () => {
  const st = sanitizeState({
    version: UI_STATE_VERSION,
    prefs: { page: 'all', table: { WORK_TASK: { hidden: 'tags' }, today: 'nope' } },
  })
  expect(st.prefs.page).toBe('all')
  // hidden 不是数组 → 不写 hidden（读取方回落默认「标签隐藏」）
  expect(st.prefs.table).toEqual({ WORK_TASK: {} })
})

test('sort: null 是「不排序」，不能在读取时被补成默认值', () => {
  const table = parseTablePrefs({ WORK_TASK: { sort: null } })
  expect(table['WORK_TASK']!.sort).toBeNull()
  expect(new UiStateStore(tmp()).savePrefs({ table }).table!['WORK_TASK']!.sort).toBeNull()
})
