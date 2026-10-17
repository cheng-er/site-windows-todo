// @vitest-environment node
import { expect, test, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readdirSync } from 'node:fs'
import { testTempDir } from './temp-dir.ts'
import { makeHarness } from '../../core/test/helpers.ts'
import { BackupService } from '../../core/src/backup.ts'
import { PhotoCacheService } from '../../core/src/photo-cache.ts'
import { SyncScheduler } from '../src/sync-scheduler.ts'
import { DEFAULT_SETTINGS, saveSettings } from '../src/sync-settings.ts'
import { runSync } from '../../core/src/sync/engine.ts'

vi.mock('electron', () => ({ safeStorage: {
  isEncryptionAvailable: () => true, encryptString: (value: string) => Buffer.from(value),
  decryptString: (value: Uint8Array) => Buffer.from(value).toString(),
} }))
vi.mock('../../core/src/sync/engine.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../../core/src/sync/engine.ts')>(), runSync: vi.fn(),
}))

test('同步 shutdown 等待在途同步的最后一次数据库使用，之后手动/定时入口不再访问关闭句柄', async () => {
  const h = makeHarness()
  saveSettings(h.db, { ...DEFAULT_SETTINGS, enabled: true, baseUrl: 'https://unused.invalid', user: 'u', password: 'p' })
  let finish!: () => void
  vi.mocked(runSync).mockImplementationOnce(async () => {
    await new Promise<void>(resolve => { finish = resolve })
    h.db.run("INSERT INTO meta(k,v) VALUES('shutdown-last-write','saved')")
    return { outcome: 'SKIPPED', dryRun: false, ingest: null, downlink: null, pendingDeliveryId: null } as never
  })
  const sync = new SyncScheduler({ db: h.db, windows: () => [], onChanged: vi.fn(), archiveDir: tmpdir(),
    today: () => '2026-10-17', deliveryId: () => 'unused' })
  const running = sync.runNow(), closed = vi.fn(), shutdown = sync.shutdown().then(closed)
  await Promise.resolve()
  expect(closed).not.toHaveBeenCalled()
  finish(); await running; await shutdown
  expect(h.db.get("SELECT v FROM meta WHERE k='shutdown-last-write'")).toEqual({ v: 'saved' })
  h.db.close()
  expect(await sync.runNow()).toBeNull()
  expect(() => { sync.start(); sync.reschedule() }).not.toThrow()
  expect(runSync).toHaveBeenCalledOnce()
})

test('备份 settle 等待在线备份及元数据落盘后再允许关闭', async () => {
  const h = makeHarness(), dir = testTempDir(join(tmpdir(), 'backup-drain-'))
  const backupTo = h.db.backupTo.bind(h.db)
  let finish!: () => void
  vi.spyOn(h.db, 'backupTo').mockImplementation(async target => {
    await new Promise<void>(resolve => { finish = resolve })
    await backupTo(target)
  })
  const service = new BackupService({ db: h.db, userDataDir: dir, nowMs: () => Date.now(), today: () => '2026-10-17' })
  const running = service.run('manual'), closed = vi.fn(), shutdown = service.settle().then(closed)
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
  expect(closed).not.toHaveBeenCalled()
  finish()
  expect((await running).ok).toBe(true)
  await shutdown
  expect(service.status().running).toBe(false)
  h.db.close()
})

test('照片 shutdown 排空等待槽位的请求，关闭后新请求不再读取数据库状态', async () => {
  const state = vi.fn(() => ({ enabled: true, configured: true }))
  let finish!: () => void
  const source = { getBinary: vi.fn(async () => {
    await new Promise<void>(resolve => { finish = resolve })
    return null
  }) }
  const cache = new PhotoCacheService({ cacheDir: testTempDir(join(tmpdir(), 'photo-drain-')), source, state })
  const running = cache.ensure('2026-10-17/原图/item-1/photo.jpg')
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
  const closed = vi.fn(), shutdown = cache.shutdown().then(closed)
  expect(closed).not.toHaveBeenCalled()
  finish(); await running; await shutdown
  state.mockImplementation(() => { throw new Error('数据库已关闭') })
  expect(await cache.ensure('2026-10-17/原图/item-2/photo.jpg')).toMatchObject({ status: 'retry' })
  expect(state).toHaveBeenCalledOnce()
})

