import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { basename, join, resolve } from 'node:path'
import { parseDocument } from 'yaml'
import { BUILTIN_NOTE_TEMPLATES } from './builtin/index.ts'
import { noteTemplateHash } from './template-normalize.ts'
import { parseNoteTemplate } from './template-parse.ts'
import type { NoteTemplateDiagnostic, NoteTemplateEntry, NoteTemplateSaveInput, NoteTemplateSaveResult, NoteTemplateSeedFlag } from './template-types.ts'

class UnsafeTemplatePath extends Error {}
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'
const samePath = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
const hasControl = (s: string) => [...s].some(c => c.charCodeAt(0) < 32)
type Cache = { stamp: string; entry: NoteTemplateEntry }

export class NoteTemplateStore {
  readonly root: string
  #dataDir: string
  #clock: () => number
  #flag: NoteTemplateSeedFlag
  #cache = new Map<string, Cache>()
  #seedDiagnostics: NoteTemplateDiagnostic[] = []

  constructor(dataDir: string, clock: () => number, seedFlag: NoteTemplateSeedFlag) {
    this.#dataDir = resolve(dataDir); this.root = join(this.#dataDir, '模板'); this.#clock = clock; this.#flag = seedFlag
  }

  /** 扫描不产生文件；不可用条目仍返回，调用方须检查 status。 */
  list(): NoteTemplateEntry[] { return structuredClone(this.#scan().entries) }

  /** 重复 ID 返回带 error 诊断的不可用条目；缺失才返回 null。 */
  get(id: string): NoteTemplateEntry | null {
    const matches = this.list().filter(e => e.id === id)
    return matches.find(e => !idRecovered(e)) ?? matches[0] ?? null
  }

  /** 包含跳过路径的 warning 及所有条目诊断。 */
  diagnostics(): NoteTemplateDiagnostic[] { return structuredClone(this.#scan().diagnostics) }

  ensureSeeded(): void {
    if (this.#flag.getFlag()) return
    this.#ensureRoot()
    this.#seedDiagnostics = []
    for (const builtin of BUILTIN_NOTE_TEMPLATES) {
      // 存在的普通文件和不可跟随的链接都不覆盖。
      if (this.#stat(join(this.root, builtin.file))) continue
      const occupied = this.list().filter(e => e.id === builtin.id)
      if (occupied.length) {
        this.#seedDiagnostics.push({ level: 'warning', code: 'duplicate_template_id', file: builtin.file, message: `内置模板编号已被占用，跳过初始化：${occupied.map(e => e.file).join('、')}` })
        continue
      }
      const result = this.#write(builtin.file, builtin.text, null)
      if (!result.ok && result.code !== 'CONFLICT') throw new Error(`内置模板初始化失败：${JSON.stringify(result)}`)
    }
    this.#flag.setFlag()
  }

  save(input: NoteTemplateSaveInput): NoteTemplateSaveResult {
    try { return this.#save(input) }
    catch (e) { if (e instanceof UnsafeTemplatePath) return { ok: false, code: 'FORBIDDEN', message: e.message }; throw e }
  }

  duplicate(id: string): NoteTemplateSaveResult {
    const original = this.get(id)
    if (!original || original.status !== 'ok' || !original.definition) return { ok: false, code: 'NOT_FOUND', message: '找不到可复制的模板' }
    const entries = this.list(), ids = new Set(entries.map(e => e.id))
    let copyId = '', file = ''
    for (let n = 1; ; n++) {
      const suffix = `_copy${n === 1 ? '' : n}`
      copyId = `${id.slice(0, 32 - suffix.length)}${suffix}`
      file = `${original.file.slice(0, -3)}${suffix}.md`
      if (!ids.has(copyId) && !this.#stat(join(this.root, file))) break
    }
    // 只改头部 id / name，保留未知属性、注释和骨架。
    const opening = /^(?:\uFEFF)?---\r?\n/.exec(original.text)!
    const end = /^---[ \t]*\r?$/gm; end.lastIndex = opening[0].length
    const closing = end.exec(original.text)!
    const doc = parseDocument(original.text.slice(opening[0].length, closing.index), { schema: 'core', uniqueKeys: true })
    doc.set('id', copyId)
    doc.set('name', `${[...original.definition.name].slice(0, 16).join('')}（副本）`)
    const text = `${opening[0]}${String(doc)}${original.text.slice(closing.index)}`
    return this.save({ file, text, expectedFileHash: null })
  }

  restoreBuiltin(id: string): NoteTemplateSaveResult {
    const builtin = BUILTIN_NOTE_TEMPLATES.find(b => b.id === id)
    if (!builtin) return { ok: false, code: 'NOT_FOUND', message: '找不到该内置模板' }
    const occupied = this.list().filter(e => e.id === id)
    if (occupied.length) return { ok: false, code: 'INVALID_TEMPLATE', diagnostics: [{ level: 'error', code: 'duplicate_template_id', file: builtin.file, message: `内置模板编号已被占用：${occupied.map(e => e.file).join('、')}` }] }
    return this.save({ file: builtin.file, text: builtin.text, expectedFileHash: null })
  }

  #save(input: NoteTemplateSaveInput): NoteTemplateSaveResult {
    const entries = this.#scan().entries
    const matches = 'id' in input && input.id !== undefined ? entries.filter(e => e.id === input.id) : []
    if (matches.length > 1) return { ok: false, code: 'INVALID_TEMPLATE', diagnostics: matches.flatMap(e => e.diagnostics.filter(d => d.code === 'duplicate_template_id')) }
    const file = input.file ?? matches[0]?.file ?? `${input.id}.md`
    this.#filename(file)
    if (typeof input.text !== 'string' || (input.expectedFileHash !== null && typeof input.expectedFileHash !== 'string')) throw new TypeError('模板正文或预期哈希不合法')
    const parsed = parseNoteTemplate(input.text, file)
    if (input.id !== undefined && parsed.id !== input.id) parsed.diagnostics.push({ level: 'error', code: 'bad_id', file, path: 'id', message: '保存的模板编号与请求编号不同' })
    if (parsed.id) {
      const duplicates = entries.filter(e => e.id === parsed.id && !samePath(e.file, file))
      if (duplicates.length) parsed.diagnostics.push({ level: 'error', code: 'duplicate_template_id', file, message: `模板编号重复：${[file, ...duplicates.map(e => e.file)].join('、')}` })
    }
    if (parsed.diagnostics.some(d => d.level === 'error')) return { ok: false, code: 'INVALID_TEMPLATE', diagnostics: parsed.diagnostics }
    return this.#write(file, input.text, input.expectedFileHash)
  }

  #write(file: string, text: string, expectedFileHash: string | null): NoteTemplateSaveResult {
    this.#ensureRoot()
    const target = this.#path(file)
    const current = this.#current(file)
    const conflict = (value: { text: string; hash: string } | null): NoteTemplateSaveResult => ({ ok: false, code: 'CONFLICT', file, currentText: value?.text ?? null, currentFileHash: value?.hash ?? null })
    if ((current?.hash ?? null) !== expectedFileHash) return conflict(current)
    const tempName = `.${file}.${this.#clock()}.${randomUUID()}.tmp`, temp = this.#path(tempName)
    let ownTemp = false, failed = false
    try {
      const fd = fs.openSync(temp, 'wx', 0o600); ownTemp = true
      try {
        this.#path(tempName)
        const opened = fs.fstatSync(fd), named = fs.lstatSync(temp)
        if (opened.ino !== named.ino || opened.dev !== named.dev || opened.nlink !== 1) throw new UnsafeTemplatePath('临时文件已被替换')
        fs.writeFileSync(fd, text, 'utf8'); fs.fsyncSync(fd)
      } finally { fs.closeSync(fd) }
      // 临时文件写完后再核对一次前像，避免把写入期间的外部编辑覆盖掉。
      const latest = this.#current(file)
      if ((latest?.hash ?? null) !== expectedFileHash) { failed = true; return conflict(latest) }
      this.#path(file); this.#path(tempName)
      // 新建在改名前复核目标不存在；与现有原子写契约一致，接受复核后的极小竞争窗口。
      fs.renameSync(temp, target); ownTemp = false
    } catch (e) {
      failed = true
      throw e
    } finally {
      if (ownTemp) this.#cleanupTemp(tempName, failed)
    }
    this.#cache.delete(file)
    const saved = this.#scan().entries.find(e => e.file === file)
    if (!saved) throw new Error('模板写入后未能重新读取')
    return { ok: true, entry: structuredClone(saved) }
  }

  #cleanupTemp(name: string, preserveOriginalError: boolean): void {
    try {
      const temp = join(this.root, name)
      if (this.#stat(temp)) { this.#path(name); fs.unlinkSync(temp) }
    } catch (e) {
      // 清理错误不能盖掉原始异常；遗留临时文件由扫描给出 warning。
      if (!preserveOriginalError) throw e
    }
  }

  #stat(path: string): fs.Stats | null {
    try { return fs.lstatSync(path) } catch (e) { if (missing(e)) return null; throw e }
  }

  #filename(file: string): void {
    if (!file || file !== basename(file) || hasControl(file) || /[\\/:<>"|?*]/.test(file) || !/\.md$/i.test(file) || file.startsWith('.') || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(file)) throw new UnsafeTemplatePath('模板文件名不合法')
  }

  #path(name = ''): string {
    const expectedRoot = join(fs.realpathSync(this.#dataDir), '模板')
    const rootStat = this.#stat(this.root)
    if (rootStat && (rootStat.isSymbolicLink() || !rootStat.isDirectory() || !samePath(fs.realpathSync(this.root), expectedRoot))) throw new UnsafeTemplatePath('模板目录不是普通目录，已跳过')
    const path = name ? join(this.root, name) : this.root
    if (name) {
      if (name !== basename(name) || hasControl(name) || /[\\/:]/.test(name)) throw new UnsafeTemplatePath('模板路径不合法')
      const stat = this.#stat(path)
      if (stat && (stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1 || !samePath(fs.realpathSync(path), join(expectedRoot, name)))) throw new UnsafeTemplatePath('模板中不允许符号链接、目录联接、子目录或硬链接，已跳过')
    }
    return path
  }

  #ensureRoot(): void { this.#path(); if (!this.#stat(this.root)) fs.mkdirSync(this.root); this.#path() }

  #read(file: string): Buffer {
    const path = this.#path(file), stat = fs.lstatSync(path)
    const fd = fs.openSync(path, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
    try {
      const opened = fs.fstatSync(fd)
      this.#path(file)
      if (!opened.isFile() || opened.ino !== stat.ino || opened.dev !== stat.dev || opened.nlink > 1) throw new UnsafeTemplatePath('模板在读取期间被替换')
      return fs.readFileSync(fd)
    } finally { fs.closeSync(fd) }
  }

  #current(file: string): { text: string; hash: string } | null {
    if (!this.#stat(this.#path(file))) return null
    const raw = this.#read(file)
    return { text: raw.toString('utf8'), hash: noteTemplateHash(raw) }
  }

  #scan(): { entries: NoteTemplateEntry[]; diagnostics: NoteTemplateDiagnostic[] } {
    const diagnostics: NoteTemplateDiagnostic[] = [...this.#seedDiagnostics], entries: NoteTemplateEntry[] = [], seen = new Set<string>()
    const warning = (file: string, error: unknown) => diagnostics.push({ level: 'warning', code: error instanceof UnsafeTemplatePath ? 'skipped_path' : 'io_error', file, message: error instanceof Error ? error.message : String(error) })
    try { this.#path() } catch (e) { if (!(e instanceof UnsafeTemplatePath)) throw e; warning('模板', e); this.#cache.clear(); return { entries, diagnostics } }
    if (!this.#stat(this.root)) { this.#cache.clear(); return { entries, diagnostics } }
    for (const file of fs.readdirSync(this.root).toSorted()) {
      try {
        if (/^\..+\.-?\d+(?:\.\d+)?\.[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\.tmp$/i.test(file)) {
          warning(file, new UnsafeTemplatePath('发现遗留的模板临时文件，已跳过'))
          continue
        }
        // 在扩展名过滤前检查路径，目录与链接始终给出 warning。
        const path = this.#path(file)
        if (!/\.md$/i.test(file)) continue
        seen.add(file)
        const stat = fs.lstatSync(path), stamp = `${stat.size}:${stat.mtimeMs}`
        let cached = this.#cache.get(file)
        if (stat.size > 64 * 1024) {
          cached = { stamp, entry: { file, text: '', id: null, fileHash: '', defHash: null, status: 'unavailable', definition: null, body: '', diagnostics: [{ level: 'error', code: 'limits', file, message: '模板文件超过 64 KB' }] } }
          this.#cache.set(file, cached)
        } else if (!cached || cached.stamp !== stamp) {
          const raw = this.#read(file), hash = noteTemplateHash(raw)
          if (cached?.entry.fileHash === hash) cached = { stamp, entry: cached.entry }
          else {
            const entry = parseNoteTemplate(raw.toString('utf8'), file)
            entry.fileHash = hash // 原始字节；不以 UTF-8 解码后的文本代替。
            cached = { stamp, entry }
          }
          this.#cache.set(file, cached)
        }
        entries.push(structuredClone(cached.entry))
      } catch (e) { warning(file, e); this.#cache.delete(file) }
    }
    for (const file of this.#cache.keys()) if (!seen.has(file)) this.#cache.delete(file)
    const groups = new Map<string, NoteTemplateEntry[]>()
    for (const entry of entries) if (entry.id && !idRecovered(entry)) groups.set(entry.id, [...(groups.get(entry.id) ?? []), entry])
    for (const group of groups.values()) if (group.length > 1) for (const entry of group) {
      entry.status = 'unavailable'; entry.definition = null; entry.defHash = null
      entry.diagnostics.push({ level: 'error', code: 'duplicate_template_id', file: entry.file, message: `模板编号重复：${group.map(e => e.file).join('、')}` })
    }
    diagnostics.push(...entries.flatMap(e => e.diagnostics))
    return { entries, diagnostics }
  }
}

/** 编号是从损坏的 YAML 文件头里用正则恢复的（只用于区分「有误」与「缺失」）。 */
function idRecovered(entry: NoteTemplateEntry): boolean {
  return entry.diagnostics.some(d => d.code === 'yaml_syntax')
}
