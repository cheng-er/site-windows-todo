import { test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, mkdirSync, rmSync, existsSync, symlinkSync, linkSync, renameSync, statSync } from 'node:fs'
import fsp from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { openDb } from '../src/db.ts'
import { BackupService } from '../src/backup.ts'
import { exportDataPackage } from '../src/service/data-package.ts'
import { ZipWriter } from '../src/service/zip-writer.ts'
import { checkDataFile } from '../src/service/check-data.ts'
import { parseNoteTemplate } from '../src/notes/template-parse.ts'
import { BUILTIN_NOTE_TEMPLATES } from '../src/notes/builtin/index.ts'
import { NoteTemplateStore } from '../src/notes/template-store.ts'
import { tarBin } from './tar-bin.ts'

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)])
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'notes-backup-'))
  const db = openDb(join(dir, 'data.db'))
  db.exec(readFileSync(new URL('../schema/001-init.sql', import.meta.url), 'utf8'))
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
  const root = join(dir, '模板')
  const deps = { db, photoRoot: join(dir, '照片'), dictionaryPath: new URL('../../docs/data/数据字典-v6.md', import.meta.url), appVersion: '1.7' }
  const seed = () => {
    mkdirSync(root)
    for (const builtin of BUILTIN_NOTE_TEMPLATES) writeFileSync(join(root, builtin.file), builtin.text)
  }
  const note = (id = 'note', templateId = 'meeting') => {
    db.run('INSERT OR IGNORE INTO note_template_snapshots VALUES (?,?,?,?,?,?)', 'a'.repeat(64), templateId, 1, '示例', '{}', 1)
    db.run("INSERT INTO notes(id,template_id,def_hash,business_date,created_at_ms,updated_at_ms,created_by) VALUES (?,?,?,'2026-10-22',1,1,'ui')", id, templateId, 'a'.repeat(64))
  }
  const unpack = (output: string) => {
    const dest = join(dir, 'unpacked'); mkdirSync(dest)
    execFileSync(tarBin(), ['-xf', output, '-C', dest], { windowsHide: true })
    return dest
  }
  return { dir, db, root, deps, seed, note, unpack }
}

test('笔记数据包包含三个模板及准确清单，defHash 与模板库一致，解包库检查通过', async t => {
  const f = fixture(t); f.seed(); f.note('note', BUILTIN_NOTE_TEMPLATES[0]!.id)
  const output = join(f.dir, 'all.zip'), result = await exportDataPackage(f.deps, output)
  assert.equal(result.ok, true); if (!result.ok) return
  assert.equal(result.manifest.noteTemplates.length, 3)
  const dest = f.unpack(output)
  assert.deepEqual(JSON.parse(readFileSync(join(dest, 'manifest.json'), 'utf8')), result.manifest)
  for (const entry of result.manifest.noteTemplates) {
    const bytes = readFileSync(join(dest, entry.file)), parsed = parseNoteTemplate(bytes.toString('utf8'), entry.file)
    assert.deepEqual(entry, { file: entry.file, sha256: sha(bytes), id: parsed.id, defHash: parsed.defHash, status: 'ok' })
    assert.ok(result.manifest.files.some(file => file.path === entry.file && file.sha256 === entry.sha256))
  }
  assert.equal(result.manifest.noteSnapshots, 1)
  assert.equal(checkDataFile(join(dest, 'data.db'), { templateRoot: join(dest, '模板') }).ok, true)
})

test('坏模板仍入包且不可用；扩展名不区分大小写，64 KiB 边界可入包', async t => {
  const f = fixture(t); mkdirSync(f.root)
  const text = 'x'.repeat(64 * 1024)
  writeFileSync(join(f.root, 'broken.MD'), text)
  const result = await exportDataPackage(f.deps, join(f.dir, 'bad.zip'))
  assert.equal(result.ok, true); if (!result.ok) return
  assert.equal(result.manifest.noteTemplates.length, 1)
  assert.deepEqual(result.manifest.skipped, [])
  for (const entry of result.manifest.noteTemplates) {
    assert.equal(entry.status, 'unavailable'); assert.equal(entry.id, null); assert.equal(entry.defHash, null)
  }
  const dest = f.unpack(join(f.dir, 'bad.zip'))
  assert.equal(readFileSync(join(dest, '模板', 'broken.MD'), 'utf8'), text)
})

