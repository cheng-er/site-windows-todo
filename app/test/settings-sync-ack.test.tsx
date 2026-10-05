import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { SettingsView, type SyncStatusView } from '../src/components/SettingsView'
import { useSyncUi } from '../src/lib/sync-ui'
import { ClientError, type AppClient } from '@core/client.ts'

const settings = {
  forceLegacy11: false, enabled: false, baseUrl: '', dir: '', user: '', hasPassword: false, intervalMinutes: 0,
  encryptionAvailable: true, passwordUndecryptable: false, dryRunOnly: true, dryRunLocked: true, dryRunLockReason: 'no-cutover' as const,
}
const base = () => ({
  theme: 'light' as const, onTheme: vi.fn(), sync: settings, syncStatus: null, onSyncConfigure: vi.fn(), onSyncNow: vi.fn(),
  onExport: vi.fn(), templates: [], onTemplateApply: vi.fn(), onTemplateDelete: vi.fn(), remote: null, onRemoteConfigure: vi.fn(),
})

type Rejection = SyncStatusView['protocol'] extends infer P
  ? P extends { rejections: infer R } ? R extends readonly (infer T)[] ? T : never : never : never
type Conflict = SyncStatusView['protocol'] extends infer P
  ? P extends { conflicts: infer R } ? R extends readonly (infer T)[] ? T : never : never : never

const rejection = (identity: string, itemId: string, title: string, reason = 'ISSUE_MUST_BE_WORK'): Rejection =>
  ({ identity, item_id: itemId, title, field: 'domain', reason, evidence: '{}' })
const conflict = (identity: string, itemId: string, title: string): Conflict =>
  ({ identity, item_id: itemId, title, field: 'my_day_date', evidence: '{}' })

function status(rejections: Rejection[], conflicts: Conflict[]): SyncStatusView {
  return {
    running: false, lastSummary: '', lastOutcome: 'NEVER', lastAtMs: 0,
    protocol: { protocolState: 'ACTIVE', pausedCount: 0, rejections, conflicts },
  }
}

const two = () => status(
  [rejection('rej-1', 'id-1', '浇筑底板'), rejection('rej-2', 'id-2', '绑扎钢筋', 'TARGET_MISSING')],
  [],
)

function Host({ client, toast }: { client: AppClient; toast: (m: string) => void }) {
  const ui = useSyncUi(client, toast)
  return <SettingsView {...base()} syncStatus={ui.status} onAcknowledge={ui.acknowledge} />
}

function clientFor(view: SyncStatusView, mutate: ReturnType<typeof vi.fn>): AppClient {
  const request = vi.fn(async (method: string) => method === 'sync.settings' ? settings : view)
  return { request, mutate } as unknown as AppClient
}

test('按钮名称、标题、退回 id、已删除；全部知道了只在两条及以上出现', () => {
  const one = status([rejection('rej-1', 'id-1', '浇筑底板')], [])
  const { rerender } = render(<SettingsView {...base()} syncStatus={one} onAcknowledge={async () => {}} />)
  expect(screen.getByRole('button', { name: '知道了：浇筑底板' })).toBeInTheDocument()
  expect(screen.getByText('浇筑底板：问题只能归工程')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '全部知道了' })).not.toBeInTheDocument()
  expect(screen.queryByText('需查看')).not.toBeInTheDocument()

  rerender(<SettingsView {...base()} syncStatus={status(
    [rejection('rej-1', 'id-1', '浇筑底板'), rejection('rej-miss', 'missing-id', 'missing-id', 'TARGET_MISSING')],
    [conflict('c-gone', 'gone-id', '（已删除的事项）')],
  )} onAcknowledge={async () => {}} />)
  expect(screen.getByRole('button', { name: '知道了：浇筑底板' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '知道了：missing-id' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '知道了：（已删除的事项）' })).toBeInTheDocument()
  expect(screen.getByText('missing-id：目标事项不存在')).toBeInTheDocument()
  expect(screen.getByText('（已删除的事项），原值已保留')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '全部知道了' })).toBeInTheDocument()
  expect(screen.queryByText('需检查')).not.toBeInTheDocument()
})

