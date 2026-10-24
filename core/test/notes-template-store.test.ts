import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NoteTemplateStore } from '../src/notes/template-store.ts'
import { noteTemplateHash } from '../src/notes/template-normalize.ts'
import { BUILTIN_NOTE_TEMPLATES } from '../src/notes/builtin/index.ts'

function setup(t: { after(fn: () => void): void }) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'shanji-note-template-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  let flag = false, flagWrites = 0
  const store = new NoteTemplateStore(dir, () => 12345, { getFlag: () => flag, setFlag: () => { flag = true; flagWrites++ } })
  return { dir, root: join(dir, '模板'), store, flagWrites: () => flagWrites }
}
const raw = (id = 'custom') => `---\nformat: 1\nid: ${id}\nname: 自定义\nfields: [{key: field, label: 字段, type: text}]\n---\n正文\n`

test('首次初始化写三份、只写一次 flag；第二次不写，修改和删除均不触发升级覆盖', t => {
  const h = setup(t)
  assert.deepEqual(h.store.list(), []); assert.equal(fs.existsSync(h.root), false)
  h.store.ensureSeeded()
  assert.equal(h.flagWrites(), 1); assert.equal(h.store.list().length, 3)
  const path = join(h.root, '会议纪要.md'), changed = fs.readFileSync(path, 'utf8') + '用户修改\n'
  fs.writeFileSync(path, changed); fs.unlinkSync(join(h.root, '感悟.md'))
  const modified = fs.statSync(path).mtimeMs
  h.store.ensureSeeded()
  assert.equal(h.flagWrites(), 1); assert.equal(fs.readFileSync(path, 'utf8'), changed)
  assert.equal(fs.statSync(path).mtimeMs, modified); assert.equal(h.store.get('journal'), null)
})

test('初始化目标已存在不覆盖，即使是无效文件；其他两份正常写入', t => {
  const h = setup(t); fs.mkdirSync(h.root)
  fs.writeFileSync(join(h.root, '会议纪要.md'), '用户已有文件')
  h.store.ensureSeeded()
  assert.equal(fs.readFileSync(join(h.root, '会议纪要.md'), 'utf8'), '用户已有文件')
  assert.equal(h.store.list().length, 3); assert.equal(h.flagWrites(), 1)
})

test('初始化跳过已占用的内置 ID 并告警，用户模板仍可用且 flag 只写一次', t => {
  const h = setup(t); fs.mkdirSync(h.root)
  fs.writeFileSync(join(h.root, '用户会议.md'), raw('meeting'))
  h.store.ensureSeeded()
  assert.equal(h.flagWrites(), 1); assert.equal(h.store.list().length, 3)
  assert.equal(h.store.get('meeting')!.status, 'ok')
  assert.equal(fs.existsSync(join(h.root, '会议纪要.md')), false)
  assert.ok(h.store.diagnostics().some(d => d.level === 'warning' && d.file === '会议纪要.md' && d.message.includes('用户会议.md')))
  h.store.ensureSeeded(); assert.equal(h.flagWrites(), 1)
  assert.equal(fs.readFileSync(join(h.root, '用户会议.md'), 'utf8'), raw('meeting'))
})

test('删除后恢复内置；同 ID 已被其他文件占用则拒绝，目标文件被别的内容占用也拒绝', t => {
  const h = setup(t); h.store.ensureSeeded()
  fs.unlinkSync(join(h.root, '会议纪要.md'))
  assert.equal(h.store.restoreBuiltin('meeting').ok, true)
  assert.equal(fs.readFileSync(join(h.root, '会议纪要.md'), 'utf8'), BUILTIN_NOTE_TEMPLATES[0]!.text)
  fs.renameSync(join(h.root, '会议纪要.md'), join(h.root, '占用.md'))
  const occupied = h.store.restoreBuiltin('meeting')
  assert.equal(occupied.ok, false)
  assert.ok(!occupied.ok && occupied.code === 'INVALID_TEMPLATE' && occupied.diagnostics[0]!.message.includes('占用.md'))
  fs.unlinkSync(join(h.root, '占用.md')); fs.writeFileSync(join(h.root, '会议纪要.md'), raw())
  const conflict = h.store.restoreBuiltin('meeting')
  assert.equal(conflict.ok, false); assert.ok(!conflict.ok && conflict.code === 'CONFLICT')
  assert.equal(h.store.restoreBuiltin('unknown').ok, false)
})

