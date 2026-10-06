/* 拒开页：显式点击才升级；手动命令仅在失败后出现。 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import App from '../src/App'

const DB = 'D:\\u\\data.db'
const migrationStatus = (migration: unknown) => ({
  ok: false, code: 'DB_OPEN_FAILED',
  summary: '无法打开本地数据库，业务功能已停用；请保留当前数据并查看诊断报告。',
  dbPath: DB, reportPath: 'D:\\u\\startup-check.json', migration,
})

let calls: string[] = []
const failure = {
  ok: false, schemaVersion: 2, completedVersion: 2, failedStep: '2→3',
  message: '升级未完成，数据库仍为第 2 版，数据未改动；可再次点按钮重试。',
  backupPaths: [DB + '.before-v3.db'], reportPath: 'D:\\u\\db-upgrade-test.log',
}
const failureV1 = { ...failure, message: '已升到第 2 版，第 2→3 步失败；库仍为第 2 版，可用命令或再次点按钮继续。',
  backupPaths: ['D:\\u\\备份\\迁移前\\v1.db', ...failure.backupPaths] }
let notice: ((message: string) => void) | undefined
function mountApi(status: unknown, upgrade?: () => Promise<unknown>) {
  calls = []
  window.api = {
    request: async (method: string) => {
      calls.push(method)
      if (method === 'app.startupStatus') return { ok: true as const, value: status }
      if (method === 'app.getUiState') return { ok: true as const, value: { prefs: {}, warning: null } }
      if (method === 'app.copyMigrationCommand') return { ok: true as const, value: { copied: true } }
      if (method === 'app.upgradeDatabase') return { ok: true as const, value: upgrade ? await upgrade()
        : (status as { migration?: { found: number } }).migration?.found === 1 ? failureV1 : failure }
      return { ok: true as const, value: {} }
    },
    subscribe: () => () => {},
    onFocusItem: () => () => {},
    onQuickAdd: () => () => {},
    onUiWarning: cb => { notice = cb; return () => { notice = undefined } },
  }
}
afterEach(() => { delete window.api; notice = undefined })

const v3Cmd = `npm run db:migrate:v3 -- "${DB}" "${DB}.before-v3.db"`

test('schema 2 拒开：主按钮、备份说明；失败才显示原因、备份、报告和手动命令', async () => {
  mountApi(migrationStatus({ found: 2, expected: 3, commands: [v3Cmd] }))
  const { container } = render(<App />)
  await screen.findByText(/数据库是旧版本/)
  expect(screen.getByText('每一步都会先备份；某一步失败时，那一步不会改动数据。')).toBeInTheDocument()
  expect(container.querySelector('.startup-cmd')).toBeNull()
  expect(screen.queryByRole('button', { name: '复制命令' })).toBeNull()
  expect(calls).not.toContain('app.upgradeDatabase')
  fireEvent.click(screen.getByRole('button', { name: '备份并升级' }))
  await screen.findByText(failure.message)
  for (const path of failure.backupPaths) expect(screen.getByText(`备份位置：${path}`)).toBeInTheDocument()
  expect(screen.getByText(`迁移报告：${failure.reportPath}`)).toBeInTheDocument()
  const details = container.querySelector('details')!
  expect(details.open).toBe(false)
  fireEvent.click(screen.getByText('手动升级（开发者）'))
  expect(screen.getByText('完全退出闪记（包括托盘图标）。')).toBeInTheDocument()
  expect(screen.getByText(/项目目录/)).toBeInTheDocument()
  /* 完整命令出现在可选中的等宽块里 */
  const cmd = container.querySelector('.startup-cmd')!
  expect(cmd).toBeTruthy()
  expect(cmd.textContent).toBe(v3Cmd)
  /* 复制按钮调主进程窄通道 */
  fireEvent.click(screen.getByRole('button', { name: '复制命令' }))
  await waitFor(() => expect(calls).toContain('app.copyMigrationCommand'))
  /* 原有三个动作照旧 */
  for (const name of ['打开数据目录', '打开诊断报告', '退出应用'])
    expect(screen.getByRole('button', { name })).toBeInTheDocument()
})

