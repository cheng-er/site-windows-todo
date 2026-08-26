import { useEffect, useState } from 'react'
import type { Item } from '../types'
import { TYPE_LABEL } from '../types'
import { PhotoImage, PhotoThumb } from './PhotoImage'

/** 照片查看器。
 *
 * 为什么单独做而不是用现成的灯箱：生产库 96 条里 58 条带照片，这是最重的实际用法，
 * 而工地照片要判断的是混凝土颜色、锈迹、裂缝宽度这类细节——需要的是
 * 「看得清 + 能左右比 + 能挑出几张导出」，不是滑动特效。
 *
 * 键盘：← → 切换 · 空格 选中/取消 · Esc 关闭 · Enter 放大/还原 */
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
  const [zoom, setZoom] = useState(false)
  const n = item.photos.length

  const go = (d: number) => onIndex((index + d + n) % n)
  const toggle = (i: number) => setPicked(p => {
    const s = new Set(p)
    if (s.has(i)) s.delete(i); else s.add(i)
    return s
  })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { onClose(); return }
      if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1) }
      if (e.key === 'ArrowRight') { e.preventDefault(); go(1) }
      if (e.key === ' ') { e.preventDefault(); toggle(index) }
      if (e.key === 'Enter') { e.preventDefault(); setZoom(z => !z) }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  const exportPicked = () => {
    const list = picked.size ? [...picked].sort((a, b) => a - b) : [index]
    onExport(list)
  }

  return (
    <div className="viewer" role="dialog" aria-label="照片查看器">
      <div className="viewer-top">
        <div className="viewer-meta">
          <span className="tag-chip">{TYPE_LABEL[item.type]}</span>
          <span className="viewer-title">{item.text}</span>
        </div>
        <div className="viewer-actions">
          <span className="viewer-count num">{index + 1} / {n}</span>
          <button className="viewer-btn" onClick={() => setZoom(z => !z)}>
            {zoom ? '适应窗口' : '放大'}
          </button>
          <button className="viewer-btn" onClick={exportPicked}>
            导出{picked.size ? ` ${picked.size} 张` : '这张'}
          </button>
          <button className="viewer-btn" onClick={onClose} aria-label="关闭">✕</button>
        </div>
      </div>

      <div className={`viewer-stage${zoom ? ' zoom' : ''}`} onClick={() => setZoom(z => !z)}>
        {n > 1 && (
          <button className="viewer-nav prev" onClick={e => { e.stopPropagation(); go(-1) }}
            aria-label="上一张">‹</button>
        )}
        <PhotoImage
          key={`${item.id}:${item.photos[index] ?? ''}:${index}`}
          itemId={item.id}
          refPath={item.photos[index] ?? ''}
          index={index}
          alt={`第 ${index + 1} 张照片`}
          className="viewer-photo"
          loading="eager"
        />
        {n > 1 && (
          <button className="viewer-nav next" onClick={e => { e.stopPropagation(); go(1) }}
            aria-label="下一张">›</button>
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
        ← → 切换 · 空格 / 双击 选中 · Enter 放大 · Esc 关闭
      </div>
    </div>
  )
}
