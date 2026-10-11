import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { pushEscape } from '../lib/esc-stack'
import { useModalFocus } from '../lib/modal-focus'
import { placePopover } from '../lib/popover-place'

/** 锚定弹层基座。统一日期面板和重复选择器共用它。
 *
 * 三条行为写死在这里，免得每个选择器各自实现一遍再各自漂移：
 *   · 点外面关、Esc 关
 *   · 贴着锚点下方，撞到视口下边就翻到上方
 *   · 打开时把焦点收进来，关闭后还给锚点（键盘可达） */
export function Popover({
  anchor, onClose, children, width = 264, onOutside, className = '', alignEnd = false,
}: {
  /** 元素锚点在每次重测时读取当前位置；右键等点状锚点仍可传 DOMRect。 */
  anchor: DOMRect | HTMLElement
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
  const [pos, setPos] = useState<{ top: number; left: number; maxHeight?: number; maxWidth?: number } | null>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    /* 打开者只记一次——anchor 换位置（滚动后重定位）不该换焦点归属 */
    if (!opener.current) opener.current = document.activeElement as HTMLElement | null
    /* 定位规则收进 lib/popover-place 纯函数（I2）：下方放不下就翻到上方、
     * 左右越界平移回视口、放不下的一侧按可用空间限高、内容内部滚。
     * 尺寸以实际外框为准：offsetWidth/offsetHeight 都含 padding 和 border。 */
    const measure = () => {
      const place = placePopover({
        anchor: anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : anchor,
        width: el.offsetWidth || width,
        // scrollHeight 含 padding、不含 border；保留限高也能量到自然外框高度。
        // maxHeight/maxWidth 只由下面的 React style 管理，不手动清除同值样式。
        height: Math.max(el.scrollHeight + el.offsetHeight - el.clientHeight, el.offsetHeight),
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        alignEnd: alignEnd || className === 'dp-pop',
      })
      setPos({ top: place.top, left: place.left, maxHeight: place.maxHeight, maxWidth: place.maxWidth })
    }
    measure()
    if (!el.contains(document.activeElement)) el.focus()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [anchor, width, className, alignEnd])

  // 首次量高时弹层仍隐藏；等定位显示后，月历才能真正接到焦点。
  // 属性单选（1.4.4 B4）用 data-autofocus 指明当前值，焦点直接落在它上面。
  useLayoutEffect(() => {
    const el = ref.current
    if (pos && el && !el.contains(document.activeElement)) {
      const day = el.querySelector<HTMLElement>('[role="gridcell"][tabindex="0"]')
        ?? el.querySelector<HTMLElement>('[data-autofocus]')
      ;(day ?? el).focus()
    }
    /* 弹层外框已经先接到焦点时（环境允许隐藏元素聚焦），上面那步会跳过；选项列表单独补一次 */
    const pick = pos && el && document.activeElement === el ? el.querySelector<HTMLElement>('[data-autofocus]') : null
    pick?.focus()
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
          ...(pos?.maxWidth ? { maxWidth: pos.maxWidth } : {}),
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
