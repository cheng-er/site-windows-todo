// @vitest-environment node
import { expect, test, vi } from 'vitest'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import { testTempDir } from './temp-dir.ts'

/* saveDataPackage 只做「选路径 + 不覆盖 + 回话」，打包本身在 core。
 * 与 photo-export-r2 同一手法：把函数切片进 vm，对话框/app/existsSync 全换替身，
 * 不弹真实保存对话框。 */
const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')
const section = source.slice(
  source.indexOf('async function saveDataPackage('),
  source.indexOf('function startAutomaticBackupScheduler('),
)

function harness(opts: {
  pick?: () => Promise<{ canceled: boolean; filePath?: string }>
  exportPackage?: (target: string) => Promise<{ ok: true; outputPath: string } | { ok: false; error: string }>
  existsSync?: (path: string) => boolean
}) {
  const pick = vi.fn(opts.pick ?? (async () => ({ canceled: true })))
  const exportPackage = vi.fn(opts.exportPackage ?? (async () => ({ ok: true as const, outputPath: 'OUT.zip' })))
  const code = transformSync(section, { loader: 'ts', target: 'es2022' }).code
  const run = runInNewContext(`${code}\nsaveDataPackage`, {
    dialog: { showSaveDialog: pick },
    app: { getPath: (name: string) => `DIR-${name}` },
    mainWindow: () => null,
    join,
    existsSync: opts.existsSync ?? existsSync,
  }) as (deps: { defaultName: string; exportPackage: typeof exportPackage }) => Promise<{ saved: boolean; path?: string; error?: string }>
  return { pick, exportPackage, run }
}

test('c2b 完整数据包：保存对话框只给 .zip 过滤，默认名落在文档目录', async () => {
  const h = harness({})
  const result = await h.run({ defaultName: '闪记-完整数据包-2026-10-08.zip', exportPackage: h.exportPackage })
  expect(result).toEqual({ saved: false })
  const options = h.pick.mock.calls[0]![1] as { defaultPath: string; filters: { name: string; extensions: string[] }[] }
  expect(options.filters).toEqual([{ name: 'ZIP', extensions: ['zip'] }])
  expect(options.defaultPath).toBe(join('DIR-documents', '闪记-完整数据包-2026-10-08.zip'))
  expect(h.exportPackage).not.toHaveBeenCalled()
})

test('c2b 完整数据包：目标已存在时不覆盖也不打包，返回改名原因', async () => {
  const dir = testTempDir(join(tmpdir(), 'p143c-c2b-pkg-'))
  mkdirSync(dir, { recursive: true })
  const existing = join(dir, '已有.zip')
  writeFileSync(existing, 'ORIGINAL-BYTES')
  const h = harness({ pick: async () => ({ canceled: false, filePath: existing }) })
  const result = await h.run({ defaultName: 'x.zip', exportPackage: h.exportPackage })
  expect(result.saved).toBe(false)
  expect(result.error).toBe('该文件已存在，请换一个文件名')
  expect(h.exportPackage).not.toHaveBeenCalled()
  expect(readFileSync(existing, 'utf8')).toBe('ORIGINAL-BYTES')
})

test('c2b 完整数据包：无 .zip 后缀的路径自动补上再交给 core', async () => {
  const dir = testTempDir(join(tmpdir(), 'p143c-c2b-pkg-'))
  mkdirSync(dir, { recursive: true })
  const bare = join(dir, '起名不带后缀')
  const h = harness({ pick: async () => ({ canceled: false, filePath: bare }) })
  const result = await h.run({ defaultName: 'x.zip', exportPackage: h.exportPackage })
  expect(result).toEqual({ saved: true, path: 'OUT.zip' })
  expect(h.exportPackage).toHaveBeenCalledWith(`${bare}.zip`)
})

test('c2b 完整数据包：core 失败时回中文原因，不伪装成功', async () => {
  const dir = testTempDir(join(tmpdir(), 'p143c-c2b-pkg-'))
  mkdirSync(dir, { recursive: true })
  const target = join(dir, 'out.zip')
  const h = harness({
    pick: async () => ({ canceled: false, filePath: target }),
    exportPackage: async () => ({ ok: false as const, error: '数据库快照完整性检查未通过' }),
  })
  const result = await h.run({ defaultName: 'x.zip', exportPackage: h.exportPackage })
  expect(result).toEqual({ saved: false, error: '数据库快照完整性检查未通过' })
  expect(existsSync(target)).toBe(false)
})
