// 来自 W2-备份 复验 2 的对抗自测（主会话搬入仓库）：模板超大跳过、暂存上限、根派生、链接 / 换根 / 读取期间改动、与模板库分组一致。
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, appendFileSync, mkdirSync, rmSync, symlinkSync, linkSync, renameSync, readdirSync, statSync } from 'node:fs'
import fsp from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { openDb } from '../src/db.ts'
import { ZipWriter } from '../src/service/zip-writer.ts'
import { exportDataPackage } from '../src/service/data-package.ts'
import { NoteTemplateStore } from '../src/notes/template-store.ts'
import { BUILTIN_NOTE_TEMPLATES } from '../src/notes/builtin/index.ts'
const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)])

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'w2-r2-safety-'))
  const db = openDb(join(dir, 'data.db'))
  db.exec(readFileSync(new URL('../schema/001-init.sql', import.meta.url), 'utf8'))
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
  const root = join(dir, '模板')
  const deps = { db, photoRoot: join(dir, '照片'), dictionaryPath: new URL('../../docs/data/数据字典-v6.md', import.meta.url), appVersion: 'r2', nowMs: () => 1 }
  const unpack = (zip: string) => { const dest = join(dir, 'unpacked-' + Math.random().toString(36).slice(2)); mkdirSync(dest); execFileSync(tar, ['-xf', zip, '-C', dest], { windowsHide: true }); return dest }
  const scan = (dest: string, marker: string) => { for (const file of walk(dest)) assert.ok(!readFileSync(file).includes(marker), `外部标记出现在 ${file}`) }
  return { dir, db, root, deps, unpack, scan }
}
/** 记录 manifest 写入时暂存目录里的模板暂存文件与大小。 */
function watchStaging(t: TestContext, dir: string) {
  const seen: { path: string; size: number }[][] = []
  const addBuffer = ZipWriter.prototype.addBuffer
  t.mock.method(ZipWriter.prototype, 'addBuffer', async function (this: any, ...args: any[]) {
    if (args[0] === 'manifest.json') {
      const snaps = readdirSync(dir).filter(n => n.startsWith('.p143c-snapshot-'))
      seen.push(snaps.flatMap(n => walk(join(dir, n))).filter(p => /template-\d+$/.test(p)).map(p => ({ path: p, size: statSync(p).size })))
    }
    return addBuffer.apply(this, args as any)
  })
  return seen
}
/** 对指定文件句柄的第 n 次 createReadStream 前执行 hook。 */
function onRead(t: TestContext, path: string, hook: (n: number) => void) {
  const original = fsp.open
  const spy = t.mock.method(fsp, 'open', async (...args: Parameters<typeof fsp.open>) => {
    const file = await original(...args)
    if (args[0] === path) {
      const stream = file.createReadStream.bind(file); let n = 0
      t.mock.method(file, 'createReadStream', (...o: Parameters<typeof stream>) => { hook(++n); return stream(...o) })
    }
    return file
  })
  syncBuiltinESMExports()
  return () => { spy.mock.restore(); syncBuiltinESMExports() }
}

for (const size of [64 * 1024 + 1, 5 * 1024 * 1024]) test(`S1 超大模板 ${size}：skipped、不进包、不暂存、不在 noteTemplates`, async t => {
  const f = fixture(t); mkdirSync(f.root)
  writeFileSync(join(f.root, 'big.md'), Buffer.alloc(size, 'BIG-TEMPLATE-MARK '))
  writeFileSync(join(f.root, 'ok.md'), BUILTIN_NOTE_TEMPLATES[0]!.text)
  const staging = watchStaging(t, f.dir)
  let streamed = 0
  const restore = onRead(t, join(f.root, 'big.md'), () => { streamed++ })
  let r: any; try { r = await exportDataPackage(f.deps, join(f.dir, 'o.zip')) } finally { restore() }
  assert.equal(r.ok, true, r.error)
  assert.deepEqual(r.manifest.skipped, [{ path: '模板/big.md', reason: '模板文件超过 64 KB，未入包' }])
  assert.deepEqual(r.manifest.noteTemplates.map((e: any) => e.file), ['模板/ok.md'])
  assert.equal(streamed, 0)
  assert.equal(staging.length, 1)
  assert.ok(staging[0]!.every(s => s.size <= 64 * 1024), JSON.stringify(staging))
  assert.ok(!r.manifest.files.some((e: any) => e.path === '模板/big.md'))
  f.scan(f.unpack(join(f.dir, 'o.zip')), 'BIG-TEMPLATE-MARK')
})