test('照片 shutdown 取消在途请求和排队请求，下载源不响应也能完成收尾', async () => {
  let signal: AbortSignal | undefined
  const source = { getBinary: vi.fn((_path: string, input?: AbortSignal) => {
    signal = input
    return new Promise<null>(() => {})
  }) }
  const cache = new PhotoCacheService({ cacheDir: testTempDir(join(tmpdir(), 'photo-abort-')),
    source, state: () => ({ enabled: true, configured: true }), maxConcurrent: 1 })
  const first = cache.ensure('2026-10-17/原图/item-1/photo.jpg')
  const queued = cache.ensure('2026-10-17/原图/item-2/photo.jpg')
  await vi.waitFor(() => expect(signal).toBeDefined())
  const shutdown = cache.shutdown()
  expect(signal!.aborted).toBe(true)
  await shutdown
  expect(await first).toMatchObject({ status: 'retry' })
  expect(await queued).toMatchObject({ status: 'retry' })
  expect(source.getBinary).toHaveBeenCalledOnce()
})

test('同步 shutdown 取消响应头后卡住的下载，等待最后一次数据库写入后才能关库', async () => {
  const h = makeHarness()
  saveSettings(h.db, { ...DEFAULT_SETTINGS, enabled: true, baseUrl: 'https://unused.invalid', user: 'u', password: 'p' })
  let signal: AbortSignal | undefined, finish!: () => void
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => {
    signal = init.signal as AbortSignal
    return new Response(new ReadableStream({ start() { /* 网络不再返回响应体 */ } }))
  }))
  vi.mocked(runSync).mockImplementationOnce(async deps => {
    try { await deps.dav.get('上行.json') } catch { /* 取消后仍要完成本地收尾 */ }
    await new Promise<void>(resolve => { finish = resolve })
    h.db.run("INSERT INTO meta(k,v) VALUES('cancel-last-write','saved')")
    return { outcome: 'SKIPPED', dryRun: false, ingest: null, downlink: null, pendingDeliveryId: null } as never
  })
  const sync = new SyncScheduler({ db: h.db, windows: () => [], onChanged: vi.fn(), archiveDir: tmpdir(),
    today: () => '2026-10-17', deliveryId: () => 'unused' })
  try {
    const running = sync.runNow()
    await vi.waitFor(() => expect(signal).toBeDefined())
    const drained = vi.fn(), shutdown = sync.shutdown().then(drained)
    expect(signal!.aborted).toBe(true)
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    expect(drained).not.toHaveBeenCalled()
    finish(); await running; await shutdown
    expect(h.db.get("SELECT v FROM meta WHERE k='cancel-last-write'")).toEqual({ v: 'saved' })
    h.db.close()
    expect(() => sync.status).not.toThrow()
  } finally { vi.unstubAllGlobals() }
})

test('照片 shutdown 取消读到一半后停滞的响应体，等待 partial 清理，不遗留下载', async () => {
  let reading = false
  const source = { getBinary: vi.fn(async () => ({ contentType: 'image/jpeg', contentLength: null,
    body: (async function* () {
      yield Uint8Array.of(0xff, 0xd8, 0xff)
      reading = true
      await new Promise<void>(() => {})
    })(),
  })) }
  const root = testTempDir(join(tmpdir(), 'photo-body-abort-'))
  const cache = new PhotoCacheService({ cacheDir: root, source, state: () => ({ enabled: true, configured: true }) })
  const running = cache.ensure('2026-10-17/原图/item-1/photo.jpg')
  await vi.waitFor(() => expect(reading).toBe(true))
  await cache.shutdown()
  expect(await running).toMatchObject({ status: 'retry' })
  expect(readdirSync(root, { recursive: true }).some(name => String(name).includes('.partial-'))).toBe(false)
})
