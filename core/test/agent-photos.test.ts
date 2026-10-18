import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises'
import { join, dirname, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { build } from 'esbuild'
import { makeHarness } from './helpers.ts'
import { PhotoCacheService, type PhotoBinarySource } from '../src/photo-cache.ts'
import { AgentPhotos, PHOTO_WAIT_MS } from '../src/agent/photos.ts'
import { AgentReader } from '../src/agent/reader.ts'
import { AgentAccess } from '../../main/src/agent-access.ts'
import type { AgentPhotoResult } from '../src/agent/photos.ts'

const REF = '2026-08-25/原图/item-1/photo.jpg'
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])
const thumb = async (): Promise<AgentPhotoResult> => ({ status: 'ready', mime: 'image/jpeg', base64: '/9j/2Q==', width: 1, height: 1 })
async function fixture(t: TestContext, refs = [REF], source: PhotoBinarySource | null = null) {
  const h = makeHarness(), root = await mkdtemp(join(tmpdir(), 'shanji-photos-')), dir = join(root, 'photos')
  await mkdir(dir)
  const id = h.seed()
  h.db.run('UPDATE items SET photos=? WHERE id=?', JSON.stringify(refs), id)
  const state = { enabled: true, configured: true }
  const cache = new PhotoCacheService({ cacheDir: dir, source, state: () => state })
  const photos = new AgentPhotos(h.svc, cache, thumb)
  t.after(async () => { await cache.shutdown(); h.db.close(); await rm(root, { recursive: true, force: true }) })
  return { h, root, dir, id, state, cache, photos }
}

test('photos.get 严格白名单：拒绝路径、缺参、非整数、越界和非法缩图尺寸', async t => {
  const { photos, id } = await fixture(t)
  for (const p of [null, [], {}, { id }, { id, index: -1 }, { id, index: 1 }, { id, index: 0.5 },
    { id, index: '0' }, { id, index: 0, maxEdge: 511 }, { id, index: 0, maxEdge: 2401 },
    { id, index: 0, maxEdge: 1600.5 }, { id, index: 0, maxEdge: null },
    { id, index: 0, path: 'C:/secret' }, { id, index: 0, ref: REF }]) {
    await assert.rejects(photos.get(p), (e: any) => e.code === 'BAD_PARAMS')
  }
  await assert.rejects(photos.get({ id: 'missing', index: 0 }), (e: any) => e.code === 'NOT_FOUND')
})

for (const ref of ['C:/secret.jpg', '../../secret.jpg', 'file:///secret.jpg', 'https://example/a.jpg',
  '2026-08-25/原图/../secret.jpg', '附件/历史/../secret.jpg', '附件/历史/C:\\secret.jpg']) {
  test(`非法事项照片引用不读文件、不触发下载：${ref}`, async t => {
    let calls = 0
    const { photos, id, cache } = await fixture(t, [ref], { getBinary: async () => { calls++; return null } })
    assert.equal(cache.peek(ref), 'unsupported')
    assert.deepEqual(await photos.get({ id, index: 0 }), { status: 'unsupported' })
    assert.equal(calls, 0)
  })
}

for (const status of ['offline', 'unconfigured', 'missing', 'unsupported', 'retry'] as const) {
  test(`缓存 ${status} 状态如实返回，不含内容、路径或内部错误`, async t => {
    const source: PhotoBinarySource = { getBinary: async () => {
      if (status === 'retry') throw new Error('内部细节不应返回')
      return status === 'missing' ? null : { contentType: 'image/jpeg', body: (async function* () { yield Buffer.from('not an image') })() }
    } }
    const { cache, photos, id, state } = await fixture(t, [REF], source)
    state.enabled = status !== 'offline'; state.configured = status !== 'unconfigured'
    assert.deepEqual(await photos.get({ id, index: 0 }), { status })
    assert.equal(cache.peek(REF), status)
  })
}