for (const broken of [false, true]) test(`同编号模板清单与模板库一致：${broken ? '坏文件头恢复编号不参与重复判定' : '两份正常模板都不可用且 defHash 为 null'}`, async t => {
  const f = fixture(t); mkdirSync(f.root)
  const builtin = BUILTIN_NOTE_TEMPLATES[0]!
  writeFileSync(join(f.root, 'one.md'), builtin.text)
  writeFileSync(join(f.root, 'two.md'), broken ? `---\nid: ${builtin.id}\nname: [\n---\n` : builtin.text)
  const library = new NoteTemplateStore(f.dir, () => 1, { getFlag: () => true, setFlag: () => {} }).list()
  assert.equal(library.length, 2)
  assert.equal(library.find(e => e.file === 'one.md')!.status, broken ? 'ok' : 'unavailable')
  assert.equal(library.find(e => e.file === 'two.md')!.id, builtin.id)
  const result = await exportDataPackage(f.deps, join(f.dir, 'duplicate.zip'))
  assert.equal(result.ok, true); if (!result.ok) return
  assert.equal(result.manifest.noteTemplates.length, 2)
  for (const entry of result.manifest.noteTemplates) {
    const expected = library.find(e => `模板/${e.file}` === entry.file)!
    assert.equal(entry.id, expected.id); assert.equal(entry.status, expected.status); assert.equal(entry.defHash, expected.defHash)
  }
})

for (const size of [64 * 1024 + 1, 120000]) test(`超大模板 ${size} 字节：记 skipped、不进包、不留暂存文件，noteTemplates 不含它`, async t => {
  const f = fixture(t); mkdirSync(f.root)
  const path = join(f.root, 'large.md'), marker = 'OVERSIZE-SKIPPED-MARK', bytes = Buffer.alloc(size, marker)
  writeFileSync(path, bytes)
  const original = fsp.open; let reads = 0
  const spy = t.mock.method(fsp, 'open', async (...args: Parameters<typeof fsp.open>) => {
    const file = await original(...args)
    if (args[0] === path) {
      const stream = file.createReadStream.bind(file)
      t.mock.method(file, 'createReadStream', (...options: Parameters<typeof stream>) => {
        reads++
        return stream(...options)
      })
    }
    return file
  })
  syncBuiltinESMExports()
  const finish = ZipWriter.prototype.finish; let stagedFiles: string[] | undefined
  t.mock.method(ZipWriter.prototype, 'finish', async function (this: ZipWriter) {
    const snapshots = readdirSync(f.dir).filter(n => n.startsWith('.p143c-snapshot-'))
    assert.equal(snapshots.length, 1)
    stagedFiles = snapshots.flatMap(n => walk(join(f.dir, n))).filter(p => /template-\d+$/.test(p))
    return finish.call(this)
  })
  let result: Awaited<ReturnType<typeof exportDataPackage>>
  const output = join(f.dir, 'large.zip')
  try { result = await exportDataPackage(f.deps, output) }
  finally { spy.mock.restore(); syncBuiltinESMExports() }
  assert.equal(result.ok, true, result.error); if (!result.ok) return
  assert.deepEqual(result.manifest.skipped, [{ path: '模板/large.md', reason: '模板文件超过 64 KB，未入包' }])
  assert.deepEqual(result.manifest.noteTemplates, [])
  assert.equal(reads, 0, '超大模板只检查大小，不读取内容或计算哈希')
  assert.deepEqual(stagedFiles, [], '超大模板不能写入暂存目录')
  assert.ok(!result.manifest.files.some(e => e.path === '模板/large.md'))
  const dest = f.unpack(output)
  for (const file of walk(dest)) assert.ok(!readFileSync(file).includes(marker), file)
  assert.equal(existsSync(join(dest, '模板', 'large.md')), false)
})

