import type { AppClient } from '@core/client.ts'
import type { NoteDetail, NotePatch, NoteConflictResult } from '@core/notes/note-types.ts'

export type SaveState = 'saved' | 'saving' | 'failed' | 'conflict' | 'unavailable'
export interface LocalNoteDraft { patch: NotePatch; revision: number; sessionId: string }
export interface SessionSnapshot {
  note: NoteDetail
  state: SaveState
  dirty: boolean
  error: string | null
  latest: NoteDetail | null
  recovery: LocalNoteDraft | null
  resetKey: number
}
export const draftKey = (id: string) => `shanji:note-draft:${id}`
const merge = (a: NotePatch, b: NotePatch): NotePatch => ({ ...a, ...b,
  ...(a.props || b.props ? { props: { ...a.props, ...b.props } } : {}) })
export function applyNotePatch(note: NoteDetail, patch: NotePatch): NoteDetail {
  const props = { ...note.props, ...patch.props }
  for (const [key, value] of Object.entries(props)) {
    if (value && typeof value === 'object' && '$discard' in value) delete props[key]
  }
  return { ...note, ...patch, props, fields: note.fields.filter(f => !(patch.props?.[f.key] && typeof patch.props[f.key] === 'object' && '$discard' in (patch.props[f.key] as object))) }
}
const idle = (note: NoteDetail): SaveState => ['unavailable', 'missing'].includes(note.templateStatus) ? 'unavailable' : 'saved'
function readDraft(id: string, key = draftKey(id)): LocalNoteDraft | null {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (!raw || typeof raw !== 'object') return null
    const d = raw as LocalNoteDraft
    return d.patch && typeof d.patch === 'object' && Number.isInteger(d.revision) && typeof d.sessionId === 'string' ? d : null
  } catch { return null }
}

