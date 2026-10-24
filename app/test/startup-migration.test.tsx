/* 拒开页：显式点击才升级；手动命令仅在失败后出现。 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import App from '../src/App'
import { createUpgradeExitGuard } from '../../main/src/db-upgrade-exit-guard.ts'
import { execFileSync } from 'node:child_process'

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
function mountApi(status: unknown, upgrade?: () => Promise<unknown>, force?: { available: () => boolean; quit: () => boolean }) {
  calls = []
  window.api = {
    request: async (method: string) => {
      calls.push(method)
      if (method === 'app.startupStatus') return { ok: true as const, value: status }
      if (method === 'app.getUiState') return { ok: true as const, value: { prefs: {}, warning: null } }
      if (method === 'app.copyMigrationCommand') return { ok: true as const, value: { copied: true } }
      if (method === 'app.canForceQuitUpgrade') return { ok: true as const, value: force?.available() ?? false }
      if (method === 'app.forceQuitUpgrade') return force?.quit() ? { ok: true as const, value: null }
        : { ok: false as const, code: 'UPGRADE_EXIT_UNAVAILABLE', message: '退出闸未放行' }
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
afterEach(() => { delete window.api; notice = undefined; vi.useRealTimers() })

const v3Cmd = `npm run db:migrate:v3 -- "${DB}" "${DB}.before-v3.db"`

test.each(['非空回滚日志', '非法 WAL 头'])('%s 被拒绝：按原因码显示维护者出路与两个打开按钮，不引导重试', async kind => {
  mountApi(migrationStatus({ found: 3, expected: 4, commands: [v3Cmd] }), async () => ({
    ...failure, schemaVersion: null, completedVersion: null, failedStep: '检查',
    failureReason: 'SIDECAR_NEEDS_REVIEW',
    // 不依赖中文关键词；实测中这两种拒绝原来都会被误分为 not-started。
    message: `没有开始升级，数据未改动。${kind}`,
    backupPaths: [],
  }))
  const { container } = render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: '备份并升级' }))
  expect(await screen.findByRole('heading', { name: '请保留数据并联系维护者' })).toBeInTheDocument()
  expect(container.querySelector('.rf-lede')).toHaveTextContent('请保留数据目录，不要删除任何文件，把升级报告交给维护者。')
  expect(screen.getByRole('button', { name: /详细信息/ })).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
  expect(screen.queryByRole('button', { name: /手动升级/ })).toBeNull()
  expect(screen.getByRole('button', { name: '打开升级报告' })).toHaveClass('pri')
  fireEvent.click(screen.getByRole('button', { name: '打开升级报告' }))
  fireEvent.click(screen.getByRole('button', { name: '打开数据目录' }))
  await waitFor(() => {
    expect(calls).toContain('app.openUpgradeReport')
    expect(calls).toContain('app.openDataDirectory')
  })
  expect(calls).not.toContain('app.openStartupReport')
})

test.each([null, 3])('可重试合并失败，复核版本 %s：按原因码显示主进程说明并实际重试', async schemaVersion => {
  const message = '已尝试合并日志，尚未开始结构升级。\n伴随文件清理未完成，本次已停止，可重试。请关闭其他使用数据目录的程序后再次点「备份并升级」。'
  const upgrade = vi.fn().mockResolvedValueOnce({
    ...failure, schemaVersion, completedVersion: null, failedStep: '检查',
    failureReason: 'SIDECAR_RETRYABLE', message,
  }).mockResolvedValueOnce({ ...failure, ok: true, schemaVersion: 4, completedVersion: 4, failedStep: null })
  mountApi(migrationStatus({ found: 3, expected: 4, commands: [v3Cmd] }), upgrade)
  const { container } = render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: '备份并升级' }))
  expect(await screen.findByRole('heading', { name: '日志合并未完成，可以重试' })).toBeInTheDocument()
  expect(container.querySelector('.rf-lede')?.textContent).toBe(message)
  expect(screen.queryByText(/请不要再次升级/)).toBeNull()
  expect(screen.queryByRole('button', { name: /手动升级/ })).toBeNull()
  expect(screen.getByRole('button', { name: '打开升级报告' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '重试' })).toHaveClass('pri')
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  expect(await screen.findByRole('heading', { name: '升级完成' })).toBeInTheDocument()
  expect(upgrade).toHaveBeenCalledTimes(2)
})

test('schema 2 拒开：主按钮、备份说明；失败才显示原因、备份、报告和手动命令', async () => {
  mountApi(migrationStatus({ found: 2, expected: 3, commands: [v3Cmd] }))
  const { container } = render(<App />)
  await screen.findByText('需要升级数据')
  expect(screen.getByText('这份数据来自旧版闪记。升级时每一步都会先备份，某一步失败时那一步不会改动数据。')).toBeInTheDocument()
  expect(container.querySelector('.startup-cmd')).toBeNull()
  expect(screen.queryByRole('button', { name: '复制命令' })).toBeNull()
  expect(calls).not.toContain('app.upgradeDatabase')
  fireEvent.click(screen.getByRole('button', { name: '备份并升级' }))
  await screen.findByText(failure.message)
  for (const path of failure.backupPaths) expect(screen.getByText(path)).toBeInTheDocument()
  expect(screen.getByText(failure.reportPath)).toBeInTheDocument()
  /* 详细信息默认收起；手动升级入口在信息区里，二次展开 */
  expect(screen.getByRole('button', { name: /详细信息/ })).toHaveAttribute('aria-expanded', 'false')
  fireEvent.click(screen.getByRole('button', { name: /手动升级/ }))
  expect(screen.getByText('完全退出闪记（包括托盘图标）。')).toBeInTheDocument()
  expect(screen.getByText(/项目目录/)).toBeInTheDocument()
  /* 完整命令出现在可选中的等宽块里 */
  const cmd = container.querySelector('.startup-cmd')!
  expect(cmd).toBeTruthy()
  expect(cmd.textContent).toBe(v3Cmd)
  /* 复制按钮调主进程窄通道 */
  fireEvent.click(screen.getByRole('button', { name: '复制命令' }))
  await waitFor(() => expect(calls).toContain('app.copyMigrationCommand'))
  /* 失败后按钮：重试、打开升级报告、退出 */
  for (const name of ['重试', '打开升级报告', '退出'])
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
  await screen.findByText('需要升级数据')
  expect(container.querySelector('.startup-cmd')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '备份并升级' }))
  fireEvent.click(await screen.findByRole('button', { name: /手动升级/ }))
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
  expect(screen.getByRole('button', { name: '正在升级…' })).toBeDisabled()
  expect(screen.getByRole('button', { name: '退出' })).toBeDisabled()
  expect(upgrade).toHaveBeenCalledTimes(1)
  done({ ...failure, ok: true, schemaVersion: 3, completedVersion: 3, failedStep: null, message: '升级完成，正在重新打开…' })
  /* 成功后卡片换成完成态：标题+实况说明，无升级按钮，等待重启 */
  expect(await screen.findByRole('heading', { name: '升级完成' })).toBeInTheDocument()
  expect(screen.getByText('升级完成，正在重新打开…')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '备份并升级' })).toBeNull()
  expect(screen.queryByRole('button', { name: /手动升级/ })).toBeNull()
})

