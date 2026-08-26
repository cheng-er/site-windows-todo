/* 受控照片引用 → 本地缓存
 *
 * 这个服务刻意不依赖 Electron。它只接受协议层已经归一的引用，
 * 通过一个只读二进制 source 下载到 userData/照片，先写同目录 partial，
 * 校验大小和图片签名后再原子改名。renderer/main/远程 HTTP 都复用同一份规则。
 */

import { mkdir, open, rename, stat, unlink } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { checkPhoto } from './sync/photos.ts'
import type { BinaryWebdavResponse } from './sync/webdav.ts'

export const MAX_PHOTO_BYTES = 50 * 1024 * 1024
export const MAX_PHOTO_DOWNLOADS = 3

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
  readonly #waiters: (() => void)[] = []
  #active = 0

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

  /** 只返回经过同一份照片规范和根目录守卫验证的正式缓存路径。 */
  localPath(ref: string): string | null {
    const normalized = normalizeCanonicalReference(ref)
    if (!normalized) return null
    return this.#safePath(normalized)
  }

  /** 确保照片可读；同引用合并，跨引用最多三条下载。 */
  ensure(ref: string): Promise<PhotoCacheResult> {
    if (isHistoricalReference(ref)) {
      return Promise.resolve({
        ref, status: 'offline', code: 'HISTORICAL_REFERENCE',
        message: '历史附件，仅有引用，未找到原文件',
      })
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

  #safePath(ref: string): string | null {
    const abs = resolve(join(this.#root, ref))
    const rel = relative(this.#root, abs)
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || rel.includes('\0')) return null
    return abs
  }

  async #ensureCanonical(ref: string): Promise<PhotoCacheResult> {
    const path = this.#safePath(ref)
    if (!path) return this.#unsupported(ref, 'INVALID_PHOTO_REFERENCE', '照片引用解析后越出缓存根目录')

    if (await isRegularFile(path)) {
      return { ref, status: 'ready', path, mimeType: mimeForRef(ref), message: '已从本地缓存读取' }
    }

    const state = this.#state()
    if (!state.enabled) return { ref, status: 'offline', message: '同步未开启，未联网下载照片' }
    if (!state.configured) return { ref, status: 'unconfigured', message: '同步配置不完整，未联网下载照片' }
    if (!this.#source) return { ref, status: 'unconfigured', message: '照片下载源未接入' }

    await this.#acquire()
    try {
      /* 等待槽位期间同引用可能已被别的调用完成。 */
      if (await isRegularFile(path)) {
        return { ref, status: 'ready', path, mimeType: mimeForRef(ref), message: '已从本地缓存读取' }
      }
      return await this.#download(ref, path)
    } finally {
      this.#release()
    }
  }

  async #download(ref: string, path: string): Promise<PhotoCacheResult> {
    const partial = `${path}.partial`
    const controller = new AbortController()
    let handle: Awaited<ReturnType<typeof open>> | null = null
    try {
      await mkdir(resolve(path, '..'), { recursive: true })
      handle = await open(partial, 'w')
      const response = await this.#source!.getBinary(`工地记录/${ref}`, controller.signal)
      if (!response) {
        await handle.close(); handle = null
        await remove(partial)
        return { ref, status: 'missing', message: '云端没有找到照片原文件' }
      }

      let size = 0
      const head = new Uint8Array(12)
      let headSize = 0
      for await (const chunk of response.body) {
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
      await rename(partial, path)
      return { ref, status: 'ready', path, mimeType: kind.mime, message: '照片已缓存' }
    } catch (e) {
      if (handle) { try { await handle.close() } catch { /* 清理继续 */ } }
      await remove(partial)
      if (e instanceof PhotoCacheFailure) return this.#unsupported(ref, e.code, e.message)
      return {
        ref, status: 'retry', code: 'PHOTO_CACHE_FAILED',
        message: `照片下载失败，可重试：${errorMessage(e)}`,
      }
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

function isHistoricalReference(ref: string): boolean {
  return typeof ref === 'string'
    && ref.startsWith('附件/历史/')
    && !ref.includes('..')
    && !ref.includes('\\')
    && !ref.includes('://')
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

async function isRegularFile(path: string): Promise<boolean> {
  try { return (await stat(path)).isFile() } catch { return false }
}

async function remove(path: string): Promise<void> {
  try { await unlink(path) } catch { /* partial 本来就可能不存在 */ }
}

const errorMessage = (e: unknown): string => e instanceof Error ? e.message : String(e)
