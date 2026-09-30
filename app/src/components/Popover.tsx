import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { pushEscape } from '../lib/esc-stack'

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
  const opener = useRef<HTMLElement | null>(null)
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
    const left = Math.min(Math.max(8, anchor.left), window.innerWidth - width - 8)
    setPos({ ...next, left })
    el.focus()
  }, [anchor, width])

  /* Esc 走共享栈：叠在下层的东西收不到这次 Esc。
   * 卸载时把焦点还给打开者——读屏和键盘都不该被丢回 body。 */
  useEffect(() => pushEscape(onClose), [onClose])
  useEffect(() => () => {
    const el = opener.current
    if (el && document.contains(el)) el.focus()
  }, [])

  return (
    <>
      <div className="popover-backdrop" onClick={onClose}
        onContextMenu={e => { e.preventDefault(); onClose() }} />
      <div
        ref={ref}
        className="popover"
        role="dialog"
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
  const opener = useRef<HTMLElement | null>(null)
  useEffect(() => {
    opener.current = document.activeElement as HTMLElement | null
    ref.current?.focus()
    return pushEscape(onCancel)
  }, [onCancel])
  useEffect(() => () => {
    const el = opener.current
    if (el && document.contains(el)) el.focus()
  }, [])

  return (
    /* 和延期弹窗同一套外观（v3 .dim > .dlg，修复单 11-2）：宋体标题、胶囊按钮、删除是红字 */
    <div className="dim" onClick={onCancel}>
      <div className="dlg confirm" role="alertdialog" aria-label={title} onClick={e => e.stopPropagation()}>
        <h3>{title}</h3>
        {body && <p className="sub">{body}</p>}
        <div className="acts">
          <button type="button" className="b ghost" onClick={onCancel}>取消</button>
          <button type="button" className="b warn" ref={ref} onClick={onConfirm}>{confirmText}</button>
        </div>
      </div>
    </div>
  )
}