test('items.get 仅观察当前缓存；成功取图触发原下载服务并返回缓存原图路径', async t => {
  let calls = 0, edge = 0
  const { h, photos, cache, id, dir, state } = await fixture(t, [REF], { getBinary: async () => {
    calls++; return { contentType: 'image/jpeg', body: (async function* () { yield JPEG })() }
  } })
  const reader = new AgentReader(h.svc, h.clock, () => h.svc.revision, ref => photos.status(ref))
  const detail = () => (reader.dispatch('items.get', { id }) as any).photos
  assert.deepEqual(detail(), [{ index: 0, status: 'retry' }]); assert.equal(calls, 0)
  const access = new AgentPhotos(h.svc, cache, async (path, maxEdge) => {
    edge = maxEdge; assert.equal(path, join(dir, REF)); assert.deepEqual(await readFile(path), JPEG); return thumb()
  })
  for (const maxEdge of [undefined, 512, 2400]) {
    const result = await access.get({ id, index: 0, ...(maxEdge ? { maxEdge } : {}) })
    assert.deepEqual(result, { ...await thumb(), path: join(dir, REF) }); assert.equal(edge, maxEdge ?? 1600)
  }
  assert.equal(calls, 1); assert.deepEqual(detail(), [{ index: 0, status: 'ready' }])
  state.enabled = false; assert.equal(cache.peek(REF), 'ready', '本地缓存不依赖联网')
  assert.equal(h.svc.revision, 0); assert.equal(h.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM edit_log WHERE source='ai'")!.n, 0)
})

test('历史原件可读，历史未落地为 offline；详情不启动下载', async t => {
  const ref = '附件/历史/2019/photo.jpg'
  const { id, photos, cache, dir } = await fixture(t, [ref])
  assert.equal(cache.peek(ref), 'offline')
  const path = join(dir, ref); await mkdir(dirname(path), { recursive: true }); await writeFile(path, JPEG)
  assert.equal(cache.peek(ref), 'ready')
  assert.equal((await photos.get({ id, index: 0 })).path, path)
})

test('缓存目录内的 junction 指向根外时拒绝，原件内容不传给缩图器', async t => {
  const { dir, root, photos, cache, id } = await fixture(t)
  const outside = join(root, 'outside'); await mkdir(outside); await writeFile(join(outside, 'photo.jpg'), JPEG)
  await mkdir(dirname(join(dir, REF)), { recursive: true })
  await rm(dirname(join(dir, REF)), { recursive: true }); await symlink(outside, dirname(join(dir, REF)), 'junction')
  assert.equal(cache.peek(REF), 'unsupported')
  assert.deepEqual(await photos.get({ id, index: 0 }), { status: 'unsupported' })
})

test('二十秒上限精确生效；两张在途时第三张限流，超时后槽位释放', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const h = makeHarness(); t.after(() => h.db.close())
  const id = h.seed(); h.db.run('UPDATE items SET photos=? WHERE id=?', JSON.stringify([REF]), id)
  const never = new Promise<never>(() => {})
  const photos = new AgentPhotos(h.svc, { ensure: () => never, peek: () => 'retry', readablePath: () => null }, thumb)
  let completed = false
  const a = photos.get({ id, index: 0 }).then(r => { completed = true; return r }), b = photos.get({ id, index: 0 })
  await assert.rejects(photos.get({ id, index: 0 }), (e: any) => e.code === 'RATE_LIMITED')
  t.mock.timers.tick(PHOTO_WAIT_MS - 1); await Promise.resolve(); assert.equal(completed, false)
  t.mock.timers.tick(1)
  assert.deepEqual(await a, { status: 'retry' }); assert.deepEqual(await b, { status: 'retry' })
  const c = photos.get({ id, index: 0 }); t.mock.timers.tick(PHOTO_WAIT_MS)
  assert.deepEqual(await c, { status: 'retry' })
})

test('缓存抛错和越界结果路径均不暴露内部细节，失败释放限流槽位', async t => {
  const { h, id, root, cache } = await fixture(t)
  const failed = new AgentPhotos(h.svc, { ensure: async () => { throw new Error('secret') }, peek: () => 'retry', readablePath: () => null }, thumb)
  for (let i = 0; i < 3; i++) assert.deepEqual(await failed.get({ id, index: 0 }), { status: 'retry' })
  const outside = new AgentPhotos(h.svc, {
    ensure: async () => ({ ref: REF, status: 'ready', path: join(root, 'outside'), message: 'secret' }),
    peek: () => 'retry', readablePath: p => cache.readablePath(p),
  }, async () => assert.fail('越界不得调用缩图'))
  assert.deepEqual(await outside.get({ id, index: 0 }), { status: 'unsupported' })
})

test('缩图失败、解码不支持和读取期间原件消失均不给路径', async t => {
  const { h, id, dir, cache } = await fixture(t)
  const path = join(dir, REF); await mkdir(dirname(path), { recursive: true }); await writeFile(path, JPEG)
  const failed = new AgentPhotos(h.svc, cache, async () => { throw new Error('secret') })
  assert.deepEqual(await failed.get({ id, index: 0 }), { status: 'retry' })
  const unsupported = new AgentPhotos(h.svc, cache, async () => ({ status: 'unsupported' }))
  assert.deepEqual(await unsupported.get({ id, index: 0 }), { status: 'unsupported' })
  const removed = new AgentPhotos(h.svc, cache, async () => { await rm(path); return thumb() })
  assert.deepEqual(await removed.get({ id, index: 0 }), { status: 'unsupported' })
})

