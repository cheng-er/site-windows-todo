/** Startup metadata only by default. Detailed counters/long tasks are opt-in. */
export const TRACE_LIMIT = 5000
interface TraceRecords {
  requests: { seq: number; method: string; start: number; end?: number }[]
  measurements: { seq: number; name: string; start: number; end?: number }[]
  longtasks: { seq: number; start: number; duration: number }[]
}
interface Trace extends TraceRecords {
  counts: Record<string, number>
  durations: Record<string, number>
  totals: Record<keyof TraceRecords, number>
  dropped: Record<keyof TraceRecords, number>
  pending: number
  lastActivity: number
  firstContent?: { counts: Record<string, number>; durations: Record<string, number>; requestCount: number; atMs: number }
}
declare global { interface Window { perfTraceState?: Trace } }
const marks: { name: string; atMs: number; details?: Record<string, number | boolean> }[] = []
const traceEnabled = typeof window !== 'undefined' && window.api?.perfTrace === true
function pushDetail<K extends keyof TraceRecords>(trace: Trace, kind: K, value: Omit<TraceRecords[K][number], 'seq'>): TraceRecords[K][number] {
  const entry = { ...value, seq: ++trace.totals[kind] } as TraceRecords[K][number]
  const list = trace[kind] as TraceRecords[K][number][]
  if (list.length >= TRACE_LIMIT) { list.shift(); trace.dropped[kind]++ }
  list.push(entry)
  return entry
}
if (traceEnabled) {
  window.perfTraceState = { counts: {}, durations: {}, requests: [], measurements: [], longtasks: [],
    totals: { requests: 0, measurements: 0, longtasks: 0 }, dropped: { requests: 0, measurements: 0, longtasks: 0 },
    pending: 0, lastActivity: performance.now() }
  if (typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes.includes('longtask')) {
    new PerformanceObserver(list => {
      for (const e of list.getEntries()) pushDetail(window.perfTraceState!, 'longtasks', { start: e.startTime, duration: e.duration })
    }).observe({ type: 'longtask', buffered: true })
  }
}
export function startupMark(name: string, details?: Record<string, number | boolean>): void {
  if (!marks.some(m => m.name === name)) marks.push({ name, atMs: performance.now(), ...(details ? { details } : {}) })
}
startupMark('renderer.script-start')
export function perfMeasure(name: string): (() => void) | undefined {
  const trace = window.perfTraceState
  if (!trace) return undefined
  const start = performance.now()
  trace.counts[name] = (trace.counts[name] ?? 0) + 1
  trace.lastActivity = start
  const entry = pushDetail(trace, 'measurements', { name, start })
  return () => {
    entry.end = performance.now()
    trace.durations[name] = (trace.durations[name] ?? 0) + entry.end - start
    trace.lastActivity = entry.end
  }
}
let painted = false
export function reportStartup(): void {
  try {
    const sent = window.api?.request('app.recordStartupTiming', { timeOrigin: performance.timeOrigin, marks: [...marks] })
    void sent?.catch(() => { /* Optional diagnostics may fail independently of application startup. */ })
  } catch { /* A broken diagnostic bridge must not affect startup. */ }
}
const initialQueries = new Set<string>()
const queries = new Set(['items.list', 'items.delays', 'filters.list', 'templates.list', 'reminders.unanswered', 'sync.settings', 'sync.status', 'backup.status'])
const noTiming = (): void => {}
export function perfRequest(method: string): (value?: unknown, ok?: boolean) => void {
  if (!window.perfTraceState && (painted || !queries.has(method))) return noTiming
  const first = !painted && queries.has(method) && !initialQueries.has(method)
  if (first) { initialQueries.add(method); startupMark(`renderer.query.${method}.send`) }
  const trace = window.perfTraceState
  const request = trace ? pushDetail(trace, 'requests', { method, start: performance.now() }) : undefined
  if (trace && request) { trace.pending++; trace.lastActivity = request.start }
  return (value, ok = true) => {
    if (trace && request) { request.end = performance.now(); trace.pending--; trace.lastActivity = request.end }
    if (first) startupMark(`renderer.query.${method}.return`, {
      count: Array.isArray(value) ? value.length : 0,
      ...(trace ? { bytes: value === undefined ? 0 : new TextEncoder().encode(JSON.stringify(value)).length } : {}),
      ok,
    })
  }
}

/** Observe actual item DOM, then two rendered frames. Empty launches are explicitly distinct. */
export function observeFirstContent(): () => void {
  if (painted || typeof MutationObserver === 'undefined') return () => {}
  let waiting = false, cancelled = false
  const observer = new MutationObserver(check)
  const timeout = setTimeout(() => {
    if (cancelled || painted) return
    cancelled = true
    painted = true
    observer.disconnect()
    startupMark('renderer.first-content-unobserved', { ok: false })
    reportStartup()
  }, 10_000)
  function check(): void {
    const count = document.querySelectorAll('[data-item-id]').length
    const empty = !count && !!document.querySelector('.empty-state') && marks.some(m => m.name === 'renderer.query.items.list.return')
    if (waiting || (!count && !empty)) return
    waiting = true
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (cancelled) return
      painted = true
      clearTimeout(timeout)
      observer.disconnect()
      startupMark(count ? 'renderer.first-content-painted' : 'renderer.empty-content-painted', { count, empty })
      const trace = window.perfTraceState
      if (trace) trace.firstContent = { counts: { ...trace.counts }, durations: { ...trace.durations }, requestCount: trace.totals.requests, atMs: performance.now() }
      reportStartup()
    }))
  }
  observer.observe(document.getElementById('root') ?? document.body, { subtree: true, childList: true })
  check()
  return () => { cancelled = true; clearTimeout(timeout); observer.disconnect() }
}
