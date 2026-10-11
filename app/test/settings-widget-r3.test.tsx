import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { SettingsView } from '../src/components/SettingsView'
import { createClient, type AppClient } from '@core/client.ts'

const base = { accelerator: 'Ctrl+Alt+D', status: 'ok', view: 'quad', domain: 'work', pinned: false, open: true, opacity: .85, hoverOpaque: true }
const props = { sync: null, syncStatus: null, onSyncConfigure: vi.fn(), onSyncNow: vi.fn(), onExport: vi.fn(), templates: [], onTemplateApply: vi.fn(), onTemplateDelete: vi.fn(), remote: null, onRemoteConfigure: vi.fn() }
const defer = () => {
  let resolve!: (v: typeof base) => void
  let reject!: (e: Error) => void
  const promise = new Promise<typeof base>((r, j) => { resolve = r; reject = j })
  return { promise, resolve, reject }
}
function make(realClient = false, deferAll = false) {
  let stored = { ...base }, holdReads = false
  let reads = 0, writes = 0
  const heldReads: (ReturnType<typeof defer> & { snap: typeof base })[] = []
  const heldWrites: (ReturnType<typeof defer> & { snap: typeof base })[] = []
  const subs = new Set<() => void>()
  const client = {
    request: async (method: string) => {
      if (method === 'capture.settings') return { accelerator: 'Ctrl+Alt+Space', status: 'ok', defaultSide: 'follow' }
      if (method !== 'widget.settings') throw Error(method)
      reads++
      const snap = { ...stored }
      if (holdReads || (deferAll && reads > 1)) { const d = defer(); heldReads.push({ ...d, snap }); return d.promise }
      return snap
    },
    mutate: async (method: string, patch: Partial<typeof base>) => {
      if (method === 'widget.record') {
        writes++; stored = { ...stored, ...patch }
        const d = defer(); heldWrites.push({ ...d, snap: { ...stored } })
        return d.promise.then(settings => ({ ok: true, settings }))
      }
      if (method !== 'widget.configure') throw Error(method)
      writes++; stored = { ...stored, ...patch }
      const d = defer(); heldWrites.push({ ...d, snap: { ...stored } }); return d.promise
    },
    subscribe: (cb: () => void) => { subs.add(cb); return () => subs.delete(cb) },
    invalidate: () => {},
  } as AppClient
  let revision = 0
  const entry = realClient ? createClient({
    send: (method, params) => {
      if (method !== 'widget.configure') return client.request(method, params)
      const pending = client.mutate(method, params)
      // 与生产 write 广播相同：写入已生效就通知；仅延迟它的响应快照。
      for (const cb of subs) cb()
      return pending
    },
    onChange: cb => { const notify = () => cb(++revision); subs.add(notify); return () => subs.delete(notify) },
  }) : client
  return {
    client: entry, heldReads, heldWrites, stored: () => stored, counts: () => ({ reads, writes }),
    holdReads: (v: boolean) => { holdReads = v },
    external: async (patch: Partial<typeof base>) => { stored = { ...stored, ...patch }; await act(async () => { for (const cb of subs) cb() }) },
  }
}
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })
async function mount(realClient = false, deferAll = false) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); vi.setSystemTime(10000)
  const notice = vi.fn(); const h = make(realClient, deferAll); render(<SettingsView {...props} captureClient={h.client} onNotice={notice} />); await act(async () => {})
  expect(h.counts()).toEqual({ reads: realClient ? 2 : 1, writes: 0 }); return { ...h, notice }
}
async function key(key: string) { await act(async () => { fireEvent.keyDown(screen.getByRole('slider'), { key }) }) }
async function release(d: ReturnType<typeof defer> & { snap: typeof base }) { await act(async () => { d.resolve(d.snap) }) }
function evidence(name: string, h: ReturnType<typeof make>) {
  console.log(name, JSON.stringify({ stored: h.stored(), shown: (screen.getByRole('slider') as HTMLInputElement).value, pinned: screen.getByRole('switch', { name: '总在最前' }).getAttribute('aria-checked'), alerts: screen.queryAllByRole('alert').map(e => e.textContent), ...h.counts() }))
}
async function bounded(h: ReturnType<typeof make>, reads: number, writes: number) {
  expect(h.counts()).toEqual({ reads, writes })
  await act(async () => { vi.advanceTimersByTime(10000) })
  expect(h.counts()).toEqual({ reads, writes })
}
function consistent(h: ReturnType<typeof make>) {
  expect(screen.getByRole('slider')).toHaveValue(String(h.stored().opacity * 100))
  expect(screen.getByRole('switch', { name: '总在最前' })).toHaveAttribute('aria-checked', String(h.stored().pinned))
}

