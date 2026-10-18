/* 复验 2 N1/N2/N7：可控回包，不访问真实 AI 或数据库。 */

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { AppClient } from '@core/client.ts'
import type { MyDayFirstResult, QuadCheckupResult } from '@core/service/assist.ts'
import * as assist from '../src/lib/assist'
import { setToday } from '../src/lib/date'
import { saveUiPrefs } from '../src/lib/ui-prefs'
import { resetCheckupMemory } from '../src/lib/quad'


vi.mock('../src/lib/ui-prefs', () => ({ saveUiPrefs: vi.fn() }))
const DAY = '2026-10-04'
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
