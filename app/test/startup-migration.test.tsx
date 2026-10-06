/* 拒开页：版本错误要渲染专门说明 + 可复制的迁移命令；其他失败仍是通用文案。 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import App from '../src/App'

const DB = 'D:\\u\\data.db'
const migrationStatus = (migration: unknown) => ({
  ok: false, code: 'DB_OPEN_FAILED',
  summary: '无法打开本地数据库，业务功能已停用；请保留当前数据并查看诊断报告。',
  dbPath: DB, reportPath: 'D:\\u\\startup-check.json', migration,
})

let calls: string[] = []
function mountApi(status: unknown) {
  calls = []
  window.api = {
    request: async (method: string) => {
      calls.push(method)
      if (method === 'app.startupStatus') return { ok: true as const, value: status }
      if (method === 'app.getUiState') return { ok: true as const, value: { prefs: {}, warning: null } }
      if (method === 'app.copyMigrationCommand') return { ok: true as const, value: { copied: true } }
      return { ok: true as const, value: {} }
    },
    subscribe: () => () => {},
    onFocusItem: () => () => {},
    onQuickAdd: () => () => {},
  }
}
afterEach(() => { delete window.api })

const v3Cmd = `npm run db:migrate:v3 -- "${DB}" "${DB}.before-v3.db"`

test('schema 2 拒开：专门说明 + 完整命令等宽块 + 复制按钮', async () => {
  mountApi(migrationStatus({ found: 2, expected: 3, commands: [v3Cmd] }))
  const { container } = render(<App />)
  await screen.findByText(/数据库是旧版本/)
  expect(screen.getByText(/本版不会自动升级，数据没有被改动/)).toBeInTheDocument()
  /* 步骤：完全退出 → 在项目目录运行 → 再打开 */
  expect(screen.getByText(/完全退出闪记/)).toBeInTheDocument()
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

test('schema 1 拒开：三条命令全部列出', async () => {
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
  const cmd = container.querySelector('.startup-cmd')!
  expect(cmd.textContent).toContain(`npm run db:migrate -- "${DB}" --dry-run`)
  expect(cmd.textContent).toContain(`npm run db:migrate -- "${DB}"`)
  expect(cmd.textContent).toContain(v3Cmd)
})

test('比本版新：说明换版本原因，没有命令块也没有复制按钮', async () => {
  mountApi(migrationStatus({ found: 9, expected: 3, commands: [] }))
  const { container } = render(<App />)
  await screen.findByText(/比本版程序新|更新版本/)
  expect(container.querySelector('.startup-cmd')).toBeNull()
  expect(screen.queryByRole('button', { name: '复制命令' })).toBeNull()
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
})
