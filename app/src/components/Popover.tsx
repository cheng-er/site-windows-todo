import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { pushEscape } from '../lib/esc-stack'
import { useModalFocus } from '../lib/modal-focus'

/** 锚定弹层基座。统一日期面板和重复选择器共用它。
 *
 * 三条行为写死在这里，免得每个选择器各自实现一遍再各自漂移：
 *   · 点外面关、Esc 关
 *   · 贴着锚点下方，撞到视口下边就翻到上方
 *   · 打开时把焦点收进来，关闭后还给锚点（键盘可达） */
export function Popover({
  anchor, onClose, children, width = 264, onOutside, className = '', alignEnd = false,
}: {
  anchor: DOMRect
  onClose: () => void
  children: React.ReactNode
  width?: number
  /** false：外点交由内容处理（日期面板在 pointerdown 保存，失败保持打开）。 */
  onOutside?: (() => void) | false
  className?: string
  /** 弹层右缘对齐锚点右缘（行右侧的紧凑选择器用，免得伸出对话框） */
  alignEnd?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLElement | null>(document.activeElement as HTMLElement | null)
  const [pos, setPos] = useState<{ top: number; left: number; maxHeight?: number } | null>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    /* 打开者只记一次——anchor 换位置（滚动后重定位）不该换焦点归属 */
    if (!opener.current) opener.current = document.activeElement as HTMLElement | null
    /* 定位（修复单 11-1）：放得下就整个放在锚点下方；放不下时，下方还有 240px
     * 就仍往下开、高度收到下方可用高度（里面滚），不翻上去盖住锚点；
     * 下方连 240 都没有才翻到上方，同样按上方可用高度收。 */
    el.style.maxHeight = ''
    const h = el.scrollHeight
    const gap = 6
    const edge = 8
    const below = anchor.bottom + gap
    const roomBelow = window.innerHeight - edge - below
    const roomAbove = anchor.top - gap - edge
    let next: { top: number; maxHeight?: number }
    if (h <= roomBelow) next = { top: below }
    else if (roomBelow >= 240 || roomBelow >= roomAbove) next = { top: below, maxHeight: Math.max(120, roomBelow) }
    else if (h <= roomAbove) next = { top: anchor.top - gap - h }
    else next = { top: edge, maxHeight: roomAbove }
    const left = Math.min(Math.max(8, className === 'dp-pop' || alignEnd ? anchor.right - width : anchor.left), window.innerWidth - width - 8)
    setPos({ ...next, left })
    if (!el.contains(document.activeElement)) el.focus()
  }, [anchor, width, className, alignEnd])

  // 首次量高时弹层仍隐藏；等定位显示后，月历才能真正接到焦点。
  useLayoutEffect(() => {
    const el = ref.current
    if (pos && el && !el.contains(document.activeElement)) {
      const day = el.querySelector<HTMLElement>('[role="gridcell"][tabindex="0"]')
      ;(day ?? el).focus()
    }
  }, [pos])

  /* Esc 走共享栈：叠在下层的东西收不到这次 Esc。
   * 卸载时把焦点还给打开者——读屏和键盘都不该被丢回 body。 */
  useEffect(() => pushEscape(onClose), [onClose])
  useLayoutEffect(() => () => {
    const el = opener.current
    if (el && document.contains(el)) el.focus()
  }, [])

  return (
    <>
      <div className="popover-backdrop" onClick={onOutside === false ? undefined : onOutside ?? onClose}
        onContextMenu={e => { e.preventDefault(); onClose() }} />
      <div
        ref={ref}
        className={`popover ${className}`}
        role={className === 'dp-pop' ? undefined : 'dialog'}
        tabIndex={-1}
        style={{
          width, top: pos?.top ?? -9999, left: pos?.left ?? -9999, visibility: pos ? 'visible' : 'hidden',
          ...(pos?.maxHeight ? { maxHeight: pos.maxHeight } : {}),
        }}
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
  const dialogRef = useRef<HTMLDivElement>(null)
  useModalFocus(dialogRef, ref)
  useEffect(() => pushEscape(onCancel), [onCancel])

  return (
    /* 和延期弹窗同一套外观（v3 .dim > .dlg，修复单 11-2）：宋体标题、胶囊按钮、删除是红字 */
    <div className="dim" onClick={onCancel}>
      <div ref={dialogRef} tabIndex={-1} className="dlg confirm" role="alertdialog" aria-modal="true" aria-label={title} onClick={e => e.stopPropagation()}>
        <h3>{title}</h3>
        {body && <p className="sub">{body}</p>}
        <div className="acts">
          {/* 对话框按钮统一大号，和延期弹窗一致（打磨 S11） */}
          <button type="button" className="b ghost lg" onClick={onCancel}>取消</button>
          <button type="button" className="b warn lg" ref={ref} onClick={onConfirm}>{confirmText}</button>
        </div>
      </div>
    </div>
  )
}