test('记忆根是悬空目录联接：skipped，导出成功', async t => {
  const f = fixture(t)
  symlinkSync(join(f.dir, 'missing'), join(f.dir, '记忆'), 'junction')
  const output = join(f.dir, 'dangling.zip'), result = await exportDataPackage(f.deps, output)
  assert.equal(result.ok, true); if (!result.ok) return
  assert.deepEqual(result.manifest.skipped, [{ path: '记忆', reason: '记忆根目录不能是符号链接或目录联接' }])
  assert.equal(existsSync(join(f.unpack(output), '记忆')), false)
})

test('模板根真实目录联接被拒绝且列入 skipped', async t => {
  const f = fixture(t), outside = join(f.dir, 'external'); mkdirSync(outside)
  writeFileSync(join(outside, 'secret.md'), '不能导出')
  symlinkSync(outside, f.root, 'junction')
  const result = await exportDataPackage(f.deps, join(f.dir, 'linked.zip'))
  assert.equal(result.ok, true); if (!result.ok) return
  assert.ok(result.manifest.skipped.some(e => e.path === '模板' && /链接|联接/.test(e.reason)))
  assert.deepEqual(result.manifest.noteTemplates, [])
  assert.ok(!result.manifest.files.some(e => e.path.startsWith('模板/')))
})

test('模板根符号链接分类被拒绝且列入 skipped（lstat 边界注入）', async t => {
  const f = fixture(t); f.seed()
  const original = fsp.lstat
  const spy = t.mock.method(fsp, 'lstat', async (...args: Parameters<typeof fsp.lstat>) => {
    const stat = await original(...args)
    if (args[0] === f.root) stat.isSymbolicLink = () => true
    return stat
  })
  syncBuiltinESMExports()
  let result: Awaited<ReturnType<typeof exportDataPackage>>
  try { result = await exportDataPackage(f.deps, join(f.dir, 'symlink.zip')) }
  finally { spy.mock.restore(); syncBuiltinESMExports() }
  assert.equal(result.ok, true); if (!result.ok) return
  assert.deepEqual(result.manifest.noteTemplates, [])
  assert.ok(result.manifest.skipped.some(e => e.path === '模板' && e.reason.includes('符号链接')))
})

test('模板子目录、非 md、硬链接与目录链接全部 skipped，不递归', async t => {
  const f = fixture(t); mkdirSync(f.root); mkdirSync(join(f.root, 'sub.md'))
  writeFileSync(join(f.root, 'sub.md', 'nested.md'), '不能导出')
  writeFileSync(join(f.root, 'other.txt'), '其他文件')
  const source = join(f.dir, 'outside.md'); writeFileSync(source, '外部')
  linkSync(source, join(f.root, 'hard.md')); symlinkSync(join(f.root, 'sub.md'), join(f.root, 'link.md'), 'junction')
  const result = await exportDataPackage(f.deps, join(f.dir, 'skipped.zip'))
  assert.equal(result.ok, true); if (!result.ok) return
  assert.deepEqual(result.manifest.noteTemplates, [])
  assert.deepEqual(result.manifest.skipped.map(e => e.path).toSorted(), ['模板/hard.md', '模板/link.md', '模板/other.txt', '模板/sub.md'].toSorted())
})