test('点击后发出准确的 RPC，行消失，焦点到下一行；最后一行到现在同步一次', async () => {
  const mutate = vi.fn(async () => ({}))
  render(<Host client={clientFor(two(), mutate)} toast={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: '知道了：浇筑底板' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: '知道了：浇筑底板' })).not.toBeInTheDocument())
  expect(mutate).toHaveBeenCalledWith('sync.acknowledge', { kind: 'rejection', identity: 'rej-1' })
  expect(document.activeElement).toHaveAccessibleName('知道了：绑扎钢筋')

  fireEvent.click(screen.getByRole('button', { name: '知道了：绑扎钢筋' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: '知道了：绑扎钢筋' })).not.toBeInTheDocument())
  expect(mutate).toHaveBeenLastCalledWith('sync.acknowledge', { kind: 'rejection', identity: 'rej-2' })
  expect(document.activeElement?.textContent).toBe('现在同步一次')
  expect(document.activeElement?.classList.contains('set-label')).toBe(true)
})

test('全部知道了只发 all，焦点离开清单', async () => {
  const mutate = vi.fn(async () => ({}))
  const view = status(
    [rejection('rej-1', 'id-1', '浇筑底板')],
    [conflict('c-1', 'id-b', '绑扎钢筋')],
  )
  render(<Host client={clientFor(view, mutate)} toast={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: '全部知道了' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: '知道了：浇筑底板' })).not.toBeInTheDocument())
  expect(screen.queryByRole('button', { name: '知道了：绑扎钢筋' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '全部知道了' })).not.toBeInTheDocument()
  expect(mutate).toHaveBeenCalledWith('sync.acknowledge', { all: true })
  expect(document.activeElement?.textContent).toBe('现在同步一次')
  expect(document.activeElement?.classList.contains('set-label')).toBe(true)
})

test('全部知道了之后，新进来的拒收照常出现', async () => {
  const ack = vi.fn(async () => {})
  const { rerender } = render(<SettingsView {...base()} syncStatus={two()} onAcknowledge={ack} />)
  fireEvent.click(screen.getByRole('button', { name: '全部知道了' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: '知道了：浇筑底板' })).not.toBeInTheDocument())
  expect(ack).toHaveBeenCalledWith({ all: true })
  expect(screen.queryByRole('button', { name: '知道了：绑扎钢筋' })).not.toBeInTheDocument()

  rerender(<SettingsView {...base()} syncStatus={status(
    [rejection('rej-1', 'id-1', '浇筑底板'), rejection('rej-2', 'id-2', '绑扎钢筋', 'TARGET_MISSING'), rejection('rej-new', 'id-3', '支模板')],
    [],
  )} onAcknowledge={ack} />)
  expect(screen.getByRole('button', { name: '知道了：支模板' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '知道了：浇筑底板' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '知道了：绑扎钢筋' })).not.toBeInTheDocument()
})

test('失败时 toast，那一行保留', async () => {
  const toast = vi.fn()
  const mutate = vi.fn(async () => { throw new ClientError('NOT_FOUND', '没有这条没采用的记录') })
  render(<Host client={clientFor(two(), mutate)} toast={toast} />)
  fireEvent.click(await screen.findByRole('button', { name: '知道了：浇筑底板' }))
  await waitFor(() => expect(toast).toHaveBeenCalledWith('没有这条没采用的记录'))
  expect(screen.getByRole('button', { name: '知道了：浇筑底板' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '知道了：绑扎钢筋' })).toBeInTheDocument()
  expect(mutate).toHaveBeenCalledWith('sync.acknowledge', { kind: 'rejection', identity: 'rej-1' })
})