test('S1b 64 KiB 整（65536 字节）可入包', async t => {
  const f = fixture(t); mkdirSync(f.root); writeFileSync(join(f.root, 'edge.md'), Buffer.alloc(65536, 'e'))
  const r: any = await exportDataPackage(f.deps, join(f.dir, 'o.zip'))
  assert.equal(r.ok, true); assert.deepEqual(r.manifest.skipped, []); assert.equal(r.manifest.noteTemplates.length, 1)
})

test('S2 小模板打开后增长到 200 KB：暂存超 64 KiB 即停、skipped、不进包', async t => {
  const f = fixture(t); mkdirSync(f.root); const path = join(f.root, 'grow.md')
  writeFileSync(path, BUILTIN_NOTE_TEMPLATES[0]!.text)
  const staging = watchStaging(t, f.dir)
  const restore = onRead(t, path, n => { if (n === 1) appendFileSync(path, Buffer.alloc(200 * 1024, 'GROWN-MARK ')) })
  let r: any; try { r = await exportDataPackage(f.deps, join(f.dir, 'o.zip')) } finally { restore() }
  assert.equal(r.ok, true, r.error)
  assert.deepEqual(r.manifest.skipped, [{ path: '模板/grow.md', reason: '打包期间被修改，以快照为准' }])
  assert.deepEqual(r.manifest.noteTemplates, [])
  t.diagnostic('暂存文件：' + JSON.stringify(staging))
  assert.ok(staging[0]!.every(s => s.size <= 64 * 1024), JSON.stringify(staging))
  f.scan(f.unpack(join(f.dir, 'o.zip')), 'GROWN-MARK')
})

for (const at of [1, 2, 3]) test(`S3 读取期间第 ${at} 次读前改内容（同尺寸）：skipped、不进包`, async t => {
  const f = fixture(t); mkdirSync(f.root); const path = join(f.root, 'm.md')
  writeFileSync(path, BUILTIN_NOTE_TEMPLATES[0]!.text + '\nORIGINAL-MARK')
  const restore = onRead(t, path, n => { if (n === at) writeFileSync(path, BUILTIN_NOTE_TEMPLATES[0]!.text + '\nCHANGED!-MARK') })
  let r: any; try { r = await exportDataPackage(f.deps, join(f.dir, 'o.zip')) } finally { restore() }
  assert.equal(r.ok, true)
  const dest = f.unpack(join(f.dir, 'o.zip'))
  if (at === 1) {
    // 第一次读之前改：三次读取看到同一内容，进包的是一致的新内容（清单哈希 = 包内字节 = 新内容）
    assert.deepEqual(r.manifest.skipped, [])
    const bytes = readFileSync(join(dest, '模板', 'm.md'))
    assert.ok(bytes.includes('CHANGED!-MARK')); assert.equal(r.manifest.noteTemplates[0].sha256, sha(bytes)); f.scan(dest, 'ORIGINAL-MARK')
    return
  }
  assert.deepEqual(r.manifest.skipped, [{ path: '模板/m.md', reason: '打包期间被修改，以快照为准' }])
  assert.deepEqual(r.manifest.noteTemplates, [])
  f.scan(dest, 'CHANGED!-MARK'); f.scan(dest, 'ORIGINAL-MARK')
})

test('S4 读取期间新建硬链接（打开后归属改变）：skipped、外部标记不在包里', async t => {
  const f = fixture(t); mkdirSync(f.root); const path = join(f.root, 'h.md')
  writeFileSync(path, BUILTIN_NOTE_TEMPLATES[0]!.text + '\nHARDLINK-MARK')
  t.mock.method(console, 'error', () => {})
  const restore = onRead(t, path, n => { if (n === 2) linkSync(path, join(f.dir, 'outside-h.md')) })
  let r: any; try { r = await exportDataPackage(f.deps, join(f.dir, 'o.zip')) } finally { restore() }
  assert.equal(r.ok, true)
  assert.deepEqual(r.manifest.skipped, [{ path: '模板/h.md', reason: '模板在导出期间发生变化或归属改变，已跳过' }])
  assert.deepEqual(r.manifest.noteTemplates, [])
  f.scan(f.unpack(join(f.dir, 'o.zip')), 'HARDLINK-MARK')
})

