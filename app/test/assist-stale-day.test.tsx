/* 1.4.5 C：旁注在「day ≠ today()」时不许发 AI 请求
 *
 * 原病的链：day ≠ today() → 回包被 live() 整包丢 → finally 删 attempted →
 * 状态回 none → 自动发起 effect 再发 → 无限循环，每一圈都是一次真实 AI 请求
 * （太平洋时区抽查时 assist-d1 整文件挂死同源；本地零点前后 App 的 day
 * 还没刷新同构）。修复 = 发起方与 effect 两头都把「槽日不是本机业务日」拦下。
 *
 * 不依赖真实时区：setToday 直接钉本机业务日，day 属性传别的日子。
 */

import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { mydayGlossState, quadAssistState, requestMydayFirst, requestQuadCheckup, resetAssistMemory, subscribeAssist } from '../src/lib/assist'
import { addDays, setToday } from '../src/lib/date'
import type { AppClient } from '@core/client.ts'

import type { MyDayFirstResult, QuadCheckupResult } from '@core/service/assist.ts'

const DAY = '2026-02-02'
const NEXT = addDays(DAY, 1)
const YESTERDAY = addDays(DAY, -1)

interface Call { method: string; params: Record<string, unknown> }
let calls: Call[] = []
let mydayDelay: Promise<void> | null = null
let quadDelay: Promise<void> | null = null
let mydayResult: MyDayFirstResult = { ok: true, provider: 'P', model: 'M', first: [], addToday: [] }
let quadResult: QuadCheckupResult = { ok: true, provider: 'P', model: 'M', suggestions: [] }
let subscribers: (() => void)[] = []

const client: AppClient = {
  request: async <T,>(method: string, params?: unknown): Promise<T> => {
    calls.push({ method, params: (params ?? {}) as Record<string, unknown> })
    if (method === 'assist.available') return { fast: true, deep: true } as T
    if (method === 'assist.myDayFirst') {
      if (mydayDelay) await mydayDelay
      return mydayResult as T
    }
    if (method === 'assist.quadCheckup') {
      if (quadDelay) await quadDelay
      return quadResult as T
    }
    throw new Error(method)
  },
  mutate: async <T,>(method: string, params?: unknown): Promise<T> => {
    calls.push({ method, params: (params ?? {}) as Record<string, unknown> })
    return { ok: true } as T
  },
  subscribe: cb => { subscribers.push(cb); return () => { subscribers = subscribers.filter(x => x !== cb) } },
  invalidate: () => {},
}

const aiCalls = (m: string) => calls.filter(c => c.method === m)

beforeEach(() => {
  calls = []
  subscribers = []
  mydayDelay = null
  quadDelay = null
  mydayResult = { ok: true, provider: 'P', model: 'M', first: [], addToday: [] }
  quadResult = { ok: true, provider: 'P', model: 'M', suggestions: [] }
  setToday(DAY)
  resetAssistMemory()
})

afterEach(() => {
  setToday(null)
})

describe('day ≠ today()：一次都不发', () => {

  test('requestMydayFirst 直接调（含手动重试路径）：旧日不登记 attempted、不发、不 notify', async () => {
    let notified = 0
    const un = subscribeAssist(() => { notified++ })
    await requestMydayFirst(client, YESTERDAY, 'work', ['a', 'b', 'c'])
    await requestMydayFirst(client, NEXT, 'work', ['a', 'b', 'c'])
    un()
    expect(aiCalls('assist.myDayFirst')).toHaveLength(0)
    expect(notified).toBe(0)
    /* attempted 没登记：状态如实停在 none，不欠一笔「试过」的账 */
    expect(mydayGlossState(YESTERDAY, 'work', ['a', 'b', 'c']).kind).toBe('none')
    expect(mydayGlossState(NEXT, 'work', ['a', 'b', 'c']).kind).toBe('none')
  })

  test('requestQuadCheckup：旧日普通发起与 force「重新检查」都不发', async () => {
    await requestQuadCheckup(client, YESTERDAY, 'work', ['a', 'b'])
    await requestQuadCheckup(client, YESTERDAY, 'work', ['a', 'b'], true)
    expect(aiCalls('assist.quadCheckup')).toHaveLength(0)
    expect(quadAssistState(YESTERDAY, 'work', ['a', 'b']).kind).toBe('none')
  })
})

describe('在途跨零点', () => {

  test('四象限同一条链：在途跨零点被丢后，旧 day 槽不再发', async () => {
    let release!: () => void
    quadDelay = new Promise(r => { release = r })
    const pending = requestQuadCheckup(client, DAY, 'work', ['a', 'b'])
    expect(aiCalls('assist.quadCheckup')).toHaveLength(1)
    setToday(NEXT)
    release()
    await pending
    /* 回包被丢、槽位无缓存：回到 none——但同一天旧 key 绝不能再发 */
    expect(quadAssistState(DAY, 'work', ['a', 'b']).kind).toBe('none')
    await requestQuadCheckup(client, DAY, 'work', ['a', 'b'])
    await requestQuadCheckup(client, DAY, 'work', ['a', 'b'], true)
    expect(aiCalls('assist.quadCheckup')).toHaveLength(1)
    /* 新 today 的槽照常能发 */
    await requestQuadCheckup(client, NEXT, 'work', ['a', 'b'])
    expect(aiCalls('assist.quadCheckup')).toHaveLength(2)
  })
})