test('打包读取期间注入同尺寸模板修改：skipped，文件不进入 ZIP', async t => {
  const f = fixture(t); f.seed()
  const name = BUILTIN_NOTE_TEMPLATES[0]!.file, path = join(f.root, name), original = fsp.open
  let changed = false
  const spy = t.mock.method(fsp, 'open', async (...args: Parameters<typeof fsp.open>) => {
    const file = await original(...args)
    if (args[0] === path) {
      const stream = file.createReadStream.bind(file); let reads = 0
      t.mock.method(file, 'createReadStream', (...options: Parameters<typeof stream>) => {
        if (++reads === 2) { const bytes = readFileSync(path); bytes[bytes.length - 1] ^= 1; writeFileSync(path, bytes); changed = true }
        return stream(...options)
      })
    }
    return file
  })
  syncBuiltinESMExports()
  let result: Awaited<ReturnType<typeof exportDataPackage>>
  try { result = await exportDataPackage(f.deps, join(f.dir, 'changed.zip')) }
  finally { spy.mock.restore(); syncBuiltinESMExports() }
  assert.equal(changed, true); assert.equal(result.ok, true); if (!result.ok) return
  assert.ok(result.manifest.skipped.some(e => e.path === `模板/${name}` && e.reason === '打包期间被修改，以快照为准'))
  assert.ok(!result.manifest.noteTemplates.some(e => e.file === `模板/${name}`))
  assert.equal(result.manifest.noteTemplates.length, 2)
  assert.equal(existsSync(join(f.unpack(join(f.dir, 'changed.zip')), '模板', name)), false)
})

test('模板列出后、打开前根被替换为目录联接：句柄归属复验拒绝，外部内容不进包', async t => {
  const f = fixture(t); f.seed()
  const original = fsp.open
  // Windows 下句柄打开时不能重命名所在目录，所以在打开之前换根；外部放同名文件，打开会成功。
  const outside = join(f.dir, 'outside'); mkdirSync(outside)
  for (const name of readdirSync(f.root)) writeFileSync(join(outside, name), 'OUTSIDE SECRET')
  let changed = false
  const spy = t.mock.method(fsp, 'open', async (...args: Parameters<typeof fsp.open>) => {
    if (!changed && typeof args[0] === 'string' && args[0].startsWith(f.root)) { changed = true; renameSync(f.root, join(f.dir, 'old-templates')); symlinkSync(outside, f.root, 'junction') }
    return original(...args)
  })
  syncBuiltinESMExports()
  let result: Awaited<ReturnType<typeof exportDataPackage>>
  try { result = await exportDataPackage(f.deps, join(f.dir, 'raced.zip')) }
  finally { spy.mock.restore(); syncBuiltinESMExports() }
  assert.equal(changed, true); assert.equal(result.ok, true); if (!result.ok) return
  assert.deepEqual(result.manifest.noteTemplates, [])
  assert.ok(result.manifest.skipped.some(e => e.path.startsWith('模板/')))
  assert.ok(!result.manifest.files.some(e => e.path.startsWith('模板/')))
  const dest = f.unpack(join(f.dir, 'raced.zip'))
  for (const file of walk(dest)) assert.ok(!readFileSync(file).includes('OUTSIDE SECRET'), file)
  assert.equal(existsSync(join(dest, '模板')), false)
})

test('模板打开后、读取期间新建硬链接：第二次归属复验拒绝，skipped 且内容不进 ZIP', async t => {
  const f = fixture(t); f.seed()
  const name = BUILTIN_NOTE_TEMPLATES[0]!.file, path = join(f.root, name), original = fsp.open
  const marker = 'LINKED-TEMPLATE-EXCLUDED-MARK'
  writeFileSync(path, readFileSync(path, 'utf8') + '\n' + marker)
  let linked = false
  t.mock.method(console, 'error', () => {})
  const spy = t.mock.method(fsp, 'open', async (...args: Parameters<typeof fsp.open>) => {
    const file = await original(...args)
    if (args[0] === path) {
      const stream = file.createReadStream.bind(file)
      t.mock.method(file, 'createReadStream', (...options: Parameters<typeof stream>) => {
        if (!linked) { linked = true; linkSync(path, join(f.dir, 'outside-hard.md')) }
        return stream(...options)
      })
    }
    return file
  })
  syncBuiltinESMExports()
  let result: Awaited<ReturnType<typeof exportDataPackage>>
  const output = join(f.dir, 'linked-during-read.zip')
  try { result = await exportDataPackage(f.deps, output) }
  finally { spy.mock.restore(); syncBuiltinESMExports() }
  assert.equal(linked, true); assert.equal(statSync(path).nlink, 2)
  assert.equal(result.ok, true); if (!result.ok) return
  assert.ok(result.manifest.skipped.some(e => e.path === `模板/${name}` && e.reason === '模板在导出期间发生变化或归属改变，已跳过'))
  assert.equal(result.manifest.noteTemplates.length, 2)
  assert.ok(!result.manifest.files.some(e => e.path === `模板/${name}`))
  const dest = f.unpack(output)
  for (const file of walk(dest)) assert.ok(!readFileSync(file).includes(marker), file)
  assert.equal(existsSync(join(dest, '模板', name)), false)
})

