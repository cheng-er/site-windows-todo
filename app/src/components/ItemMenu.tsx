import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { pushEscape } from '../lib/esc-stack'
import { placePopover } from '../lib/popover-place'

export interface MenuAction {
  key: string
  label: string
  danger?: boolean
  disabled?: boolean
  /** 禁用原因——进 title，悬停可读。「为什么不能点」不能是哑谜。 */
  disabledHint?: string
  run: () => void
}

/** 分隔符：渲染成一条线，不进键盘导航。 */
export const SEP: MenuAction = { key: 'sep', label: '', run: () => {}, disabled: true }

/** 事项右键菜单。
 *
 *  定位用光标坐标而不是锚点矩形（右键点在行内任何位置都成立）；
 *  Esc 走共享栈（esc-stack.ts），保证只关最顶上一层。
 *  关掉后焦点还给触发它的那一行——键盘用户不该被扔回 body。
 *  菜单和遮罩一起挂到 body：祖先的 transform 不得改变 fixed 的视口参照。 */
export function ItemMenu({
  x, y, title, actions, onClose, above = false, anchor,
}: {
  x: number
  y: number
  /** 从锚点往上开（底部浮条里的下拉用）：y 是锚点上沿，菜单底边落在它上方 6px */
  above?: boolean
  /** 按钮下拉的真实锚点：重定位、主区边界和焦点归还都以它为准。右键仍用 x/y。 */
  anchor?: HTMLElement
  title?: string
  actions: MenuAction[]
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLElement | null>(anchor ?? null)
  const [pos, setPos] = useState<{ top: number; left: number; maxHeight?: number; maxWidth?: number } | null>(null)
  const visible = pos !== null

  useLayoutEffect(() => {
    if (!opener.current) opener.current = document.activeElement as HTMLElement | null
  }, [])

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const host = anchor?.closest<HTMLElement>('.mainwrap')
    const measure = () => {
      const at = anchor?.getBoundingClientRect()
      const bounds = host?.getBoundingClientRect()
      const scrollBar = host ? Math.max(0, host.offsetWidth - host.clientWidth) : 0
      /* I2：与 Popover 同一份定位规则（lib/popover-place）——
       * 放不下翻转/限高内滚、越界平移回界内。
       * above 贴锚点上沿；普通按钮菜单贴下沿，避免盖住打开者。 */
      const place = placePopover({
        anchor: at
          ? { top: at.top, bottom: above ? at.top : at.bottom, left: at.left, right: at.left }
          : { top: y, bottom: y, left: x, right: x },
        width: el.offsetWidth,
        /* 自然高 = scrollHeight；jsdom 里 scrollHeight 恒为 0，退回 offsetHeight */
        height: Math.max(el.scrollHeight, el.offsetHeight),
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        gap: anchor ? 6 : 0,
        preferAbove: above,
        boundLeft: bounds ? Math.max(0, bounds.left) + 8 : undefined,
        boundRight: bounds ? Math.min(window.innerWidth, bounds.right - scrollBar) - 8 : undefined,
      })
      setPos(prev =>
        prev && prev.top === place.top && prev.left === place.left
          && prev.maxHeight === place.maxHeight && prev.maxWidth === place.maxWidth
          ? prev
          : { top: place.top, left: place.left, maxHeight: place.maxHeight, maxWidth: place.maxWidth })
    }
    measure()
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    if (anchor) {
      ro?.observe(anchor)
      const bar = anchor.closest('.bbar')
      if (bar) ro?.observe(bar)
    }
    if (host) ro?.observe(host)
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [x, y, above, anchor])

  /* 浏览器拒绝 focus 隐藏元素；定位结果提交、菜单可见后才收焦点。
   * 重定位只改坐标，不把键盘用户从第二项抢回第一项。 */
  useLayoutEffect(() => {
    if (visible) ref.current?.querySelector<HTMLElement>('.ctx-item:not(:disabled)')?.focus()
  }, [visible])

  /* Esc 关菜单（共享栈——只关最顶层）。焦点在卸载时还回触发行。 */
  useLayoutEffect(() => pushEscape(onClose), [onClose])
  useLayoutEffect(() => () => {
    const el = opener.current
    if (el && document.contains(el)) el.focus()
  }, [])

  const onMenuKey = (e: React.KeyboardEvent) => {
    if (!['ArrowDown', 'ArrowUp', 'Tab', 'Enter'].includes(e.key)) return
    const el = ref.current
    if (!el) return
    const items = [...el.querySelectorAll<HTMLButtonElement>('.ctx-item:not(:disabled)')]
    if (items.length === 0) return
    e.preventDefault()
    e.stopPropagation()
    const i = items.indexOf(document.activeElement as HTMLButtonElement)
    if (e.key === 'Enter') { items[i]?.click(); return }
    const forward = e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)
    const next = forward
      ? (i < 0 ? 0 : i + 1) % items.length
      : (i <= 0 ? items.length - 1 : i - 1)
    items[next]?.focus()
  }

  return createPortal(
    <>
      {/* 右键菜单的遮罩吃左键也吃右键——在菜单外再点右键是「关掉它」，不是开新的 */}
      <div className="ctx-backdrop"
        onClick={onClose}
        onContextMenu={e => { e.preventDefault(); onClose() }} />
      <div
        ref={ref}
        className="ctx-menu"
        role="menu"
        aria-label={title ?? '事项操作'}
        onKeyDown={onMenuKey}
        style={{
          top: pos?.top ?? -9999, left: pos?.left ?? -9999, visibility: pos ? 'visible' : 'hidden',
          ...(pos?.maxHeight ? { maxHeight: pos.maxHeight } : {}),
          ...(pos?.maxWidth ? { maxWidth: pos.maxWidth } : {}),
        }}
      >
        {/* 1.4.4 B4（对标 C6）：不再在首行重复事项标题 / 菜单名，名字只进 aria-label */}
        {actions.map((a, i) => a.key === 'sep' ? (
          <div key={`sep-${i}`} className="ctx-sep" />
        ) : (
          <button
            type="button"
            key={a.key}
            role="menuitem"
            className={`ctx-item${a.danger ? ' danger' : ''}`}
            disabled={a.disabled}
            title={a.disabled ? a.disabledHint : undefined}
            onClick={() => { onClose(); a.run() }}
          >
            {a.label}
          </button>
        ))}
      </div>
    </>, document.body
  )
}
