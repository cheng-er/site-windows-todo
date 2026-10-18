import type { ItemService } from '../service/items.ts'
import type { PhotoCacheService, PhotoCacheStatus } from '../photo-cache.ts'
import { DomainError } from '../domain/item.ts'
import { RpcError } from '../errors.ts'
import { int, object, optional, str, ValidationError } from '../validate.ts'

export const PHOTO_METHODS = ['photos.get'] as const
export const PHOTO_WAIT_MS = 20_000
export const MAX_PHOTO_REQUESTS = 2
export interface AgentPhotoResult {
  status: PhotoCacheStatus
  mime?: string
  base64?: string
  width?: number
  height?: number
  path?: string
}
export type Thumbnail = (path: string, maxEdge: number) => Promise<Omit<AgentPhotoResult, 'path'>>
const params = object({ id: str({ min: 1, max: 128 }), index: int({ min: 0 }), maxEdge: optional(int({ min: 512, max: 2400 })) })

/** 只从事项详情选择引用；缓存负责引用校验，主进程负责图片编码。 */
export class AgentPhotos {
  readonly #items: Pick<ItemService, 'get'>
  readonly #cache?: Pick<PhotoCacheService, 'ensure' | 'peek' | 'readablePath'>
  readonly #thumbnail?: Thumbnail
  #active = 0

  constructor(items: Pick<ItemService, 'get'>, cache?: Pick<PhotoCacheService, 'ensure' | 'peek' | 'readablePath'>, thumbnail?: Thumbnail) {
    this.#items = items; this.#cache = cache; this.#thumbnail = thumbnail
  }

  status(ref: string): PhotoCacheStatus { return this.#cache?.peek(ref) ?? 'retry' }

  async get(raw: unknown): Promise<AgentPhotoResult> {
    let p: ReturnType<typeof params>, ref: string
    try {
      p = params(raw)
      const photos = this.#items.get(p.id).photos
      if (p.index >= photos.length) throw new RpcError('BAD_PARAMS', '照片序号越界，从 0 开始')
      ref = photos[p.index]!
    } catch (e) {
      if (e instanceof RpcError) throw e
      if (e instanceof ValidationError) throw new RpcError('BAD_PARAMS', '参数不合法')
      if (e instanceof DomainError && e.code === 'NOT_FOUND') throw new RpcError('NOT_FOUND', '事项不存在')
      throw new RpcError('INTERNAL', '内部错误')
    }
    if (this.#active >= MAX_PHOTO_REQUESTS) throw new RpcError('RATE_LIMITED', '同时最多处理两张照片，请稍后再试')
    if (!this.#cache || !this.#thumbnail) return { status: 'retry' }
    this.#active++
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      // 缓存下载仍由缓存服务合并、管理和退出收尾；超时只结束本次读取等待。
      const cached = await Promise.race([
        this.#cache.ensure(ref),
        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), PHOTO_WAIT_MS) }),
      ])
      if (!cached) return { status: 'retry' }
      if (cached.status !== 'ready') return { status: cached.status }
      const path = cached.path && this.#cache.readablePath(cached.path)
      if (!path) return { status: 'unsupported' }
      const image = await this.#thumbnail(path, p.maxEdge ?? 1600)
      // 编码期间文件被移走或链接被替换时，不能把失效路径交给调用方。
      if (image.status !== 'ready') return { status: image.status }
      if (!this.#cache.readablePath(path)) return { status: 'unsupported' }
      return { ...image, path }
    } catch {
      // 文件消失、解码或下载异常均如实留待重试，不传内部错误和路径。
      return { status: 'retry' }
    } finally { if (timer) clearTimeout(timer); this.#active-- }
  }
}