test('自动备份和重新核实使用 userData 模板目录；提示持久化读回仍可信', async t => {
  const f = fixture(t), userDataDir = join(f.dir, 'user-data'), root = join(userDataDir, '模板')
  mkdirSync(root, { recursive: true })
  const builtin = BUILTIN_NOTE_TEMPLATES[0]!
  writeFileSync(join(root, builtin.file), builtin.text)
  f.note('known', builtin.id); f.note('missing', 'missing')
  const service = () => new BackupService({ db: f.db, userDataDir, nowMs: () => 1_790_000_000_000, today: () => '2026-10-22' })
  const automatic = await service().runAutomatic()
  assert.equal(automatic.ok, true)
  assert.deepEqual(automatic.check?.warnings?.map(e => e.value), ['missing'])
  assert.equal(service().status().checksTrusted, true)
  assert.deepEqual(service().latestCheckedBackup()?.check, automatic.check)
  rmSync(join(root, builtin.file))
  const rechecked = await service().recheckBackups()
  assert.equal(rechecked.ok, true); assert.equal(rechecked.passed, 1); assert.equal(rechecked.recordsWritten, true)
  const restored = service()
  assert.equal(restored.status().checksTrusted, true)
  assert.deepEqual(restored.latestCheckedBackup()?.check.warnings?.map(e => e.value).toSorted(), [builtin.id, 'missing'].toSorted())
  assert.ok(!restored.latestCheckedBackup()?.check.warnings?.some(e => e.reason.includes('未提供模板文件夹路径')))
})

test('无模板目录正常打包；noteSnapshots 来自数据库快照而非活动库', async t => {
  const f = fixture(t); f.note()
  const backup = f.db.backupTo.bind(f.db)
  t.mock.method(f.db, 'backupTo', async (path: string) => {
    await backup(path)
    f.db.run('INSERT INTO note_template_snapshots VALUES (?,?,?,?,?,?)', 'b'.repeat(64), 'other', 1, '其他', '{}', 1)
  })
  const result = await exportDataPackage(f.deps, join(f.dir, 'empty.zip'))
  assert.equal(result.ok, true); if (!result.ok) return
  assert.deepEqual(result.manifest.noteTemplates, [])
  assert.equal(result.manifest.noteSnapshots, 1)
  assert.equal(f.db.get<{ n: number }>('SELECT count(*) n FROM note_template_snapshots')!.n, 2)
})