test('升级请求没拿到结果时按 R5-i 显示不可确认态，不提供重试', async () => {
  const upgrade = vi.fn().mockRejectedValueOnce(new Error('IPC disconnected'))
  mountApi(migrationStatus({ found: 2, expected: 3, commands: [v3Cmd] }), upgrade)
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: '备份并升级' }))
  expect(await screen.findByRole('heading', { name: '无法确认升级结果' })).toBeInTheDocument()
  expect(screen.getByText('请退出后重新打开闪记，确认当前状态。')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '备份并升级' })).toBeNull()
  expect(screen.queryByRole('button', { name: /手动升级/ })).toBeNull()
  expect(screen.getByRole('button', { name: '退出' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '打开数据目录' })).toBeInTheDocument()
  expect(upgrade).toHaveBeenCalledTimes(1)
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

const recovery = { message: '上次升级已提交但未通过核验，已停止继续升级。请从备份恢复，或打开诊断报告查看详情。',
  schemaVersion: 2, backupPaths: [failureV1.backupPaths[0]!], reportPath: failure.reportPath }
test('I1 重启后的阻止态只显示恢复信息，没有升级按钮或开发者引导', async () => {
  mountApi({ ...migrationStatus({ found: 2, expected: 3, commands: [v3Cmd] }), upgradeBlocked: recovery })
  render(<App />)
  await screen.findByText(recovery.message)
  expect(screen.getByText(recovery.backupPaths[0])).toBeInTheDocument()
  /* r1-I2：标记里的 reportPath 未核验——详情不显示、按钮不出现 */
  expect(screen.queryByText(recovery.reportPath)).toBeNull()
  expect(screen.queryByRole('button', { name: '打开升级报告' })).toBeNull()
  expect(screen.getByText('诊断报告')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '备份并升级' })).toBeNull()
  expect(screen.queryByRole('button', { name: /手动升级/ })).toBeNull()
  expect(screen.queryByText(/只需执行最后一条命令/)).toBeNull()
  expect(calls).not.toContain('app.upgradeDatabase')
})

