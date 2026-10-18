import { describe, expect, test } from 'vitest'
import { resolveNav } from '../src/lib/nav'

describe('1.6 A2b 导航兼容', () => {
  test('首次启动打开全部事项的待办表格', () => {
    expect(resolveNav({})).toMatchObject({ page: 'all', view: 'WORK_TASK' })
  })
  test.each(['myday', 'quad', 'calendar', 'stats'] as const)('旧 %s 页面回落到待办', page => {
    expect(resolveNav({ page, view: 'WORK_NOTE' })).toMatchObject({ page: 'all', view: 'WORK_TASK' })
  })
  test('旧有截止视图回落到待办，保留有效页面与视图', () => {
    expect(resolveNav({ page: 'all', view: 'plan' })).toMatchObject({ page: 'all', view: 'WORK_TASK' })
    expect(resolveNav({ page: 'find', view: 'WORK_NOTE' })).toMatchObject({ page: 'find', view: 'WORK_NOTE' })
    expect(resolveNav({ page: 'all', view: 'SITE_ISSUE' })).toMatchObject({ page: 'all', view: 'SITE_ISSUE' })
  })
})
