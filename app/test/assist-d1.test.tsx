/* AI 写入信封与撤销：保留原有 6 条回归用例。 */
import { act } from '@testing-library/react'
import { beforeEach, describe, expect, test } from 'vitest'
import type { AppClient } from '@core/client.ts'
import type { ToastFn } from '../src/lib/toast'
interface Call { method: string; params: Record<string, unknown> }
let calls: Call[] = []
let undoResult: unknown = { undone: 1, skipped: [] }
let batchResult: unknown = { done: ['x'], failed: [] }
const client: AppClient = {
  request: async () => { throw new Error('本测试不读取模型服务') },
  mutate: async <T,>(method: string, params?: unknown): Promise<T> => {
    calls.push({ method, params: (params ?? {}) as Record<string, unknown> })
    if (method === 'ai.undo') return undoResult as T
    if (method === 'items.batch') return batchResult as T
    return { ok: true } as T
  },
  subscribe: () => () => {}, invalidate: () => {},
}
const toasts: { text: string; sub?: string; undo?: () => void }[] = []
const toast: ToastFn = (text, opts) => { toasts.push({ text, sub: opts?.sub, undo: opts?.undo }) }
beforeEach(() => {
  calls = []; toasts.length = 0
  undoResult = { undone: 1, skipped: [] }
  batchResult = { done: ['x'], failed: [] }
})

describe('aiWrite（信封与撤销）', () => {
  const run = async (label: string) => {
    const { aiWrite } = await import('../src/lib/ai-write')
    await aiWrite(client, { provider: 'P', model: 'M' },
      'items.batch', { ids: ['x'], op: 'myDay' }, label, '标题甲', toast)
  }

  test('写方法带 __ai 信封：opId/provider/model；每次一个新 opId', async () => {
    await run('加到今天')
    await run('加到今天')
    const writes = calls.filter(c => c.method === 'items.batch')
    expect(writes).toHaveLength(2)
    const e0 = writes[0]!.params['__ai'] as { opId: string; provider: string; model: string }
    const e1 = writes[1]!.params['__ai'] as { opId: string }
    expect(e0.provider).toBe('P')
    expect(e0.model).toBe('M')
    expect(e0.opId).toMatch(/^[0-9a-f-]{36}$/)
    expect(e1.opId).not.toBe(e0.opId)
    expect(writes[0]!.params['ids']).toEqual(['x'])
    expect(writes[0]!.params['op']).toBe('myDay')
  })

  test('成功后 toast 带副文案「按 AI 建议」和「撤销」；撤销调 ai.undo({opId})', async () => {
    await run('标为重要')
    expect(toasts[0]!.text).toBe('已标为重要：标题甲')
    expect(toasts[0]!.sub).toBe('按 AI 建议')
    const env = (calls.find(c => c.method === 'items.batch')!.params['__ai'] as { opId: string })
    await act(async () => { toasts[0]!.undo!() })
    const undos = calls.filter(c => c.method === 'ai.undo')
    expect(undos).toHaveLength(1)
    expect(undos[0]!.params).toEqual({ opId: env.opId })
    expect(toasts.some(t => t.text === '已撤销')).toBe(true)
  })

  test('部分撤销：「已撤销 N 处；M 处已经被改过，没动」（D-6）', async () => {
    undoResult = { undone: 1, skipped: [{ id: 'x' }, { id: 'y' }] }
    await run('加到今天')
    await act(async () => { toasts[0]!.undo!() })
    expect(toasts.some(t => t.text === '已撤销 1 处；2 处已经被改过，没动')).toBe(true)
  })

  test('全部跳过：「已经被改过，没动」（D-6）', async () => {
    undoResult = { undone: 0, skipped: [{ id: 'x' }] }
    await run('加到今天')
    await act(async () => { toasts[0]!.undo!() })
    expect(toasts.some(t => t.text === '已经被改过，没动')).toBe(true)
  })

  test('batch 回 failed：不装成功，toast 写明未处理几条（M-2）', async () => {
    batchResult = { done: [], failed: [{ id: 'x', code: 'NOT_FOUND' }] }
    await run('加到今天')
    expect(toasts[0]!.text).toContain('未处理：')
    /* 定稿中文原因正向断言：码要翻成「事项已经不在了」，不是只去掉了英文码 */
    expect(toasts[0]!.text).toContain('事项已经不在了')
    expect(toasts[0]!.text).not.toContain('NOT_FOUND')
    expect(toasts[0]!.undo).toBeUndefined()
  })

  test('写失败：错误 toast，不出撤销', async () => {
    const bad: AppClient = { ...client, mutate: async () => { throw new Error('nope') } }
    const { aiWrite } = await import('../src/lib/ai-write')
    const ok = await aiWrite(bad, { provider: 'P', model: 'M' },
      'items.patch', { id: 'x', priority: 'high' }, '标为重要', '标题甲', toast)
    expect(ok).toBe(false)
    expect(toasts[0]!.text).toBe('标为重要没能完成')
    expect(toasts[0]!.undo).toBeUndefined()
  })
})
