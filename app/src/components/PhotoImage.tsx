import { useRef, useState } from 'react'
import { isRemotePage } from '../lib/http-transport'
import { Icon } from './icons'

export type PhotoViewStatus =
  | 'loading' | 'ready' | 'offline' | 'unconfigured' | 'missing' | 'unsupported' | 'retry'

/** 后端两条取图路径共用的失败体形状。 */
type PhotoFailureBody = { status?: string; code?: string; message?: string }

export function PhotoImage({
  itemId, refPath, index, alt, className = '', loading = 'lazy', compact = false,
}: {
  itemId: string
  refPath: string
  index: number
  alt: string
  className?: string
  loading?: 'lazy' | 'eager'
  /** 缩略图尺寸（修复单 8-1）：出错时只放一个图标，原因进 title；大图才写字 */
  compact?: boolean
}) {
  const historical = isHistoricalReference(refPath)
  const initial = historical
    ? { status: 'offline' as PhotoViewStatus, message: '旧版照片，原文件不在这台电脑上' }
    : isUnsupportedReference(refPath)
      /* A41：界面只说结论，契约细节进日志 */
      ? { status: 'unsupported' as PhotoViewStatus, message: '无法显示这张照片' }
      : { status: 'loading' as PhotoViewStatus, message: '' }
  if (initial.status === 'unsupported') console.warn('照片路径不符合契约格式：', refPath)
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
        /* 读不到失败体（本机页面跨协议读 photo:// 会被拦）。修复单 6-5：再用 no-cors 探一次——
         * 服务有回应（哪怕看不到内容）说明是这张照片本身的问题；连回应都没有才是服务连不上。 */
        void fetch(src, { mode: 'no-cors' })
          .then(() => setView({ status: 'missing', message: '照片文件找不到' }))
          .catch(() => setView({ status: 'retry', message: '无法连接照片服务' }))
      })
  }

  const status = view.status
  const showImg = status === 'loading' || status === 'ready'

  const retryable = status === 'missing' || status === 'retry'
  if (compact && !showImg) {
    /* 缩略图出错（修复单 8-1）：只放一个破图图标，原因写在 title。
     * 不在小框里给「重试」——点缩略图照常打开查看器，大图那里有文字和重试。 */
    return (
      <span className={`photo-image photo-${status} photo-compact ${className}`} data-photo-status={status}
        title={view.message}>
        <Icon name="photo" size="s" />
        {/* 文字只给读屏和查找用，界面上看不见 */}
        <span className="vh">{view.message}</span>
      </span>
    )
  }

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
      {retryable && (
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
  return <PhotoImage {...props} loading="lazy" compact />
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
  if (body.message) console.warn('照片失败原始诊断：', body)
  switch (body.status) {
    case 'offline':
      return { status: 'offline', message: '同步未开启，无法下载照片' }
    case 'unconfigured':
      return { status: 'unconfigured', message: '云盘账号未填写完整，无法下载照片' }
    case 'missing':
      return { status: 'missing', message: '云端没有找到照片原文件' }
    case 'unsupported':
      return { status: 'unsupported', message: '照片格式不受支持' }
    case 'retry':
      return { status: 'retry', message: '照片下载失败' }
    default:
      break
  }
  if (httpStatus === 404) return { status: 'missing', message: '云端没有找到照片原文件' }
  if (httpStatus === 415) return { status: 'unsupported', message: '照片格式不受支持' }
  if (httpStatus === 403) return { status: 'unsupported', message: '照片路径不被允许' }
  /* A43：HTTP 码不进界面文字，进日志 */
  if (httpStatus >= 400) console.warn(`照片加载失败（HTTP ${httpStatus}）`, body)
  return { status: 'retry', message: '照片暂不可用' }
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
