import { lstat, readdir, realpath, mkdtemp, link, copyFile, rm, access } from 'node:fs/promises'
import { constants } from 'node:fs'
import { dirname, join, resolve, relative, sep } from 'node:path'
import type { Db } from '../db.ts'
import { openDb } from '../db.ts'
import { realPhotoPathInside, realPhotoIdentityInside } from '../photo-cache.ts'
import { EXPECTED_SCHEMA_VERSION } from '../open-app-db.ts'
import { ZipWriter } from './zip-writer.ts'
import type { ZipEntry } from './zip-writer.ts'

export interface PackageManifest {
  appVersion: string
  schemaVersion: number
  generatedAt: string
  tableRows: Record<string, number>
  /** manifest 自身不自引用；它的 CRC/SHA256 仍参与 ZIP 回读核对。 */
  files: { path: string; bytes: number; sha256: string }[]
  skipped: { path: string; reason: string }[]
}
export interface DataPackageDeps { db: Db; photoRoot: string; dictionaryPath: string | URL; appVersion: string; nowMs?: () => number }
export type DataPackageResult = { ok: true; outputPath: string; manifest: PackageManifest; error?: never } | { ok: false; error: string; outputPath?: never; manifest?: never }
const active = new Set<string>()
class PhotoChanged extends Error {}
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
    try {
      const integrity = snapshot.all<{ integrity_check: string }>('PRAGMA integrity_check')
      if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok') throw new Error('数据库快照完整性检查未通过')
      const version = snapshot.get<{ v: string }>("SELECT v FROM meta WHERE k='schema_version'")?.v
      if (version !== String(EXPECTED_SCHEMA_VERSION)) throw new Error('数据库快照 schema 版本不符')
      for (const { name } of snapshot.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")) {
        tableRows[name] = snapshot.get<{ n: number }>(`SELECT count(*) n FROM "${name.replaceAll('"', '""')}"`)!.n
      }
    } finally { snapshot.close() }
    const generatedAt = new Date((deps.nowMs ?? Date.now)()).toISOString().replace('Z', '+00:00')
    const manifest: PackageManifest = { appVersion: deps.appVersion, schemaVersion: EXPECTED_SCHEMA_VERSION, generatedAt, tableRows, files: [], skipped: [] }
    const record = (e: ZipEntry) => manifest.files.push({ path: e.path, bytes: e.bytes, sha256: e.sha256 })
    record(await writer.addFile('data.db', snapshotPath))
    const dictionaryPath = deps.dictionaryPath instanceof URL ? (await import('node:url')).fileURLToPath(deps.dictionaryPath) : deps.dictionaryPath
    record(await writer.addFile('数据字典.md', dictionaryPath))
    const root = resolve(deps.photoRoot)
    if (await exists(root)) {
      const rootReal = await realpath(root)
      const visit = async (dir: string, ancestors: ReadonlySet<string>): Promise<void> => {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          const path = join(dir, entry.name); const name = '照片/' + relative(root, path).split(sep).join('/')
          const stat = await lstat(path)
          if (stat.isDirectory() || stat.isSymbolicLink()) {
            const realDir = realPhotoPathInside(root, path, true)
            if (realDir) {
              const identity = process.platform === 'win32' ? realDir.toLowerCase() : realDir
              if (ancestors.has(identity)) { manifest.skipped.push({ path: name, reason: '目录联接形成循环' }); continue }
              await visit(path, new Set([...ancestors, identity])); continue
            }
          }
          const identity = realPhotoIdentityInside(root, path)
          if (identity === null) { manifest.skipped.push({ path: name, reason: '真实路径不属于照片根目录、不可读或不是普通文件' }); continue }
          const realFile = identity.path; const expected = identity.stat
          try {
            record(await writer!.addFile(name, realFile, async (_file, opened) => {
              if (opened.dev !== expected.dev || opened.ino !== expected.ino) throw new PhotoChanged('打开的照片文件身份在导出期间改变')
              // 打开后重验路径与每一级祖先的归属，拒绝换成根外的联接。
              if (await realpath(root) !== rootReal || realPhotoPathInside(root, path) !== realFile) throw new PhotoChanged('打开后的照片路径归属在导出期间改变')
              for (let parent = dirname(path); parent !== root; parent = dirname(parent)) {
                if (realPhotoPathInside(root, parent, true) === null) throw new PhotoChanged('打开后的照片祖先归属在导出期间改变')
              }
            }))
          } catch (error) {
            if (!(error instanceof PhotoChanged)) throw error
            manifest.skipped.push({ path: name, reason: error.message })
          }
        }
      }
      await visit(root, new Set([process.platform === 'win32' ? rootReal.toLowerCase() : rootReal]))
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
    let message = error instanceof Error ? error.message : String(error)
    for (const cleanup of [async () => { await writer?.close() }, async () => { if (ownPartial) await rm(partial, { force: true }) }, async () => { if (temporary) await rm(temporary, { recursive: true, force: true }) }]) {
      try { await cleanup() } catch (e) { message += `；清理失败：${e instanceof Error ? e.message : String(e)}` }
    }
    return { ok: false, error: `完整数据包导出失败：${message}` }
  } finally { active.delete(key) }
}
