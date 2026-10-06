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
