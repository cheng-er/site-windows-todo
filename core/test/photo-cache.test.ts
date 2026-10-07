import { testTempDir as mkdtempSync } from './temp-dir-node.ts'
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createWebdavClient, type BinaryWebdavResponse } from '../src/sync/webdav.ts'
import { PhotoCacheService, type PhotoBinarySource } from '../src/photo-cache.ts'

const REF = '2026-08-25/原图/item-1/photo.jpg'
const REF2 = '2026-08-25/原图/item-2/photo.png'

function chunks(bytes: Uint8Array, size = 3): AsyncIterable<Uint8Array> {
  return (async function* () {
    for (let i = 0; i < bytes.length; i += size) yield bytes.slice(i, i + size)
  })()
}

function response(bytes: Uint8Array): BinaryWebdavResponse {
  return { contentType: 'image/jpeg', body: chunks(bytes, 64 * 1024) }
}

function jpeg(): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])
}

function sourceOf(
  files: Map<string, Uint8Array>,
  opts: { delayMs?: number; maxActive?: { value: number } } = {},
): PhotoBinarySource & { calls: string[] } {
  const calls: string[] = []
  let active = 0
  const source: PhotoBinarySource & { calls: string[] } = {
    calls,
    async getBinary(path) {
      calls.push(path)
      active++
      if (opts.maxActive) opts.maxActive.value = Math.max(opts.maxActive.value, active)
      if (opts.delayMs) await new Promise(resolve => setTimeout(resolve, opts.delayMs))
      active--
      const body = files.get(path)
      return body ? response(body) : null
    },
  }
  return source
}

function cache(source: PhotoBinarySource, dir: string, state = { enabled: true, configured: true }): PhotoCacheService {
  return new PhotoCacheService({ cacheDir: dir, source, state: () => state })
}

describe('binary WebDAV', () => {
  test('保留 JSON get，同时二进制 GET 按照片根路径逐段编码且不转字符串', async () => {
    const requests: { url: string; method: string; auth: string | undefined }[] = []
    const client = createWebdavClient({
      baseUrl: 'https://dav.example/webdav', user: 'u', password: 'p', dir: '/工地记录/待办',
      retries: 0,
    }, (async (input, init) => {
      requests.push({ url: String(input), method: String(init?.method), auth: init?.headers
        ? String((init.headers as Record<string, string>)['Authorization'] ?? '') : undefined })
      if (String(input).endsWith('%E4%B8%8A%E8%A1%8C.json')) return new Response('{"ok":1}', { status: 200 })
      return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0x01]), {
        status: 200, headers: { 'Content-Type': 'image/jpeg' },
      })
    }) as typeof fetch)

    assert.equal(await client.get('上行.json'), '{"ok":1}')
    const binary = await client.getBinary!('工地记录/2026-08-25/原图/item-1/photo.jpg')
    assert.ok(binary)
    const out: number[] = []
    for await (const part of binary.body) out.push(...part)
    assert.deepEqual(out, [0xff, 0xd8, 0xff, 0x01])
    assert.equal(requests[1]?.url,
      'https://dav.example/webdav/%E5%B7%A5%E5%9C%B0%E8%AE%B0%E5%BD%95/2026-08-25/%E5%8E%9F%E5%9B%BE/item-1/photo.jpg')
    assert.equal(requests[1]?.method, 'GET')
    assert.match(requests[1]?.auth ?? '', /^Basic /)
  })
})

describe('PhotoCacheService', () => {
  test('合法引用下载后原子落缓存，第二次命中不二次 GET', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'photo-cache-'))
    try {
      const source = sourceOf(new Map([['工地记录/' + REF, jpeg()]]))
      const svc = cache(source, dir)
      const first = await svc.ensure(REF)
      const second = await svc.ensure(REF)
      assert.equal(first.status, 'ready')
      assert.equal(second.status, 'ready')
      assert.equal(source.calls.length, 1)
      assert.deepEqual([...readFileSync(join(dir, REF))], [...jpeg()])
      assert.equal(existsSync(join(dir, REF + '.partial')), false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('同引用并发请求合并为一个下载，全局不同引用并发不超过 3', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'photo-cache-'))
    try {
      const active = { value: 0 }
      const files = new Map([
        ['工地记录/' + REF, jpeg()],
        ['工地记录/' + REF2, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
        ['工地记录/2026-08-25/原图/item-3/photo.webp',
          new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])],
        ['工地记录/2026-08-25/原图/item-4/photo.jpg', jpeg()],
      ])
      const source = sourceOf(files, { delayMs: 10, maxActive: active })
      const svc = cache(source, dir)
      const same = await Promise.all([svc.ensure(REF), svc.ensure(REF), svc.ensure(REF)])
      const other = await Promise.all([
        svc.ensure(REF2),
        svc.ensure('2026-08-25/原图/item-3/photo.webp'),
        svc.ensure('2026-08-25/原图/item-4/photo.jpg'),
      ])
      assert.deepEqual(same.map(x => x.status), ['ready', 'ready', 'ready'])
      assert.deepEqual(other.map(x => x.status), ['ready', 'ready', 'ready'])
      assert.equal(source.calls.filter(x => x === '工地记录/' + REF).length, 1)
      assert.ok(active.value <= 3, `并发下载超过上限：${active.value}`)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('超过 50 MiB、未知签名和断流不留下正式缓存', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'photo-cache-'))
    try {
      const tooLarge = new Uint8Array(50 * 1024 * 1024 + 1)
      tooLarge[0] = 0xff; tooLarge[1] = 0xd8; tooLarge[2] = 0xff
      const source = sourceOf(new Map([
        ['工地记录/' + REF, tooLarge],
        ['工地记录/' + REF2, new Uint8Array([1, 2, 3, 4])],
      ]))
      const svc = cache(source, dir)
      const large = await svc.ensure(REF)
      const bad = await svc.ensure(REF2)
      assert.equal(large.status, 'unsupported')
      assert.equal(large.code, 'PHOTO_TOO_LARGE')
      assert.equal(bad.status, 'unsupported')
      assert.equal(bad.code, 'UNSUPPORTED_IMAGE')
      assert.equal(existsSync(join(dir, REF)), false)
      assert.equal(existsSync(join(dir, REF2)), false)
      assert.equal(existsSync(join(dir, REF + '.partial')), false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('二进制流中断返回 retry，partial 与正式文件都清掉', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'photo-cache-'))
    const brokenRef = '2026-08-25/原图/item-3/broken.jpg'
    try {
      const source: PhotoBinarySource = {
        async getBinary() {
          return {
            contentType: 'image/jpeg', contentLength: null,
            body: (async function* () {
              yield jpeg()
              throw new Error('连接中断')
            })(),
          }
        },
      }
      const result = await cache(source, dir).ensure(brokenRef)
      assert.equal(result.status, 'retry')
      assert.equal(existsSync(join(dir, brokenRef)), false)
      assert.equal(existsSync(join(dir, brokenRef + '.partial')), false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('同步关闭/配置不全返回明确 offline/unconfigured，历史引用只显示缺失且不 GET', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'photo-cache-'))
    try {
      const source = sourceOf(new Map())
      const state = { enabled: false, configured: false }
      const svc = cache(source, dir, state)
      assert.equal((await svc.ensure(REF)).status, 'offline')
      state.enabled = true
      assert.equal((await svc.ensure(REF)).status, 'unconfigured')
      assert.equal((await svc.ensure('附件/历史/2019/old.jpg')).status, 'offline')
      assert.equal(source.calls.length, 0)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