test('重复 ID 两个都不可用，诊断列出两个文件；移除重复后恢复且不污染缓存', t => {
  const h = setup(t); fs.mkdirSync(h.root)
  fs.writeFileSync(join(h.root, '一.md'), raw()); fs.writeFileSync(join(h.root, '二.md'), raw())
  const entries = h.store.list()
  assert.equal(entries.length, 2)
  for (const e of entries) {
    assert.equal(e.status, 'unavailable'); assert.equal(e.definition, null)
    const d = e.diagnostics.find(item => item.code === 'duplicate_template_id')!
    assert.equal(d.level, 'error'); assert.match(d.message, /一\.md/); assert.match(d.message, /二\.md/)
  }
  assert.equal(h.store.get('custom')!.status, 'unavailable')
  fs.unlinkSync(join(h.root, '二.md'))
  assert.equal(h.store.get('custom')!.status, 'ok')
})

test('新建与按 ID 保存；磁盘外部改动导致 CONFLICT，返回当前全文/原始哈希，绝不覆盖', t => {
  const h = setup(t), initial = h.store.save({ file: '自定义.md', text: raw(), expectedFileHash: null })
  assert.equal(initial.ok, true); if (!initial.ok) return
  const path = join(h.root, '自定义.md'), currentText = raw() + '外部修改'
  fs.writeFileSync(path, currentText)
  const conflict = h.store.save({ id: 'custom', text: raw() + '我的修改', expectedFileHash: initial.entry.fileHash })
  assert.deepEqual(conflict, { ok: false, code: 'CONFLICT', file: '自定义.md', currentText, currentFileHash: noteTemplateHash(currentText) })
  assert.equal(fs.readFileSync(path, 'utf8'), currentText)
  assert.equal(h.store.save({ file: '自定义.md', text: raw(), expectedFileHash: null }).ok, false)
  const saved = h.store.save({ id: 'custom', text: raw() + '已合并', expectedFileHash: noteTemplateHash(currentText) })
  assert.equal(saved.ok, true); assert.equal(h.store.get('custom')!.text, raw() + '已合并')
})

test('原文件被外部删除时返回空前像冲突；新建 id 参数能推导文件名', t => {
  const h = setup(t)
  const created = h.store.save({ id: 'custom', text: raw(), expectedFileHash: null })
  assert.equal(created.ok, true); if (!created.ok) return
  assert.equal(created.entry.file, 'custom.md')
  fs.unlinkSync(join(h.root, 'custom.md'))
  const result = h.store.save({ file: 'custom.md', text: raw(), expectedFileHash: created.entry.fileHash })
  assert.deepEqual(result, { ok: false, code: 'CONFLICT', file: 'custom.md', currentText: null, currentFileHash: null })
})

test('error 级内容拒绝保存原文件不变；新重复 ID 拒绝；warning 和未知属性保留原文', t => {
  const h = setup(t); const created = h.store.save({ file: '一.md', text: raw(), expectedFileHash: null })
  assert.equal(created.ok, true); if (!created.ok) return
  const result = h.store.save({ file: '一.md', text: 'broken', expectedFileHash: created.entry.fileHash })
  assert.ok(!result.ok && result.code === 'INVALID_TEMPLATE')
  assert.equal(fs.readFileSync(join(h.root, '一.md'), 'utf8'), raw())
  assert.equal(h.store.save({ file: '二.md', text: raw(), expectedFileHash: null }).ok, false)
  const warningText = raw('another').replace('name: 自定义', 'name: 自定义\nunknown: preserved')
  const warning = h.store.save({ file: '二.md', text: warningText, expectedFileHash: null })
  assert.ok(warning.ok && warning.entry.diagnostics.some(d => d.code === 'unknown_key'))
  assert.equal(fs.readFileSync(join(h.root, '二.md'), 'utf8'), warningText)
})

test('原子写中途失败：原文件完好，临时文件清理，真实 IO 失败向调用方抛出', t => {
  const h = setup(t); const created = h.store.save({ file: '一.md', text: raw(), expectedFileHash: null })
  assert.ok(created.ok); if (!created.ok) return
  const write = fs.writeFileSync
  const mock = t.mock.method(fs, 'writeFileSync', (file: fs.PathOrFileDescriptor, value: string, options: unknown) => {
    if (typeof file === 'number') { write(file, 'partial'); throw new Error('injected write failure') }
    return write(file, value, options as fs.WriteFileOptions)
  })
  assert.throws(() => h.store.save({ file: '一.md', text: raw() + '修改', expectedFileHash: created.entry.fileHash }), /injected write failure/)
  mock.mock.restore()
  assert.equal(fs.readFileSync(join(h.root, '一.md'), 'utf8'), raw())
  assert.deepEqual(fs.readdirSync(h.root), ['一.md'])
})