test('I1 本次返回不可重试结果后隐藏按钮和手动升级，保留 v1 备份', async () => {
  mountApi(migrationStatus({ found: 1, expected: 3, commands: [v3Cmd] }), async () => ({
    ...failureV1, failedStep: '1→2', completedVersion: 1, blocked: recovery,
  }))
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: '备份并升级' }))
  await screen.findByText(recovery.message)
  expect(screen.queryByRole('button', { name: '备份并升级' })).toBeNull()
  expect(screen.queryByRole('button', { name: /手动升级/ })).toBeNull()
  expect(screen.getByText(recovery.backupPaths[0])).toBeInTheDocument()
})

test('S1 关闭或退出被拦时，拒开页显示升级稍候提示', async () => {
  mountApi(migrationStatus({ found: 2, expected: 3, commands: [v3Cmd] }))
  render(<App />)
  await screen.findByRole('button', { name: '备份并升级' })
  /* 订阅在 StartupFailureScreen 的 effect 里注册；按钮出现只说明这一帧 DOM 已提交，
   * 不保证被动 effect 已跑（全量并发时调度器可能排到后面的宏任务）。
   * 先等订阅真的注册再推提示——否则 notice 还是 undefined，可选调用会把这条提示静默丢掉。 */
  await waitFor(() => expect(notice).toBeTypeOf('function'))
  act(() => { notice!('正在升级，请稍候') })
  expect(await screen.findByRole('status')).toHaveTextContent('正在升级，请稍候')
})

test('S4 库已是本版的成功结果显示原文，等待同一重启', async () => {
  mountApi(migrationStatus({ found: 2, expected: 3, commands: [v3Cmd] }), async () => ({
    ...failure, ok: true, schemaVersion: 3, completedVersion: 3, failedStep: null,
    message: '数据库已是本版，正在重新打开…',
  }))
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: '备份并升级' }))
  /* 成功态：标题换「升级完成」，实况原文照常在说明行，等同一重启 */
  expect(await screen.findByRole('heading', { name: '升级完成' })).toBeInTheDocument()
  expect(screen.getByText('数据库已是本版，正在重新打开…')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '备份并升级' })).toBeNull()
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
  await screen.findByText('数据文件无法打开')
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
  await screen.findByText('数据文件无法打开')
  expect(container.querySelector('.startup-cmd')).toBeNull()
  expect(screen.queryByRole('button', { name: '复制命令' })).toBeNull()
  expect(screen.queryByText('需要升级数据')).toBeNull()
  expect(screen.queryByRole('button', { name: '备份并升级' })).toBeNull()
})


