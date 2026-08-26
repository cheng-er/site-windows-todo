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
    expect(screen.getByText('这是 --soak 导入的浸泡库，写云盘会与老版双发，写闸已锁死'))
      .toBeInTheDocument()
    expect(screen.queryByText(/还没把旧版的数据导进来/)).not.toBeInTheDocument()
    expect(gate()).toBeDisabled()
  })

  test('未导入老库锁：说出原因和解法，开关不可用', () => {
    render(<SettingsView {...props()} sync={{
      ...baseSync, dryRunOnly: true, dryRunLocked: true, dryRunLockReason: 'no-cutover',
    }} />)
    expect(screen.getByText(/还没把旧版的数据导进来.*《切换手册》B\.2 导入之后这个开关才能关/))
      .toBeInTheDocument()
    expect(screen.queryByText(/--soak 导入的浸泡库/)).not.toBeInTheDocument()
    expect(gate()).toBeDisabled()
  })

  test('没锁时开关可用', () => {
    render(<SettingsView {...props()} sync={{
      ...baseSync, dryRunOnly: true, dryRunLocked: false, dryRunLockReason: 'none',
    }} />)
    expect(screen.queryByText(/写闸已锁死/)).not.toBeInTheDocument()
    expect(screen.queryByText(/还没把旧版的数据导进来/)).not.toBeInTheDocument()
    expect(gate()).toBeEnabled()
  })
})
