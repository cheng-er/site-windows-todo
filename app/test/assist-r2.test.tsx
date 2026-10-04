/* P2 线 D1（返工 r2）：App 层的 AI 门控回归
 *
 * 钉住的行为（R1-I1，复验发现只在 MydayGloss 层测不够）：
 *   已有当天「采纳顺序」缓存时——
 *     · assist.available 回包之前：一个 .aino 都不画，也没有取消入口；
 *     · 可用性回 false：同上；
 *     · AI 开着再关掉：号码立刻消失（缓存不删，重开能回来）。
 *
 * 号码和「取消 1 2 3 标记」只在 `aiAvail?.deep === true` 时交给列表。
 */

import { Profiler } from 'react'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { AssistPrefs } from '@core/domain/assist-prefs.ts'
import type { MyDayFirstResult } from '@core/service/assist.ts'
import App from '../src/App'
import { setToday, today } from '../src/lib/date'
import { resetAssistMemory } from '../src/lib/assist'
import { createMockTransport } from '../src/lib/mock-transport'
import type { Item } from '../src/types'

const DAY = '2026-10-02'
const NOON = Date.parse(DAY + 'T12:00:00+08:00')
const item = (id: string, patch: Partial<Item> = {}): Item => ({
  id, type: 'WORK_TASK', status: 'OPEN', text: id, businessDate: DAY, createdBy: 'sj',
  createdAtMs: NOON, updatedAtMs: NOON, statusUpdatedAtMs: NOON,
  domain: 'work', photos: [], tags: [], steps: [], timeline: [], ...patch,
})

let stored: Item[]
let other: ReturnType<typeof createMockTransport>
let broadcasts: ((rev: number) => void)[] = []
let availResult: { fast: boolean; deep: boolean } | Error = { fast: true, deep: true }
let availDelay: Promise<void> | null = null
let availCalls = 0
let startupAssist: AssistPrefs
let pendingMy: Promise<MyDayFirstResult> | null = null
let myCalls = 0
let commits: { domain: string | null | undefined; numbers: [string | null | undefined, string | null][] }[] = []

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOON)
  setToday(DAY)
  resetAssistMemory()          // 可用性/缓存在模块级，跨用例不带着走
  Element.prototype.scrollIntoView = () => {}
  stored = []
  availResult = { fast: true, deep: true }
  availDelay = null
  availCalls = 0
  broadcasts = []
  startupAssist = structuredClone(assistPrefs)
  pendingMy = null
  myCalls = 0
  commits = []
})
afterEach(() => { cleanup(); delete window.api; setToday(null); vi.useRealTimers() })

/* 当天缓存里已有采纳过的顺序：aiOrder 派生自它 */
const assistPrefs: AssistPrefs = {
  myday: {
    [`${DAY}|work`]: {
      day: DAY, domain: 'work', sig: { n: 3, h: 'x' },
      first: [{ id: 't1', reason: 'r' }], addToday: [],
      provider: 'P', model: 'M', order: ['t1', 't2', 't3'], dismissed: false,
    },
  },
}