test('改名前失败保持原文件；临时文件写入期间的外部编辑也触发冲突', t => {
  const h = setup(t); const created = h.store.save({ file: '一.md', text: raw(), expectedFileHash: null })
  assert.ok(created.ok); if (!created.ok) return
  const rename = t.mock.method(fs, 'renameSync', () => { throw new Error('injected rename failure') })
  assert.throws(() => h.store.save({ file: '一.md', text: raw() + '修改', expectedFileHash: created.entry.fileHash }), /injected rename failure/)
  rename.mock.restore(); assert.equal(fs.readFileSync(join(h.root, '一.md'), 'utf8'), raw())
  const sync = fs.fsyncSync, external = raw() + '竞争者'
  const mock = t.mock.method(fs, 'fsyncSync', (fd: number) => { sync(fd); fs.writeFileSync(join(h.root, '一.md'), external) })
  const result = h.store.save({ file: '一.md', text: raw() + '修改', expectedFileHash: created.entry.fileHash })
  mock.mock.restore()
  assert.ok(!result.ok && result.code === 'CONFLICT' && result.currentText === external)
  assert.equal(fs.readFileSync(join(h.root, '一.md'), 'utf8'), external)
  assert.deepEqual(fs.readdirSync(h.root), ['一.md'])
})

test('新建改名前复核目标不存在，临时文件写入期间竞争者抢先创建时返回冲突', t => {
  const h = setup(t), sync = fs.fsyncSync, external = raw('external')
  const mock = t.mock.method(fs, 'fsyncSync', (fd: number) => { sync(fd); fs.writeFileSync(join(h.root, '一.md'), external) })
  const result = h.store.save({ file: '一.md', text: raw(), expectedFileHash: null })
  mock.mock.restore()
  assert.ok(!result.ok && result.code === 'CONFLICT' && result.currentText === external)
  assert.equal(fs.readFileSync(join(h.root, '一.md'), 'utf8'), external)
  assert.deepEqual(fs.readdirSync(h.root), ['一.md'])
})

test('新建使用 rename 且改名前失败不发布目标、清理临时文件并抛原始错误', t => {
  const h = setup(t), original = new Error('injected create rename failure')
  const rename = t.mock.method(fs, 'renameSync', () => { throw original })
  assert.throws(() => h.store.save({ file: '一.md', text: raw(), expectedFileHash: null }), error => error === original)
  rename.mock.restore()
  assert.deepEqual(fs.readdirSync(h.root), []); assert.equal(h.store.get('custom'), null)
})

test('改名与临时文件清理都失败时保留原始错误，遗留临时文件告警且不影响同名模板', t => {
  const h = setup(t), created = h.store.save({ file: '一.md', text: raw(), expectedFileHash: null })
  assert.ok(created.ok); if (!created.ok) return
  const original = new Error('injected primary rename failure'), unlink = fs.unlinkSync
  const rename = t.mock.method(fs, 'renameSync', () => { throw original })
  const cleanup = t.mock.method(fs, 'unlinkSync', (path: fs.PathLike) => {
    if (String(path).endsWith('.tmp')) throw new Error('injected cleanup failure')
    unlink(path)
  })
  assert.throws(() => h.store.save({ file: '一.md', text: raw() + '改', expectedFileHash: created.entry.fileHash }), error => error === original)
  assert.throws(() => h.store.save({ file: '二.md', text: raw('another'), expectedFileHash: null }), error => error === original)
  cleanup.mock.restore(); rename.mock.restore()
  assert.equal(fs.readFileSync(join(h.root, '一.md'), 'utf8'), raw())
  assert.equal(fs.existsSync(join(h.root, '二.md')), false)
  assert.equal(fs.lstatSync(join(h.root, '一.md')).nlink, 1)
  assert.equal(h.store.get('custom')!.status, 'ok'); assert.equal(h.store.get('another'), null)
  assert.deepEqual(h.store.list().map(e => e.file), ['一.md'])
  const leftovers = fs.readdirSync(h.root).filter(file => file.endsWith('.tmp'))
  assert.equal(leftovers.length, 2)
  for (const file of leftovers) assert.ok(h.store.diagnostics().some(d => d.file === file && d.level === 'warning' && d.code === 'skipped_path'))
  assert.equal(h.store.save({ file: '一.md', text: raw() + '重新保存', expectedFileHash: created.entry.fileHash }).ok, true)
})

