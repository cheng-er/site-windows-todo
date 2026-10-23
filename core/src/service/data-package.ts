import { lstat, readdir, realpath, mkdtemp, link, copyFile, rm, access, open } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { constants, createWriteStream } from 'node:fs'
import type { Stats } from 'node:fs'
import { createHash } from 'node:crypto'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { dirname, join, resolve, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Db } from '../db.ts'
import { openDb } from '../db.ts'
import { realPhotoPathInside, realPhotoIdentityInside } from '../photo-cache.ts'
import { EXPECTED_SCHEMA_VERSION } from '../open-app-db.ts'
import { ZipWriter } from './zip-writer.ts'
import type { ZipEntry } from './zip-writer.ts'
import { packageKnownReason } from './package-reasons.ts'
import { parseNoteTemplate } from '../notes/template-parse.ts'
import type { NoteTemplateEntry } from '../notes/template-types.ts'

export interface PackageManifest {
  appVersion: string
  schemaVersion: number
  generatedAt: string
  tableRows: Record<string, number>
  noteTemplates: { file: string; sha256: string; id: string | null; defHash: string | null; status: NoteTemplateEntry['status'] }[]
  noteSnapshots: number
  /** manifest 自身不自引用；它的 CRC/SHA256 仍参与 ZIP 回读核对。 */
  files: { path: string; bytes: number; sha256: string }[]
  skipped: { path: string; reason: string }[]
}
export interface DataPackageDeps { db: Db; photoRoot: string; dictionaryPath: string | URL; appVersion: string; nowMs?: () => number }
export type DataPackageResult = { ok: true; outputPath: string; manifest: PackageManifest; error?: never } | { ok: false; error: string; outputPath?: never; manifest?: never }
const active = new Set<string>()
class PhotoChanged extends Error {}
class TemplateChanged extends Error {}
const hashFile = async (file: FileHandle): Promise<string> => {
  const hash = createHash('sha256')
  for await (const chunk of file.createReadStream({ start: 0, autoClose: false })) hash.update(chunk)
  return hash.digest('hex')
}

/** 小模板比较暂存前后哈希；超过模板库 64 KiB 上限的文件不读取、不入包。 */
async function addTemplate(writer: ZipWriter, name: string, source: string, staged: string,
  validate: (file: FileHandle, opened: Stats) => Promise<void>): Promise<{ entry: ZipEntry; parsed: NoteTemplateEntry } | null> {
  const file = await open(source, 'r')
  try {
    const opened = await file.stat()
    await validate(file, opened)
    if (opened.size > 64 * 1024) return null
    const before = await hashFile(file), copied = createHash('sha256')
    let copiedBytes = 0
    const meter = new Transform({ transform(chunk: Buffer, _encoding, callback) {
      copiedBytes += chunk.length
      if (copiedBytes > 64 * 1024) { callback(new TemplateChanged()); return }
      copied.update(chunk); callback(null, chunk)
    } })
    await pipeline(file.createReadStream({ start: 0, autoClose: false }), meter, createWriteStream(staged, { flags: 'wx' }))
    const after = await hashFile(file)
    await validate(file, await file.stat())
    if (before !== after || copied.digest('hex') !== before) throw new TemplateChanged()
  } finally { await file.close() }
  const stagedFile = await open(staged, 'r')
  let parsed: NoteTemplateEntry
  try {
    // 暂存只包含 64 KiB 以内的稳定模板；超限文件已在读取前跳过。
    const buffer = Buffer.alloc(64 * 1024 + 1)
    const { bytesRead } = await stagedFile.read(buffer, 0, buffer.length, 0)
    parsed = parseNoteTemplate(buffer.subarray(0, bytesRead).toString('utf8'), name)
  } finally { await stagedFile.close() }
  return { entry: await writer.addFile(name, staged), parsed }
}
const exists = async (path: string): Promise<boolean> => {
  try { await access(path); return true } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false; throw e }
}

