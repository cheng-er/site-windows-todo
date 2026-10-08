// @vitest-environment node
import { expect, test, vi } from 'vitest'
import { copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import { PhotoCacheService } from '../../core/src/photo-cache.ts'
import { testTempDir } from './temp-dir.ts'

// 只执行 main 的真实导出函数，避免加载入口启动应用；对话框用测试替身，复制真实合成文件。
const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')
const section = source.slice(source.indexOf('async function exportPhotos('), source.indexOf('function startAutomaticBackupScheduler('))

function harness(ref: string, cache: PhotoCacheService, target: string, onPick = () => {}) {
  const copy = vi.fn(copyFileSync)
  const pick = vi.fn(async () => { onPick(); return { canceled: false, filePaths: [target] } })
  const code = transformSync(section, { loader: 'ts', target: 'es2022' }).code
  const run = runInNewContext(code + '\nexportPhotos', {
    copyFileSync: copy, join, extname, dialog: { showOpenDialog: pick }, mainWindow: () => null,
  })
  return { copy, pick, run: () => run({ get: () => ({ photos: JSON.stringify([ref]) }) }, cache, { itemId: 'synthetic', indices: [0] }) }
}

function fixture() {
  const dir = testTempDir(join(tmpdir(), 'photo-export-r2-'))
  const root = join(dir, '照片'), outside = join(dir, 'outside'), target = join(dir, 'export')
  mkdirSync(join(root, '2026-08-25', '原图'), { recursive: true })
  mkdirSync(outside); mkdirSync(target)
  writeFileSync(join(outside, 'secret.png'), 'SYNTHETIC-OUTSIDE-ONLY')
  symlinkSync(outside, join(root, '2026-08-25', '原图', 'link'), 'junction')
  const cache = new PhotoCacheService({ cacheDir: root, source: null, state: () => ({ enabled: true, configured: true }) })
  return { root, outside, target, cache }
}

test('r2 导出：ensure 即使返回 ready 的根外 junction 路径，也拒绝复制和打开对话框', async () => {
  const { root, outside, target, cache } = fixture()
  const ref = '2026-08-25/原图/link/secret.png'
  vi.spyOn(cache, 'ensure').mockResolvedValue({ ref, status: 'ready', path: join(root, ref), message: '合成替身' })
  const h = harness(ref, cache, target)
  expect(await h.run()).toMatchObject({ saved: false, results: [{ ok: false, code: 'INVALID_PHOTO_REFERENCE' }] })
  expect(h.copy).not.toHaveBeenCalled()
  expect(h.pick).not.toHaveBeenCalled()
  expect(readFileSync(join(outside, 'secret.png'), 'utf8')).toBe('SYNTHETIC-OUTSIDE-ONLY')
  expect(existsSync(join(target, '闪记-synthetic-01.png'))).toBe(false)
})

test('r2 导出：正常根内文件照常复制', async () => {
  const { root, target, cache } = fixture()
  const ref = '2026-08-25/原图/normal/photo.png'
  mkdirSync(join(root, '2026-08-25', '原图', 'normal'))
  writeFileSync(join(root, ref), 'SYNTHETIC-INSIDE-ONLY')
  const h = harness(ref, cache, target)
  expect(await h.run()).toMatchObject({ saved: true, results: [{ ok: true }] })
  expect(readFileSync(join(target, '闪记-synthetic-01.png'), 'utf8')).toBe('SYNTHETIC-INSIDE-ONLY')
})

test('r2 导出：选目录期间联接从根内改为根外，复制前复验拒绝', async () => {
  const { root, outside, target, cache } = fixture()
  const inner = join(root, 'inner'), alias = join(root, '2026-08-25', '原图', 'alias')
  mkdirSync(inner)
  writeFileSync(join(inner, 'secret.png'), 'SYNTHETIC-INSIDE-ONLY')
  symlinkSync(inner, alias, 'junction')
  const h = harness('2026-08-25/原图/alias/secret.png', cache, target, () => {
    unlinkSync(alias)
    symlinkSync(outside, alias, 'junction')
  })
  expect(await h.run()).toMatchObject({ saved: false, results: [{ ok: false, code: 'INVALID_PHOTO_REFERENCE' }] })
  expect(h.pick).toHaveBeenCalledTimes(1)
  expect(h.copy).not.toHaveBeenCalled()
})
