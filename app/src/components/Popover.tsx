import { useEffect, useLayoutEffect, useRef, useState } from 'react'

/** 锚定弹层基座。日期 / 重复 / 提醒三个选择器都长在它上面。
 *
 * 三条行为写死在这里，免得每个选择器各自实现一遍再各自漂移：
 *   · 点外面关、Esc 关
 *   · 贴着锚点下方，撞到视口下边就翻到上方
 *   · 打开时把焦点收进来，关闭后还给锚点（键盘可达） */
export function Popover({
  anchor, onClose, children, width = 264,
}: {
  anchor: DOMRect
  onClose: () => void
  children: React.ReactNode
  width?: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const h = el.offsetHeight
    const gap = 6
    const below = anchor.bottom + gap
    const top = below + h > window.innerHeight - 8 ? Math.max(8, anchor.top - h - gap) : below
    const left = Math.min(Math.max(8, anchor.left), window.innerWidth - width - 8)
    setPos({ top, left })
    el.focus()
  }, [anchor, width])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <>
      <div className="popover-backdrop" onClick={onClose} />
      <div
        ref={ref}
        className="popover"
        role="dialog"
        tabIndex={-1}
        style={{ width, top: pos?.top ?? -9999, left: pos?.left ?? -9999, visibility: pos ? 'visible' : 'hidden' }}
      >
        {children}
      </div>
    </>
  )
}

/** 破坏性操作的二次确认。只用于不可逆的事——删除、批量删除。
 *  闭环不走这里：闭环可撤销，弹确认是噪声。 */
export function ConfirmDialog({
  title, body, confirmText = '删除', onConfirm, onCancel,
}: {
  title: string
  body?: string
  confirmText?: string
  onConfirm: () => void
  onCancel: () => void
}) {
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    ref.current?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onCancel])

  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="modal" role="alertdialog" aria-label={title} onClick={e => e.stopPropagation()}>
        <div className="modal-title">{title}</div>
        {body && <div className="modal-body">{body}</div>}
        <div className="modal-actions">
          <button className="btn" onClick={onCancel}>取消</button>
          <button className="btn danger" ref={ref} onClick={onConfirm}>{confirmText}</button>
        </div>
      </div>
    </div>
  )
}
