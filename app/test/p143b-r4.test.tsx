import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { Sidebar } from '../src/components/Sidebar'
import { syncRejectionReason } from '../src/lib/sync-ui'
import type { ComponentProps } from 'react'

afterEach(cleanup)
test('r4 T1 侧栏卡住状态可见文字与读屏均为有改动未送达', () => {
  const props = { page: 'all', domain: 'all', collapsed: false, ctx: null,
    onPage: () => {}, onDomain: () => {}, onToggleCollapsed: () => {}, onOpenSync: () => {}, onOpenSettings: () => {},
    sync: { enabled: true }, syncStatus: { running: false, stuck: {} },
  } as ComponentProps<typeof Sidebar>
  render(<Sidebar {...props} />)
  expect(screen.getByText('有改动未送达')).toBeVisible()
  expect(screen.getByRole('button', { name: '同步：有改动未送达。打开同步设置' })).toBeVisible()
})
test('r4 T2 记录拒绝原因逐字使用截止日', () => {
  expect(syncRejectionReason('TYPE_NOT_SCHEDULABLE')).toBe('记录不能设置截止日或提醒')
})
test('r4 T3 旧日期拒绝原因逐字使用旧版「哪天做」', () => {
  expect(syncRejectionReason('INVALID_LEGACY_MY_DAY_DATE')).toBe('旧版「哪天做」日期无效，请修正')
})
