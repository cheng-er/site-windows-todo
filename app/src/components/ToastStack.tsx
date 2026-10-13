import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { placeToasts } from '../lib/toast-place'

const OBSTACLES = '.newl, .bbar, .detail-host, .popover, .ctx-menu, [role="dialog"], [role="alertdialog"], .viewer, .ai-rail'
const setStyle = (el: HTMLElement, key: string, value: string) => {
  if (el.style.getPropertyValue(key) !== value) el.style.setProperty(key, value)
}

/** 只负责主窗提示条几何；文字、撤销和存活时间仍由 App 管理。 */
export function ToastStack({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const measureRef = useRef(() => {})
  useLayoutEffect(() => {
    const stack = ref.current!
    const root = stack.closest('.app') ?? document.body
    const obstacleRoot = document.body
    const reserved = new Set<HTMLElement>()
    const observed = new Set<Element>()
    let frame = 0
    const schedule = () => {
      if (stack.childElementCount && !frame) frame = requestAnimationFrame(() => { frame = 0; measure() })
    }
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
    const clearReservations = (keep?: HTMLElement) => {
      for (const el of reserved) if (el !== keep) {
        el.style.removeProperty('--toast-clearance')
        reserved.delete(el)
      }
    }
    const measure = () => {
      if (!stack.childElementCount) {
        clearReservations(); ro?.disconnect(); observed.clear()
        return
      }
      const mainEl = root.querySelector<HTMLElement>('.mainwrap')
      const sheetEl = mainEl?.querySelector<HTMLElement>('.sheet')
      if (!mainEl || !sheetEl) { clearReservations(); return }
      const elements = [...obstacleRoot.querySelectorAll<HTMLElement>(OBSTACLES)]
      const targets = new Set<Element>([stack, mainEl, sheetEl, ...elements])
      for (const el of observed) if (!targets.has(el)) { ro?.unobserve(el); observed.delete(el) }
      for (const el of targets) if (!observed.has(el)) { ro?.observe(el); observed.add(el) }
      const mainRect = mainEl.getBoundingClientRect(), sheet = sheetEl.getBoundingClientRect()
      if (!mainRect.width) return
      const scrollbar = Math.max(0, mainEl.offsetWidth - mainEl.clientWidth)
      const main = { left: mainRect.left, top: mainRect.top, right: mainRect.right - scrollbar, bottom: mainRect.bottom }
      setStyle(stack, 'max-width', `${Math.max(0, Math.min(window.innerWidth, main.right) - Math.max(0, main.left) - 32)}px`)
      const size = stack.getBoundingClientRect()
      if (!size.width || !size.height) return
      const visible = elements.map(el => ({ el, rect: el.getBoundingClientRect() }))
        .filter(({ el, rect }) => rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== 'hidden')
      const add = visible.find(({ el, rect }) => el.matches('.newl') && sheetEl.contains(el)
        && rect.bottom > main.top && rect.top < main.bottom && rect.right > main.left && rect.left < main.right)
      const pos = placeToasts({
        viewportWidth: window.innerWidth, viewportHeight: window.innerHeight,
        main, sheet, add: add?.rect, width: size.width, height: Math.max(stack.scrollHeight, size.height),
        obstacles: visible.filter(({ el }) => el !== add?.el).map(({ rect }) => rect),
      })
      setStyle(stack, 'visibility', pos ? 'visible' : 'hidden')
      if (!pos) { clearReservations(); return }
      setStyle(stack, 'left', `${pos.left}px`)
      setStyle(stack, 'bottom', `${window.innerHeight - pos.top - pos.height}px`)
      setStyle(stack, 'max-height', `${pos.height}px`)
      setStyle(stack, 'overflow-y', pos.height < stack.scrollHeight ? 'auto' : 'visible')
      setStyle(stack, 'align-items', pos.mode === 'side' ? 'flex-end' : 'center')
      // 添加框在正常文档流中时，给最后一行与提示之间留出空间；sticky 时仍跟随实际上沿。
      const reserve = pos.mode === 'above' ? add?.el : undefined
      clearReservations(reserve)
      if (reserve) {
        reserved.add(reserve)
        setStyle(reserve, '--toast-clearance', `${Math.max(0, add!.rect.top - pos.top)}px`)
      }
    }
    measureRef.current = measure
    measure()
    // 布局锚点留在当前 app；障碍物与监听覆盖 body 下的 portal 菜单。
    const mo = new MutationObserver(records => {
      if (records.some(r => !stack.contains(r.target))) schedule()
    })
    mo.observe(obstacleRoot, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] })
    const onMotionEnd = (event: Event) => { if (!stack.contains(event.target as Node)) schedule() }
    window.addEventListener('resize', schedule)
    document.addEventListener('scroll', schedule, true)
    obstacleRoot.addEventListener('animationend', onMotionEnd)
    obstacleRoot.addEventListener('transitionend', onMotionEnd)
    return () => {
      cancelAnimationFrame(frame)
      ro?.disconnect(); mo.disconnect()
      window.removeEventListener('resize', schedule)
      document.removeEventListener('scroll', schedule, true)
      obstacleRoot.removeEventListener('animationend', onMotionEnd)
      obstacleRoot.removeEventListener('transitionend', onMotionEnd)
      clearReservations()
    }
  }, [])
  useLayoutEffect(() => { measureRef.current() }, [children])
  return <div ref={ref} className="toast-stack" role="status" aria-live="polite">{children}</div>
}
