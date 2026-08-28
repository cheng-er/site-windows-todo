import { useRef, useState } from 'react'
import { isRemotePage } from '../lib/http-transport'

export type PhotoViewStatus =
  | 'loading' | 'ready' | 'offline' | 'unconfigured' | 'missing' | 'unsupported' | 'retry'

/** 后端两条取图路径共用的失败体形状。 */
type PhotoFailureBody = { status?: string; code?: string; message?: string }

export function PhotoImage({
  itemId, refPath, index, alt, className = '', loading = 'lazy',
}: {
  itemId: string
  refPath: string
  index: number
  alt: string
  className?: string
  loading?: 'lazy' | 'eager'
}) {
  const historical = isHistoricalReference(refPath)
  const initial = historical
    ? { status: 'offline' as PhotoViewStatus, message: '历史附件，仅有引用，未找到原文件' }
    : isUnsupportedReference(refPath)
      ? { status: 'unsupported' as PhotoViewStatus, message: '照片路径不符合契约格式，无法显示' }
      : { status: 'loading' as PhotoViewStatus, message: '' }
  const [view, setView] = useState<{ status: PhotoViewStatus; message: string }>(initial)
  const [attempt, setAttempt] = useState(0)
  /* 同一次加载里 onError 可能连着触发多次（换 src、重挂载）。
   * 诊断请求只发一次，否则失败的照片会把请求打成串。 */
  const diagnosing = useRef(false)

  const src = isRemotePage()
    ? `/api/photos/${encodeURIComponent(itemId)}/${index}`
    : photoUrl(refPath)

  const retry = (e: React.MouseEvent): void => {
    e.stopPropagation()
    diagnosing.current = false
    setView({ status: 'loading', message: '' })
    setAttempt(x => x + 1)
  }

  /* `<img>` 的 onError 只说「没加载出来」，说不出为什么——
   * 原先就是因此把离线、未配置、缺失、格式不支持全渲染成「缺失/重试」。
   *
   * 后端其实**已经**给出了确切原因：`photo://` 协议与 `/api/photos` 都返回
   * `{ status, code, message }`，HTTP 码也分了 404 / 415 / 503。
   * 所以这里在失败之后补一次 fetch 把原因取回来。
   *
   * **只在失败路径上多打一次请求**，成功路径完全不动——`<img>` 保留原生
   * `loading="lazy"`，列表里几十张缩略图不会因为改判据变成一起预取。 */
  const diagnose = (): void => {
    if (diagnosing.current) return
    diagnosing.current = true
    void fetch(src)
      .then(async res => {
        if (res.ok) {
          /* 图元素失败但请求成功：解码失败或竞态。说不出更多，给可重试。 */
          setView({ status: 'retry', message: '照片暂不可用' })
          return
        }
        const body = await readFailure(res)
        setView(mapFailure(res.status, body))
      })
      .catch(() => {
        /* 连诊断请求都发不出去：本机协议不可用或远程断线。 */
        setView({ status: 'retry', message: '无法连接本机照片服务' })
      })
  }

  const status = view.status
  const showImg = status === 'loading' || status === 'ready'

  return (
    <span className={`photo-image photo-${status} ${className}`} data-photo-status={status}>
      {showImg && (
        <img
          key={`${src}-${attempt}`}
          src={src}
          alt={alt}
          loading={loading}
          draggable={false}
          onLoad={() => setView({ status: 'ready', message: '' })}
          onError={diagnose}
        />
      )}
      {status === 'loading' && <span className="photo-state" aria-live="polite">加载照片…</span>}
      {status === 'offline' && <span className="photo-state">{view.message}</span>}
      {status === 'unconfigured' && <span className="photo-state">{view.message}</span>}
      {status === 'unsupported' && <span className="photo-state">{view.message}</span>}
      {(status === 'missing' || status === 'retry') && (
        <span
          className="photo-state photo-retry"
          role="button"
          tabIndex={0}
          onClick={retry}
          onKeyDown={e => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              retry(e as unknown as React.MouseEvent)
            }
          }}
        >
          {view.message} · 重试
        </span>
      )}
    </span>
  )
}

export function PhotoThumb(props: Omit<React.ComponentProps<typeof PhotoImage>, 'loading'>) {
  return <PhotoImage {...props} loading="lazy" />
}

async function readFailure(res: Response): Promise<PhotoFailureBody> {
  try {
    const text = await res.text()
    if (!text) return {}
    const parsed: unknown = JSON.parse(text)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as PhotoFailureBody
  } catch {
    /* 非 JSON 的失败体（旧版后端、反代插进来的错误页）。**降级但不崩**：
     * 下面还有 HTTP 码这一层可以判。 */
    return {}
  }
}

/**
 * 后端 `status` 优先，HTTP 码兜底。
 *
 * 两层都要，理由不同：`status` 分得最细（离线 / 未配置分得开，HTTP 码分不开，
 * 两者都是 503）；HTTP 码则在失败体拿不到或不是 JSON 时仍然能给出正确的大类。
 */
function mapFailure(httpStatus: number, body: PhotoFailureBody): { status: PhotoViewStatus; message: string } {
  const message = body.message?.trim()
  switch (body.status) {
    case 'offline':
      return { status: 'offline', message: message ?? '同步未开启，未联网下载照片' }
    case 'unconfigured':
      return { status: 'unconfigured', message: message ?? '同步配置不完整，未联网下载照片' }
    case 'missing':
      return { status: 'missing', message: message ?? '云端没有找到照片原文件' }
    case 'unsupported':
      return { status: 'unsupported', message: message ?? '照片格式不受支持' }
    case 'retry':
      return { status: 'retry', message: message ?? '照片下载失败' }
    default:
      break
  }
  if (httpStatus === 404) return { status: 'missing', message: message ?? '云端没有找到照片原文件' }
  if (httpStatus === 415) return { status: 'unsupported', message: message ?? '照片格式不受支持' }
  if (httpStatus === 403) return { status: 'unsupported', message: message ?? '照片路径不被允许' }
  return { status: 'retry', message: message ?? `照片暂不可用（${httpStatus}）` }
}

function photoUrl(refPath: string): string {
  return `photo://${refPath.split('/').map(encodeURIComponent).join('/')}`
}

function isHistoricalReference(refPath: string): boolean {
  return refPath.startsWith('附件/历史/')
}

function isUnsupportedReference(refPath: string): boolean {
  return !/^\d{4}-\d{2}-\d{2}\/原图\/[^/]+\/[^/]+\.(?:jpe?g|png|webp)$/i.test(refPath)
}
