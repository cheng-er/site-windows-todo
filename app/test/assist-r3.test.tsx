/* 复验 2 N1/N2/N7：可控回包，不访问真实 AI 或数据库。 */
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { AppClient } from '@core/client.ts'
import type { MyDayFirstResult, QuadCheckupResult } from '@core/service/assist.ts'
import { QuadView } from '../src/components/QuadView'
import { MydayGloss } from '../src/components/MydayGloss'
import * as assist from '../src/lib/assist'
import { setToday } from '../src/lib/date'
import { saveUiPrefs } from '../src/lib/ui-prefs'
import { resetCheckupMemory } from '../src/lib/quad'
import type { Item } from '../src/types'

vi.mock('../src/lib/ui-prefs', () => ({ saveUiPrefs: vi.fn() }))
const DAY = '2026-10-04'
const NEXT = '2026-10-05'
const ids = ['a', 'b', 'c']
const my: MyDayFirstResult = {
  ok: true, provider: 'P', model: 'M', first: [{ id: 'a', reason: 'r' }], addToday: [],
}
const quad: QuadCheckupResult = {
  ok: true, provider: 'P', model: 'M', suggestions: [{ id: 'a', kind: 'up', reason: 'r' }],
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(r => { resolve = r })
  return { promise, resolve }
}
const clientWith = (request: AppClient['request']): AppClient => ({
  request, mutate: vi.fn(), subscribe: () => () => {}, invalidate: vi.fn(),
})
/* 四象限空态不显示体检行（E04）：要体检盒出现得有一条未完成事项 */
const quadItem: Item = {
  id: 'q1', type: 'WORK_TASK', status: 'OPEN', text: '事项', businessDate: DAY, domain: 'work',
  createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
  photos: [], tags: [], timeline: [],
}
const quadProps = (client: AppClient) => ({
  items: [quadItem], domain: 'work' as const, selectedId: null, pendingIds: new Set<string>(), client,
  onSelect: vi.fn(), onNavigate: vi.fn(), onToggle: vi.fn(), onMenu: vi.fn(),
  onPriority: vi.fn(), onPlan: vi.fn(), toast: vi.fn(),
})
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.parse(`${DAY}T12:00:00+08:00`))
  setToday(DAY)
  assist.resetAssistMemory()
  resetCheckupMemory()
  vi.mocked(saveUiPrefs).mockClear()
})
afterEach(() => { cleanup(); setToday(null); vi.useRealTimers() })

for (const first of ['myday', 'quad'] as const) {
  test(`N1-${first}：同日同归属交叠的两个助手，正常回包都保留`, async () => {
    const d = deferred<MyDayFirstResult | QuadCheckupResult>()
    const delayed = clientWith(async <T,>() => await d.promise as T)
    const pending = first === 'myday'
      ? assist.requestMydayFirst(delayed, DAY, 'work', ids)
      : assist.requestQuadCheckup(delayed, DAY, 'work', ids)
    const immediate = clientWith(async <T,>() => (first === 'myday' ? quad : my) as T)
    if (first === 'myday') await assist.requestQuadCheckup(immediate, DAY, 'work', ids)
    else await assist.requestMydayFirst(immediate, DAY, 'work', ids)
    d.resolve(first === 'myday' ? my : quad)
    await pending
    expect(assist.mydayGlossState(DAY, 'work', ids).kind).toBe('ready')
    expect(assist.quadAssistState(DAY, 'work', ids).kind).toBe('ready')
  })
}