for (const label of ['照片', '记忆']) test(`模板与${label}同时存在、${label}归属改变：导出成功、固定分类跳过且模板正常进包`, async t => {
  const f = fixture(t); f.seed()
  const root = join(f.dir, label); mkdirSync(root)
  writeFileSync(join(root, 'changed.md'), '不能进包')
  const original = ZipWriter.prototype.addFile, logs: unknown[][] = []
  let validated = false
  t.mock.method(console, 'error', (...args: unknown[]) => { logs.push(args) })
  t.mock.method(ZipWriter.prototype, 'addFile', async function (this: ZipWriter, ...args: Parameters<typeof original>) {
    if (args[0] === `${label}/changed.md`) {
      validated = true
      await args[2]?.({} as never, { dev: -1, ino: -1 } as never)
    }
    return original.apply(this, args)
  })
  const output = join(f.dir, 'mixed.zip'), result = await exportDataPackage(f.deps, output)
  assert.equal(validated, true)
  assert.equal(result.ok, true, result.error); if (!result.ok) return
  assert.deepEqual(result.manifest.skipped, [{ path: `${label}/changed.md`, reason: `${label}在导出期间发生变化或归属改变，已跳过` }])
  assert.ok(logs.some(args => args[0] === `${label}归属校验原始诊断：` && args[1] instanceof Error && args[1].message.includes('文件身份')))
  assert.ok(!JSON.stringify(result.manifest).includes('文件身份'))
  assert.ok(!result.manifest.files.some(entry => entry.path === `${label}/changed.md`))
  assert.equal(result.manifest.noteTemplates.length, 3)
  const dest = f.unpack(output)
  assert.equal(existsSync(join(dest, label, 'changed.md')), false)
  for (const builtin of BUILTIN_NOTE_TEMPLATES) assert.equal(readFileSync(join(dest, '模板', builtin.file), 'utf8'), builtin.text)
})

for (const [name, setup, table, field, reason] of [
  ['笔记快照', "UPDATE notes SET def_hash='missing'", 'notes', 'def_hash', '笔记引用的模板快照不存在（引用表：note_template_snapshots）'],
  ['笔记工程', "UPDATE notes SET project_id='missing'", 'notes', 'project_id', '笔记引用的工程不存在（引用表：projects）'],
  ['事项工程的事项', "INSERT INTO item_projects VALUES ('missing','project',1)", 'item_projects', 'item_id', '工程关联的事项不存在（引用表：items）'],
  ['事项工程的工程', "INSERT INTO item_projects VALUES ('item','missing',1)", 'item_projects', 'project_id', '事项引用的工程不存在（引用表：projects）'],
  ['关系来源笔记', "INSERT INTO note_links VALUES ('link','missing','about','item',NULL,NULL,1,'ui','batch')", 'note_links', 'note_id', '关系来源笔记不存在（引用表：notes）'],
  ['关系目标事项', "INSERT INTO note_links VALUES ('link','note','about','missing',NULL,NULL,1,'ui','batch')", 'note_links', 'item_id', '关系目标事项不存在（引用表：items）'],
  ['关系目标笔记', "INSERT INTO note_links VALUES ('link','note','about',NULL,'missing',NULL,1,'ui','batch')", 'note_links', 'target_note_id', '关系目标笔记不存在（引用表：notes）'],
  ['action 块 ID', "INSERT INTO note_links VALUES ('link','note','action','item',NULL,NULL,1,'ui','batch')", 'note_links', 'source_block_id', '待办关系缺少合法块 ID'],
  ['关系无目标', "INSERT INTO note_links VALUES ('link','note','about',NULL,NULL,NULL,1,'ui','batch')", 'note_links', 'target', '关系必须恰有一个目标'],
] as const) test(`检查数据显式发现${name}异常，保持数据库字节不变`, t => {
  const f = fixture(t); f.note()
  f.db.run("INSERT INTO items(id,canonical_type,canonical_status,business_date,created_at_ms,updated_at_ms,status_updated_at_ms) VALUES ('item','WORK_TASK','OPEN','2026-10-22',1,1,1)")
  f.db.run("INSERT INTO projects(id,name,name_key,created_at_ms,updated_at_ms) VALUES ('project','工程','工程',1,1)")
  f.db.exec('PRAGMA foreign_keys=OFF; PRAGMA ignore_check_constraints=ON')
  f.db.exec(setup); f.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  const before = sha(readFileSync(f.db.path)), result = checkDataFile(f.db.path)
  assert.equal(result.ok, false)
  assert.ok(result.issues.some(e => e.table === table && e.field === field && e.reason === reason), JSON.stringify(result))
  assert.equal(result.issues.filter(e => e.table === table && e.field === field).length, 1)
  assert.equal(sha(readFileSync(f.db.path)), before)
})

