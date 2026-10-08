import { render, screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { SettingsView } from '../src/components/SettingsView'

const baseSync = {
  enabled: true,
  baseUrl: 'https://webdav.123pan.cn/webdav',
  dir: '/工地记录/待办',
  user: 'u',
  hasPassword: true,
  intervalMinutes: 2,
  encryptionAvailable: true,
  passwordUndecryptable: false,
}

const props = () => ({
  theme: 'light' as const,
  onTheme: vi.fn(),
  syncStatus: null,
  onSyncConfigure: vi.fn(),
  onSyncNow: vi.fn(),
  onAbandonPendingDelivery: vi.fn(),
  onExport: vi.fn(),
  templates: [],
  onTemplateApply: vi.fn(),
  onTemplateDelete: vi.fn(),
  remote: null,
  onRemoteConfigure: vi.fn(),
})

const gate = () => screen.getByRole('switch', { name: '暂不向手机发送改动' })

describe('设置页写闸：为什么关不掉', () => {
  test('浸泡标记锁：说出原因和解法，开关不可用', () => {
    render(<SettingsView {...props()} sync={{
      ...baseSync, dryRunOnly: true, dryRunLocked: true, dryRunLockReason: 'soak',
    }} />)
    expect(screen.getByText('当前数据仅用于验证，已禁止向手机发送改动。'))
      .toBeInTheDocument()
    expect(screen.queryByText(/尚未导入旧版数据/)).not.toBeInTheDocument()
    expect(gate()).toBeDisabled()
  })

  test('未导入老库锁：说出原因和解法，开关不可用', () => {
    render(<SettingsView {...props()} sync={{
      ...baseSync, dryRunOnly: true, dryRunLocked: true, dryRunLockReason: 'no-cutover',
    }} />)
    expect(screen.getByText(/尚未导入旧版数据.*导入后才能关闭此开关/))
      .toBeInTheDocument()
    expect(screen.queryByText(/当前数据仅用于验证/)).not.toBeInTheDocument()
    expect(gate()).toBeDisabled()
  })

  test('没锁时开关可用', () => {
    render(<SettingsView {...props()} sync={{
      ...baseSync, dryRunOnly: true, dryRunLocked: false, dryRunLockReason: 'none',
    }} />)
    /* 定稿的两条闸文案在「none」时一条都不许出现 */
    expect(screen.queryByText(/尚未导入旧版数据/)).not.toBeInTheDocument()
    expect(screen.queryByText(/当前数据仅用于验证/)).not.toBeInTheDocument()
    expect(gate()).toBeEnabled()
  })
})