test('S5 列出后、打开前根被换成根外联接（外部同名文件）：外部内容不进包', async t => {
  const f = fixture(t); mkdirSync(f.root)
  for (const b of BUILTIN_NOTE_TEMPLATES) writeFileSync(join(f.root, b.file), b.text)
  const outside = join(f.dir, 'outside'); mkdirSync(outside)
  for (const b of BUILTIN_NOTE_TEMPLATES) writeFileSync(join(outside, b.file), b.text + '\nOUTSIDE-SWAP-MARK')
  t.mock.method(console, 'error', () => {})
  const original = fsp.open; let swapped = false
  const spy = t.mock.method(fsp, 'open', async (...args: Parameters<typeof fsp.open>) => {
    if (!swapped && typeof args[0] === 'string' && args[0].startsWith(f.root)) { swapped = true; renameSync(f.root, join(f.dir, 'old')); symlinkSync(outside, f.root, 'junction') }
    return original(...args)
  })
  syncBuiltinESMExports()
  let r: any; try { r = await exportDataPackage(f.deps, join(f.dir, 'o.zip')) } finally { spy.mock.restore(); syncBuiltinESMExports() }
  assert.equal(swapped, true); assert.equal(r.ok, true)
  assert.deepEqual(r.manifest.noteTemplates, [])
  assert.equal(r.manifest.skipped.filter((e: any) => e.path.startsWith('模板/')).length, 3)
  f.scan(f.unpack(join(f.dir, 'o.zip')), 'OUTSIDE-SWAP-MARK')
})

test('S6 打开后尝试把根换成联接（Windows 下可能被系统拒绝）：外部内容不进包', async t => {
  const f = fixture(t); mkdirSync(f.root); const path = join(f.root, 'r.md')
  writeFileSync(path, BUILTIN_NOTE_TEMPLATES[0]!.text)
  const outside = join(f.dir, 'outside'); mkdirSync(outside); writeFileSync(join(outside, 'r.md'), 'AFTER-OPEN-SWAP-MARK')
  t.mock.method(console, 'error', () => {})
  let outcome = 'not-tried'
  const restore = onRead(t, path, n => {
    if (n !== 2) return
    try { renameSync(f.root, join(f.dir, 'old')); symlinkSync(outside, f.root, 'junction'); outcome = 'swapped' } catch (e) { outcome = 'refused:' + (e as NodeJS.ErrnoException).code }
  })
  let r: any; try { r = await exportDataPackage(f.deps, join(f.dir, 'o.zip')) } finally { restore() }
  t.diagnostic('换根结果：' + outcome)
  assert.equal(r.ok, true)
  if (outcome === 'swapped') assert.deepEqual(r.manifest.skipped, [{ path: '模板/r.md', reason: '模板在导出期间发生变化或归属改变，已跳过' }])
  f.scan(f.unpack(join(f.dir, 'o.zip')), 'AFTER-OPEN-SWAP-MARK')
})

test('S7 模板根不可从参数指定：传入额外 templateRoot 字段被忽略', async t => {
  const f = fixture(t); const outside = join(f.dir, 'elsewhere'); mkdirSync(outside); writeFileSync(join(outside, 'x.md'), 'PARAM-ROOT-MARK')
  const r: any = await exportDataPackage({ ...f.deps, templateRoot: outside, templatesRoot: outside, noteTemplateRoot: outside } as any, join(f.dir, 'o.zip'))
  assert.equal(r.ok, true); assert.deepEqual(r.manifest.noteTemplates, []); assert.deepEqual(r.manifest.skipped, [])
  f.scan(f.unpack(join(f.dir, 'o.zip')), 'PARAM-ROOT-MARK')
})