test.each([3600000, -3600000])('r1-I1 页面以实际后端门槛为准，墙钟跳变 %s 后出现按钮即可退出', async jump => {
  let finish!: (value: unknown) => void
  let elapsed = 0
  const guard = createUpgradeExitGuard(vi.fn(), () => elapsed), quit = vi.fn()
  mountApi(migrationStatus({ found: 2, expected: 3, commands: [v3Cmd] }),
    () => guard.run(() => new Promise(resolve => { finish = resolve })),
    { available: () => (guard as typeof guard & { canForceQuit?: () => boolean }).canForceQuit?.() ?? false,
      quit: () => guard.forceQuit(quit) })
  render(<App />)
  const button = await screen.findByRole('button', { name: '备份并升级' })
  vi.useFakeTimers()
  fireEvent.click(button)
  expect(screen.getByRole('button', { name: '退出' })).toBeDisabled()
  vi.setSystemTime(Date.now() + jump)
  await act(async () => vi.advanceTimersByTime(10 * 60 * 1000 + 1))
  expect(screen.queryByRole('button', { name: '强制退出' })).toBeNull()
  elapsed = 10 * 60 * 1000
  await act(async () => vi.advanceTimersByTime(1000))
  expect(screen.queryByRole('button', { name: '强制退出' })).toBeNull()
  elapsed++
  await act(async () => vi.advanceTimersByTime(1000))
  expect(screen.getByText(/未提交的升级步骤会回滚，已完成的步骤会保留/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '强制退出' }))
  expect(calls.filter(method => method === 'app.forceQuitUpgrade')).toHaveLength(1)
  expect(quit).toHaveBeenCalledTimes(1)
  expect(calls).toContain('app.canForceQuitUpgrade')
  await act(async () => { finish(failure) })
  expect(screen.queryByRole('button', { name: '强制退出' })).toBeNull()
})

test('r1-I2 页面显示真实 v2→v4 后最终报告 ENOSPC：已提交、没有自动重启', async () => {
  const probe = JSON.parse(execFileSync(process.execPath, ['build/test-final-report-probe.mjs'],
    { encoding: 'utf8', timeout: 30000, windowsHide: true }))
  mountApi(migrationStatus({ found: 2, expected: 3, commands: [v3Cmd] }),
    async () => probe.result)
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: '备份并升级' }))
  /* 报告没写完：卡片换成对应状态，如实说明已升级但报告没保存、没有自动重启 */
  expect(await screen.findByRole('heading', { name: '升级报告没有写完' })).toBeInTheDocument()
  expect(screen.getByText(/升级已完成，但报告没能保存。没有自动重启/)).toBeInTheDocument()
  expect(screen.getByText(/升级已完成，但报告没能保存。没有自动重启/)).not.toHaveTextContent('正在重新打开')
  expect(probe.database).toEqual({ version: 6, text: '保留事项' })
  expect(probe.relaunch).toBe(0)
  expect(probe.quit).toBe(0)
  expect(screen.getByRole('button', { name: '退出' })).toBeEnabled()
})

test('B2 10 分钟内结束或成功等待重启，不出现强制退出', async () => {
  mountApi(migrationStatus({ found: 2, expected: 3, commands: [v3Cmd] }), async () => ({ ...failure, ok: true, message: '升级完成' }))
  render(<App />)
  const button = await screen.findByRole('button', { name: '备份并升级' })
  vi.useFakeTimers()
  await act(async () => fireEvent.click(button))
  act(() => vi.advanceTimersByTime(10 * 60 * 1000 + 1))
  expect(screen.queryByRole('button', { name: '强制退出' })).toBeNull()
})