async function mount() {
  stored = [
    item('t1', { myDayDate: DAY }), item('t2', { myDayDate: DAY }), item('t3', { myDayDate: DAY }),
  ]
  other = createMockTransport({ scenario: 'empty', net: 'instant', today })
  window.api = {
    request: async (method, params) => {
      if (method === 'app.startupStatus') return { ok: true, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
      if (method === 'app.getUiState') return { ok: true, value: { prefs: { page: 'myday', domain: 'work', assist: startupAssist }, warning: null } }
      if (method === 'assist.myDayFirst' && pendingMy) { myCalls++; return { ok: true, value: await pendingMy } }
      if (method === 'app.setUiState') return { ok: true, value: {} }
      if (method === 'assist.available') {
        availCalls++
        if (availDelay) await availDelay
        if (availResult instanceof Error) return { ok: false, code: 'UNKNOWN_METHOD', message: 'x' }
        return { ok: true, value: availResult }
      }
      if (method === 'items.list') return { ok: true, value: [...stored] }
      try { return { ok: true, value: await other.send(method, params) } }
      catch (error) { return { ok: false, code: 'ERR', message: String(error) } }
    },
    subscribe: cb => { broadcasts.push(cb); return other.onChange(cb) },
    onFocusItem: () => () => {}, onQuickAdd: () => () => {},
  }
  render(<Profiler id="app" onRender={() => commits.push({
    domain: document.querySelector('.side-dom button[aria-pressed="true"]')?.getAttribute('title'),
    numbers: [...document.querySelectorAll('.row .aino')].map(e => [
      e.closest('.row')?.getAttribute('data-item-id'), e.textContent,
    ]),
  })}><App /></Profiler>)
  await waitFor(() => expect(document.querySelector('.app-shell')).toBeTruthy())
  await waitFor(() => expect(document.querySelector('.skeleton')).toBeNull())
  /* 列表真的画出来了再断言 */
  await waitFor(() => expect(document.querySelector('.row[data-item-id="t1"]')).toBeTruthy())
}

const ainos = () => document.querySelectorAll('.aino')
const cancelEntry = () => [...document.querySelectorAll('button')]
  .find(b => b.textContent?.includes('取消 1 2 3 标记'))

test('可用性回包之前：缓存里有号码也一个都不画', async () => {
  availDelay = new Promise(() => {})   // 永不回包
  await mount()
  expect(ainos()).toHaveLength(0)
  expect(cancelEntry()).toBeUndefined()
})

test('可用性回 false：缓存里有号码也一个都不画', async () => {
  availResult = { fast: false, deep: false }
  await mount()
  await waitFor(() => expect(availCalls).toBeGreaterThanOrEqual(1))
  /* 回包落地后再看：依然没有 */
  await waitFor(() => expect(document.querySelector('.row[data-item-id="t1"]')).toBeTruthy())
  expect(ainos()).toHaveLength(0)
  expect(cancelEntry()).toBeUndefined()
})

test('开着 → 关掉：号码消失；缓存没删（重开即恢复）', async () => {
  await mount()
  await waitFor(() => expect(ainos().length).toBe(3))
  expect(cancelEntry()).toBeTruthy()
  /* 配好的 AI 被关掉：变更广播触发重取，号码跟着没 */
  availResult = { fast: false, deep: false }
  await act(async () => { broadcasts.forEach(cb => cb(2)) })
  await waitFor(() => expect(ainos()).toHaveLength(0))
  expect(cancelEntry()).toBeUndefined()
  /* 再开回来：缓存还在，号码恢复 */
  availResult = { fast: true, deep: true }
  await act(async () => { broadcasts.forEach(cb => cb(3)) })
  await waitFor(() => expect(ainos().length).toBe(3))
})

test('N5：切归属后的每次 DOM 提交都从当前槽读取号码', async () => {
  const work = startupAssist.myday![`${DAY}|work`]!
  startupAssist.myday![`${DAY}|all`] = { ...structuredClone(work), domain: 'all', order: ['t3', 't2', 't1'] }
  await mount()
  await waitFor(() => expect(ainos()).toHaveLength(3))
  commits = []
  await act(async () => fireEvent.click(document.querySelector('.side-dom button[title="全部"]')!))
  const all = commits.filter(c => c.domain === '全部')
  expect(all.length).toBeGreaterThan(0)
  for (const commit of all) expect(commit.numbers.find(([id]) => id === 't1')?.[1]).toBe('3')
})

test('N6：完整 App 卸载旁注→切归属→再挂载→旧回包到达，当前号码保持', async () => {
  const work = startupAssist.myday![`${DAY}|work`]!
  startupAssist = { myday: { [`${DAY}|all`]: { ...structuredClone(work), domain: 'all' } } }
  let release!: (value: MyDayFirstResult) => void
  pendingMy = new Promise(r => { release = r })
  await mount()
  await waitFor(() => expect(myCalls).toBe(1))
  await act(async () => fireEvent.click(document.querySelector('.side button[title="全部事项"]')!))
  expect(document.querySelector('.gloss')).toBeNull()
  await act(async () => fireEvent.click(document.querySelector('.side-dom button[title="全部"]')!))
  await act(async () => fireEvent.click(document.querySelector('.side button[title="我的一天"]')!))
  await waitFor(() => expect(ainos()).toHaveLength(3))
  const before = [...ainos()].map(e => [e.closest('.row')?.getAttribute('data-item-id'), e.textContent])
  await act(async () => release({ ok: true, provider: 'P', model: 'M', first: [], addToday: [] }))
  expect(ainos()).toHaveLength(3)
  expect([...ainos()].map(e => [e.closest('.row')?.getAttribute('data-item-id'), e.textContent])).toEqual(before)
})

test('R2-I2：完整 App 采纳/知道了/取消后，由缓存通知即时更新号码和入口', async () => {
  await mount()
  await waitFor(() => expect(ainos()).toHaveLength(3))
  await act(async () => fireEvent.click(cancelEntry()!))
  expect(ainos()).toHaveLength(0)
  const button = (name: string) => [...document.querySelectorAll('button')].find(b => b.textContent === name)!
  await act(async () => fireEvent.click(button('采纳顺序')))
  expect(ainos()).toHaveLength(1)
  expect(document.querySelector('.row[data-item-id="t1"] .aino')?.textContent).toBe('1')
  await act(async () => fireEvent.click(button('知道了')))
  expect(document.querySelector('.gloss')).toBeNull()
  expect(ainos()).toHaveLength(1)
  expect(cancelEntry()).toBeTruthy()
  await act(async () => fireEvent.click(cancelEntry()!))
  expect(ainos()).toHaveLength(0)
  expect(cancelEntry()).toBeUndefined()
})
