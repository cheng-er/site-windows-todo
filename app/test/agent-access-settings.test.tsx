import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import type { AppClient } from '@core/client.ts'
import type { AgentAccessStatus } from '@core/agent/types.ts'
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
    if (method === 'agentAccess.configure') state = { ...state, enabled: (params as { enabled: boolean }).enabled, running: (params as { enabled: boolean }).enabled, port: 3210 }
    return { ...state }
  })
  const client = { request, subscribe: (cb: () => void) => { subscriber = cb; cb(); return unsubscribe } } as unknown as AppClient
  return { client, request, unsubscribe, push: (patch: Partial<AgentAccessStatus>) => { state = { ...state, ...patch }; subscriber?.() } }
}

test('默认关闭，配置按钮置灰，说明含轮换和即时断开；开启后按主进程状态显示', async () => {
  const h = mockClient()
  render(<AgentAccessSection client={h.client} />)
  const toggle = screen.getByRole('switch', { name: '允许本机 AI 工具读写闪记' })
  await waitFor(() => expect(toggle).toBeEnabled())
  expect(toggle).toHaveAttribute('aria-checked', 'false')
  expect(screen.getByText('默认关闭。可读写，不能删除。')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '复制接入配置' })).toBeDisabled()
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

test('远程页禁用开关；订阅卸载清理，读取失败明确提示', async () => {
  const view = render(<AgentAccessSection client={null} />)
  expect(screen.getByRole('switch')).toBeDisabled()
  const h = mockClient()
  view.rerender(<AgentAccessSection client={h.client} />)
  await waitFor(() => expect(screen.getByRole('switch')).toBeEnabled())
  view.unmount(); expect(h.unsubscribe).toHaveBeenCalledOnce()
  const broken = { ...h.client, request: vi.fn().mockRejectedValue(new Error('unavailable')) }
  render(<AgentAccessSection client={broken} />)
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('未能读取接入状态'))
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