test('r1-I1 超时后才成功，撤下强退按钮，等待自动重启', async () => {
  let finish!: (value: unknown) => void
  mountApi(migrationStatus({ found: 2, expected: 3, commands: [v3Cmd] }),
    () => new Promise(resolve => { finish = resolve }), { available: () => true, quit: vi.fn() })
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: '备份并升级' }))
  await screen.findByRole('button', { name: '强制退出' })
  await act(async () => { finish({ ...failure, ok: true, message: '升级完成，正在重新打开…' }) })
  /* 成功态换成「升级完成」卡片，强退按钮撤下，等待自动重启 */
  expect(await screen.findByRole('heading', { name: '升级完成' })).toBeInTheDocument()
  expect(screen.getByText('升级完成，正在重新打开…')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '强制退出' })).toBeNull()
})

test.each([
  ['本次升级已提交但未通过核验，已停止继续升级。请从备份恢复，或打开诊断报告查看详情。', 2],
  ['本次升级已提交，但后续处理出现异常，已停止继续升级。请保留数据和报告，重新打开闪记确认当前版本。', 3],
])('B3 当前会话阻止文案及结果第一行如实显示：%s', async (message, version) => {
  const first = `升级未完成，数据库当前为第 ${version} 版。`
  mountApi(migrationStatus({ found: 1, expected: 3, commands: [v3Cmd] }), async () => ({
    ...failure, message: first + '\n服务原始原因', blocked: { message, schemaVersion: version, backupPaths: [], reportPath: null },
  }))
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: '备份并升级' }))
  expect(await screen.findByText(message)).toBeInTheDocument()
  expect(screen.getByText(first)).toBeInTheDocument()
  expect(screen.queryByText(/上次升级/)).toBeNull()
  if (version === 3) expect(screen.queryByText(/未通过核验/)).toBeNull()
})

/* ── 四象限 v4：第 3 版旧库也走「备份并升级」，3→4 失败按同一口径说明 ── */
const v4Cmd = `npm run db:migrate:v4 -- "${DB}" "${DB}.before-v4.db"`

test('v4 schema 3 拒开：主按钮可升级；原本 v3 的 3→4 失败说「仍为第 3 版，数据未改动」并给 v4 命令', async () => {
  const fromV3 = { ...failure, schemaVersion: 3, completedVersion: 3, failedStep: '3→4',
    message: '升级未完成，数据库仍为第 3 版，数据未改动；可再次点按钮重试。\n注入第三步故障', backupPaths: [DB + '.before-v4.db'] }
  mountApi(migrationStatus({ found: 3, expected: 4, commands: [v4Cmd] }), async () => fromV3)
  const { container } = render(<App />)
  await screen.findByText('需要升级数据')
  expect(screen.getByText('数据版本 3，需要 4', { exact: false })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '备份并升级' }))
  expect(await screen.findByText('升级未完成，数据库仍为第 3 版，数据未改动；可再次点按钮重试。')).toBeInTheDocument()
  expect(screen.getByText(DB + '.before-v4.db')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: /手动升级/ }))
  expect(container.querySelector('.startup-cmd')!.textContent).toBe(v4Cmd)
})

test('v4 原本 v2 升到第 3 版后 3→4 失败：说「已升到第 3 版」，可继续', async () => {
  const fromV2 = { ...failure, schemaVersion: 3, completedVersion: 3, failedStep: '3→4',
    message: '已升到第 3 版，第 3→4 步失败；库仍为第 3 版，可用命令或再次点按钮继续。\n注入',
    backupPaths: [DB + '.before-v3.db', DB + '.before-v4.db'] }
  mountApi(migrationStatus({ found: 2, expected: 4, commands: [v3Cmd, v4Cmd] }), async () => fromV2)
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: '备份并升级' }))
  expect(await screen.findByText('已升到第 3 版，第 3→4 步失败；库仍为第 3 版，可用命令或再次点按钮继续。')).toBeInTheDocument()
  for (const path of fromV2.backupPaths) expect(screen.getByText(path)).toBeInTheDocument()
})