test('S8 根是普通文件 / 根是根外联接 / 根内各类非普通 .md：都 skipped', async t => {
  const f = fixture(t)
  writeFileSync(f.root, 'ROOT-FILE')
  let r: any = await exportDataPackage(f.deps, join(f.dir, 'a.zip'))
  assert.equal(r.ok, true); assert.deepEqual(r.manifest.skipped, [{ path: '模板', reason: '模板根不是普通目录，已跳过' }])
  rmSync(f.root)
  const outside = join(f.dir, 'outside'); mkdirSync(outside); writeFileSync(join(outside, 's.md'), 'JUNCTION-ROOT-MARK')
  symlinkSync(outside, f.root, 'junction')
  r = await exportDataPackage(f.deps, join(f.dir, 'b.zip'))
  assert.equal(r.ok, true); assert.deepEqual(r.manifest.skipped, [{ path: '模板', reason: '模板根目录不能是符号链接或目录联接' }])
  f.scan(f.unpack(join(f.dir, 'b.zip')), 'JUNCTION-ROOT-MARK')
  rmSync(f.root); mkdirSync(f.root)
  mkdirSync(join(f.root, 'dir.md')); writeFileSync(join(f.root, 'dir.md', 'n.md'), 'NESTED-MARK')
  writeFileSync(join(f.root, 'a.markdown'), 'x'); writeFileSync(join(f.root, 'a.md.txt'), 'x'); writeFileSync(join(f.root, 'UP.MD'), 'x')
  writeFileSync(join(outside, 'hl.md'), 'HARDLINK-ROOT-MARK'); linkSync(join(outside, 'hl.md'), join(f.root, 'hl.md'))
  symlinkSync(outside, join(f.root, 'jn.md'), 'junction')
  let fileSymlink = 'created'
  try { symlinkSync(join(outside, 's.md'), join(f.root, 'sl.md'), 'file') } catch (e) { fileSymlink = 'EPERM?' + (e as NodeJS.ErrnoException).code }
  t.diagnostic('文件符号链接：' + fileSymlink)
  r = await exportDataPackage(f.deps, join(f.dir, 'c.zip'))
  assert.equal(r.ok, true)
  assert.deepEqual(r.manifest.noteTemplates.map((e: any) => e.file), ['模板/UP.MD'])
  const expected = ['模板/a.markdown', '模板/a.md.txt', '模板/dir.md', '模板/hl.md', '模板/jn.md', ...(fileSymlink === 'created' ? ['模板/sl.md'] : [])]
  assert.deepEqual(r.manifest.skipped.map((e: any) => e.path).toSorted(), expected.toSorted())
  const dest = f.unpack(join(f.dir, 'c.zip'))
  for (const m of ['NESTED-MARK', 'HARDLINK-ROOT-MARK', 'JUNCTION-ROOT-MARK']) f.scan(dest, m)
})

test('G1 清单与模板库逐文件一致（重复编号、坏文件头恢复、format 错、BOM、CRLF、非 UTF-8、大写扩展名、超大）', async t => {
  const f = fixture(t); mkdirSync(f.root)
  const [a, b, c] = BUILTIN_NOTE_TEMPLATES as any[]
  const files: Record<string, string | Buffer> = {
    'a.md': a.text, 'a-copy.MD': a.text, 'a-third.md': a.text.replace(/\n/g, '\r\n'),
    'b.md': b.text, 'b-broken.md': `---\nid: ${b.id}\nname: [\n---\n`, 'b-broken2.md': `---\nid: ${b.id}\nname: [\n---\nx`,
    'c.md': '\uFEFF' + c.text, 'c-format.md': `---\nformat: 2\nid: ${c.id}\nname: 新格式\n---\n`,
    'u.md': Buffer.concat([Buffer.from(`---\nformat: 1\nid: utf\nname: `), Buffer.from([0xff, 0xfe, 0xc3]), Buffer.from('\n---\n')]),
    'big.md': Buffer.concat([Buffer.from(`---\nformat: 1\nid: ${c.id}\nname: big\n---\n`), Buffer.alloc(70 * 1024, 'x')]),
    'solo-broken.md': '---\nid: solo\nname: [\n---\n',
  }
  for (const [n, v] of Object.entries(files)) writeFileSync(join(f.root, n), v)
  const library = new NoteTemplateStore(f.dir, () => 1, { getFlag: () => true, setFlag: () => {} }).list()
  const r: any = await exportDataPackage(f.deps, join(f.dir, 'g.zip'))
  assert.equal(r.ok, true)
  assert.deepEqual(r.manifest.skipped, [{ path: '模板/big.md', reason: '模板文件超过 64 KB，未入包' }])
  const lib = Object.fromEntries(library.map((e: any) => [e.file, { id: e.id, status: e.status, defHash: e.defHash }]))
  const pkg = Object.fromEntries(r.manifest.noteTemplates.map((e: any) => [e.file.replace(/^模板\//, ''), { id: e.id, status: e.status, defHash: e.defHash }]))
  t.diagnostic('模板库：' + JSON.stringify(lib))
  delete lib['big.md']
  assert.deepEqual(pkg, lib)
  for (const e of r.manifest.noteTemplates) assert.equal(e.sha256, sha(readFileSync(join(f.root, e.file.replace(/^模板\//, '')))))
  assert.equal(pkg['b.md'].status, 'ok', '坏文件头恢复出的编号不参与重复判定')
  assert.equal(pkg['a.md'].status, 'unavailable'); assert.equal(pkg['a.md'].defHash, null)
})
