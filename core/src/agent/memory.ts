import { randomUUID } from 'node:crypto'
import { constants, existsSync, lstatSync, realpathSync, readdirSync, openSync, closeSync, fstatSync,
  readFileSync, readSync, writeFileSync, fsyncSync, renameSync, unlinkSync, mkdirSync } from 'node:fs'
import { join, resolve, relative, sep } from 'node:path'
import { RpcError } from '../errors.ts'
import { object, str, oneOf, optional, ValidationError } from '../validate.ts'
import { businessDateTimeParts, localOffsetText, parseReminderInstant } from '../domain/date.ts'
import { MEMORY_TYPES, type Memory, type MemoryIndex, type MemoryRecent } from './memory-types.ts'

export const MEMORY_METHODS = ['memory.index', 'memory.get', 'memory.search', 'memory.write',
  'memory.supersede', 'memory.deactivate', 'memory.undo'] as const
const idCheck = str({ min: 1, max: 128, pattern: /^[a-zA-Z0-9_-]+$/ })
const hasControl = (s: string) => Array.from(s).some(c => {
  const n = c.codePointAt(0)!
  return n < 32 || n === 127 || n === 0x2028 || n === 0x2029
})
const sentence = (v: unknown): string => {
  const s = str({ min: 1, max: 2000 })(v).trim()
  if (!s || hasControl(s)) throw new ValidationError('', '正文要求一句话，不能换行')
  return s
}
const sourceCheck = (v: unknown): string | string[] => {
  if (Array.isArray(v)) {
    if (v.length > 100) throw new ValidationError('', '来源过多')
    return v.map(x => str({ min: 1, max: 200 })(x))
  }
  return str({ min: 1, max: 200 })(v)
}
const scopeCheck = (v: unknown): string => {
  const s = str({ min: 1, max: 200 })(v).trim()
  if (!s || hasControl(s)) throw new ValidationError('', '范围要求单行文字')
  return s
}
const fields = { type: oneOf(MEMORY_TYPES), text: sentence, scope: scopeCheck,
  basis: oneOf(['明说', '看出来']), source: sourceCheck }
const schema = object({ id: idCheck, ...fields, created: str({ max: 40 }), updated: str({ max: 40 }),
  status: oneOf(['有效', '已被取代', '已停用']), supersededBy: (v: unknown) => v === null ? null : idCheck(v) })
type Snapshot = { path: string; id: string; before: string | null; after: string }
interface Entry {
  at: string; opId: string; actor: { client: string; session?: string }; action: string
  phase: 'prepare' | 'commit' | 'use'; changes: Snapshot[]; undoOf?: string; memoryId?: string
}
type Stored = { memory: Memory; raw: string; path: string }
const samePath = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
const normalized = (s: string) => s.toLowerCase().replace(/[\p{P}\p{Z}\p{S}]/gu, '')