test('main 真 HTTP 接线返回照片、状态和限流；日志不记录照片内容或路径', async t => {
  const { h, id, root, dir, cache } = await fixture(t)
  const path = join(dir, REF); await mkdir(dirname(path), { recursive: true }); await writeFile(path, JPEG)
  let release!: () => void, count = 0
  const blocked = new Promise<void>(r => { release = r })
  let entered!: () => void
  const bothEntered = new Promise<void>(r => { entered = r })
  const controller = new AgentAccess({ db: h.db, items: h.svc, clock: h.clock, stateDir: root, photoCache: cache,
    thumbnail: async () => { count++; if (count === 2) entered(); await blocked; return thumb() }, onStatus: () => {}, onChange: () => assert.fail('只读不能广播') })
  t.after(() => controller.stop())
  await controller.configure({ enabled: true })
  const info = JSON.parse(await readFile(join(root, 'agent-access.json'), 'utf8'))
  const call = async (method: string, params: unknown) => (await fetch(`http://127.0.0.1:${info.port}/rpc`, {
    method: 'POST', headers: { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ method, params }),
  })).json() as Promise<any>
  assert.deepEqual((await call('items.get', { id })).value.photos, [{ index: 0, status: 'ready' }])
  const a = call('photos.get', { id, index: 0 }), b = call('photos.get', { id, index: 0 })
  await bothEntered
  assert.equal((await call('photos.get', { id, index: 0 })).code, 'RATE_LIMITED')
  release()
  assert.deepEqual((await a).value, { ...await thumb(), path }); assert.equal((await b).ok, true)
  assert.equal((await call('photos.get', { id, index: 0, path })).code, 'BAD_PARAMS')
  assert.equal((await call('photos.get', { id, index: 1 })).code, 'BAD_PARAMS')
  const logs = JSON.stringify(controller.status().logs)
  for (const forbidden of [info.token, REF, path, '/9j/2Q==']) assert.equal(logs.includes(forbidden), false)
  assert.match(logs, /photos.get/); assert.equal(h.svc.revision, 0)
})

test('真实 Electron nativeImage：JPEG、尺寸、不放大、2 MiB 降级及原件不变', { timeout: 30000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'shanji-native-photo-')); t.after(() => rm(root, { recursive: true, force: true }))
  const script = join(root, 'verify.cjs')
  await build({ entryPoints: ['core/test/fixtures/agent-photo-electron.ts'], outfile: script, bundle: true, platform: 'node', format: 'cjs', external: ['electron'] })
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(resolve('node_modules/electron/dist/electron.exe'), [script, join(root, 'photos')], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  t.after(() => child.kill())
  let out = '', err = ''; child.stdout.on('data', b => { out += b }); child.stderr.on('data', b => { err += b })
  const code = await new Promise<number | null>((r, reject) => { child.once('exit', r); child.once('error', reject) })
  assert.equal(code, 0, err)
  const result = JSON.parse(out.trim())
  assert.deepEqual(result.normal, [1600, 800]); assert.ok(result.degraded[0] < 2400); assert.ok(result.degraded[2] <= 2 * 1024 * 1024)
  assert.equal(result.originalUnchanged, true); assert.equal(result.outsideRejected, true)
  t.diagnostic(JSON.stringify({ ...result, jpeg: '(测试图片已省略)' }))
})

test('真实 MCP → main → 缓存等待二十秒后返回 retry，不被十五秒 HTTP 空闲超时打断', { timeout: 35000 }, async t => {
  const { h, id, root, cache } = await fixture(t, [REF], { getBinary: () => new Promise(() => {}) })
  const stateDir = join(root, '工程记录-dev'); await mkdir(stateDir)
  const controller = new AgentAccess({ db: h.db, items: h.svc, clock: h.clock, stateDir, photoCache: cache,
    thumbnail: async () => assert.fail('缓存未就绪不能缩图'), onStatus: () => {} })
  t.after(() => controller.stop()); await controller.configure({ enabled: true })
  const info = JSON.parse(await readFile(join(stateDir, 'agent-access.json'), 'utf8'))
  const child = spawn(resolve('node_modules/electron/dist/electron.exe'), [resolve('mcp/shanji-mcp.mjs'), '--dev'], {
    windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', APPDATA: root }, stdio: ['pipe', 'pipe', 'pipe'],
  })
  t.after(() => child.kill())
  let out = '', err = ''; child.stdout.on('data', b => { out += b }); child.stderr.on('data', b => { err += b })
  const exited = new Promise<number | null>((r, reject) => { child.once('exit', r); child.once('error', reject) })
  const started = Date.now()
  child.stdin.end([
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', clientInfo: { name: '超时验证' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'shanji_photo', arguments: { id, index: 0 } } },
  ].map(value => JSON.stringify(value)).join('\n') + '\n')
  assert.equal(await exited, 0, err)
  const elapsed = Date.now() - started
  assert.ok(elapsed >= PHOTO_WAIT_MS && elapsed < 30000, `等待耗时 ${elapsed} ms`)
  const response = JSON.parse(out.trim().split('\n').at(-1)!).result
  assert.equal(response.isError, true); assert.match(response.content[0].text, /等待超时/)
  assert.equal(JSON.parse(response.content[0].text.split('\n\n')[1]).error.status, 'retry')
  assert.equal(out.includes(info.token), false); assert.equal(err.includes(info.token), false)
  t.diagnostic(JSON.stringify({ elapsedMs: elapsed, status: 'retry', tokenAbsent: true }))
})
