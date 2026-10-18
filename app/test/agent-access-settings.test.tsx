import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import type { AppClient } from '@core/client.ts'
import type { AgentAccessStatus } from '@core/agent/types.ts'
import type { MemoryRecent } from '@core/agent/memory-types.ts'
import { AgentAccessSection } from '../src/components/settings/AgentAccessSection'
import { inDayDone } from '../src/lib/item'
import type { Item } from '../src/types'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const off: AgentAccessStatus = { enabled: false, running: false, port: null, lastError: null, lastAccess: null, todayCalls: 0, logs: [] }

function mockClient() {
  let state = { ...off }
  let subscriber: (() => void) | undefined
  const unsubscribe = vi.fn()
  const request = vi.fn(async (method: string, params?: unknown) => {
    if (method === 'agentAccess.memoryRecent') return { lines: [], errors: [], changes: [] }
    if (method === 'agentAccess.connectionConfig') return { claudeCode: "claude mcp add --scope user --env ELECTRON_RUN_AS_NODE=1 --transport stdio shanji '--' electron.exe shanji-mcp.mjs --dev", codex: '[mcp_servers.shanji]\ncommand = "electron.exe"\nargs = ["shanji-mcp.mjs", "--dev"]\nenv = { ELECTRON_RUN_AS_NODE = "1" }' }
    if (method === 'agentAccess.configure') state = { ...state, enabled: (params as { enabled: boolean }).enabled, running: (params as { enabled: boolean }).enabled, port: 3210 }
    return { ...state }
  })
  const client = { request, subscribe: (cb: () => void) => { subscriber = cb; cb(); return unsubscribe } } as unknown as AppClient
  return { client, request, unsubscribe, push: (patch: Partial<AgentAccessStatus>) => { state = { ...state, ...patch }; subscriber?.() } }
}

test('默认关闭，可复制配置，说明含轮换和即时断开；开启后按主进程状态显示', async () => {
  const h = mockClient()
  render(<AgentAccessSection client={h.client} />)
  const toggle = screen.getByRole('switch', { name: '允许本机 AI 工具读写闪记' })
  await waitFor(() => expect(toggle).toBeEnabled())
  expect(toggle).toHaveAttribute('aria-checked', 'false')
  expect(screen.getByText('默认关闭。可读写，不能删除。')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '复制接入配置' })).toBeEnabled()
  expect(screen.getByText(/每次打开开关或重启闪记都会换新口令/)).toBeInTheDocument()
  fireEvent.click(toggle)
  await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
  expect(h.request).toHaveBeenCalledWith('agentAccess.configure', { enabled: true })
  expect(screen.getByText('运行中')).toBeInTheDocument(); expect(screen.getByText('3210')).toBeInTheDocument()
  act(() => h.push({ todayCalls: 8, lastAccess: { atMs: Date.now(), method: 'overview', actor: { client: 'paseo-plugin' }, durationMs: 1, code: 'OK' } }))
  await waitFor(() => expect(screen.getByText(/paseo-plugin/)).toBeInTheDocument())
  expect(screen.getByText('8')).toBeInTheDocument()
  fireEvent.click(toggle)
  await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'))
})

test('接入配置展示主进程生成的两段文本，支持分别复制且不修改客户端配置', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  const h = mockClient(); render(<AgentAccessSection client={h.client} />)
  fireEvent.click(screen.getByRole('button', { name: '复制接入配置' }))
  await waitFor(() => expect((screen.getByLabelText('Codex 配置') as HTMLTextAreaElement).value).toContain('[mcp_servers.shanji]'))
  expect((screen.getByLabelText('Claude Code 命令') as HTMLTextAreaElement).value).toContain('ELECTRON_RUN_AS_NODE=1')
  expect(screen.getByText('复制后粘贴到对应工具里；闪记不会自动改它们的配置。')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '复制 Codex 配置' }))
  await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining('[mcp_servers.shanji]')))
  expect(h.request).toHaveBeenCalledWith('agentAccess.connectionConfig')
  writeText.mockRejectedValueOnce(new Error('拒绝'))
  fireEvent.click(screen.getByRole('button', { name: '复制 Claude Code 命令' }))
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('未能复制'))
})

test('远程页禁用开关；订阅卸载清理，读取失败明确提示', async () => {
  const view = render(<AgentAccessSection client={null} />)
  expect(screen.getByRole('switch')).toBeDisabled()
  const h = mockClient()
  view.rerender(<AgentAccessSection client={h.client} />)
  await waitFor(() => expect(screen.getByRole('switch')).toBeEnabled())
  view.unmount(); expect(h.unsubscribe).toHaveBeenCalledOnce()
  const broken = { ...h.client, request: vi.fn().mockRejectedValue(new Error('unavailable')) }
  render(<AgentAccessSection client={broken} />)
  await screen.findByText('未能读取接入状态，请重试。')
  expect(screen.getByText('未能读取记忆，请检查记忆文件夹后重试。')).toBeInTheDocument()
})