/** Owns an editing session beyond the mounted page: a navigation flush may finish after unmount. */
export class NoteSession {
  private base: NoteDetail
  private pending: NotePatch = {}
  private inFlight: NotePatch = {}
  private running: Promise<boolean> | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private composing = false
  private listeners = new Set<() => void>()
  readonly sessionId = crypto.randomUUID()
  readonly docId: string
  private failures = 0
  private snapshot: SessionSnapshot
  private client: AppClient
  private changed: (membership: boolean) => void
  private newTemplate?: string
  private recoveries: { key: string; draft: LocalNoteDraft }[] = []
  constructor(client: AppClient, note: NoteDetail, changed: (membership: boolean) => void = () => {}, newTemplate?: string) {
    this.client = client
    this.changed = changed
    this.newTemplate = newTemplate
    this.base = note
    this.docId = note.id
    const stored = readDraft(note.id)
    if (stored) this.recoveries.push({ key: draftKey(note.id), draft: stored })
    let storageError: string | null = null
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)
        if (!key?.startsWith(draftKey(note.id) + ':pending:')) continue
        const draft = readDraft(note.id, key)
        if (draft) this.recoveries.push({ key, draft })
      }
    } catch { storageError = '本机草稿无法读取，请保留本页并重试。' }
    const recovery = this.recoveries[0]?.draft ?? null
    this.snapshot = { note, state: idle(note), dirty: false, error: storageError, latest: null,
      recovery, resetKey: 0 }
  }
  getSnapshot = () => this.snapshot
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
  private emit(patch: Partial<SessionSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch }
    this.listeners.forEach(fn => fn())
  }
  edit(patch: NotePatch) {
    if (this.snapshot.note.trashed) return
    const current = this.snapshot.note
    const same = Object.entries(patch).every(([key, value]) => key === 'props'
      ? Object.entries(patch.props ?? {}).every(([k, v]) => JSON.stringify(v) === JSON.stringify(current.props[k]))
      : JSON.stringify(value) === JSON.stringify(current[key as keyof NoteDetail]))
    if (same) return
    this.pending = merge(this.pending, patch)
    this.emit({ note: applyNotePatch(this.snapshot.note, patch), dirty: true })
    if (this.snapshot.state === 'conflict' || this.snapshot.state === 'failed') this.persist()
    this.schedule()
    if (this.newTemplate && !this.composing && !['failed', 'conflict'].includes(this.snapshot.state)) void this.flush()
  }
  setComposing(value: boolean) {
    this.composing = value
    clearTimeout(this.timer)
    if (!value) { if (this.newTemplate && !['failed', 'conflict'].includes(this.snapshot.state)) void this.flush(); else this.schedule() }
  }
  private schedule() {
    clearTimeout(this.timer)
    if (!this.composing && this.snapshot.state !== 'conflict' && !this.snapshot.note.trashed) {
      this.timer = setTimeout(() => { void this.flush() }, Math.min(30000, 800 * 2 ** Math.min(this.failures, 6)))
    }
  }
  persist(body?: string) {
    if (!this.snapshot.dirty && body === undefined) return
    const unsaved = merge(this.inFlight, this.pending)
    const patch = body === undefined ? unsaved : merge(unsaved, { body })
    try {
      const key = draftKey(this.base.id) + (this.snapshot.recovery ? `:pending:${this.sessionId}` : '')
      localStorage.setItem(key, JSON.stringify({ patch, revision: this.base.revision, sessionId: this.sessionId }))
    } catch { this.emit({ error: '本机草稿无法写入，请保留窗口并重试保存。' }) }
  }
  private clearDraft() {
    try {
      localStorage.removeItem(`${draftKey(this.base.id)}:pending:${this.sessionId}`)
      if (this.snapshot.recovery) return
      const draft = readDraft(this.base.id)
      // Another editor's unreviewed draft is never ours to clear.
      if (draft && draft.sessionId !== this.sessionId) return
      localStorage.removeItem(draftKey(this.base.id))
    }
    catch { this.emit({ error: '笔记已保存，但本机草稿未能清除。' }) }
  }
  private resolveRecovery(): boolean {
    const entry = this.recoveries[0]
    if (!entry) return false
    try {
      if (JSON.stringify(readDraft(this.base.id, entry.key)) !== JSON.stringify(entry.draft)) {
        this.emit({ error: '本机草稿已变化，请重新打开笔记后选择。' }); return false
      }
      localStorage.removeItem(entry.key)
      this.recoveries.shift()
      this.emit({ recovery: this.recoveries[0]?.draft ?? null })
      return true
    } catch { this.emit({ error: '本机草稿无法处理，请重试。' }); return false }
  }
  recover() {
    const draft = this.snapshot.recovery
    if (!draft || !this.resolveRecovery()) return
    this.base = { ...this.base, revision: draft.revision }
    this.emit({ resetKey: this.snapshot.resetKey + 1 })
    this.edit(draft.patch)
    if (!this.snapshot.dirty) this.clearDraft()
  }
  dismissRecovery() { if (!this.resolveRecovery()) return; if (this.snapshot.dirty) this.persist() }
  adopt(note: NoteDetail) {
    const pending = merge(this.inFlight, this.pending)
    // 我有待提交的正文、而最新版本的正文已被别处改过（例如拆出写入块标记）：不静默覆盖，交给用户选。
    if (pending.body !== undefined && note.body !== this.base.body) {
      this.pending = pending
      this.conflict(note)
      return
    }
    this.base = note
    this.pending = pending
    const dirty = Object.keys(pending).length > 0
    this.emit({ note: applyNotePatch(note, pending), dirty, latest: null, state: idle(note), error: null,
      resetKey: this.snapshot.resetKey + (pending.body === undefined ? 1 : 0) })
    if (dirty) { this.persist(); this.schedule() }
  }
  conflict(latest: NoteDetail) {
    this.emit({ state: 'conflict', latest })
    this.persist()
  }
  discard() {
    const latest = this.snapshot.latest
    if (!latest) return
    clearTimeout(this.timer)
    this.base = latest
    this.pending = {}
    this.clearDraft()
    this.emit({ note: latest, state: idle(latest), latest: null, dirty: false, error: null,
      resetKey: this.snapshot.resetKey + 1 })
    this.changed(false)
  }
  overwrite() {
    if (this.snapshot.latest) {
      // Reverted edits are not mine to overwrite, even if latest changed that field.
      this.pending = this.diff(this.pending)
      this.base = this.snapshot.latest
      this.emit({ note: applyNotePatch(this.base, this.pending), resetKey: this.snapshot.resetKey + (this.pending.body === undefined ? 1 : 0) })
    }
    this.emit({ state: idle(this.base), latest: null })
    return this.flush()
  }
  private diff(patch: NotePatch): NotePatch {
    const sent: NotePatch = {}
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'props') {
        const props = Object.fromEntries(Object.entries(patch.props ?? {}).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(this.base.props[k])))
        if (Object.keys(props).length) sent.props = props
      } else if (JSON.stringify(value) !== JSON.stringify(this.base[key as keyof NoteDetail])) Object.assign(sent, { [key]: value })
    }
    return sent
  }
  flush = (): Promise<boolean> => {
    clearTimeout(this.timer)
    if (this.composing || this.snapshot.state === 'conflict' || this.snapshot.note.trashed) return Promise.resolve(false)
    if (this.running) return this.running.then(ok => ok ? this.flush() : false)
    if (!Object.keys(this.pending).length) return Promise.resolve(true)
    const sent = this.diff(this.pending)
    this.pending = {}
    if (!Object.keys(sent).length) {
      this.emit({ dirty: false, state: idle(this.base) }); this.clearDraft(); return Promise.resolve(true)
    }
    this.inFlight = sent
    const revision = this.base.revision
    this.emit({ state: 'saving', error: null })
    // Keep the in-flight patch recoverable during an abrupt close.
    const work = async () => {
      try {
        const creating = !!this.newTemplate
        const result = await this.client.mutate<NoteConflictResult>(creating ? 'notes.create' : 'notes.update', creating ? {
          templateId: this.newTemplate, title: this.base.title, body: this.base.body, props: this.base.props,
          domain: this.base.domain, projectId: this.base.projectId, businessDate: this.base.businessDate, ...sent,
        } : { id: this.base.id, patch: sent, expectedRevision: revision, sessionId: this.sessionId })
        if ('conflict' in result) {
          this.pending = merge(sent, this.pending)
          this.inFlight = {}
          this.emit({ state: 'conflict', latest: result.conflict.latest })
          this.persist()
          return false
        }
        if (creating) this.clearDraft()
        this.newTemplate = undefined
        this.failures = 0
        this.base = result.note
        const dirty = Object.keys(this.pending).length > 0
        this.inFlight = {}
        this.emit({ note: applyNotePatch(result.note, this.pending), state: idle(result.note), dirty })
        if (!dirty) this.clearDraft()
        else this.persist()
        this.changed(creating)
        return true
      } catch (error) {
        this.failures++
        this.pending = merge(sent, this.pending)
        this.inFlight = {}
        this.emit({ state: 'failed', error: error instanceof Error ? error.message : '保存没有完成，请重试。' })
        this.persist()
        return false
      } finally { this.running = null; this.inFlight = {} }
    }
    this.running = work()
    return this.running.then(ok => ok && Object.keys(this.pending).length ? this.flush() : ok)
  }
  /** A whole dirty snapshot is used while an update is in flight, not just the next patch. */
  leave(body?: string) {
    clearTimeout(this.timer)
    // CodeMirror withholds onChange during IME. Capture its live text before the ref is detached.
    if (body !== undefined && body !== this.snapshot.note.body && !this.snapshot.note.trashed) {
      this.pending = merge(this.pending, { body })
      this.emit({ note: applyNotePatch(this.snapshot.note, { body }), dirty: true })
    }
    if (this.snapshot.dirty) this.persist()
    return this.flush()
  }
}
