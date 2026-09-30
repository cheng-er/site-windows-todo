import { useEffect, useRef, useState } from 'react'
import type { Item } from '../types'
import { TYPE_LABEL } from '../types'
import { PhotoImage, PhotoThumb } from './PhotoImage'
import { Icon } from './icons'
import { pushEscape } from '../lib/esc-stack'

const MIN_SCALE = 1
const MAX_SCALE = 8

type Zoom = { scale: number; tx: number; ty: number; last: number }

/** 照片查看器。
 *
 * 为什么单独做而不是用现成的灯箱：生产库 96 条里 58 条带照片，这是最重的实际用法，
 * 而工地照片要判断的是混凝土颜色、锈迹、裂缝宽度这类细节——需要的是
 * 「看得清 + 能左右比 + 能挑出几张导出」，不是滑动特效。
 *
 * 键盘：← → 切换 · 空格 选中/取消 · Esc 关闭 · Enter 适应窗口 / 上次比例
 * 滚轮：以光标为锚点连续缩放（1× 适应窗口 … 8×）。超出可视区后按住拖动平移。 */
export function PhotoViewer({
  item, index, onIndex, onClose, onExport,
}: {
  item: Item
  index: number
  onIndex: (i: number) => void
  onClose: () => void
  onExport: (indices: number[]) => void
}) {
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [, setTick] = useState(0)
  const stageRef = useRef<HTMLDivElement>(null)
  const zoom = useRef<Zoom>({ scale: 1, tx: 0, ty: 0, last: 2 })
  const drag = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null)
  const dragged = useRef(false)
  const panning = drag.current !== null
  const n = item.photos.length
  const z = zoom.current

  const bump = () => setTick(t => t + 1)

  const resetFit = (keepLast = false) => {
    const cur = zoom.current
    const last = keepLast && cur.scale > MIN_SCALE ? cur.scale : cur.last
    zoom.current = { scale: 1, tx: 0, ty: 0, last: last > MIN_SCALE ? last : 2 }
    bump()
  }

  const clampScale = (s: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s))

  const zoomAt = (clientX: number, clientY: number, nextRaw: number) => {
    const next = clampScale(nextRaw)
    const el = stageRef.current
    const cur = zoom.current
    if (Math.abs(next - cur.scale) < 1e-6) return
    if (next <= MIN_SCALE) {
      resetFit(true)
      return
    }
    if (!el) {
      zoom.current = { scale: next, tx: cur.tx, ty: cur.ty, last: next }
      bump()
      return
    }
    const rect = el.getBoundingClientRect()
    const x = clientX - rect.left
    const y = clientY - rect.top
    const cx = (x - cur.tx) / cur.scale
    const cy = (y - cur.ty) / cur.scale
    zoom.current = { scale: next, tx: x - cx * next, ty: y - cy * next, last: next }
    bump()
  }

  const oneToOne = (): number => {
    const img = stageRef.current?.querySelector('img')
    const cur = zoom.current
    if (!img || img.naturalWidth <= 0) return 2
    const visual = img.getBoundingClientRect().width / cur.scale
    if (visual <= 0) return 2
    return clampScale(img.naturalWidth / visual)
  }

  const toggleFit = () => {
    const cur = zoom.current
    if (cur.scale > MIN_SCALE) {
      resetFit(true)
      return
    }
    const el = stageRef.current
    const rect = el?.getBoundingClientRect()
    const target = cur.last > MIN_SCALE ? cur.last : oneToOne()
    const cx = rect ? rect.left + rect.width / 2 : 0
    const cy = rect ? rect.top + rect.height / 2 : 0
    zoomAt(cx, cy, target)
  }

  const go = (d: number) => onIndex((index + d + n) % n)
  const toggle = (i: number) => setPicked(p => {
    const s = new Set(p)
    if (s.has(i)) s.delete(i); else s.add(i)
    return s
  })

  useEffect(() => {
    resetFit(false)
    // 换图回到适应窗口；不把 last 跨照片带走。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id, index])

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      zoomAt(e.clientX, e.clientY, zoom.current.scale * Math.exp(-e.deltaY * 0.002))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  })

  /* Esc 走共享栈（esc-stack.ts）：查看器开着时按 Esc 只关它自己，
   * 底下的详情/多选不该跟着收。方向键等仍走自己的冒泡监听——
   * 查看器罩住全屏，底下没人会跟它抢。 */
  useEffect(() => pushEscape(onClose), [onClose])

  /* 打开时记焦点、关掉还回去——从详情照片或列表缩略图进来的，
   * 出去时手不该被丢回 body。 */
  const opener = useRef<HTMLElement | null>(null)
  useEffect(() => {
    opener.current = document.activeElement as HTMLElement | null
    return () => {
      const el = opener.current
      if (el && document.contains(el)) el.focus()
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1) }
      if (e.key === 'ArrowRight') { e.preventDefault(); go(1) }
      if (e.key === ' ') { e.preventDefault(); toggle(index) }
      if (e.key === 'Enter') { e.preventDefault(); toggleFit() }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  const exportPicked = () => {
    const list = picked.size ? [...picked].sort((a, b) => a - b) : [index]
    onExport(list)
  }

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('.viewer-nav')) return
    if (zoom.current.scale <= MIN_SCALE) return
    dragged.current = false
    drag.current = { x: e.clientX, y: e.clientY, tx: zoom.current.tx, ty: zoom.current.ty }
    e.currentTarget.setPointerCapture(e.pointerId)
    bump()
  }

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    if (Math.hypot(dx, dy) > 3) dragged.current = true
    zoom.current = { ...zoom.current, tx: d.tx + dx, ty: d.ty + dy }
    bump()
  }

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current) {
      drag.current = null
      try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* 已经释放 */ }
      bump()
    }
  }

  const onStageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (dragged.current) { dragged.current = false; return }
    if ((e.target as HTMLElement).closest('.viewer-nav')) return
    toggleFit()
  }

  const zoomed = z.scale > MIN_SCALE
  const stageClass = [
    'viewer-stage',
    zoomed ? 'is-zoomed' : '',
    panning ? 'is-panning' : '',
  ].filter(Boolean).join(' ')

  return (
    <div className="viewer" role="dialog" aria-label="照片查看器">
      <div className="viewer-top">
        <div className="viewer-meta">
          <span className="tag-chip">{TYPE_LABEL[item.type]}</span>
          <span className="viewer-title">{item.text}</span>
        </div>
        <div className="viewer-actions">
          <span className="viewer-count num">{index + 1} / {n}</span>
          <button className="viewer-btn" onClick={toggleFit}>
            {zoomed ? '适应窗口' : '放大'}
          </button>
          <button className="viewer-btn" onClick={exportPicked}>
            导出{picked.size ? ` ${picked.size} 张` : '这张'}
          </button>
          <button className="viewer-btn icon" onClick={onClose} aria-label="关闭" title="关闭（Esc）"><Icon name="x" size="s" /></button>
        </div>
      </div>

      <div
        ref={stageRef}
        className={stageClass}
        data-scale={String(z.scale)}
        onClick={onStageClick}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        {n > 1 && (
          <button className="viewer-nav prev" onClick={e => { e.stopPropagation(); go(-1) }}
            aria-label="上一张"><Icon name="chevL" /></button>
        )}
        <div
          className="viewer-pan"
          style={{ transform: `translate(${z.tx}px, ${z.ty}px) scale(${z.scale})` }}
        >
          <PhotoImage
            key={`${item.id}:${item.photos[index] ?? ''}:${index}`}
            itemId={item.id}
            refPath={item.photos[index] ?? ''}
            index={index}
            alt={`第 ${index + 1} 张照片`}
            className="viewer-photo"
            loading="eager"
          />
        </div>
        {n > 1 && (
          <button className="viewer-nav next" onClick={e => { e.stopPropagation(); go(1) }}
            aria-label="下一张"><Icon name="chev" /></button>
        )}
      </div>

      <div className="viewer-strip">
        {item.photos.map((refPath, i) => (
          <button
            key={i}
            className={`strip-item${i === index ? ' current' : ''}${picked.has(i) ? ' picked' : ''}`}
            onClick={() => onIndex(i)}
            onDoubleClick={() => toggle(i)}
            aria-current={i === index}
            aria-pressed={picked.has(i)}
            title="点击查看 · 双击选中（蓝框 = 已选）"
          >
            <PhotoThumb key={`${item.id}:${refPath}:${i}`} itemId={item.id} refPath={refPath} index={i} alt={`第 ${i + 1} 张照片`} />
          </button>
        ))}
      </div>

      <div className="viewer-hint">
        ← → 切换 · 空格 / 双击 选中 · 滚轮缩放 · 拖动平移 · Enter 适应窗口 · Esc 关闭
      </div>
    </div>
  )
}
