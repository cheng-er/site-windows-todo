import { describe, expect, test } from 'vitest'
import { resolveNav } from '../src/lib/nav'

describe('1.6 段 2 导航：默认「今天」，旧偏好回落', () => {
  test('首次启动打开全部事项的「今天」视图', () => {
    expect(resolveNav({})).toMatchObject({ page: 'all', view: 'today' })
  })
  test.each(['myday', 'quad', 'calendar', 'stats'] as const)('旧 %s 页面回落到「今天」', page => {
    expect(resolveNav({ page, view: 'WORK_NOTE' })).toMatchObject({ page: 'all', view: 'today' })
  })
  test('旧视图 myday / today / plan / 不认识的值都落到「今天」', () => {
    for (const view of ['myday', 'today', 'plan', 'bogus'] as const) {
      expect(resolveNav({ page: 'all', view: view as never })).toMatchObject({ page: 'all', view: 'today' })
    }
  })
  test('认识的页面与视图照旧保留', () => {
    expect(resolveNav({ page: 'find', view: 'WORK_NOTE' })).toMatchObject({ page: 'find', view: 'WORK_NOTE' })
    expect(resolveNav({ page: 'all', view: 'SITE_ISSUE' })).toMatchObject({ page: 'all', view: 'SITE_ISSUE' })
    expect(resolveNav({ page: 'all', view: 'today' })).toMatchObject({ page: 'all', view: 'today' })
  })
})
