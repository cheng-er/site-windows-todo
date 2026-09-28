import { useLayoutEffect, useRef, useState } from 'react'
import { pushEscape } from '../lib/esc-stack'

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
 *  关掉后焦点还给触发它的那一行——键盘用户不该被扔回 body。 */
export function ItemMenu({
  x, y, title, actions, onClose,
}: {
  x: number
  y: number
  title?: string
  actions: MenuAction[]
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)

  useLayoutEffect(() => {
    opener.current = document.activeElement as HTMLElement | null
    const el = ref.current
    if (!el) return
    const left = Math.max(8, Math.min(x, window.innerWidth - el.offsetWidth - 8))
    const top = Math.max(8, Math.min(y, window.innerHeight - el.offsetHeight - 8))
    setPos({ top, left })
    el.querySelector<HTMLElement>('.ctx-item:not(:disabled)')?.focus()
  }, [x, y])

  /* Esc 关菜单（共享栈——只关最顶层）。焦点在卸载时还回触发行。 */
  useLayoutEffect(() => pushEscape(onClose), [onClose])
  useLayoutEffect(() => () => {
    const el = opener.current
    if (el && document.contains(el)) el.focus()
  }, [])

  const onMenuKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const el = ref.current
    if (!el) return
    const items = [...el.querySelectorAll<HTMLElement>('.ctx-item:not(:disabled)')]
    if (items.length === 0) return
    const i = items.indexOf(document.activeElement as HTMLElement)
    const next = e.key === 'ArrowDown'
      ? (i < 0 ? 0 : i + 1) % items.length
      : (i <= 0 ? items.length - 1 : i - 1)
    items[next]?.focus()
  }

  return (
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
        style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, visibility: pos ? 'visible' : 'hidden' }}
      >
        {title && <div className="ctx-title">{title}</div>}
        {actions.map((a, i) => a.key === 'sep' ? (
          <div key={`sep-${i}`} className="ctx-sep" />
        ) : (
          <button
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
    </>
  )
}
