/* 受控照片引用 → 本地缓存
 *
 * 这个服务刻意不依赖 Electron。它只接受协议层已经归一的引用，
 * 通过一个只读二进制 source 下载到 userData/照片，先写同目录 partial，
 * 校验大小和图片签名后再原子改名。renderer/main/远程 HTTP 都复用同一份规则。
 */

import { lstatSync, realpathSync, statSync } from 'node:fs'
import type { Stats } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { mkdir, open, rename, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { checkPhoto } from './sync/photos.ts'
import { abortable } from './abort.ts'
import type { BinaryWebdavResponse } from './sync/webdav.ts'

export const MAX_PHOTO_BYTES = 50 * 1024 * 1024
export const MAX_PHOTO_DOWNLOADS = 3
const MAX_OBSERVED = 1000

export type PhotoCacheStatus =
  | 'ready'
  | 'offline'
  | 'unconfigured'
  | 'missing'
  | 'unsupported'
  | 'retry'

export type PhotoErrorCode =
  | 'HISTORICAL_REFERENCE'
  | 'INVALID_PHOTO_REFERENCE'
  | 'PHOTO_TOO_LARGE'
  | 'UNSUPPORTED_IMAGE'
  | 'PHOTO_DOWNLOAD_FAILED'
  | 'PHOTO_CACHE_FAILED'

export interface PhotoCacheResult {
  ref: string
  status: PhotoCacheStatus
  path?: string
  mimeType?: string
  code?: PhotoErrorCode
  message: string
}

export interface PhotoBinarySource {
  getBinary(path: string, signal?: AbortSignal): Promise<BinaryWebdavResponse | null>
}

export interface PhotoCacheDeps {
  cacheDir: string
  source: PhotoBinarySource | null
  /** 动态读取同步开关与凭据状态；dryRunOnly 不在这里拦，只读 GET 允许。 */
  state: () => { enabled: boolean; configured: boolean }
  maxBytes?: number
  maxConcurrent?: number
}

export class PhotoCacheService {
  readonly #root: string
  readonly #source: PhotoBinarySource | null
  readonly #state: PhotoCacheDeps['state']
  readonly #maxBytes: number
  readonly #maxConcurrent: number
  readonly #inflight = new Map<string, Promise<PhotoCacheResult>>()
  readonly #observed = new Map<string, PhotoCacheStatus>()
  readonly #waiters: (() => void)[] = []
  readonly #downloads = new Set<AbortController>()
  #active = 0
  #closing = false

  constructor(deps: PhotoCacheDeps) {
    this.#root = resolve(deps.cacheDir)
    this.#source = deps.source
    this.#state = deps.state
    this.#maxBytes = deps.maxBytes ?? MAX_PHOTO_BYTES
    this.#maxConcurrent = deps.maxConcurrent ?? MAX_PHOTO_DOWNLOADS
    if (!Number.isSafeInteger(this.#maxBytes) || this.#maxBytes <= 0) {
      throw new RangeError('照片大小上限必须为正整数')
    }
    if (!Number.isSafeInteger(this.#maxConcurrent) || this.#maxConcurrent <= 0) {
      throw new RangeError('照片并发上限必须为正整数')
    }
  }

  /** 只返回真实落在照片根内、可读的正式缓存路径；越界或不存在的引用给 null。 */
  localPath(ref: string): string | null {
    const normalized = normalizeCanonicalReference(ref)
    if (!normalized) return null
    const abs = this.#safePath(normalized)
    return abs === null ? null : this.#realFileInside(abs)
  }

  /** 导出边界复验 ensure 返回的绝对路径；拒绝越界、断链及非普通文件。 */
  readablePath(path: string): string | null {
    return this.#realFileInside(path)
  }

  /** 只观察现有文件、同步配置和最近结果；不排队、不下载。 */
  peek(ref: string): PhotoCacheStatus {
    const historical = isHistoricalReference(ref)
    if (historical ? ref.includes('..') || ref.includes('\\') || ref.includes('://') : !normalizeCanonicalReference(ref)) return 'unsupported'
    const path = this.#safePath(ref)
    if (!path) return 'unsupported'
    const file = this.#fileState(path)
    if (file === 'ready') return 'ready'
    if (file === 'invalid') return 'unsupported'
    if (historical) return 'offline'
    if (this.#closing || this.#inflight.has(ref)) return 'retry'
    const state = this.#state()
    if (!state.enabled) return 'offline'
    if (!state.configured || !this.#source) return 'unconfigured'
    const previous = this.#observed.get(ref)
    return previous === 'missing' || previous === 'unsupported' ? previous : 'retry'
  }

  /** 确保照片可读；同引用合并，跨引用最多三条下载。 */
  ensure(ref: string): Promise<PhotoCacheResult> {
    const task = this.#ensure(ref)
    void task.then(result => this.#observe(ref, result.status), () => {})
    return task
  }

  /** 只记 status() 用得上的两种结果；按最近观察保留 1000 条，长期运行不无限增长（1.6 打包前复核 M7）。 */
  #observe(ref: string, status: PhotoCacheStatus): void {
    this.#observed.delete(ref)
    if (status !== 'missing' && status !== 'unsupported') return
    this.#observed.set(ref, status)
    if (this.#observed.size > MAX_OBSERVED) this.#observed.delete(this.#observed.keys().next().value!)
  }

  #ensure(ref: string): Promise<PhotoCacheResult> {
    if (this.#closing) return Promise.resolve({ ref, status: 'retry', message: '闪记正在退出。' })
    if (isHistoricalReference(ref)) {
      return this.#ensureHistorical(ref)
    }

    const normalized = normalizeCanonicalReference(ref)
    if (!normalized) {
      return Promise.resolve({
        ref, status: 'unsupported', code: 'INVALID_PHOTO_REFERENCE', message: '照片引用不符合协议规范',
      })
    }
    const existing = this.#inflight.get(normalized)
    if (existing) return existing
    const task = this.#ensureCanonical(normalized)
    this.#inflight.set(normalized, task)
    void task.finally(() => this.#inflight.delete(normalized)).catch(() => {})
    return task
  }

  async shutdown(): Promise<void> {
    this.#closing = true
    for (const download of this.#downloads) download.abort()
    await Promise.allSettled(this.#inflight.values())
  }

  #safePath(ref: string): string | null {
    const abs = resolve(join(this.#root, ref))
    const rel = relative(this.#root, abs)
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || rel.includes('\0')) return null
    return abs
  }

  /* R1：词法边界挡不住链接——根目录内某个目录是 junction/符号链接时，
   * resolve 出来的字符串仍在根内，真实文件却在根外。所以凡是**要读出去**
   * 的本地文件（历史引用、缓存命中、以及经 result.path 交给导出
   * copyFileSync 的路径），都在真实路径层再校验一次：
   * realpath 落在照片根 realpath 之内、且目标是普通文件，才许读。
   * 越界、断链、目录/管道等一律当作不可读（返回 null），不抛异常。
   * Windows 文件名不区分大小写，比较前统一转小写。 */
  #realFileInside(abs: string): string | null {
    return realPhotoPathInside(this.#root, abs) === null ? null : abs
  }

  /* 缺失可以下载，归属失败则必须结束。lstat 能区分断链和真正缺失；
   * 缺失目标按最近已存在的祖先解析，阻止中段 junction 把新文件写到根外。 */
  #fileState(path: string): 'ready' | 'missing' | 'invalid' {
    try {
      lstatSync(path)
      return this.#realFileInside(path) ? 'ready' : 'invalid'
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return 'invalid'
      return this.#directoryInside(dirname(path)) ? 'missing' : 'invalid'
    }
  }

  #directoryInside(path: string): boolean {
    const root = projectedRealDirectory(this.#root)
    const target = projectedRealDirectory(path)
    return root !== null && target !== null && inside(root, target, true)
  }

  #invalidPath(ref: string): PhotoCacheResult {
    return this.#unsupported(ref, 'INVALID_PHOTO_REFERENCE', '照片真实路径不在照片目录内或不可读')
  }

  /* I06：历史附件先在照片根目录下找本地原文件——恢复回来的库常带着
   * 完整的照片目录，找到照常读取/导出，找不到才是「仅有引用」的离线提示。
   * 安全口径与受控引用一致：.. 穿越、绝对路径、反斜杠、协议头一律拒；
   * 字符串层之上再由 #realFileInside 校验真实路径不出根（junction/符号链接
   * 都能被它抓住——词法的 resolve 分辨不出链接）。 */
  async #ensureHistorical(ref: string): Promise<PhotoCacheResult> {
    if (ref.includes('..') || ref.includes('\\') || ref.includes('://')) {
      return this.#unsupported(ref, 'INVALID_PHOTO_REFERENCE', '照片引用不符合协议规范')
    }
    const path = this.#safePath(ref)
    if (!path) return this.#unsupported(ref, 'INVALID_PHOTO_REFERENCE', '照片引用解析后越出缓存根目录')
    if (this.#realFileInside(path) !== null) {
      return { ref, status: 'ready', path, mimeType: mimeForRef(ref), message: '已从本地缓存读取' }
    }
    return {
      ref, status: 'offline', code: 'HISTORICAL_REFERENCE',
      message: '历史附件，仅有引用，未找到原文件',
    }
  }

  async #ensureCanonical(ref: string): Promise<PhotoCacheResult> {
    const path = this.#safePath(ref)
    if (!path) return this.#unsupported(ref, 'INVALID_PHOTO_REFERENCE', '照片引用解析后越出缓存根目录')

    const cached = this.#fileState(path)
    if (cached === 'invalid') return this.#invalidPath(ref)
    if (cached === 'ready') {
      return { ref, status: 'ready', path, mimeType: mimeForRef(ref), message: '已从本地缓存读取' }
    }

    const state = this.#state()
    if (!state.enabled) return { ref, status: 'offline', message: '同步未开启，无法下载照片' }
    if (!state.configured) return { ref, status: 'unconfigured', message: '云盘账号未填写完整，无法下载照片' }
    if (!this.#source) return { ref, status: 'unconfigured', message: '照片下载源未接入' }

    await this.#acquire()
    try {
      if (this.#closing) return { ref, status: 'retry', message: '闪记正在退出。' }
      /* 等待槽位期间同引用可能已被别的调用完成。 */
      const waiting = this.#fileState(path)
      if (waiting === 'invalid') return this.#invalidPath(ref)
      if (waiting === 'ready') {
        return { ref, status: 'ready', path, mimeType: mimeForRef(ref), message: '已从本地缓存读取' }
      }
      return await this.#download(ref, path)
    } finally {
      this.#release()
    }
  }

  async #download(ref: string, path: string): Promise<PhotoCacheResult> {
    // 每次下载独立命名；旧固定名残留和未知链接全部忽略，不读取也不删除。
    const partial = `${path}.partial-${randomUUID()}`
    const controller = new AbortController()
    this.#downloads.add(controller)
    let handle: Awaited<ReturnType<typeof open>> | null = null
    let partialCreated = false
    try {
      const response = await abortable(this.#source!.getBinary(`工地记录/${ref}`, controller.signal), controller.signal)
      if (!response) {
        return { ref, status: 'missing', message: '云端没有找到照片原文件' }
      }

      const directory = dirname(path)
      if (!this.#directoryInside(directory)) return this.#invalidPath(ref)
      await mkdir(directory, { recursive: true })
      if (!this.#directoryInside(directory)) return this.#invalidPath(ref)
      // 即使唯一名发生碰撞，也独占新建，不跟随或覆盖已存在的未知链接。
      handle = await open(partial, 'wx')
      partialCreated = true

      let size = 0
      const head = new Uint8Array(12)
      let headSize = 0
      for await (const chunk of abortableBody(response.body, controller.signal)) {
        controller.signal.throwIfAborted()
        if (!(chunk instanceof Uint8Array)) throw new PhotoCacheFailure('PHOTO_DOWNLOAD_FAILED', '照片响应不是二进制流')
        size += chunk.byteLength
        if (size > this.#maxBytes) {
          controller.abort()
          throw new PhotoCacheFailure('PHOTO_TOO_LARGE', '照片超过 50 MiB 大小上限')
        }
        if (headSize < head.length) {
          const n = Math.min(head.length - headSize, chunk.length)
          head.set(chunk.slice(0, n), headSize)
          headSize += n
        }
        await handle.write(chunk)
      }
      await handle.close(); handle = null

      const kind = imageKind(head.slice(0, headSize))
      if (!kind) throw new PhotoCacheFailure('UNSUPPORTED_IMAGE', '照片不是受支持的 JPEG、PNG 或 WebP')
      if (!this.#directoryInside(directory)) return this.#invalidPath(ref)
      await rename(partial, path)
      partialCreated = false
      if (this.#realFileInside(path) === null) return this.#invalidPath(ref)
      return { ref, status: 'ready', path, mimeType: kind.mime, message: '照片已缓存' }
    } catch (e) {
      if (handle) { try { await handle.close() } catch { /* 清理继续 */ } }
      if (e instanceof PhotoCacheFailure) return this.#unsupported(ref, e.code, e.message)
      /* 原文只进日志：系统错误串（ENOENT、fetch failed 之类）不上界面（I5） */
      console.warn('照片缓存下载失败：', e)
      return {
        ref, status: 'retry', code: 'PHOTO_CACHE_FAILED',
        message: '照片下载失败，可重试',
      }
    } finally {
      controller.abort()
      this.#downloads.delete(controller)
      if (partialCreated && this.#directoryInside(dirname(path))) await remove(partial)
    }
  }

  async #acquire(): Promise<void> {
    if (this.#active < this.#maxConcurrent) { this.#active++; return }
    await new Promise<void>(resolveWait => this.#waiters.push(resolveWait))
    this.#active++
  }

  #release(): void {
    this.#active--
    this.#waiters.shift()?.()
  }

  #unsupported(ref: string, code: PhotoErrorCode, message: string): PhotoCacheResult {
    return { ref, status: 'unsupported', code, message }
  }
}

/** 包括不响应 signal 的下载源；退出时不等待永远没有下一块的网络流。 */
async function* abortableBody(body: AsyncIterable<Uint8Array>, signal: AbortSignal): AsyncIterable<Uint8Array> {
  const iterator = body[Symbol.asyncIterator]()
  try {
    while (true) {
      const next = await abortable(iterator.next(), signal)
      if (next.done) return
      yield next.value
    }
  } finally {
    void iterator.return?.().catch(() => {})
  }
}

/** 照片导出与缓存共用真实路径归属判定；目录只供受控遍历，不能直接读取。 */
export function realPhotoPathInside(rootPath: string, target: string, directory = false): string | null {
  return realPhotoIdentityInside(rootPath, target, directory)?.path ?? null
}

/** 将真实路径归属判定与当次 stat 身份一起返回，供打开句柄后复核。 */
export function realPhotoIdentityInside(rootPath: string, target: string, directory = false): { path: string; stat: Stats } | null {
  try {
    const root = realpathSync.native(rootPath)
    const real = realpathSync.native(target)
    if (!inside(root, real)) return null
    const stat = statSync(real)
    return (directory ? stat.isDirectory() : stat.isFile()) ? { path: real, stat } : null
  } catch { return null }
}

function inside(root: string, target: string, allowRoot = false): boolean {
  if (process.platform === 'win32') { root = root.toLowerCase(); target = target.toLowerCase() }
  const rel = relative(root, target)
  return (allowRoot || rel !== '') && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/** 尚未创建的目录，只补齐不存在的尾段；遇到断链、不可访问或文件祖先即拒绝。 */
function projectedRealDirectory(path: string): string | null {
  let ancestor = path
  while (true) {
    try {
      lstatSync(ancestor)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return null
      const parent = dirname(ancestor)
      if (parent === ancestor) return null
      ancestor = parent
      continue
    }
    try {
      const real = realpathSync.native(ancestor)
      return statSync(real).isDirectory() ? resolve(real, relative(ancestor, path)) : null
    } catch { return null }
  }
}

class PhotoCacheFailure extends Error {
  readonly code: PhotoErrorCode
  constructor(code: PhotoErrorCode, message: string) {
    super(message)
    this.name = 'PhotoCacheFailure'
    this.code = code
  }
}

function normalizeCanonicalReference(ref: string): string | null {
  if (typeof ref !== 'string' || !ref) return null
  const date = ref.split('/')[0] ?? ''
  const check = checkPhoto(ref, date)
  return check.ok && check.path === ref ? ref : null
}

/* I06：判别只看前缀——「这条是不是历史引用」；安全过滤归 #ensureHistorical，
 * 不然带 .. 的引用会直接绕过历史分支的安全提示，语义也不对。 */
function isHistoricalReference(ref: string): boolean {
  return typeof ref === 'string' && ref.startsWith('附件/历史/')
}

function imageKind(head: Uint8Array): { mime: string } | null {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    return { mime: 'image/jpeg' }
  }
  if (head.length >= 8
    && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47
    && head[4] === 0x0d && head[5] === 0x0a && head[6] === 0x1a && head[7] === 0x0a) {
    return { mime: 'image/png' }
  }
  if (head.length >= 12
    && head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46
    && head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50) {
    return { mime: 'image/webp' }
  }
  return null
}

function mimeForRef(ref: string): string {
  const lower = ref.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.webp')) return 'image/webp'
  return 'image/jpeg'
}

async function remove(path: string): Promise<void> {
  try { await unlink(path) } catch { /* partial 本来就可能不存在 */ }
}