// F3/F8 的旧补偿读取已删除：保留旧 configure 晚到的顺序，改用订阅读取验证读回包乱序。
test.each([false, true])('F3/F8 realClient=%s：旧写不补读，旧订阅读取不能覆盖新外部值', async realClient => {
  const h = await mount(realClient)
  await key('Home'); await h.external({ opacity: .8, pinned: true })
  const before = h.counts()
  h.holdReads(true); await release(h.heldWrites[0])
  expect(h.heldReads).toHaveLength(0)
  expect(h.counts()).toEqual(before)
  expect(screen.getByRole('slider')).toHaveValue('80')
  await h.external({ opacity: .85, pinned: true })
  expect(h.heldReads).toHaveLength(1)
  h.holdReads(false); await h.external({ opacity: .9, pinned: false })
  expect(screen.getByRole('slider')).toHaveValue('90')
  await release(h.heldReads[0])
  await bounded(h, realClient ? 6 : 4, 1); consistent(h)
  expect(h.notice).not.toHaveBeenCalled()
  evidence(realClient ? 'F8-r3' : 'F3-r3', h)
})

test.each([false, true])('F4/F7 realClient=%s：旧写结束即撤草稿；后续读失败保留已采用视图', async realClient => {
  const h = await mount(realClient)
  await key('Home'); await h.external({ opacity: .8, pinned: true })
  expect(screen.getByRole('slider')).toHaveValue('40') // 写未结束仍是草稿
  const before = h.counts()
  h.holdReads(true); await release(h.heldWrites[0])
  expect(h.heldReads).toHaveLength(0) // 不再存在可失败的补偿读取
  expect(h.counts()).toEqual(before)
  consistent(h) // 只靠写结束即可回到 80，不能等待另一份 view
  await h.external({ opacity: .8, pinned: true })
  expect(h.heldReads).toHaveLength(1)
  await act(async () => { h.heldReads[0].reject(Error('subscription read failure')) })
  await bounded(h, realClient ? 5 : 3, 1); consistent(h)
  expect(h.notice).not.toHaveBeenCalled()
  evidence(realClient ? 'F7-r3' : 'F4-r3', h)
})

const arrivals = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]
const shapes = ['RRW', 'RWR', 'WRR', 'RWW', 'WRW', 'WWR']
const scenarios = shapes.flatMap(shape => arrivals.flatMap(order =>
  Array.from({ length: 8 }, (_, failures) => ({ shape, order, failures }))))

