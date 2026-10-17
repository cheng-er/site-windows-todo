import { afterEach, expect, test, vi } from 'vitest'

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); delete window.api; delete window.perfTraceState; document.body.innerHTML = '' })

test('non-list startup disconnects after timeout and reports unobserved content once', async () => {
  vi.resetModules(); vi.useFakeTimers()
  const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect')
  const request = vi.fn(async () => ({ ok: true }))
  window.api = { request } as never
  document.body.innerHTML = '<div id="root"><div class="page-calendar"></div></div>'
  const perf = await import('../src/lib/perf')
  const stop = perf.observeFirstContent()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(disconnect).toHaveBeenCalledOnce()
  expect(request).toHaveBeenCalledOnce()
  expect(request.mock.calls[0]).toEqual(['app.recordStartupTiming', expect.objectContaining({
    marks: expect.arrayContaining([expect.objectContaining({ name: 'renderer.first-content-unobserved', details: { ok: false } })]),
  })])
  document.getElementById('root')!.innerHTML = '<div data-item-id="late"></div>'
  await vi.advanceTimersByTimeAsync(20_000)
  expect(request).toHaveBeenCalledOnce()
  stop(); disconnect.mockRestore()
})

test('unmount cancels timeout without reporting missing content', async () => {
  vi.resetModules(); vi.useFakeTimers()
  const request = vi.fn(async () => ({ ok: true }))
  window.api = { request } as never
  const perf = await import('../src/lib/perf')
  perf.observeFirstContent()()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(request).not.toHaveBeenCalled()
})

test('timeout during frame wait reports missing content without a late painted mark', async () => {
  vi.resetModules(); vi.useFakeTimers()
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length })
  const request = vi.fn(async () => ({ ok: true }))
  window.api = { request } as never
  document.body.innerHTML = '<div id="root"><div data-item-id="one"></div></div>'
  const perf = await import('../src/lib/perf')
  const stop = perf.observeFirstContent()
  frames.shift()!(1)
  await vi.advanceTimersByTimeAsync(10_000)
  frames.shift()!(2)
  expect(request).toHaveBeenCalledOnce()
  expect(request.mock.calls[0]).toEqual(['app.recordStartupTiming', expect.objectContaining({
    marks: expect.not.arrayContaining([expect.objectContaining({ name: 'renderer.first-content-painted' })]),
  })])
  stop()
})

test('first content requires an item DOM row followed by two frames; telemetry rejection is harmless', async () => {
  vi.resetModules()
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length })
  const request = vi.fn(async () => { throw new Error('diagnostics unavailable') })
  window.api = { request } as never
  document.body.innerHTML = '<div id="root"></div>'
  const { observeFirstContent } = await import('../src/lib/perf')
  const stop = observeFirstContent()
  await Promise.resolve()
  expect(frames).toHaveLength(0)
  document.getElementById('root')!.innerHTML = '<div data-item-id="test">真实事项</div>'
  await Promise.resolve()
  expect(request).not.toHaveBeenCalled()
  frames.shift()!(1)
  expect(request).not.toHaveBeenCalled()
  frames.shift()!(2)
  await Promise.resolve()
  expect(request).toHaveBeenCalledOnce()
  const [method, payload] = request.mock.calls[0] as unknown as [string, { marks: { name: string; details?: { count: number } }[] }]
  expect(method).toBe('app.recordStartupTiming')
  expect(payload.marks.find(m => m.name === 'renderer.first-content-painted')?.details?.count).toBe(1)
  stop()
})

test('default startup records count without JSON encoding; empty content has a distinct mark', async () => {
  vi.resetModules()
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length })
  const request = vi.fn(async () => ({ ok: true, value: null }))
  window.api = { request } as never
  document.body.innerHTML = '<div id="root"></div>'
  const perf = await import('../src/lib/perf')
  const stop = perf.observeFirstContent()
  perf.perfRequest('items.list')([])
  document.getElementById('root')!.innerHTML = '<div class="empty-state">尚无事项</div>'
  await Promise.resolve()
  frames.shift()!(1); frames.shift()!(2)
  const [, payload] = request.mock.calls[0] as unknown as [string, { marks: { name: string; details?: { count: number; bytes: number } }[] }]
  expect(payload.marks.some(m => m.name === 'renderer.first-content-painted')).toBe(false)
  expect(payload.marks.some(m => m.name === 'renderer.empty-content-painted')).toBe(true)
  const details = payload.marks.find(m => m.name === 'renderer.query.items.list.return')?.details
  expect(details).toMatchObject({ count: 0 })
  expect(details).not.toHaveProperty('bytes')
  stop()
})

test('default query telemetry never serializes the response', async () => {
  vi.resetModules()
  const perf = await import('../src/lib/perf')
  const cyclic: unknown[] = []; cyclic.push(cyclic)
  expect(() => perf.perfRequest('items.list')(cyclic)).not.toThrow()
})

test('trace computes response bytes, bounds each detail class to 5000 and counts evictions', async () => {
  vi.resetModules()
  let emit: (list: { getEntries: () => { startTime: number; duration: number }[] }) => void = () => {}
  class Observer {
    static supportedEntryTypes = ['longtask']
    constructor(cb: typeof emit) { emit = cb }
    observe(): void {}
  }
  vi.stubGlobal('PerformanceObserver', Observer)
  window.api = { perfTrace: true } as never
  const perf = await import('../src/lib/perf')
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length })
  const request = vi.fn(async () => ({ ok: true, value: null }))
  window.api = { perfTrace: true, request } as never
  perf.perfRequest('items.list')([])
  perf.reportStartup()
  const [, payload] = request.mock.calls[0] as unknown as [string, { marks: { name: string; details?: { bytes: number } }[] }]
  expect(payload.marks.find(m => m.name === 'renderer.query.items.list.return')?.details?.bytes).toBe(2)
  for (let i = 0; i < 5007; i++) { perf.perfRequest('probe')(); perf.perfMeasure('rowMeta.measure')?.() }
  emit({ getEntries: () => Array.from({ length: 5009 }, (_, i) => ({ startTime: i, duration: 50 })) })
  const trace = window.perfTraceState!
  expect(trace.requests).toHaveLength(5000)
  expect(trace.measurements).toHaveLength(5000)
  expect(trace.longtasks).toHaveLength(5000)
  expect(trace.dropped).toEqual({ requests: 8, measurements: 7, longtasks: 9 })
  expect(trace.totals).toEqual({ requests: 5008, measurements: 5007, longtasks: 5009 })
  expect(trace.requests[0]?.seq).toBe(9)
  expect(trace.measurements[0]?.seq).toBe(8)
  expect(trace.longtasks[0]?.seq).toBe(10)
  expect(trace.pending).toBe(0)
  expect(trace.counts['rowMeta.measure']).toBe(5007)
})