test('过期回收站只作提示，严格小于 now，检查不清理笔记', t => {
  const f = fixture(t); f.note('expired'); f.note('boundary'); f.note('future')
  f.db.run("UPDATE notes SET trashed_at_ms=1,purge_after_ms=99 WHERE id='expired'")
  f.db.run("UPDATE notes SET trashed_at_ms=1,purge_after_ms=100 WHERE id='boundary'")
  f.db.run("UPDATE notes SET trashed_at_ms=1,purge_after_ms=101 WHERE id='future'")
  const result = checkDataFile(f.db.path, { nowMs: () => 100 })
  assert.equal(result.ok, true); assert.equal(result.totalIssues, 0)
  assert.ok(result.warnings?.some(e => e.field === 'purge_after_ms' && e.value === '1'))
  assert.equal(f.db.all('SELECT * FROM notes').length, 3)
})

test('缺失模板 ID 去重提示；现存坏模板的合法 ID 不误报，回收站引用也检查', t => {
  const f = fixture(t); mkdirSync(f.root)
  writeFileSync(join(f.root, 'bad.MD'), '---\nformat: 2\nid: present\nname: 坏模板\n---\n')
  f.note('one', 'missing'); f.note('two', 'missing'); f.note('present', 'present')
  f.db.run("UPDATE notes SET trashed_at_ms=1,purge_after_ms=9999999999999 WHERE id='two'")
  const result = checkDataFile(f.db.path, { templateRoot: f.root })
  assert.equal(result.ok, true)
  assert.deepEqual(result.warnings?.filter(e => e.field === 'template_id').map(e => e.value), ['missing'])
})

test('不传模板路径明确提示跳过；传不存在目录时列出引用的模板 ID', t => {
  const f = fixture(t); f.note()
  const skipped = checkDataFile(f.db.path)
  assert.equal(skipped.ok, true)
  assert.ok(skipped.warnings?.some(e => e.reason.includes('未提供模板文件夹路径') && e.reason.includes('跳过')))
  const missing = checkDataFile(f.db.path, { templateRoot: f.root })
  assert.equal(missing.ok, true)
  assert.ok(missing.warnings?.some(e => e.field === 'template_id' && e.value === 'meeting'))
})

test('合法工程与两类关系检查通过；提示有独立上限和总数', t => {
  const f = fixture(t); f.seed(); f.note('note', BUILTIN_NOTE_TEMPLATES[0]!.id); f.note('target', 'missing')
  f.db.run("INSERT INTO items(id,canonical_type,canonical_status,business_date,created_at_ms,updated_at_ms,status_updated_at_ms) VALUES ('item','WORK_TASK','OPEN','2026-10-22',1,1,1)")
  f.db.run("INSERT INTO projects(id,name,name_key,created_at_ms,updated_at_ms) VALUES ('project','工程','工程',1,1)")
  f.db.run("UPDATE notes SET project_id='project'")
  f.db.run("INSERT INTO item_projects VALUES ('item','project',1)")
  f.db.run("INSERT INTO note_links VALUES ('action','note','action','item',NULL,'t-12345678',1,'ui','batch')")
  f.db.run("INSERT INTO note_links VALUES ('about','note','about',NULL,'target',NULL,1,'ui','batch')")
  f.db.run("UPDATE notes SET trashed_at_ms=1,purge_after_ms=2 WHERE id='target'")
  const result = checkDataFile(f.db.path, { templateRoot: f.root, maxIssues: 1, nowMs: () => 3 })
  assert.equal(result.ok, true); assert.equal(result.totalIssues, 0)
  assert.equal(result.totalWarnings, 2); assert.equal(result.warnings?.length, 1)
})