test.each(scenarios)('序号排列 $shape 到达$order 失败掩码$failures：采用最大成功序号，最新写结束即撤草稿', async ({ shape, order, failures }) => {
  const h = await mount(false, true)
  const pending: { kind: string; d: ReturnType<typeof defer> & { snap: typeof base } }[] = []
  let writeIndex = 0
  let lastDraft = '85'
  for (let i = 0; i < shape.length; i++) {
    if (shape[i] === 'R') {
      await h.external({ opacity: .65 + i * .1, pinned: i % 2 === 0, hoverOpaque: i % 2 !== 0 })
      pending.push({ kind: 'R', d: h.heldReads.at(-1)! })
    } else {
      lastDraft = writeIndex++ === 0 ? '40' : '100'
      await key(lastDraft === '40' ? 'Home' : 'End')
      pending.push({ kind: 'W', d: h.heldWrites.at(-1)! })
    }
  }
  expect(pending).toHaveLength(3)
  const latestWriteIndex = shape.lastIndexOf('W')
  const finished = new Set<number>()
  let appliedIndex = -1
  let confirmed = { ...base }
  let failedWrites = 0
  for (const i of order) {
    const { kind, d } = pending[i]
    const failed = Boolean(failures & (1 << i))
    await act(async () => {
      if (failed) d.reject(Error('controlled failure'))
      else d.resolve(d.snap)
    })
    finished.add(i)
    if (!failed && i > appliedIndex) { appliedIndex = i; confirmed = d.snap }
    if (failed && kind === 'W') failedWrites++
    // 没有照抄实现计数；按发出顺序独立取已成功回包的最大下标为预期。
    expect(screen.getByRole('switch', { name: '总在最前' })).toHaveAttribute('aria-checked', String(confirmed.pinned))
    expect(screen.getByRole('checkbox', { name: '鼠标移上去时恢复不透明' })).toHaveProperty('checked', confirmed.hoverOpaque)
    expect(screen.getByRole('slider')).toHaveValue(finished.has(latestWriteIndex) ? String(Math.round(confirmed.opacity * 100)) : lastDraft)
    expect(h.notice).toHaveBeenCalledTimes(failedWrites)
    for (const call of h.notice.mock.calls) expect(call).toEqual(['不透明度没能保存'])
  }
  const expectedReads = 1 + [...shape].filter(k => k === 'R').length
  const expectedWrites = [...shape].filter(k => k === 'W').length
  await bounded(h, expectedReads, expectedWrites)
  expect(screen.getByRole('slider')).toHaveValue(String(Math.round(confirmed.opacity * 100)))
})

test('写失败撤草稿回最后确认值，下一次方向键以确认值为起点，不发读取', async () => {
  const h = await mount()
  await key('Home'); await h.external({ opacity: .8, pinned: true })
  await act(async () => { h.heldWrites[0].reject(Error('write failed')) })
  expect(screen.getByRole('slider')).toHaveValue('80')
  expect(h.notice).toHaveBeenCalledExactlyOnceWith('不透明度没能保存')
  await key('ArrowRight')
  expect(h.heldWrites[1].snap.opacity).toBe(.85)
  await release(h.heldWrites[1])
  await bounded(h, 2, 2); consistent(h)
})

test.each(['read-first', 'record-first', 'failure'])('快捷键录制共享序号并使用全局失败通知：%s', async mode => {
  const h = await mount()
  h.holdReads(true)
  await h.external({ opacity: .8, pinned: true })
  await act(async () => { fireEvent.click(within(document.getElementById('set-widget')!).getByRole('button', { name: '重新录制' })) })
  await act(async () => { fireEvent.keyDown(window, { key: 'F', code: 'KeyF', ctrlKey: true, altKey: true }) })
  expect(h.heldWrites).toHaveLength(1)
  if (mode === 'read-first') {
    await release(h.heldReads[0]); await release(h.heldWrites[0])
  } else if (mode === 'record-first') {
    await release(h.heldWrites[0]); await release(h.heldReads[0])
  } else {
    await act(async () => { h.heldWrites[0].reject(Error('shortcut write failure')) })
    await release(h.heldReads[0])
  }
  expect(screen.getByRole('slider')).toHaveValue('80')
  expect(within(document.getElementById('set-widget')!).getByLabelText(`当前快捷键 ${mode === 'failure' ? 'Ctrl+Alt+D' : 'Ctrl+Alt+F'}`)).toBeInTheDocument()
  expect(h.notice).toHaveBeenCalledTimes(mode === 'failure' ? 1 : 0)
  if (mode === 'failure') expect(h.notice).toHaveBeenCalledWith('没录上，再试一次')
  await bounded(h, 2, 1)
})