test('初始化改名及清理失败不写 flag，重试可恢复三个可用内置模板', t => {
  const h = setup(t), original = new Error('injected seed rename failure')
  const rename = t.mock.method(fs, 'renameSync', () => { throw original })
  const cleanup = t.mock.method(fs, 'unlinkSync', () => { throw new Error('injected seed cleanup failure') })
  assert.throws(() => h.store.ensureSeeded(), error => error === original)
  cleanup.mock.restore(); rename.mock.restore()
  assert.equal(h.flagWrites(), 0); assert.deepEqual(h.store.list(), [])
  assert.ok(h.store.diagnostics().some(d => d.code === 'skipped_path' && d.file.endsWith('.tmp')))
  h.store.ensureSeeded()
  assert.equal(h.flagWrites(), 1); assert.equal(h.store.list().length, 3)
  assert.ok(h.store.list().every(e => e.status === 'ok' && fs.lstatSync(join(h.root, e.file)).nlink === 1))
})

test('md 扩展名不区分大小写，扫描、新建、按 ID 更新及复制均可用', t => {
  const h = setup(t); fs.mkdirSync(h.root)
  fs.writeFileSync(join(h.root, 'UP.MD'), raw('upper'))
  assert.equal(h.store.get('upper')!.status, 'ok')
  for (const ext of ['MD', 'Md', 'md']) {
    const id = `case_${ext.toLowerCase()}_${ext === 'MD' ? 1 : ext === 'Md' ? 2 : 3}`
    const result = h.store.save({ file: `${id}.${ext}`, text: raw(id), expectedFileHash: null })
    assert.ok(result.ok); if (!result.ok) continue
    assert.equal(h.store.save({ id, text: raw(id) + '改', expectedFileHash: result.entry.fileHash }).ok, true)
  }
  const copy = h.store.duplicate('upper')
  assert.ok(copy.ok && copy.entry.file === 'UP_copy.md')
})

test('扫描超 64 KB 文件不读内容，返回 limits 和空哈希；缩回限额后可重读', t => {
  const h = setup(t); fs.mkdirSync(h.root)
  const path = join(h.root, 'big.md'), huge = raw('huge') + 'x'.repeat(5 * 1024 * 1024)
  fs.writeFileSync(path, huge)
  const read = fs.readFileSync; let reads = 0
  const mock = t.mock.method(fs, 'readFileSync', (...args: Parameters<typeof fs.readFileSync>) => { reads++; return read(...args) })
  const entry = h.store.list()[0]!
  assert.equal(entry.status, 'unavailable'); assert.equal(entry.fileHash, ''); assert.equal(entry.text, '')
  assert.deepEqual(entry.diagnostics.map(d => [d.code, d.level]), [['limits', 'error']])
  h.store.list(); assert.equal(reads, 0)
  fs.writeFileSync(path, raw('small'))
  assert.equal(h.store.get('small')!.status, 'ok'); assert.equal(reads, 1)
  mock.mock.restore()
})

test('YAML 损坏文件通过头部 ID 返回 unavailable，未出现的 ID 才为 missing', t => {
  const h = setup(t); fs.mkdirSync(h.root)
  const text = raw('meeting').replace('fields:', 'fields: [')
  fs.writeFileSync(join(h.root, '损坏.md'), text)
  const entry = h.store.get('meeting')!
  assert.ok(entry); assert.equal(entry.status, 'unavailable'); assert.equal(entry.definition, null)
  assert.equal(h.store.get('missing'), null)
  const restore = h.store.restoreBuiltin('meeting')
  assert.ok(!restore.ok && restore.code === 'INVALID_TEMPLATE')
  h.store.ensureSeeded()
  assert.equal(fs.existsSync(join(h.root, '会议纪要.md')), false)
  assert.equal(fs.readFileSync(join(h.root, '损坏.md'), 'utf8'), text)
})