test('schema 1 拒开：失败后的开发者折叠区保留三条完整命令', async () => {
  mountApi(migrationStatus({
    found: 1, expected: 3,
    commands: [
      `npm run db:migrate -- "${DB}" --dry-run`,
      `npm run db:migrate -- "${DB}"`,
      v3Cmd,
    ],
  }))
  const { container } = render(<App />)
  await screen.findByText(/数据库是旧版本/)
  expect(container.querySelector('.startup-cmd')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '备份并升级' }))
  await screen.findByText('手动升级（开发者）')
  const cmd = container.querySelector('.startup-cmd')!
  expect(cmd.textContent).toContain(`npm run db:migrate -- "${DB}" --dry-run`)
  expect(cmd.textContent).toContain(`npm run db:migrate -- "${DB}"`)
  expect(cmd.textContent).toContain(v3Cmd)
})

test('点击后禁用且连点只请求一次；成功显示完成并保持禁用等待重启', async () => {
  let done!: (value: unknown) => void
  const upgrade = vi.fn(() => new Promise(resolve => { done = resolve }))
  mountApi(migrationStatus({ found: 1, expected: 3, commands: [v3Cmd] }), upgrade)
  render(<App />)
  const button = await screen.findByRole('button', { name: '备份并升级' })
  fireEvent.click(button)
  fireEvent.click(button)
  expect(screen.getByRole('button', { name: '正在备份并升级…' })).toBeDisabled()
  expect(screen.getByRole('button', { name: '退出应用' })).toBeDisabled()
  expect(upgrade).toHaveBeenCalledTimes(1)
  done({ ...failure, ok: true, schemaVersion: 3, completedVersion: 3, failedStep: null, message: '升级完成，正在重新打开…' })
  expect(await screen.findByRole('button', { name: '升级完成，正在重新打开…' })).toBeDisabled()
  expect(screen.queryByText('手动升级（开发者）')).toBeNull()
})

test('升级失败后可再次点击；未拿到结果也如实显示错误和手动区', async () => {
  const upgrade = vi.fn().mockRejectedValueOnce(new Error('IPC disconnected')).mockResolvedValue(failure)
  mountApi(migrationStatus({ found: 2, expected: 3, commands: [v3Cmd] }), upgrade)
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: '备份并升级' }))
  await screen.findByText(/无法取得升级结果/)
  expect(screen.getByText('手动升级（开发者）')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '备份并升级' }))
  await screen.findByText(failure.message)
  expect(upgrade).toHaveBeenCalledTimes(2)
})

test('R11 同一帧两次调用实际点击处理器，只发送一次升级请求', async () => {
  let done!: (value: unknown) => void
  const upgrade = vi.fn(() => new Promise(resolve => { done = resolve }))
  mountApi(migrationStatus({ found: 2, expected: 3, commands: [v3Cmd] }), upgrade)
  render(<App />)
  const button = await screen.findByRole('button', { name: '备份并升级' })
  // 直接重入 React 的实际处理器，绕开 disabled 层；专门检验同步 busyRef 防线。
  const propsKey = Object.keys(button).find(key => key.startsWith('__reactProps$'))!
  const click = (button as unknown as Record<string, { onClick: () => void }>)[propsKey]!.onClick
  act(() => { click(); click() })
  expect(upgrade).toHaveBeenCalledTimes(1)
  done(failure)
  await screen.findByText(failure.message)
})

const recovery = { message: '上次升级已提交但未通过核验，已停止继续升级。请从备份恢复或联系开发者。',
  schemaVersion: 2, backupPaths: [failureV1.backupPaths[0]!], reportPath: failure.reportPath }
