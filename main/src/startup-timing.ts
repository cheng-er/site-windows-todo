import { readFile, writeFile, rename, mkdir, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

type Details = Record<string, number | boolean>
interface Mark { name: string; atMs: number; source: 'main' | 'renderer'; details?: Details }
interface Run { id: string; timeOrigin: number; recordedAt: string; marks: Mark[] }
export interface RendererTiming { timeOrigin: number; marks: { name: string; atMs: number; details?: Details }[] }
const RENDERER_MARK = /^renderer\.(script-start|startup-prefs-return|app-inner-mount|first-content-painted|startup-failure-painted|first-content-unobserved|empty-content-painted|query\.(items\.list|items\.delays|filters\.list|templates\.list|reminders\.unanswered|sync\.settings|sync\.status|backup\.status)\.(send|return))$/

/** Only timing/count metadata crosses the existing RPC boundary; no arbitrary text or paths. */
export function parseRendererTiming(raw: unknown): RendererTiming | null {
  if (!raw || typeof raw !== 'object') return null
  const p = raw as RendererTiming
  if (!Number.isFinite(p.timeOrigin) || p.timeOrigin <= 0 || !Array.isArray(p.marks) || p.marks.length > 128) return null
  for (const m of p.marks) {
    if (!m || typeof m.name !== 'string' || !RENDERER_MARK.test(m.name) || !Number.isFinite(m.atMs) || m.atMs < 0 || m.atMs > 600_000) return null
    if (m.details !== undefined && (!m.details || typeof m.details !== 'object' || Array.isArray(m.details)
      || Object.keys(m.details).length > 4 || Object.entries(m.details).some(([k, v]) =>
        !['count', 'bytes', 'ok', 'empty'].includes(k) || (typeof v !== 'boolean' && (typeof v !== 'number' || !Number.isFinite(v) || v < 0))))) return null
  }
  return { timeOrigin: p.timeOrigin, marks: p.marks.map(m => ({ name: m.name, atMs: m.atMs,
    ...(m.details ? { details: { ...m.details } } : {}) })) }
}

export async function appendStartupTiming(file: string, run: Run): Promise<boolean> {
  try {
    let runs: Run[] = []
    try {
      if ((await stat(file)).size <= 1_048_576) {
        const old = JSON.parse(await readFile(file, 'utf8')) as { version?: number; runs?: Run[] }
        if (old.version === 1 && Array.isArray(old.runs) && old.runs.every(r => r && typeof r.id === 'string' && Array.isArray(r.marks))) runs = old.runs
      }
    } catch { /* Missing/corrupt timing history is disposable; application data is never touched. */ }
    runs = [...runs.filter(r => r.id !== run.id), run].slice(-20)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(`${file}.tmp`, JSON.stringify({ version: 1, runs }), 'utf8')
    await rename(`${file}.tmp`, file)
    return true
  } catch { return false } // Diagnostics must never prevent startup.
}

export class StartupTiming {
  private marks: Mark[] = []
  private file?: string
  private timer?: ReturnType<typeof setTimeout>
  private queue: Promise<boolean> = Promise.resolve(true)
  private closing?: Promise<boolean>
  private id: string
  private timeOrigin: number
  constructor(id: string = randomUUID(), timeOrigin = performance.timeOrigin) { this.id = id; this.timeOrigin = timeOrigin }
  mark(name: string, details?: Details): void {
    if (this.closing || this.marks.length >= 128 || this.marks.some(m => m.name === name)) return
    this.marks.push({ name, atMs: performance.now(), source: 'main', ...(details ? { details } : {}) })
    this.schedule()
  }
  mergeRenderer(batch: RendererTiming): void {
    // Keep a compromised renderer from adding timestamps outside this startup.
    if (this.closing || Math.abs(batch.timeOrigin - this.timeOrigin) > 600_000) return
    for (const m of batch.marks) {
      const atMs = batch.timeOrigin + m.atMs - this.timeOrigin
      if (atMs < 0 || this.marks.some(x => x.name === m.name) || this.marks.length >= 128) continue
      this.marks.push({ ...m, atMs, source: 'renderer' })
    }
    this.schedule()
  }
  setFile(file: string): void { if (!this.closing) { this.file = file; this.schedule() } }
  snapshot(): Run {
    return { id: this.id, timeOrigin: this.timeOrigin, recordedAt: new Date(this.timeOrigin).toISOString(), marks: this.marks.toSorted((a, b) => a.atMs - b.atMs) }
  }
  private schedule(): void {
    if (!this.file) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => { this.timer = undefined; void this.flush() }, 250)
    this.timer.unref?.()
  }
  flush(): Promise<boolean> {
    if (this.closing) return this.closing
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined }
    if (!this.file) return Promise.resolve(false)
    const file = this.file, run = this.snapshot()
    this.queue = this.queue.then(() => appendStartupTiming(file, run))
    return this.queue
  }
  /** Seal producers, cancel debounce and drain all writes before Electron is allowed to quit. */
  close(): Promise<boolean> {
    this.closing ??= this.flush()
    return this.closing
  }
}

export const startupTiming = new StartupTiming()
startupTiming.mark('main.module-start')
