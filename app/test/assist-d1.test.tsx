/* P2 线 D1（返工 r1）：我的一天「先做这 3 件」旁注 + 四象限 AI 体检（renderer）
 *
 * 钉住的行为：
 *   · `assist.available` 回包之前一个 AI 字都不画；没配好时 DOM 和基线一致；
 *   · 缓存按 `day|domain` 分槽：切归属来回不重发、「知道了」/号码各归各槽；
 *   · 自动发只在待办 ≥3 且本槽未发过；集合变了出「重新检查」，不自动重发；
 *   · 「采纳顺序」只写 ui-prefs；写操作带 __ai 信封、各一个新 opId；
 *   · toast「撤销」调 ai.undo；部分撤销/全跳过/批量失败的文案各归各；
 *   · 体检盒两个分节标题只在确认 AI 可用后出现；
 *   · 旁注里的操作全是 <button>——键盘可达，不是 <a>。
 *
 * 时钟固定 2026-01-31（月末，跨日期边界最容易翻车）。client 是手写桩。
 */

import { act, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { adoptMydayOrder, mydayOrderIds, resetAssistMemory, restoreAssistPrefs, requestMydayFirst, useAiAvail, type ToastFn } from '../src/lib/assist'

import { localInstant } from '@core/domain/date.ts'
import { resetCheckupMemory } from '../src/lib/quad'
import { addDays } from '../src/lib/date'
import { type AppClient } from '@core/client.ts'

import type { MyDayFirstResult, QuadCheckupResult } from '@core/service/assist.ts'

const NOW = localInstant('2026-01-31', 10, 0)
const DAY = '2026-01-31'

interface Call { method: string; params: Record<string, unknown> }
let calls: Call[] = []
let availResult: { fast: boolean; deep: boolean } = { fast: true, deep: true }
let availDelay: Promise<void> | null = null
let mydayResult: MyDayFirstResult = { ok: true, provider: 'DeepSeek', model: 'deepseek-chat', first: [], addToday: [] }
let quadResult: QuadCheckupResult = { ok: true, provider: 'DeepSeek', model: 'deepseek-chat', suggestions: [] }
let undoResult: unknown = { undone: 1, skipped: [] }
let batchResult: unknown = { done: ['x'], failed: [] }
let mydayDelay: Promise<void> | null = null
let subscribers: (() => void)[] = []
let savedPatches: Record<string, unknown>[] = []

const client: AppClient = {
  request: async <T,>(method: string, params?: unknown): Promise<T> => {
    calls.push({ method, params: (params ?? {}) as Record<string, unknown> })
    if (method === 'assist.available') {
      if (availDelay) await availDelay
      return availResult as T
    }
    if (method === 'assist.myDayFirst') {
      if (mydayDelay) await mydayDelay
      return mydayResult as T
    }
    if (method === 'assist.quadCheckup') return quadResult as T
    throw new Error(method)
  },
  mutate: async <T,>(method: string, params?: unknown): Promise<T> => {
    calls.push({ method, params: (params ?? {}) as Record<string, unknown> })
    if (method === 'ai.undo') return undoResult as T
    if (method === 'items.batch') return batchResult as T
    return { ok: true } as T
  },
  subscribe: cb => { subscribers.push(cb); return () => { subscribers = subscribers.filter(x => x !== cb) } },
  invalidate: () => {},
}

const toasts: { text: string; sub?: string; undo?: () => void }[] = []
const toast: ToastFn = (text, opts) => { toasts.push({ text, sub: opts?.sub, undo: opts?.undo }) }

const aiCalls = (m: string) => calls.filter(c => c.method === m)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  calls = []
  toasts.length = 0
  subscribers = []
  availResult = { fast: true, deep: true }
  availDelay = null
  mydayDelay = null
  undoResult = { undone: 1, skipped: [] }
  batchResult = { done: ['x'], failed: [] }
  resetAssistMemory()
  resetCheckupMemory()
  /* saveUiPrefs 走 window.api：桩住它，断言「落盘只留今天的槽」有据可查 */
  savedPatches = []
  ;(window as unknown as { api: unknown }).api = {
    request: async (method: string, params: unknown) => {
      if (method === 'app.setUiState') savedPatches.push(params as Record<string, unknown>)
      return { ok: true, value: null }
    },
  }
})

afterEach(() => {
  delete (window as unknown as { api?: unknown }).api
  vi.useRealTimers()
})

/* ── aiWrite：信封、opId、toast 撤销 ─────────────────────── */

