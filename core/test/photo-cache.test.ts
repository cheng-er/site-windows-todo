import { testTempDir as mkdtempSync } from './temp-dir-node.ts'
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, lstatSync, existsSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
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
  test('r3 普通固定名 partial 残留不阻止下载，重建服务后仍 ready', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'photo-r3-'))
    try {
      const path = join(dir, REF)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path + '.partial', 'SYNTHETIC-INTERRUPTED-DOWNLOAD')
      const source = sourceOf(new Map([['工地记录/' + REF, jpeg()]]))
      assert.equal((await cache(source, dir).ensure(REF)).status, 'ready')
      assert.deepEqual(readFileSync(path), Buffer.from(jpeg()))
      assert.equal((await cache(source, dir).ensure(REF)).status, 'ready')
      assert.equal(source.calls.length, 1)
      assert.equal(readFileSync(path + '.partial', 'utf8'), 'SYNTHETIC-INTERRUPTED-DOWNLOAD')
      assert.deepEqual(readdirSync(dirname(path)).toSorted(), ['photo.jpg', 'photo.jpg.partial'])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('r3 断流只清理本次临时文件，保留旧残留并可实际重试', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'photo-r3-'))
    try {
      const path = join(dir, REF)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path + '.partial', 'SYNTHETIC-OLD-PARTIAL')
      let broken = true, entered = false
      const svc = cache({ getBinary: async () => ({ contentType: 'image/jpeg', body: (async function* () {
        entered = true
        yield jpeg()
        if (broken) throw new Error('合成断流')
      })() }) }, dir)
      const failed = await svc.ensure(REF)
      assert.equal(failed.status, 'retry')
      assert.equal(entered, true, '旧残留不能阻止本次下载进入二进制流')
      assert.match(failed.message, /可重试/)
      assert.equal(existsSync(path), false)
      assert.deepEqual(readdirSync(dirname(path)), ['photo.jpg.partial'], '失败不能留下本次新建的临时文件')
      assert.equal(readFileSync(path + '.partial', 'utf8'), 'SYNTHETIC-OLD-PARTIAL')
      broken = false
      assert.equal((await svc.ensure(REF)).status, 'ready', '可重试提示必须对应真实恢复')
      assert.deepEqual(readFileSync(path), Buffer.from(jpeg()))
      assert.deepEqual(readdirSync(dirname(path)).toSorted(), ['photo.jpg', 'photo.jpg.partial'])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('r3 固定名 partial 是根外 junction 时忽略它，既不跟随也不删除', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'photo-r3-'))
    try {
      const root = join(dir, '照片'), outside = join(dir, 'outside'), path = join(root, REF)
      mkdirSync(dirname(path), { recursive: true }); mkdirSync(outside)
      writeFileSync(join(outside, 'proof'), 'SYNTHETIC-OUTSIDE-ONLY')
      symlinkSync(outside, path + '.partial', 'junction')
      assert.equal((await cache(sourceOf(new Map([['工地记录/' + REF, jpeg()]])), root).ensure(REF)).status, 'ready')
      assert.deepEqual(readFileSync(path), Buffer.from(jpeg()))
      assert.equal(lstatSync(path + '.partial').isSymbolicLink(), true)
      assert.deepEqual(readdirSync(outside), ['proof'])
      assert.equal(readFileSync(join(outside, 'proof'), 'utf8'), 'SYNTHETIC-OUTSIDE-ONLY')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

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

describe('历史附件本地原文件（I06）', () => {
  test('照片根目录下已有历史原文件：直接读，不发网络请求', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'photo-cache-hist-'))
    try {
      const ref = '附件/历史/2019/old.png'
      mkdirSync(join(dir, '附件', '历史', '2019'), { recursive: true })
      writeFileSync(join(dir, ref), pngBytes())
      const source = sourceOf(new Map())
      const svc = cache(source, dir)
      const result = await svc.ensure(ref)
      assert.equal(result.status, 'ready')
      assert.equal(result.path, join(dir, ref))
      assert.equal(result.mimeType, 'image/png')
      assert.equal(source.calls.length, 0, '本地已有不该再去 GET')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('本地没有原文件：回到原来的离线提示，code 不变', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'photo-cache-hist-'))
    try {
      const source = sourceOf(new Map())
      const svc = cache(source, dir)
      const result = await svc.ensure('附件/历史/2019/none.jpg')
      assert.equal(result.status, 'offline')
      assert.equal(result.code, 'HISTORICAL_REFERENCE')
      assert.equal(result.message, '历史附件，仅有引用，未找到原文件')
      assert.equal(source.calls.length, 0)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('带 .. 的历史引用一律拒，不许越出照片根目录', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'photo-cache-hist-'))
    try {
      /* 根目录（dir/照片）外真放一个文件——守卫失效的话它会被读出来，断言抓得到 */
      const photoRoot = join(dir, '照片')
      mkdirSync(photoRoot, { recursive: true })
      writeFileSync(join(dir, 'escape-proof.jpg'), jpeg())
      const source = sourceOf(new Map())
      const svc = cache(source, photoRoot)
      for (const bad of [
        '附件/历史/../escape-proof.jpg',
        '附件/历史/../../escape-proof.jpg',
        '附件/历史/a..b/odd.jpg',
        '附件/历史/x\\..\\backslash.jpg',
        '附件/历史/a\\b.jpg',
      ]) {
        const result = await svc.ensure(bad)
        assert.equal(result.status, 'unsupported', bad)
        assert.equal(result.code, 'INVALID_PHOTO_REFERENCE', bad)
        assert.equal(result.path, undefined, '拒绝的引用不许吐出路径')
      }
      assert.equal(source.calls.length, 0)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

function pngBytes(): Uint8Array {
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
}

/* ── R1：真实路径层边界 ─────────────────────────────────────────
 * 词法的 resolve/relative 挡不住 junction/符号链接：根目录内
 * `附件/历史/link` 若是通向根外的 junction，`附件/历史/link/secret.png`
 * 的字符串路径仍在根内，真实文件却在根外。所有本地读取（历史分支、
 * 缓存命中、返回给导出 copyFileSync 的 result.path）都要按真实路径校验。 */
describe('R1 真实路径边界：链接不得把读取带出照片根目录', () => {
  const REF_OUT = '附件/历史/link/secret.png'

  /* 目录 junction 不需要特权，Windows 普通用户就能建——这一例不许跳过。 */
  test('根内 junction 指向根外：历史引用拒读，导出拿不到路径', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'photo-r1-'))
    try {
      const root = join(dir, '照片')
      const outside = join(dir, 'outside')
      mkdirSync(join(root, '附件', '历史'), { recursive: true })
      mkdirSync(outside, { recursive: true })
      writeFileSync(join(outside, 'secret.png'), 'ROOT-OUTSIDE-PROOF')
      symlinkSync(outside, join(root, '附件', '历史', 'link'), 'junction')

      const svc = cache(sourceOf(new Map()), root)
      const result = await svc.ensure(REF_OUT)
      assert.notEqual(result.status, 'ready', 'junction 越出照片根目录必须拒读')
      assert.equal(result.path, undefined,
        '拒读的引用不许吐路径——main.ts 的导出 copyFileSync 用的就是 result.path')
      /* 对照：根外文件真实存在，拒绝的原因是越界而不是文件缺失 */
      assert.equal(readFileSync(join(outside, 'secret.png'), 'utf8'), 'ROOT-OUTSIDE-PROOF')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('同一个越界 junction 在受控日期形态引用下同样拒读', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'photo-r1-'))
    try {
      const root = join(dir, '照片')
      const outside = join(dir, 'outside')
      mkdirSync(join(root, '2026-08-25', '原图'), { recursive: true })
      mkdirSync(outside, { recursive: true })
      writeFileSync(join(outside, 'secret.png'), 'ROOT-OUTSIDE-PROOF')
      symlinkSync(outside, join(root, '2026-08-25', '原图', 'link'), 'junction')

      /* 同步开着也配好了，但缓存命中的安全检查必须先于下载决策 */
      const svc = cache(sourceOf(new Map()), root)
      const result = await svc.ensure('2026-08-25/原图/link/secret.png')
      assert.notEqual(result.status, 'ready', '缓存目录内的 junction 越界同样不许读出')
      assert.equal(result.path, undefined)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('junction 指向根内照常读：边界看真实路径，不一刀切拒链接', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'photo-r1-'))
    try {
      const root = join(dir, '照片')
      mkdirSync(join(root, '附件', '历史'), { recursive: true })
      mkdirSync(join(root, 'inner'), { recursive: true })
      writeFileSync(join(root, 'inner', 'ok.png'), pngBytes())
      symlinkSync(join(root, 'inner'), join(root, '附件', '历史', 'alias'), 'junction')

      const svc = cache(sourceOf(new Map()), root)
      const result = await svc.ensure('附件/历史/alias/ok.png')
      assert.equal(result.status, 'ready')
      assert.equal(readFileSync(result.path!).at(0), 0x89)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('链接断开（目标已不存在）被拒，不抛异常', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'photo-r1-'))
    try {
      const root = join(dir, '照片')
      mkdirSync(join(root, '附件', '历史'), { recursive: true })
      symlinkSync(join(dir, 'gone'), join(root, '附件', '历史', 'dead'), 'junction')

      const svc = cache(sourceOf(new Map()), root)
      const result = await svc.ensure('附件/历史/dead/secret.png')
      assert.notEqual(result.status, 'ready')
      assert.equal(result.path, undefined)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('文件符号链接越界同样拒；本机 EPERM 建不出时跳过此例', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'photo-r1-'))
    try {
      const root = join(dir, '照片')
      const outside = join(dir, 'outside')
      mkdirSync(join(root, '附件', '历史'), { recursive: true })
      mkdirSync(outside, { recursive: true })
      writeFileSync(join(outside, 'secret.png'), 'ROOT-OUTSIDE-PROOF')
      try {
        symlinkSync(join(outside, 'secret.png'), join(root, '附件', '历史', 'file.png'), 'file')
      } catch (e) {
        /* Windows 默认无开发者模式时建文件符号链接吃 EPERM——平台所限，跳过 */
        if ((e as NodeJS.ErrnoException).code === 'EPERM') {
          t.skip('本机没有创建文件符号链接的权限（EPERM）')
          return
        }
        throw e
      }

      const svc = cache(sourceOf(new Map()), root)
      const result = await svc.ensure('附件/历史/file.png')
      assert.notEqual(result.status, 'ready', '文件符号链接越出根目录同样拒读')
      assert.equal(result.path, undefined)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('引用指向目录而非普通文件：拒读，不抛异常', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'photo-r1-'))
    try {
      const root = join(dir, '照片')
      mkdirSync(join(root, '附件', '历史', 'adir'), { recursive: true })
      const svc = cache(sourceOf(new Map()), root)
      const result = await svc.ensure('附件/历史/adir')
      assert.notEqual(result.status, 'ready')
      assert.equal(result.path, undefined)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('r2 下载路径归属', () => {
  test('同步开启且下载源可用：根外 junction 的已有/缺失照片均拒绝下载，根外内容不变', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'photo-r2-'))
    try {
      const root = join(dir, '照片'), outside = join(dir, 'outside')
      mkdirSync(join(root, '2026-08-25', '原图'), { recursive: true })
      mkdirSync(outside)
      writeFileSync(join(outside, 'secret.png'), 'SYNTHETIC-OUTSIDE-ONLY')
      symlinkSync(outside, join(root, '2026-08-25', '原图', 'link'), 'junction')
      const refs = ['2026-08-25/原图/link/secret.png', '2026-08-25/原图/link/missing.png']
      const source = sourceOf(new Map(refs.map(ref => ['工地记录/' + ref, pngBytes()])))
      const svc = cache(source, root)
      for (const ref of refs) {
        const result = await svc.ensure(ref)
        assert.notEqual(result.status, 'ready', '归属失败必须拒绝，不能退回下载')
        assert.equal(result.path, undefined)
        assert.equal(result.code, 'INVALID_PHOTO_REFERENCE')
      }
      assert.equal(source.calls.length, 0, '路径归属失败时不下载')
      assert.equal(readFileSync(join(outside, 'secret.png'), 'utf8'), 'SYNTHETIC-OUTSIDE-ONLY')
      assert.equal(existsSync(join(outside, 'missing.png')), false)
      assert.equal(existsSync(join(outside, 'secret.png.partial')), false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('照片根及正常子目录尚未创建：缺失照片照常下载并可读', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'photo-r2-'))
    try {
      const root = join(dir, '照片')
      const source = sourceOf(new Map([['工地记录/' + REF, jpeg()]]))
      const svc = cache(source, root)
      const result = await svc.ensure(REF)
      assert.equal(result.status, 'ready')
      assert.deepEqual(readFileSync(result.path!), Buffer.from(jpeg()))
      assert.equal(svc.localPath(REF), result.path)
      assert.equal(source.calls.length, 1)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('下载源等待期间目标目录改为根外 junction：写入前复验拒绝，不覆盖根外合成文件', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'photo-r2-'))
    try {
      const root = join(dir, '照片'), outside = join(dir, 'outside')
      const ref = '2026-08-25/原图/normal/secret.png'
      const parent = join(root, '2026-08-25', '原图', 'normal')
      mkdirSync(parent, { recursive: true }); mkdirSync(outside)
      writeFileSync(join(outside, 'secret.png'), 'SYNTHETIC-OUTSIDE-ONLY')
      const svc = cache({ getBinary: async () => {
        renameSync(parent, join(root, 'saved-normal'))
        symlinkSync(outside, parent, 'junction')
        return response(pngBytes())
      } }, root)
      const result = await svc.ensure(ref)
      assert.equal(result.code, 'INVALID_PHOTO_REFERENCE')
      assert.equal(result.path, undefined)
      assert.equal(readFileSync(join(outside, 'secret.png'), 'utf8'), 'SYNTHETIC-OUTSIDE-ONLY')
      assert.equal(existsSync(join(outside, 'secret.png.partial')), false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