test('子目录、md 后缀符号链接（junction）和硬链接跳过并警告，不读取外部内容', t => {
  const h = setup(t); fs.mkdirSync(h.root)
  const outside = join(h.dir, 'outside'); fs.mkdirSync(outside)
  const external = join(outside, 'external.md'); fs.writeFileSync(external, raw())
  fs.mkdirSync(join(h.root, 'nested')); fs.writeFileSync(join(h.root, 'nested', 'hidden.md'), raw('hidden'))
  fs.symlinkSync(outside, join(h.root, 'junction'), process.platform === 'win32' ? 'junction' : 'dir')
  fs.symlinkSync(outside, join(h.root, 'link.md'), process.platform === 'win32' ? 'junction' : 'dir')
  fs.linkSync(external, join(h.root, 'hard.md'))
  assert.deepEqual(h.store.list(), [])
  const skipped = h.store.diagnostics().filter(d => d.code === 'skipped_path')
  assert.deepEqual(skipped.map(d => d.file).toSorted(), ['hard.md', 'junction', 'link.md', 'nested'])
  assert.ok(skipped.every(d => d.level === 'warning'))
  for (const file of ['link.md', 'hard.md']) {
    const result = h.store.save({ file, text: raw(), expectedFileHash: noteTemplateHash(raw()) })
    assert.ok(!result.ok && result.code === 'FORBIDDEN')
  }
  assert.equal(fs.readFileSync(external, 'utf8'), raw())
})

test('文件符号链接的 lstat 边界注入：扫描和保存均拒绝，不打开链接目标', t => {
  const h = setup(t); fs.mkdirSync(h.root)
  const path = join(h.root, 'link.md'); fs.writeFileSync(path, raw())
  const lstat = fs.lstatSync, read = fs.readFileSync
  const statMock = t.mock.method(fs, 'lstatSync', (target: fs.PathLike, options?: fs.StatOptions) => {
    const stat = lstat(target, options as fs.StatOptions)
    if (String(target) === path) stat.isSymbolicLink = () => true
    return stat
  })
  let reads = 0
  const readMock = t.mock.method(fs, 'readFileSync', (...args: Parameters<typeof fs.readFileSync>) => { reads++; return read(...args) })
  assert.deepEqual(h.store.list(), [])
  assert.ok(h.store.diagnostics().some(d => d.code === 'skipped_path' && d.file === 'link.md'))
  const result = h.store.save({ file: 'link.md', text: raw(), expectedFileHash: null })
  assert.ok(!result.ok && result.code === 'FORBIDDEN'); assert.equal(reads, 0)
  readMock.mock.restore(); statMock.mock.restore()
  assert.equal(fs.readFileSync(path, 'utf8'), raw())
})

test('模板根目录为 junction 时整体跳过并警告，拒绝写入和初始化', t => {
  const h = setup(t), outside = join(h.dir, 'outside'); fs.mkdirSync(outside)
  fs.symlinkSync(outside, h.root, process.platform === 'win32' ? 'junction' : 'dir')
  assert.deepEqual(h.store.list(), [])
  assert.ok(h.store.diagnostics().some(d => d.code === 'skipped_path'))
  const result = h.store.save({ file: '一.md', text: raw(), expectedFileHash: null })
  assert.ok(!result.ok && result.code === 'FORBIDDEN')
  assert.throws(() => h.store.ensureSeeded())
  assert.deepEqual(fs.readdirSync(outside), [])
})

test('缓存命中不重读；size / mtime 变化重读；相同哈希复用；返回对象不能污染缓存', t => {
  const h = setup(t); h.store.ensureSeeded(); const read = fs.readFileSync
  let reads = 0
  const mock = t.mock.method(fs, 'readFileSync', (...args: Parameters<typeof fs.readFileSync>) => { reads++; return read(...args) })
  const a = h.store.list(); h.store.list(); assert.equal(reads, 0)
  a[0]!.text = 'pollute'; a[0]!.definition!.name = 'pollute'
  assert.notEqual(h.store.list()[0]!.text, 'pollute')
  const path = join(h.root, '会议纪要.md'), before = h.store.get('meeting')!
  fs.utimesSync(path, new Date(), new Date(Date.now() + 10000))
  assert.equal(h.store.get('meeting')!.fileHash, before.fileHash); assert.equal(reads, 1)
  fs.writeFileSync(path, before.text.replace('name: 会议纪要', 'name: 会议记录'))
  fs.utimesSync(path, new Date(), new Date(Date.now() + 20000))
  assert.equal(h.store.get('meeting')!.definition!.name, '会议记录'); assert.equal(reads, 2)
  mock.mock.restore()
})