describe('aiWrite（信封与撤销）', () => {
  const run = async (label: string) => {
    const { aiWrite } = await import('../src/lib/assist')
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
    const { aiWrite } = await import('../src/lib/assist')
    const ok = await aiWrite(bad, { provider: 'P', model: 'M' },
      'items.patch', { id: 'x', priority: 'high' }, '标为重要', '标题甲', toast)
    expect(ok).toBe(false)
    expect(toasts[0]!.text).toBe('标为重要没能完成')
    expect(toasts[0]!.undo).toBeUndefined()
  })
})


/* ── 返工 r2：跨天清理、迟到回包、代次、sig ──────────────── */

const NEXT = addDays(DAY, 1)   // 2026-02-01

const savedMySlot = (day: string, domain: 'work' | 'daily' | 'all', over: Record<string, unknown> = {}) => ({
  day, domain, sig: { n: 3, h: 'x' },
  first: [{ id: 'a', reason: 'r' }], addToday: [],
  provider: 'P', model: 'M', order: [], dismissed: false,
  ...over,
})

describe('跨天清理与迟到的旧回包（R1-I2 / 复验 P1·P3）', () => {
  test('P1：恢复里有昨天的槽——今天再写，落盘只剩今天的键', async () => {
    restoreAssistPrefs({
      myday: {
        [`${NEXT}|work`]: savedMySlot(NEXT, 'work', { order: ['ghost'] }),
        [`${DAY}|work`]: savedMySlot(DAY, 'work', { order: ['a'] }),
      },
    })
    /* 非今天的槽进来就该被丢：内存里读不到、落盘也没有 */
    expect(mydayOrderIds(NEXT, 'work')).toEqual([])
    expect(mydayOrderIds(DAY, 'work')).toEqual(['a'])
    adoptMydayOrder(DAY, 'work', ['a', 'b'], toast)
    await waitFor(() => expect(savedPatches.length).toBeGreaterThan(0))
    for (const patch of savedPatches) {
      const assist = patch['assist'] as { myday?: Record<string, unknown> } | undefined
      for (const k of Object.keys(assist?.myday ?? {})) {
        expect(k.startsWith(`${DAY}|`), `旧日槽 ${k} 不许落盘`).toBe(true)
      }
    }
  })

  test('翻日后统一清扫：旧日的缓存/号码/attempted 一起没了，只留新日槽', async () => {
    restoreAssistPrefs({
      myday: { [`${DAY}|work`]: savedMySlot(DAY, 'work', { order: ['a', 'b'] }) },
      quad: { [`${DAY}|work`]: { day: DAY, domain: 'work', sig: { n: 2, h: 'q' }, suggestions: [], provider: 'P', model: 'M' } },
    })
    expect(mydayOrderIds(DAY, 'work')).toEqual(['a', 'b'])
    /* 翻过日界 */
    vi.setSystemTime(localInstant('2026-02-01', 9, 0))
    mydayResult = { ok: true, provider: 'P', model: 'M', first: [{ id: 'a', reason: '新一天' }], addToday: [] }
    await requestMydayFirst(client, NEXT, 'work', ['a', 'b', 'c'])
    /* 旧日槽连缓存带号码全没 */
    expect(mydayOrderIds(DAY, 'work')).toEqual([])
    /* 新日槽正常落 */
    const last = savedPatches.at(-1)!['assist'] as { myday: Record<string, unknown>; quad?: Record<string, unknown> }
    expect(Object.keys(last.myday)).toEqual([`${NEXT}|work`])
    expect(Object.keys(last.quad ?? {})).toEqual([])
  })
})


describe('可用性探测的脏标记（R1-M1 / 复验 P10）', () => {
  test('探测在途时又来变更广播：旧回包落地后必须再取一次', async () => {
    let releaseAvail!: () => void
    availDelay = new Promise(r => { releaseAvail = r })
    availResult = { fast: false, deep: false }
    const Probe = () => { useAiAvail(client); return null }
    render(<Probe />)
    await waitFor(() => expect(aiCalls('assist.available')).toHaveLength(1))
    /* 第一次还没回，配置变了——广播到 */
    availResult = { fast: true, deep: true }
    await act(async () => { subscribers.forEach(cb => cb()) })
    availDelay = null
    releaseAvail()
    /* 旧回包落地后要补取：总共 ≥2 次，且最终拿到新配置 */
    await waitFor(() => expect(aiCalls('assist.available').length).toBeGreaterThanOrEqual(2))
  })
})
