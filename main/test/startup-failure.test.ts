// @vitest-environment node
/* 拒开失败 → 界面视图的映射（describeOpenFailure），以及复制命令的窄 IPC 通道。 */
import { afterEach, expect, test, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { describeOpenFailure } from '../src/startup-failure.ts'
import { SchemaVersionError } from '@core/open-app-db.ts'
import { installIpc, trustWindow } from '../src/ipc.ts'

test('schema 版本错误映射出 migration；其他错误不给', () => {
  const d = describeOpenFailure(new SchemaVersionError('D:\\u\\data.db', 2, 3, '版本不符', [
    'npm run db:migrate:v3 -- "D:\\u\\data.db" "D:\\u\\data.db.before-v3.db"',
  ]))
  expect(d.migration).toEqual({
    found: 2, expected: 3,
    commands: ['npm run db:migrate:v3 -- "D:\\u\\data.db" "D:\\u\\data.db.before-v3.db"'],
  })
  expect(describeOpenFailure(new Error('disk full')).migration).toBeUndefined()
  expect(describeOpenFailure('别的什么').migration).toBeUndefined()
  /* 通用文案不因类型化错误而变——渲染层按 migration 自己写说明 */
  expect(d.summary).toBe('无法打开本地数据库，业务功能已停用；请保留当前数据并查看诊断报告。')
})

test('r1-M2：found 是 0 / NaN / 负数时不给专门说明——那种库交给通用文案', () => {
  for (const found of [0, Number.NaN, -2, 2.5]) {
    const d = describeOpenFailure(new SchemaVersionError('D:\\u\\data.db', found, 3, '版本不符', []))
    expect(d.migration, `found=${found}`).toBeUndefined()
    expect(d.summary).toBe('无法打开本地数据库，业务功能已停用；请保留当前数据并查看诊断报告。')
  }
  /* 只有明确的旧版本（1/2 有命令）或明确比本版新（无命令）才出专门说明 */
  expect(describeOpenFailure(new SchemaVersionError('x', 4, 3, 'v', [])).migration)
    .toMatchObject({ found: 4, commands: [] })
  expect(describeOpenFailure(new SchemaVersionError('x', 1, 3, 'v', ['a', 'b'])).migration?.commands)
    .toEqual(['a', 'b'])
})

/* ── app.copyMigrationCommand：零参数窄通道，只认可信窗口 ── */

const { handlers, listeners } = vi.hoisted(() => ({
  handlers: new Map<string, (...a: never[]) => unknown>(),
  listeners: new Map<string, (...a: never[]) => unknown>(),
}))
vi.mock('electron', () => ({
  ipcMain: {
    handle: (name: string, f: (...a: never[]) => unknown) => handlers.set(name, f),
    on: (name: string, f: (...a: never[]) => unknown) => listeners.set(name, f),
  },
}))
afterEach(() => { vi.restoreAllMocks(); handlers.clear(); listeners.clear() })

function trusted() {
  const web = Object.assign(new EventEmitter(), { id: 7, mainFrame: { url: 'file:///isolated/fail.html' } })
  const win = Object.assign(new EventEmitter(), { webContents: web })
  trustWindow(win as never)
  return { web, event: { sender: web, senderFrame: web.mainFrame } }
}

test('app.copyMigrationCommand 调 startup 门面；不可信 sender 被拒', async () => {
  const copyMigrationCommand = vi.fn(() => ({ copied: true }))
  installIpc({
    rpc: null,
    startup: { status: () => ({}), copyMigrationCommand } as never,
    uiState: {} as never, devUrl: undefined, windows: () => [],
  })
  const { event } = trusted()
  const run = (e = event) => handlers.get('app:rpc')!(e, { method: 'app.copyMigrationCommand' } as never)
  expect(await run()).toEqual({ ok: true, value: { copied: true } })
  expect(copyMigrationCommand).toHaveBeenCalledTimes(1)

  const bad = await run({ sender: { id: 9, mainFrame: { url: 'file:///x' } }, senderFrame: { url: 'file:///x' } } as never)
  expect(bad).toMatchObject({ ok: false, code: 'FORBIDDEN' })
  expect(copyMigrationCommand).toHaveBeenCalledTimes(1)
})

test('app.upgradeDatabase 是零参数白名单；未知路径/文字被忽略，不进业务 RPC', async () => {
  const value = { ok: true, schemaVersion: 3, completedVersion: 3, failedStep: null,
    message: '升级完成，正在重新打开…', backupPaths: ['backup.db'], reportPath: 'upgrade.log' }
  const upgradeDatabase = vi.fn(async () => value)
  installIpc({ rpc: null, startup: {
    status: () => ({ ok: false, migration: { found: 1, expected: 3, commands: [] } }), upgradeDatabase,
  } as never, uiState: {} as never, devUrl: undefined, windows: () => [] })
  const { event } = trusted()
  const run = handlers.get('app:rpc')!
  expect(await run(event as never, { method: 'app.upgradeDatabase', params: { dbPath: 'evil.db', text: 'evil' }, extra: 123 } as never))
    .toEqual({ ok: true, value })
  expect(upgradeDatabase.mock.calls).toEqual([[]])
  const bad = { sender: { id: 99 }, senderFrame: { url: 'file:///x' } }
  expect(await run(bad as never, { method: 'app.upgradeDatabase' } as never)).toMatchObject({ ok: false, code: 'FORBIDDEN' })
  expect(upgradeDatabase).toHaveBeenCalledTimes(1)
})

test.each([
  { ok: true, migration: { found: 2, expected: 3, commands: [] } },
  { ok: false, migration: { found: 4, expected: 3, commands: [] } },
  { ok: false },
  { ok: false, migration: { found: 0, expected: 3, commands: [] } },
])('成功态或无旧库迁移信息时拒绝升级 ($ok / $migration)', async status => {
  const upgradeDatabase = vi.fn()
  installIpc({ rpc: null, startup: { status: () => status, upgradeDatabase } as never,
    uiState: {} as never, devUrl: undefined, windows: () => [] })
  const { event } = trusted()
  expect(await handlers.get('app:rpc')!(event as never, { method: 'app.upgradeDatabase' } as never))
    .toMatchObject({ ok: false, code: 'UPGRADE_UNAVAILABLE' })
  expect(upgradeDatabase).not.toHaveBeenCalled()
})

test('业务 RPC 已打开时升级被拒绝，不能被旧的 status 绕过', async () => {
  const upgradeDatabase = vi.fn(), dispatch = vi.fn()
  installIpc({ rpc: { dispatch } as never, startup: {
    status: () => ({ ok: false, migration: { found: 2, expected: 3, commands: [] } }), upgradeDatabase,
  } as never, uiState: {} as never, devUrl: undefined, windows: () => [] })
  const { event } = trusted()
  expect(await handlers.get('app:rpc')!(event as never, { method: 'app.upgradeDatabase' } as never))
    .toMatchObject({ ok: false, code: 'UPGRADE_UNAVAILABLE' })
  expect(upgradeDatabase).not.toHaveBeenCalled()
  expect(dispatch).not.toHaveBeenCalled()
})

test('I1 持久标记生效的启动拒开态，IPC 也拒绝升级', async () => {
  const upgradeDatabase = vi.fn()
  installIpc({ rpc: null, startup: {
    status: () => ({ ok: false, migration: { found: 2, expected: 3, commands: [] },
      upgradeBlocked: { message: '请从备份恢复或联系开发者', schemaVersion: 2, backupPaths: ['v1.db'], reportPath: 'failed.log' } }),
    upgradeDatabase,
  } as never, uiState: {} as never, devUrl: undefined, windows: () => [] })
  const { event } = trusted()
  expect(await handlers.get('app:rpc')!(event as never, { method: 'app.upgradeDatabase' } as never))
    .toMatchObject({ ok: false, code: 'UPGRADE_UNAVAILABLE' })
  expect(upgradeDatabase).not.toHaveBeenCalled()
})


test.each([false, true])('B2 强退 IPC 只认可信拒开窗口、超过阈值的退出闸（ready=%s）', async ready => {
  const forceQuitUpgrade = vi.fn(() => ready)
  installIpc({ rpc: null, startup: { forceQuitUpgrade } as never,
    uiState: {} as never, devUrl: undefined, windows: () => [] })
  const { event } = trusted(), invoke = handlers.get('app:rpc')!
  expect(await invoke({ sender: { id: 919, mainFrame: { url: 'file:///x' } }, senderFrame: { url: 'file:///x' } } as never,
    { method: 'app.forceQuitUpgrade' } as never)).toMatchObject({ ok: false, code: 'FORBIDDEN' })
  expect(forceQuitUpgrade).not.toHaveBeenCalled()
  expect(await invoke(event as never, { method: 'app.forceQuitUpgrade', params: { timeout: 0 } } as never))
    .toMatchObject(ready ? { ok: true } : { ok: false, code: 'UPGRADE_EXIT_UNAVAILABLE' })
  expect(forceQuitUpgrade).toHaveBeenCalledWith()
  forceQuitUpgrade.mockClear()
  installIpc({ rpc: {} as never, startup: { forceQuitUpgrade } as never,
    uiState: {} as never, devUrl: undefined, windows: () => [] })
  expect(await handlers.get('app:rpc')!(event as never, { method: 'app.forceQuitUpgrade' } as never))
    .toMatchObject({ ok: false, code: 'UPGRADE_EXIT_UNAVAILABLE' })
  expect(forceQuitUpgrade).not.toHaveBeenCalled()
})

test.each([false, true])('r1-I1 强退可用状态查询只认可信拒开窗口，不执行退出（ready=%s）', async ready => {
  const canForceQuitUpgrade = vi.fn(() => ready), forceQuitUpgrade = vi.fn()
  installIpc({ rpc: null, startup: { canForceQuitUpgrade, forceQuitUpgrade } as never,
    uiState: {} as never, devUrl: undefined, windows: () => [] })
  const { event } = trusted(), invoke = handlers.get('app:rpc')!
  expect(await invoke(event as never, { method: 'app.canForceQuitUpgrade', params: { elapsed: 9999999 } } as never))
    .toEqual({ ok: true, value: ready })
  expect(canForceQuitUpgrade.mock.calls).toEqual([[]])
  expect(forceQuitUpgrade).not.toHaveBeenCalled()
  expect(await invoke({ sender: { id: 991 }, senderFrame: { url: 'file:///evil' } } as never,
    { method: 'app.canForceQuitUpgrade' } as never)).toMatchObject({ ok: false, code: 'FORBIDDEN' })
  expect(canForceQuitUpgrade).toHaveBeenCalledTimes(1)
  installIpc({ rpc: {} as never, startup: { canForceQuitUpgrade } as never,
    uiState: {} as never, devUrl: undefined, windows: () => [] })
  expect(await handlers.get('app:rpc')!(event as never, { method: 'app.canForceQuitUpgrade' } as never))
    .toEqual({ ok: true, value: false })
  expect(canForceQuitUpgrade).toHaveBeenCalledTimes(1)
})