test('复制生成 _copy / _copy2，名称加副本、文件不重名，保留未知属性和正文', t => {
  const h = setup(t)
  const original = raw().replace('name: 自定义', 'name: 自定义\nextra: kept # comment')
  assert.equal(h.store.save({ file: '一.md', text: original, expectedFileHash: null }).ok, true)
  const a = h.store.duplicate('custom'), b = h.store.duplicate('custom')
  assert.ok(a.ok && b.ok); if (!a.ok || !b.ok) return
  assert.equal(a.entry.id, 'custom_copy'); assert.equal(b.entry.id, 'custom_copy2')
  assert.equal(a.entry.definition!.name, '自定义（副本）'); assert.notEqual(a.entry.file, b.entry.file)
  assert.match(a.entry.text, /extra: kept # comment/); assert.equal(a.entry.body, '正文\n')
})

test('路径穿越、设备名、非 md 文件拒绝；坏模板可按文件修复且不被当成空模板', t => {
  const h = setup(t)
  for (const file of ['../outside.md', '..\\outside.md', 'C:\\outside.md', 'CON.md', 'a.txt', '.hidden.md']) {
    const result = h.store.save({ file, text: raw(), expectedFileHash: null })
    assert.ok(!result.ok && result.code === 'FORBIDDEN', file)
  }
  fs.mkdirSync(h.root); const broken = raw().replace('type: text', 'type: unknown')
  fs.writeFileSync(join(h.root, '坏.md'), broken)
  assert.equal(h.store.get('custom')!.status, 'unavailable'); assert.equal(h.store.get('custom')!.definition, null)
  assert.equal(h.store.save({ file: '坏.md', text: raw(), expectedFileHash: noteTemplateHash(broken) }).ok, true)
})

test('文件原始字节哈希保留：无效 UTF-8 在冲突前像中不以重编码替代', t => {
  const h = setup(t); fs.mkdirSync(h.root)
  const bytes = Buffer.concat([Buffer.from(raw()), Buffer.from([0xff])]); fs.writeFileSync(join(h.root, '一.md'), bytes)
  const entry = h.store.get('custom')!
  assert.equal(entry.fileHash, noteTemplateHash(bytes))
  const result = h.store.save({ file: '一.md', text: raw(), expectedFileHash: 'stale' })
  assert.ok(!result.ok && result.code === 'CONFLICT' && result.currentFileHash === noteTemplateHash(bytes))
})

test('写入期间被抢先且清理临时文件失败时仍返回 CONFLICT，遗留临时文件由扫描告警', t => {
  const h = setup(t), sync = fs.fsyncSync, unlink = fs.unlinkSync, external = raw('external')
  const mock = t.mock.method(fs, 'fsyncSync', (fd: number) => { sync(fd); fs.writeFileSync(join(h.root, '一.md'), external) })
  const deny = t.mock.method(fs, 'unlinkSync', (path: fs.PathLike) => {
    if (String(path).endsWith('.tmp')) throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
    return unlink(path)
  })
  const result = h.store.save({ file: '一.md', text: raw(), expectedFileHash: null })
  mock.mock.restore(); deny.mock.restore()
  assert.ok(!result.ok && result.code === 'CONFLICT' && result.currentText === external)
  assert.equal(fs.readFileSync(join(h.root, '一.md'), 'utf8'), external)
  assert.equal(h.store.get('external')?.status, 'ok')
})

test('损坏 YAML 恢复出的编号不参与重复判定：同编号的正常模板仍可用，get 优先返回正常那份', t => {
  const h = setup(t)
  fs.mkdirSync(h.root, { recursive: true })
  fs.writeFileSync(join(h.root, '正常.md'), raw('custom'))
  fs.writeFileSync(join(h.root, '坏的.md'), '---\nformat: 1\nid: custom\nname: [坏\n---\n')
  const good = h.store.get('custom')
  assert.equal(good?.file, '正常.md'); assert.equal(good?.status, 'ok')
  assert.ok(!good?.diagnostics.some(d => d.code === 'duplicate_template_id'))
  const broken = h.store.list().find(e => e.file === '坏的.md')
  assert.equal(broken?.status, 'unavailable'); assert.equal(broken?.id, 'custom')
  fs.unlinkSync(join(h.root, '正常.md'))
  assert.equal(h.store.get('custom')?.file, '坏的.md')
})