test('I1 重启后的阻止态只显示恢复信息，没有升级按钮或开发者引导', async () => {
  mountApi({ ...migrationStatus({ found: 2, expected: 3, commands: [v3Cmd] }), upgradeBlocked: recovery })
  const { container } = render(<App />)
  await screen.findByText(recovery.message)
  expect(screen.getByText(`备份位置：${recovery.backupPaths[0]}`)).toBeInTheDocument()
  expect(screen.getByText(`迁移报告：${recovery.reportPath}`)).toBeInTheDocument()
  expect(screen.getByText(/诊断报告：/)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '备份并升级' })).toBeNull()
  expect(container.querySelector('details')).toBeNull()
  expect(screen.queryByText(/只需执行最后一条命令/)).toBeNull()
  expect(calls).not.toContain('app.upgradeDatabase')
})

test('I1 本次返回不可重试结果后隐藏按钮和手动升级，保留 v1 备份', async () => {
  mountApi(migrationStatus({ found: 1, expected: 3, commands: [v3Cmd] }), async () => ({
    ...failureV1, failedStep: '1→2', completedVersion: 1, blocked: recovery,
  }))
  const { container } = render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: '备份并升级' }))
  await screen.findByText(recovery.message)
  expect(screen.queryByRole('button', { name: '备份并升级' })).toBeNull()
  expect(container.querySelector('details')).toBeNull()
  expect(screen.getByText(`备份位置：${recovery.backupPaths[0]}`)).toBeInTheDocument()
})

test('S1 关闭或退出被拦时，拒开页显示升级稍候提示', async () => {
  mountApi(migrationStatus({ found: 2, expected: 3, commands: [v3Cmd] }))
  render(<App />)
  await screen.findByRole('button', { name: '备份并升级' })
  act(() => { notice?.('正在升级，请稍候') })
  expect(screen.getByRole('status')).toHaveTextContent('正在升级，请稍候')
})

test('S4 库已是本版的成功结果显示原文，等待同一重启', async () => {
  mountApi(migrationStatus({ found: 2, expected: 3, commands: [v3Cmd] }), async () => ({
    ...failure, ok: true, schemaVersion: 3, completedVersion: 3, failedStep: null,
    message: '数据库已是本版，正在重新打开…',
  }))
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: '备份并升级' }))
  expect(await screen.findByRole('button', { name: '数据库已是本版，正在重新打开…' })).toBeDisabled()
})

test('比本版新：说明换版本原因，没有命令块也没有复制按钮', async () => {
  mountApi(migrationStatus({ found: 9, expected: 3, commands: [] }))
  const { container } = render(<App />)
  await screen.findByText(/比本版程序新|更新版本/)
  expect(container.querySelector('.startup-cmd')).toBeNull()
  expect(screen.queryByRole('button', { name: '复制命令' })).toBeNull()
  expect(screen.queryByRole('button', { name: '备份并升级' })).toBeNull()
})

test.each([{ found: 0 }, { found: Number.NaN }])('r1-M2：版本读不出（found=$found）仍是通用文案，不许说「比本版新」', async ({ found }) => {
  mountApi(migrationStatus({ found, expected: 3, commands: [] }))
  const { container } = render(<App />)
  await screen.findByText('无法打开本地数据库，业务功能已停用；请保留当前数据并查看诊断报告。')
  expect(screen.queryByText(/比本版程序新|更新版本/)).toBeNull()
  expect(container.querySelector('.startup-cmd')).toBeNull()
})

test('普通打开失败：仍是通用文案，没有命令块和复制按钮', async () => {
  mountApi({
    ok: false, code: 'DB_OPEN_FAILED',
    summary: '无法打开本地数据库，业务功能已停用；请保留当前数据并查看诊断报告。',
    dbPath: DB, reportPath: 'D:\\u\\startup-check.json',
  })
  const { container } = render(<App />)
  await screen.findByText('无法打开本地数据库，业务功能已停用；请保留当前数据并查看诊断报告。')
  expect(container.querySelector('.startup-cmd')).toBeNull()
  expect(screen.queryByRole('button', { name: '复制命令' })).toBeNull()
  expect(screen.queryByText(/数据库是旧版本/)).toBeNull()
  expect(screen.queryByRole('button', { name: '备份并升级' })).toBeNull()
})