test('开关失败保留已确认状态，显示错误；主进程启动失败显示 lastError', async () => {
  const h = mockClient()
  render(<AgentAccessSection client={h.client} />)
  await waitFor(() => expect(screen.getByRole('switch')).toBeEnabled())
  h.request.mockRejectedValueOnce(new Error('no'))
  fireEvent.click(screen.getByRole('switch'))
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('未能更改接入开关'))
  expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'false')
  act(() => h.push({ enabled: true, running: false, lastError: 'AI 工具接入未能启动或关闭，请重试。' }))
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('未能启动或关闭'))
  expect(screen.getByText('未运行')).toBeInTheDocument()
})

test('完成池使用设置时区，不能随 renderer 系统时区改变', () => {
  vi.stubGlobal('api', { businessZone: () => 'America/Los_Angeles' })
  const item = { type: 'WORK_TASK', status: 'DONE', dueAt: '2026-02-01', statusUpdatedAtMs: Date.parse('2026-02-02T04:00:00Z') } as Item
  expect(inDayDone(item, '2026-02-01')).toBe(true)
  expect(inDayDone(item, '2026-02-02')).toBe(false)
})

test('最近二十次记忆显示时间、调用方、内容和错误文件；可撤销、停用与打开文件夹', async () => {
  const state: MemoryRecent = { lines: [], errors: [{ file: '偏好/坏文件.md', reason: '文件头格式错误，已跳过' }], changes: [{
    at: '2026-10-18T16:30:00+08:00', opId: 'memory-op', actor: { client: 'Codex' }, action: '记住', undone: false,
    memories: [{ id: 'memory-id', type: '偏好', text: '先说结论。', scope: '全部', basis: '明说', source: '会话',
      created: '2026-10-18T16:30:00+08:00', updated: '2026-10-18T16:30:00+08:00', status: '有效', supersededBy: null }],
  }] }
  const h = mockClient()
  h.request.mockImplementation(async (method: string) => {
    if (method === 'agentAccess.memoryRecent') return structuredClone(state) as never
    if (method === 'agentAccess.memoryDeactivate') { state.changes[0]!.memories[0]!.status = '已停用'; return {} as never }
    if (method === 'agentAccess.memoryUndo') { state.changes[0]!.undone = true; return { undone: 1, skipped: [] } as never }
    if (method === 'agentAccess.memoryOpenFolder') return { opened: true } as never
    return off
  })
  render(<AgentAccessSection client={h.client} />)
  await screen.findByText(/偏好\/坏文件.md/)
  expect(screen.getByText(/Codex/)).toHaveTextContent('2026-10-18T16:30:00+08:00')
  fireEvent.click(screen.getByRole('button', { name: '停用：先说结论。' }))
  await screen.findByText('已停用，文件仍然保留。')
  expect(h.request).toHaveBeenCalledWith('agentAccess.memoryDeactivate', { id: 'memory-id' })
  expect(screen.queryByRole('button', { name: '停用：先说结论。' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '撤销：memory-op' }))
  await screen.findByText('已撤销 1 条改动。')
  expect(h.request).toHaveBeenCalledWith('agentAccess.memoryUndo', { opId: 'memory-op' })
  expect(screen.getByRole('button', { name: '撤销：memory-op' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: '打开记忆文件夹' }))
  await screen.findByText('已打开记忆文件夹。')
  expect(h.request).toHaveBeenCalledWith('agentAccess.memoryOpenFolder', {})
})

test('记忆撤销冲突和操作失败明确提示，保留当前内容；远程没有打开文件夹入口权限', async () => {
  const h = mockClient()
  const state = { lines: [], errors: [], changes: [{ at: '2026-10-18T16:30:00+08:00', opId: 'conflict', actor: { client: '测试' }, action: '记住', undone: false, memories: [] }] }
  h.request.mockImplementation(async (method: string) => {
    if (method === 'agentAccess.memoryRecent') return state as never
    if (method === 'agentAccess.memoryUndo') return { undone: 0, skipped: [{ reason: '之后又被修改，已跳过' }] } as never
    if (method === 'agentAccess.memoryOpenFolder') throw new Error('拒绝')
    return off
  })
  render(<AgentAccessSection client={h.client} />)
  fireEvent.click(await screen.findByRole('button', { name: '撤销：conflict' }))
  await screen.findByText(/已撤销 0 条改动。之后又被修改/)
  fireEvent.click(screen.getByRole('button', { name: '打开记忆文件夹' }))
  await screen.findByText(/记忆操作没有完成/)
})