test('N2：dirty 第二次延迟回 true，已挂载页面即时变为可用', async () => {
  const first = deferred<assist.AiAvail>()
  const second = deferred<assist.AiAvail>()
  let change!: () => void
  let calls = 0
  const client: AppClient = {
    ...clientWith(async <T,>() => await (++calls === 1 ? first.promise : second.promise) as T),
    subscribe: cb => { change = () => cb(1); return () => {} },
  }
  const Probe = () => {
    const avail = assist.useAiAvail(client)
    return <div>{avail === null ? 'pending' : avail.deep ? 'on' : 'off'}</div>
  }
  const view = render(<Probe />)
  await act(async () => change())
  await act(async () => first.resolve({ fast: false, deep: false }))
  expect(calls).toBe(2)
  expect(view.container.textContent).toBe('off')
  await act(async () => second.resolve({ fast: true, deep: true }))
  expect(view.container.textContent).toBe('on')
})

test('N7：四象限回包与 myday 交叠后保留结果，请求结束不再显示正在看', async () => {
  const d = deferred<QuadCheckupResult>()
  let calls = 0
  const client = clientWith(async <T,>(method: string) => {
    if (method === 'assist.available') return { fast: true, deep: true } as T
    if (method === 'assist.quadCheckup') { calls++; return await d.promise as T }
    return my as T
  })
  const view = render(<QuadView {...quadProps(client)} />)
  await waitFor(() => expect(view.container.textContent).toContain('让 AI 看看'))
  await act(async () => fireEvent.click(within(view.container).getByRole('button', { name: /体检/ })))
  expect(calls).toBe(1)
  expect(view.container.textContent).toContain('正在看')
  await act(async () => assist.requestMydayFirst(client, DAY, 'work', ids))
  await act(async () => d.resolve(quad))
  expect(assist.quadAssistState(DAY, 'work', []).kind).toBe('ready')
  expect(view.container.textContent).not.toContain('正在看')
  expect(view.container.textContent).toContain('P · M')
  expect(calls).toBe(1)
})

test('R2-I1：过期 quad 回包无缓存无在途，盒子打开后自动补发一次', async () => {
  const d = deferred<QuadCheckupResult>()
  const pending = assist.requestQuadCheckup(clientWith(async <T,>() => await d.promise as T), NEXT, 'work', [])
  d.resolve(quad)
  await pending
  expect(assist.quadAssistState(NEXT, 'work', []).kind).toBe('none')
  setToday(NEXT)
  let calls = 0
  const client = clientWith(async <T,>(method: string) => {
    if (method === 'assist.available') return { fast: true, deep: true } as T
    calls++
    return quad as T
  })
  const view = render(<QuadView {...quadProps(client)} />)
  await waitFor(() => expect(view.container.textContent).toContain('让 AI 看看'))
  await act(async () => fireEvent.click(within(view.container).getByRole('button', { name: /体检/ })))
  expect(calls).toBe(1)
  expect(assist.quadAssistState(NEXT, 'work', []).kind).toBe('ready')
  expect(view.container.textContent).not.toContain('正在看')
})

test('R2-I1：过期 myday 回包丢弃后，当天第一次仍按三件门槛自动发', async () => {
  await assist.requestMydayFirst(clientWith(async <T,>() => my as T), NEXT, 'work', ids)
  expect(assist.mydayGlossState(NEXT, 'work', ids).kind).toBe('none')
  setToday(NEXT)
  let calls = 0
  const client = clientWith(async <T,>(method: string) => {
    if (method === 'assist.available') return { fast: true, deep: true } as T
    calls++
    return my as T
  })
  const items: Item[] = ids.map(id => ({
    id, type: 'WORK_TASK', status: 'OPEN', text: id, businessDate: NEXT, domain: 'work',
    createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
    photos: [], tags: [], timeline: [],
  }))
  const props = { variant: 'rail' as const, client, day: NEXT, domain: 'work' as const,
    items, todoIds: ids.slice(0, 2), onAddToday: vi.fn(), toast: vi.fn() }
  const view = render(<MydayGloss {...props} />)
  await act(async () => {})
  expect(calls).toBe(0)
  expect(view.container.textContent).not.toContain('正在看')
  view.rerender(<MydayGloss {...props} todoIds={ids} />)
  await waitFor(() => expect(view.container.textContent).toContain('采纳顺序'))
  expect(calls).toBe(1)
})