/** 给定输出路径生成完整包。调用方负责选择路径、提供打包后的字典资源及显示结果。 */
export async function exportDataPackage(deps: DataPackageDeps, outputPath: string): Promise<DataPackageResult> {
  const target = resolve(outputPath); const partial = `${target}.partial`
  const key = resolve(deps.db.path)
  if (active.has(key)) return { ok: false, error: '正在导出完整数据包，请等本次完成' }
  active.add(key)
  let writer: ZipWriter | undefined; let temporary: string | undefined; let ownPartial = false
  try {
    if (!target.toLowerCase().endsWith('.zip')) throw new Error('完整数据包输出路径必须以 .zip 结尾')
    if (await exists(target)) throw new Error('输出文件已存在，请选择新的文件名')
    // wx 在创建时争用保护，不删除上次或其他任务留下的 partial。
    writer = await ZipWriter.create(partial); ownPartial = true
    temporary = await mkdtemp(join(dirname(target), '.p143c-snapshot-'))
    const snapshotPath = join(temporary, 'data.db')
    await deps.db.backupTo(snapshotPath)
    const snapshot = openDb(snapshotPath, { immutable: true })
    const tableRows: Record<string, number> = {}
    let noteSnapshots: number
    try {
      const integrity = snapshot.all<{ integrity_check: string }>('PRAGMA integrity_check')
      if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok') throw new Error('数据库快照完整性检查未通过')
      const version = snapshot.get<{ v: string }>("SELECT v FROM meta WHERE k='schema_version'")?.v
      if (version !== String(EXPECTED_SCHEMA_VERSION)) throw new Error('数据库快照 schema 版本不符')
      for (const { name } of snapshot.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")) {
        tableRows[name] = snapshot.get<{ n: number }>(`SELECT count(*) n FROM "${name.replaceAll('"', '""')}"`)!.n
      }
      noteSnapshots = snapshot.get<{ n: number }>('SELECT count(*) n FROM note_template_snapshots')!.n
    } finally { snapshot.close() }
    const generatedAt = new Date((deps.nowMs ?? Date.now)()).toISOString().replace('Z', '+00:00')
    let templateIndex = 0
    const recoveredIds = new Set<string>()
    const manifest: PackageManifest = { appVersion: deps.appVersion, schemaVersion: EXPECTED_SCHEMA_VERSION, generatedAt, tableRows, noteTemplates: [], noteSnapshots, files: [], skipped: [] }
    const record = (e: ZipEntry) => manifest.files.push({ path: e.path, bytes: e.bytes, sha256: e.sha256 })
    record(await writer.addFile('data.db', snapshotPath))
    const dictionaryPath = deps.dictionaryPath instanceof URL ? (await import('node:url')).fileURLToPath(deps.dictionaryPath) : deps.dictionaryPath
    record(await writer.addFile('数据字典.md', dictionaryPath))
    // 记忆、模板根由数据目录派生，不能从接口参数指定；共用句柄身份与祖先归属复验。
    for (const resource of [{ root: resolve(deps.photoRoot), label: '照片', strict: false },
      { root: join(dirname(resolve(deps.db.path)), '记忆'), label: '记忆', strict: true },
      { root: join(dirname(resolve(deps.db.path)), '模板'), label: '模板', strict: true }]) {
      const { root, label, strict } = resource
      const templateRoot = label === '模板' ? await lstat(root).catch(error => { if (error.code === 'ENOENT') return null; throw error }) : null
      if (label === '模板' ? templateRoot !== null : await exists(root)) {
        if (strict && (await lstat(root)).isSymbolicLink()) {
          manifest.skipped.push({ path: label, reason: `${label}根目录不能是符号链接或目录联接` }); continue
        }
        if (templateRoot && !templateRoot.isDirectory()) { manifest.skipped.push({ path: label, reason: '模板根不是普通目录，已跳过' }); continue }
        const rootReal = await realpath(root)
        const visit = async (dir: string, ancestors: ReadonlySet<string>): Promise<void> => {
          for (const entry of await readdir(dir, { withFileTypes: true })) {
            const path = join(dir, entry.name); const name = label + '/' + relative(root, path).split(sep).join('/')
            const stat = await lstat(path).catch(error => {
              if (label === '模板' && error.code === 'ENOENT') return null
              throw error
            })
            if (!stat) { manifest.skipped.push({ path: name, reason: '模板在导出期间发生变化或归属改变，已跳过' }); continue }
            if (strict && (stat.isSymbolicLink() || (stat.isFile() && stat.nlink > 1) || entry.name.endsWith('.tmp'))) {
              manifest.skipped.push({ path: name, reason: `${label}链接或未完成的临时文件，已跳过` }); continue
            }
            if (label === '模板' && (!stat.isFile() || !/\.md$/i.test(entry.name))) {
              manifest.skipped.push({ path: name, reason: '模板只收根目录下的普通 .md 文件，子目录及其他文件已跳过' }); continue
            }
            if (stat.isDirectory() || stat.isSymbolicLink()) {
              const realDir = realPhotoPathInside(root, path, true)
              if (realDir) {
                const identity = process.platform === 'win32' ? realDir.toLowerCase() : realDir
                if (ancestors.has(identity)) { manifest.skipped.push({ path: name, reason: '目录联接形成循环' }); continue }
                await visit(path, new Set([...ancestors, identity])); continue
              }
            }
            const identity = realPhotoIdentityInside(root, path)
            if (identity === null) { manifest.skipped.push({ path: name, reason: `真实路径不属于${label}根目录、不可读或不是普通文件` }); continue }
            const realFile = identity.path; const expected = identity.stat
            try {
              const validate = async (_file: FileHandle, opened: Stats) => {
                // 照片、记忆由 ZipWriter 检查普通文件；模板走独立暂存路径，需在这里检查。
                if (label === '模板' && !opened.isFile()) throw new PhotoChanged('打开的资源不是普通文件')
                if (opened.dev !== expected.dev || opened.ino !== expected.ino) throw new PhotoChanged('打开的照片文件身份在导出期间改变')
                // 打开后重验路径与每一级祖先的归属，拒绝换成根外的联接。
                if (await realpath(root) !== rootReal || realPhotoPathInside(root, path) !== realFile) throw new PhotoChanged('打开后的照片路径归属在导出期间改变')
                for (let parent = dirname(path); parent !== root; parent = dirname(parent)) {
                  if (realPhotoPathInside(root, parent, true) === null) throw new PhotoChanged('打开后的照片祖先归属在导出期间改变')
                  if (strict && (await lstat(parent)).isSymbolicLink()) throw new PhotoChanged(`${label}祖先被替换为链接`)
                }
                if (strict && ((await lstat(root)).isSymbolicLink() || (await lstat(path)).isSymbolicLink() || opened.nlink > 1)) throw new PhotoChanged(`${label}文件被替换为链接`)
              }
              if (label === '模板') {
                const template = await addTemplate(writer!, name, realFile, join(temporary!, `template-${templateIndex++}`), validate)
                if (!template) { manifest.skipped.push({ path: name, reason: '模板文件超过 64 KB，未入包' }); continue }
                const { entry: packed, parsed } = template
                record(packed)
                manifest.noteTemplates.push({ file: name, sha256: packed.sha256, id: parsed.id, defHash: parsed.defHash, status: parsed.status })
                if (parsed.diagnostics.some(d => d.code === 'yaml_syntax')) recoveredIds.add(name)
              } else record(await writer!.addFile(name, realFile, validate))
            } catch (error) {
              /* skipped 的原因是给界面/包内 manifest 看的固定中文分类句；
               * 原始异常（errno、绝对路径、身份细节）只进日志（R1-I01 同类）。 */
              if (error instanceof TemplateChanged) {
                manifest.skipped.push({ path: name, reason: '打包期间被修改，以快照为准' })
              } else if (error instanceof PhotoChanged) {
                console.error(`${label}归属校验原始诊断：`, error)
                manifest.skipped.push({ path: name, reason: `${label}在导出期间发生变化或归属改变，已跳过` })
              } else if (typeof (error as NodeJS.ErrnoException | null)?.code === 'string') {
                console.error(`${label}读取失败原始诊断：`, error)
                manifest.skipped.push({ path: name, reason: `${label}读取失败，已跳过` })
              } else throw error
            }
          }
        }
        await visit(root, new Set([process.platform === 'win32' ? rootReal.toLowerCase() : rootReal]))
      }
    }
    // 与 template-store.ts #scan 的 groups 分组及 idRecovered 保持一致；坏 YAML 恢复的编号不参与。
    const groups = new Map<string, PackageManifest['noteTemplates']>()
    for (const entry of manifest.noteTemplates) if (entry.id && !recoveredIds.has(entry.file)) groups.set(entry.id, [...(groups.get(entry.id) ?? []), entry])
    for (const group of groups.values()) if (group.length > 1) for (const entry of group) {
      entry.status = 'unavailable'; entry.defHash = null
    }
    await writer.addBuffer('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'))
    await writer.finish()
    await rm(temporary, { recursive: true }); temporary = undefined
    if (await exists(target)) throw new Error('输出文件在导出期间已被创建，请选择新的文件名')
    try {
      try { await link(partial, target) }
      catch (error) {
        // 仅在文件系统不支持硬链接时回退；权限/IO/目标争用不能伪装成成功。
        if (!['EXDEV', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
        await copyFile(partial, target, constants.COPYFILE_EXCL)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('输出文件已被创建，无覆盖发布失败，请选择新的文件名', { cause: error })
      throw error
    }
    await rm(partial); ownPartial = false
    return { ok: true, outputPath: target, manifest }
  } catch (error) {
    /* 界面只给固定中文原因——原始 error.message（ENOENT、绝对路径、SQLITE_*）进日志不上屏（C2B-I02）。 */
    console.error('完整数据包导出原始原因：', error)
    let cleanupFailed = false
    for (const cleanup of [async () => { await writer?.close() }, async () => { if (ownPartial) await rm(partial, { force: true }) }, async () => { if (temporary) await rm(temporary, { recursive: true, force: true }) }]) {
      try { await cleanup() } catch (e) { cleanupFailed = true; console.error('完整数据包清理原始原因：', e) }
    }
    return { ok: false, error: `完整数据包导出失败：${packageErrorReason(error, deps.dictionaryPath)}${cleanupFailed ? '；清理没有完成' : ''}` }
  } finally { active.delete(key) }
}

/* 失败类别 → 固定中文原因。本函数 throw 出的中文句属「已写好的人话」，原样可用
 * （白名单与 app 上屏允许集共用 core/src/service/package-reasons.ts——不手抄两份）；
 * 其余按 errno/路径归类——绝不让 fs/sqlite 原始 message 穿过这个边界。 */
function packageErrorReason(error: unknown, dictionaryPath: string | URL): string {
  if (error instanceof Error && packageKnownReason(error.message)) return error.message
  const errno = error as NodeJS.ErrnoException & { path?: unknown }
  const dictionary = dictionaryPath instanceof URL ? fileURLToPath(dictionaryPath) : dictionaryPath
  if (errno?.code === 'ENOENT') {
    return typeof errno.path === 'string' && resolve(errno.path) === resolve(dictionary)
      ? '数据字典文件缺失，请重新安装或恢复该文件'
      : '导出所需文件缺失，请重试'
  }
  if (errno?.code === 'EEXIST') return '输出文件已存在，请选择新的文件名'
  if (errno?.code === 'EACCES' || errno?.code === 'EPERM') return '没有写入权限，导出没有完成'
  if (errno?.code === 'ENOSPC') return '磁盘空间不足，导出没有完成'
  return '写入没有完成，请重试'
}