/** 只支持本功能字段需要的 YAML 标量和字符串数组；不用宽泛 YAML 反序列化器。 */
export function parseMemory(raw: string): Memory {
  const lines = raw.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n').split('\n')
  const end = lines.indexOf('---', 1)
  if (lines[0] !== '---' || end < 0) throw new Error('缺少文件头边界')
  const values: Record<string, unknown> = {}
  for (let i = 1; i < end; i++) {
    const line = lines[i]!
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    const match = /^(\w+):\s*(.*)$/.exec(line)
    if (!match || Object.hasOwn(values, match[1]!)) throw new Error('文件头字段格式错误或重复')
    const key = match[1]!, value = match[2]!.trim()
    if (value === '' && key === 'source' && /^\s+- /.test(lines[i + 1] ?? '')) {
      const source: string[] = []
      while (i + 1 < end && /^\s+- /.test(lines[i + 1]!)) source.push(scalar(lines[++i]!.replace(/^\s+- /, '')) as string)
      values[key] = source
    } else values[key] = scalar(value)
  }
  const m = schema({ ...values, text: lines.slice(end + 1).join('\n').trim() }) as Memory
  if (parseReminderInstant(m.created) === null || parseReminderInstant(m.updated) === null
      || !/[Zz]|[+-]\d\d:\d\d$/.test(m.created) || !/[Zz]|[+-]\d\d:\d\d$/.test(m.updated)) throw new Error('日期需要绝对时刻和时区')
  if ((m.status === '已被取代') !== (m.supersededBy !== null)) throw new Error('取代状态与编号不一致')
  return m
}
function scalar(s: string): unknown {
  if (s === '' || s === 'null' || s === '~') return null
  if (s.startsWith('"') || s.startsWith('[')) return JSON.parse(s)
  if (s.startsWith("'")) {
    if (!s.endsWith("'")) throw new Error('引号没有闭合')
    return s.slice(1, -1).replaceAll("''", "'")
  }
  return s.replace(/\s+#.*$/, '').trim()
}
export function formatMemory(m: Memory): string {
  const { text, ...head } = m
  return `---\n${Object.entries(head).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n')}\n---\n\n${text}\n`
}

/** 由主进程持有唯一实例；所有请求共用队列。文件与数据库、同步完全独立。 */
export class AgentMemory {
  readonly root: string
  readonly #dataDir: string
  readonly #now: () => number
  readonly #changed: () => void
  readonly #cache = new Map<string, { stamp: string; value?: Stored; error?: string }>()
  readonly #used = new Map<string, string>()
  #logCache: { stamp: string; entries: Entry[]; bad: number[] } | undefined
  #queue: Promise<unknown> = Promise.resolve()
  constructor(dataDir: string, now: () => number = Date.now, changed: () => void = () => {}) {
    this.#dataDir = resolve(dataDir); this.root = join(this.#dataDir, '记忆'); this.#now = now; this.#changed = changed
  }

  dispatch(method: unknown, params: unknown = {}, actor?: unknown): Promise<unknown> {
    return this.#enqueue(() => {
      if (typeof method !== 'string' || !(MEMORY_METHODS as readonly string[]).includes(method)) throw new RpcError('UNKNOWN_METHOD', '未知方法')
      try { return this.#dispatch(method, params, actor) }
      catch (e) { if (e instanceof ValidationError) throw new RpcError('BAD_PARAMS', '记忆参数不合法'); throw e }
    })
  }
  recent(): Promise<MemoryRecent> {
    return this.#enqueue(() => {
      const state = this.#scan(), log = this.#journalState().entries
      const undone = new Set(log.filter(e => e.phase === 'prepare' && e.undoOf).map(e => e.undoOf))
      const committed = new Set(log.filter(e => e.phase === 'commit').map(e => e.opId))
      return { ...this.#index(state), changes: log.filter(e => e.phase === 'prepare' && committed.has(e.opId)).slice(-20).toReversed().map(e => ({
        at: e.at, opId: e.opId, actor: e.actor, action: e.action, undone: undone.has(e.opId),
        memories: e.changes.map(c => ({ ...parseMemory(c.after), status: state.items.get(c.id)?.memory.status ?? '已停用' })),
      })) }
    })
  }
  folder(): Promise<string> { return this.#enqueue(() => { this.#ensure(); this.#scan(); return this.root }) }
  #enqueue<T>(run: () => T): Promise<T> {
    const result = this.#queue.then(run)
    this.#queue = result.then(() => undefined, () => undefined)
    return result
  }
  #at(): string {
    const ms = this.#now(), p = businessDateTimeParts(ms)
    return `${p.date}T${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}:${String(new Date(ms).getSeconds()).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}${localOffsetText(ms)}`
  }
  #dispatch(method: string, params: unknown, actor: unknown): unknown {
    // 先校验参数，再扫描磁盘；路径参数从不进入文件系统层。
    const p = method === 'memory.index' ? object({})(params)
      : method === 'memory.get' || method === 'memory.deactivate' ? object({ id: idCheck })(params)
        : method === 'memory.search' ? object({ q: str({ min: 1, max: 200 }), type: optional(fields.type), scope: optional(fields.scope) })(params)
          : method === 'memory.write' ? object(fields)(params)
            : method === 'memory.supersede' ? object({ id: idCheck, text: sentence, basis: optional(fields.basis), source: optional(sourceCheck) })(params)
              : object({ opId: idCheck })(params)
    const v = p as Record<string, any>
    const state = this.#scan()
    if (method === 'memory.index') return this.#index(state)
    if (method === 'memory.search') return [...state.items.values()].map(s => s.memory).filter(m => m.status === '有效'
      && (!v.type || m.type === v.type) && (!v.scope || m.scope === v.scope) && `${m.text} ${m.scope}`.toLowerCase().includes(v.q.toLowerCase()))
    if (method === 'memory.undo') return this.#undo(v.opId, state.items, actor)
    if (method === 'memory.get') {
      const m = this.#get(state.items, v.id).memory
      const at = this.#at()
      // 变更记录有坏行时只读：最近使用只记在内存里，不往说不清的日志上追加（1.6 复验 N2）。
      if (!this.#journalState().bad.length) this.#append({ at, opId: randomUUID(), actor: this.#actor(actor), action: '使用', phase: 'use', memoryId: m.id, changes: [] })
      this.#used.set(m.id, at); this.#index(state)
      return m
    }
    if (method === 'memory.write') {
      const match = [...state.items.values()].filter(s => s.memory.status === '有效' && s.memory.type === v.type && s.memory.scope === v.scope)
        .map(s => ({ s, score: similarity(s.memory.text, v.text) })).toSorted((a, b) => b.score - a.score)[0]
      const old = match && match.score >= 0.8 ? match.s : undefined
      const m: Memory = { id: old?.memory.id ?? randomUUID(), type: v.type, scope: v.scope, basis: v.basis, source: v.source,
        created: old?.memory.created ?? this.#at(), updated: this.#at(), status: '有效', supersededBy: null, text: v.text }
      const opId = this.#save([this.#snapshot(m, old)], old ? '更新' : '记住', actor)
      return { opId, memory: m, action: old ? 'updated' : 'created' }
    }
    const old = this.#get(state.items, v.id)
    if (old.memory.status !== '有效') throw new RpcError('BAD_PARAMS', '只能取代或停用有效记忆')
    if (method === 'memory.deactivate') {
      const m = { ...old.memory, status: '已停用' as const, updated: this.#at() }
      return { opId: this.#save([this.#snapshot(m, old)], '停用', actor), memory: m }
    }
    const m: Memory = { ...old.memory, id: randomUUID(), text: v.text, basis: v.basis ?? old.memory.basis,
      source: v.source ?? old.memory.source, created: this.#at(), updated: this.#at() }
    return { opId: this.#save([this.#snapshot({ ...old.memory, status: '已被取代', supersededBy: m.id, updated: this.#at() }, old), this.#snapshot(m)], '取代', actor), memory: m }
  }
  #get(items: Map<string, Stored>, id: string): Stored {
    const s = items.get(id)
    if (!s) throw new RpcError('NOT_FOUND', '记忆不存在或格式错误')
    return s
  }
  #actor(raw: unknown): Entry['actor'] {
    const a = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
    return { client: typeof a.client === 'string' ? a.client.slice(0, 200) : '本机设置',
      ...(typeof a.session === 'string' ? { session: a.session.slice(0, 200) } : {}) }
  }
  #snapshot(m: Memory, old?: Stored): Snapshot {
    const title = m.text.replace(/[^\p{L}\p{N}]/gu, '').slice(0, 20) || '记忆'
    return { id: m.id, path: old?.path ?? `${m.type}/${m.id}-${title}.md`, before: old?.raw ?? null, after: formatMemory(m) }
  }
  #undo(opId: string, items: Map<string, Stored>, actor: unknown) {
    const log = this.#journal()
    const entry = log.find(e => e.opId === opId && e.phase === 'prepare')
    if (!entry) throw new RpcError('NOT_FOUND', '记忆操作不存在')
    if (log.some(e => e.undoOf === opId)) return { undone: 0, skipped: [{ id: '', reason: '这次操作已经撤销过' }] }
    const skipped: { id: string; reason: string }[] = [], changes: Snapshot[] = []
    for (const c of entry.changes) {
      const current = items.get(c.id)
      if (!current || current.raw !== c.after || current.path !== c.path) { skipped.push({ id: c.id, reason: '之后又被修改、移走或格式损坏，已保留当前文件' }); continue }
      // 新增的撤销也只能停用：保留原文件及其证据，目录中消失。
      const after = c.before ?? formatMemory({ ...current.memory, status: '已停用', supersededBy: null, updated: this.#at() })
      changes.push({ ...c, before: current.raw, after })
    }
    if (changes.length) this.#save(changes, '撤销', actor, opId)
    return { undone: changes.length, skipped }
  }
  #save(changes: Snapshot[], action: string, actor: unknown, undoOf?: string): string {
    const a = actor && typeof actor === 'object' ? actor as Record<string, unknown> : {}
    const opId = a.opId === undefined ? randomUUID() : idCheck(a.opId)
    if (this.#journal().some(e => e.opId === opId)) throw new RpcError('BAD_PARAMS', '记忆操作批次已存在，请先读取记忆确认结果')
    this.#ensure()
    const entry: Entry = { at: this.#at(), opId, actor: this.#actor(actor), action, changes, phase: 'prepare', ...(undoOf ? { undoOf } : {}) }
    // 先验证全部路径和前像，再写日志意图。落盘中断后只恢复仍匹配前像/后像的文件。
    for (const c of changes) {
      const path = this.#path(c.path)
      const raw = existsSync(path) ? this.#read(c.path) : null
      if (raw !== c.before) throw new RpcError('BAD_PARAMS', '记忆刚被手动修改，请重新读取后重试')
    }
    this.#append(entry)
    this.#apply(entry)
    this.#index(this.#scan())
    this.#changed()
    return opId
  }
  #apply(entry: Entry): void {
    for (const c of entry.changes) {
      const current = existsSync(this.#path(c.path)) ? this.#read(c.path) : null
      if (current !== c.after && current !== c.before) throw new RpcError('INTERNAL', '未完成的记忆操作遇到手改冲突，请检查变更记录')
    }
    for (const c of entry.changes) if (!existsSync(this.#path(c.path)) || this.#read(c.path) !== c.after) this.#atomic(c.path, c.after)
    this.#append({ ...entry, phase: 'commit', changes: [] })
  }
  #ensure(): void {
    this.#path('')
    if (!existsSync(this.root)) mkdirSync(this.root)
    for (const type of MEMORY_TYPES) { const path = this.#path(type); if (!existsSync(path)) mkdirSync(path) }
  }
  #path(name: string): string {
    if (name && (name.includes('\\') || hasControl(name) || name.includes(':') || name.split('/').some(s => !s || s === '.' || s === '..'))) throw new RpcError('FORBIDDEN', '记忆路径不允许')
    const path = resolve(this.root, name)
    if (path !== this.root && !path.startsWith(this.root + sep)) throw new RpcError('FORBIDDEN', '记忆路径不允许')
    const expected = join(realpathSync(this.#dataDir), '记忆')
    for (const p of [this.root, ...relative(this.root, path).split(sep).filter(Boolean).map((_, i, parts) => join(this.root, ...parts.slice(0, i + 1)))]) {
      if (!existsSync(p)) {
        // exists 对悬空符号链接为假；lstat 仍能识别，不能将它当作新文件覆盖。
        try { if (lstatSync(p).isSymbolicLink()) throw new RpcError('FORBIDDEN', '记忆中不允许符号链接或目录联接') }
        catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
        continue
      }
      const stat = lstatSync(p)
      const real = realpathSync(p), expectedPath = join(expected, relative(this.root, p))
      if (stat.isSymbolicLink() || !samePath(real, expectedPath) || (stat.isFile() && stat.nlink > 1)) throw new RpcError('FORBIDDEN', '记忆中不允许符号链接、目录联接或硬链接')
    }
    return path
  }
  #read(name: string): string {
    const path = this.#path(name), stat = lstatSync(path)
    if (!stat.isFile()) throw new Error('记忆文件不是普通文件')
    if (name !== '变更记录.jsonl' && name !== '目录.md' && stat.size > 64 * 1024) throw new Error('记忆文件过大，已跳过')
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const opened = fstatSync(fd)
      this.#path(name)
      if (opened.ino !== stat.ino || opened.dev !== stat.dev || opened.nlink > 1) throw new RpcError('FORBIDDEN', '记忆文件在读取期间被替换')
      return readFileSync(fd, 'utf8')
    } finally { closeSync(fd) }
  }
  #atomic(name: string, raw: string): void {
    const target = this.#path(name), tempName = `${name}.${randomUUID()}.tmp`, temp = this.#path(tempName)
    try {
      const fd = openSync(temp, 'wx', 0o600)
      try {
        this.#path(tempName)
        const opened = fstatSync(fd), current = lstatSync(temp)
        if (opened.ino !== current.ino || opened.dev !== current.dev || opened.nlink > 1) throw new RpcError('FORBIDDEN', '临时文件在写入期间被替换')
        writeFileSync(fd, raw, 'utf8'); fsyncSync(fd)
      } finally { closeSync(fd) }
      this.#path(name); this.#path(tempName); renameSync(temp, target)
    }
    finally { if (existsSync(temp)) { this.#path(tempName); unlinkSync(temp) } }
  }
  #append(entry: Entry): void {
    const name = '变更记录.jsonl', path = this.#path(name)
    const line = JSON.stringify(entry) + '\n'
    if (!existsSync(path)) { this.#atomic(name, line); this.#logCache = { stamp: this.#stamp(path), entries: [entry], bad: [] }; return }
    const cached = this.#logCache?.stamp === this.#stamp(path) ? this.#logCache : undefined
    // 日志是唯一的追加文件；不重写既有行。记忆正文和目录全部临时写入、原子改名。
    const stat = lstatSync(path), fd = openSync(path, constants.O_APPEND | constants.O_RDWR | (constants.O_NOFOLLOW ?? 0))
    try {
      this.#path(name)
      const opened = fstatSync(fd)
      if (!opened.isFile() || opened.ino !== stat.ino || opened.dev !== stat.dev || opened.nlink > 1) throw new RpcError('FORBIDDEN', '变更记录在写入期间被替换')
      // 手改后末尾可能没有换行：先补一个，免得新记录和最后一行粘成一行坏行（1.6 复验 N2）。
      const tail = Buffer.alloc(1)
      const lead = opened.size > 0 && readSync(fd, tail, 0, 1, opened.size - 1) === 1 && tail[0] !== 0x0a ? '\n' : ''
      writeFileSync(fd, lead + line, 'utf8'); fsyncSync(fd)
    } finally { closeSync(fd) }
    this.#logCache = cached ? { stamp: this.#stamp(path), entries: [...cached.entries, entry], bad: cached.bad } : undefined
  }
  #stamp(path: string): string {
    const s = lstatSync(path, { bigint: true })
    return `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`
  }
  /** 读路径用：坏行跳过并记下行号，不让一行手改坏了整个记忆功能（1.6 打包前复核 I3）。 */
  #journalState(): { entries: Entry[]; bad: number[] } {
    if (!existsSync(this.#path('变更记录.jsonl'))) return { entries: [], bad: [] }
    const stamp = this.#stamp(join(this.root, '变更记录.jsonl'))
    if (this.#logCache?.stamp === stamp) return this.#logCache
    let raw: string
    try { raw = this.#read('变更记录.jsonl') }
    catch (e) { if (e instanceof RpcError) throw e; throw new RpcError('INTERNAL', '变更记录.jsonl 无法读取，请检查该文件') }
    const entries: Entry[] = [], bad: number[] = []
    raw.split('\n').forEach((line, n) => {
      if (!line.trim()) return
      try { entries.push(parseEntry(line)) } catch { bad.push(n + 1) }
    })
    this.#logCache = { stamp, entries, bad }
    return this.#logCache
  }
  /** 写路径用：变更记录有坏行时一律不写，免得在说不清的历史上再叠改动。 */
  #journal(): Entry[] {
    const { entries, bad } = this.#journalState()
    if (bad.length) throw new RpcError('INTERNAL', `变更记录.jsonl ${badLines(bad)}格式错误，未写入任何新改动，请检查该文件`)
    return entries
  }
  #scan(): { items: Map<string, Stored>; errors: MemoryIndex['errors'] } {
    this.#path('')
    const items = new Map<string, Stored>(), errors: MemoryIndex['errors'] = [], duplicates = new Set<string>()
    if (!existsSync(this.root)) return { items, errors }
    const journal = this.#journalState(), log = journal.entries, committed = new Set(log.filter(e => e.phase === 'commit').map(e => e.opId))
    if (journal.bad.length) errors.push({ file: '变更记录.jsonl', reason: `${badLines(journal.bad)}格式错误，已跳过；修好之前不能写入新记忆` })
    for (const e of log) {
      // 有坏行时可能正是那条「完成」丢了，不补做未完成的操作，等发起人修好文件。
      if (!journal.bad.length && e.phase === 'prepare' && !committed.has(e.opId)) this.#apply(e)
      if (e.phase === 'use' && e.memoryId) this.#used.set(e.memoryId, e.at)
    }
    const seen = new Set<string>()
    // 根目录本身是链接时上面的 #path('') 已整体拒绝；分类文件夹和条目里的链接只当坏条目跳过并提示。
    const linked = (file: string, check: () => unknown, after = '已跳过'): boolean => {
      try { check(); return false }
      catch (e) { if (!(e instanceof RpcError && e.code === 'FORBIDDEN')) throw e; errors.push({ file, reason: `${e.message}，${after}` }); return true }
    }
    for (const type of MEMORY_TYPES) {
      // 写入前会检查全部分类文件夹，所以这里要说清：不只是跳过，写入也停了（1.6 复验 N1）。
      if (linked(type, () => this.#path(type), '已跳过；换成普通文件夹之前不能写入、撤销或打开记忆文件夹')) continue
      const folder = this.#path(type)
      if (!existsSync(folder)) continue
      for (const name of readdirSync(folder)) {
        const path = `${type}/${name}`
        if (linked(path, () => this.#path(path))) continue
        if (!name.endsWith('.md')) continue
        seen.add(path)
        const stat = lstatSync(join(this.root, path), { bigint: true })
        const stamp = `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
        let cached = this.#cache.get(path)
        if (!cached || cached.stamp !== stamp) {
          try {
            const raw = this.#read(path), memory = parseMemory(raw)
            if (memory.type !== type) throw new Error('类型与文件夹不同')
            cached = { stamp, value: { memory, raw, path } }
          } catch (e) {
            if (e instanceof RpcError && e.code === 'FORBIDDEN') { errors.push({ file: path, reason: `${e.message}，已跳过` }); this.#cache.delete(path); continue }
            cached = { stamp, error: '文件头或正文格式错误，已跳过' }
          }
          this.#cache.set(path, cached)
        }
        if (cached.error) errors.push({ file: path, reason: cached.error })
        else if (cached.value) {
          const id = cached.value.memory.id
          if (items.has(id)) { errors.push({ file: items.get(id)!.path, reason: '记忆编号重复，已跳过' }); items.delete(id); duplicates.add(id) }
          if (duplicates.has(id)) errors.push({ file: path, reason: '记忆编号重复，已跳过' })
          else items.set(id, cached.value)
        }
      }
    }
    for (const key of this.#cache.keys()) if (!seen.has(key)) this.#cache.delete(key)
    return { items, errors }
  }
  #index(state: { items: Map<string, Stored>; errors: MemoryIndex['errors'] }): MemoryIndex {
    const lines = [...state.items.values()].filter(s => s.memory.status === '有效').toSorted((a, b) => {
      const rank = (m: Memory) => Math.max(Date.parse(this.#used.get(m.id) ?? m.updated), Date.parse(m.updated))
      return rank(b.memory) - rank(a.memory) || Number(this.#used.has(b.memory.id)) - Number(this.#used.has(a.memory.id))
        || b.memory.updated.localeCompare(a.memory.updated) || a.memory.id.localeCompare(b.memory.id)
    }).slice(0, 120).map(({ memory: m, path }) => `- [${m.type}｜${m.scope}｜${m.basis}] ${m.text}（${m.id}；${path}）`)
    if (existsSync(this.root)) {
      const value = lines.length ? lines.join('\n') + '\n' : ''
      if (!existsSync(this.#path('目录.md')) || this.#read('目录.md') !== value) this.#atomic('目录.md', value)
    }
    return { lines, errors: state.errors }
  }
}

/** 变更记录的一行；任何一处不合格都整行作废。 */
function parseEntry(line: string): Entry {
  const e = JSON.parse(line) as Entry
  idCheck(e.opId)
  if (!['prepare', 'commit', 'use'].includes(e.phase) || typeof e.at !== 'string' || !e.actor || typeof e.actor.client !== 'string' || !Array.isArray(e.changes)) throw new Error()
  for (const c of e.changes) {
    if (typeof c.path !== 'string' || /[\\:]/.test(c.path) || hasControl(c.path) || c.path.split('/').some(s => !s || s === '.' || s === '..')
      || !MEMORY_TYPES.some(type => c.path.startsWith(type + '/')) || c.path.split('/').length !== 2 || !c.path.endsWith('.md')
      || parseMemory(c.after).id !== c.id || (c.before !== null && parseMemory(c.before).id !== c.id)) throw new Error()
  }
  return e
}
const badLines = (bad: number[]) => `第 ${bad.slice(0, 5).join('、')}${bad.length > 5 ? ` 等 ${bad.length}` : ''} 行`

/** 字符二元组相似度；只在同类型、同范围有效条目内比较，agent 仍须先搜索查重。 */
const grams = (s: string) => new Set(Array.from({ length: Math.max(0, s.length - 1) }, (_, n) => s.slice(n, n + 2)))
function similarity(a: string, b: string): number {
  a = normalized(a); b = normalized(b)
  if (a === b) return 1
  const aa = grams(a), bb = grams(b)
  if (!aa.size || !bb.size) return 0
  return 2 * [...aa].filter(x => bb.has(x)).length / (aa.size + bb.size)
}
