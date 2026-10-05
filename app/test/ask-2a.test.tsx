import { afterEach, expect, test } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AskPanel } from '../src/capture/ask/AskPanel'
import { ClientError, type AppClient } from '@core/client.ts'
import type { AskResult } from '@core/ask/contracts.ts'
import type { Item } from '@core/types.ts'

afterEach(cleanup)
const item = (patch: Partial<Item> = {}): Item => ({ id: 'a', type: 'WORK_TASK', status: 'OPEN', text: '闭水事项', domain: 'work',
  businessDate: '2026-10-04', createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1, photos: [], tags: [], timeline: [], ...patch })
const result = (patch: Partial<AskResult> = {}): AskResult => ({ mode: 'answer', question: '闭水', expanded: false,
  query: { keywords: ['闭水'], domain: 'work', types: [], status: 'any', dateField: null, from: null, to: null, sort: null },
  answer: '原结论', sources: [{ id: 'a', reason: '依据a' }], items: [item()],
  usage: { count: 1, categories: ['结构字段', '标题'], provider: '假服务', model: 'fake' }, ...patch })
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function setup(response = result(), read: (id: string) => Promise<Item> = async () => item()) {
  const calls: { method: string; params: unknown }[] = []
  let onChange: Parameters<AppClient['subscribe']>[0] | undefined, next = response
  const client: AppClient = {
    request: async (method, params) => {
      calls.push({ method, params })
      if (method === 'ask.run') return next as never
      if (method === 'items.get') return await read((params as { id: string }).id) as never
      throw new Error(`Unexpected request: ${method}`)
    },
    mutate: async (method, params) => {
      calls.push({ method, params })
      if (method === 'items.toggleDone') return { item: item({ status: 'DONE' }) } as never
      throw new Error(`Unexpected mutation: ${method}`)
    },
    subscribe: cb => { onChange = cb; return () => { onChange = undefined } }, invalidate: () => {},
  }
  const clientFor = () => client
  render(<AskPanel clientFor={clientFor} side="work" today="2026-10-04" onOpenItem={() => {}} copyText={async () => {}} />)
  return { calls, broadcast: () => onChange?.('change'), next: (r: AskResult) => { next = r } }
}
async function ask(text = '闭水') {
  const input = screen.getByRole('textbox', { name: '问 AI' })
  fireEvent.change(input, { target: { value: text } }); fireEvent.keyDown(input, { key: 'Enter' })
  await act(async () => {})
}
test('A2U01 N-m1 已完成的过期卡片不toggle，刷新卡片并提示', async () => {
  const s = setup(result(), async () => item({ status: 'DONE', text: '库中已完成标题' })); await ask()
  fireEvent.click(screen.getByRole('button', { name: '完成' })); await act(async () => {})
  expect(s.calls.slice(1)).toEqual([{ method: 'items.get', params: { id: 'a' } }])
  expect(screen.getByRole('status')).toHaveTextContent('这件事已经完成了')
  expect(screen.getByRole('button', { name: '库中已完成标题' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '已完成' })).toBeDisabled()
})
test('A2U02 N-m1 校验返回未完成后才toggle，读取失败不写入', async () => {
  const read = deferred<Item>(), s = setup(result(), () => read.promise); await ask()
  fireEvent.click(screen.getByRole('button', { name: '完成' })); await act(async () => {})
  expect(s.calls.slice(1)).toEqual([{ method: 'items.get', params: { id: 'a' } }])
  await act(async () => read.resolve(item()))
  expect(s.calls.slice(1)).toEqual([{ method: 'items.get', params: { id: 'a' } }, { method: 'items.toggleDone', params: { id: 'a' } }])
  expect(screen.getByRole('status')).toHaveTextContent('已完成')
  cleanup()
  const failed = setup(result(), async () => { throw new ClientError('INTERNAL', '读失败') }); await ask()
  fireEvent.click(screen.getByRole('button', { name: '完成' })); await act(async () => {})
  expect(failed.calls.some(c => c.method === 'items.toggleDone')).toBe(false)
  expect(screen.getByRole('status')).toHaveTextContent('操作失败：')
})
for (const newerFirst of [false, true]) {
  test(`A2U03-${newerFirst} N-m2 两轮广播只采用后发起的结果和错误`, async () => {
    const reads = [deferred<Item>(), deferred<Item>()]; let index = 0
    const s = setup(result(), () => reads[index++]!.promise); await ask()
    await act(async () => { s.broadcast(); s.broadcast() })
    expect(index).toBe(2)
    if (!newerFirst) {
      await act(async () => reads[0]!.resolve(item({ text: '旧标题' })))
      expect(screen.queryByRole('button', { name: '旧标题' })).toBeNull()
      await act(async () => reads[1]!.resolve(item({ text: '新标题' })))
    } else {
      await act(async () => reads[1]!.resolve(item({ text: '新标题' })))
      await act(async () => reads[0]!.resolve(item({ text: '旧标题' })))
    }
    expect(screen.getByRole('button', { name: '新标题' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(s.calls.filter(c => c.method === 'ask.run')).toHaveLength(1)
  })
}
test('A2U03-error N-m2 先返回的旧错误不能显示或阻挡新结果', async () => {
  const reads = [deferred<Item>(), deferred<Item>()]; let index = 0
  const s = setup(result(), () => reads[index++]!.promise); await ask()
  await act(async () => { s.broadcast(); s.broadcast() })
  await act(async () => reads[0]!.reject(new ClientError('INTERNAL', '旧读取失败')))
  expect(screen.queryByRole('alert')).toBeNull()
  await act(async () => reads[1]!.resolve(item({ text: '新标题' })))
  expect(screen.getByRole('button', { name: '新标题' })).toBeInTheDocument()
  expect(screen.queryByRole('alert')).toBeNull()
})
test('A2U04 N-m2 旧广播不能覆盖新提问或本机动作更新', async () => {
  const old = deferred<Item>(), s = setup(result(), () => old.promise); await ask()
  await act(async () => s.broadcast())
  s.next(result({ answer: '新问题结论', items: [item({ text: '新问题标题' })] })); await ask('新问题')
  await act(async () => old.resolve(item({ text: '旧广播标题' })))
  expect(screen.getByText('新问题结论')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '新问题标题' })).toBeInTheDocument()
  cleanup()
  const stale = deferred<Item>(); let index = 0
  const done = setup(result(), () => index++ === 0 ? stale.promise : Promise.resolve(item())); await ask()
  await act(async () => done.broadcast())
  fireEvent.click(screen.getByRole('button', { name: '完成' })); await act(async () => {})
  await act(async () => stale.resolve(item()))
  expect(screen.getByRole('button', { name: '已完成' })).toBeDisabled()
})
test('A2U05 N-m3 全部依据删除但非依据仍在：隐藏结论和复制', async () => {
  const s = setup(result({ items: [item(), item({ id: 'b', text: '非依据事项' })] }), async id => {
    if (id === 'a') throw new ClientError('NOT_FOUND', '事项不存在')
    return item({ id, text: '非依据事项' })
  }); await ask(); await act(async () => s.broadcast())
  expect(screen.getByText('依据的事项已经不在了')).toBeInTheDocument()
  expect(screen.queryByText('原结论')).toBeNull()
  expect(screen.queryByRole('button', { name: '复制' })).toBeNull()
  expect(screen.queryByRole('button', { name: '打开' })).toBeNull()
  expect(s.calls.filter(c => c.method === 'ask.run')).toHaveLength(1)
})
test('A2U06 N-m3 部分依据删除仍显示结论与剩余依据，全部依据删除用专属文案', async () => {
  let allGone = false
  const s = setup(result({ sources: [{ id: 'a', reason: '依据a' }, { id: 'b', reason: '依据b' }], items: [item(), item({ id: 'b' })] }), async id => {
    if (id === 'a' || allGone) throw new ClientError('NOT_FOUND', '事项不存在')
    return item({ id, text: '剩余依据' })
  }); await ask(); await act(async () => s.broadcast())
  expect(screen.getByText('原结论')).toBeInTheDocument()
  expect(screen.getByText('依据b')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '复制' })).toBeInTheDocument()
  allGone = true; await act(async () => s.broadcast())
  expect(screen.getByText('依据的事项已经不在了')).toBeInTheDocument()
  expect(screen.queryByText('原结论')).toBeNull()
  expect(screen.queryByRole('button', { name: '复制' })).toBeNull()
})
