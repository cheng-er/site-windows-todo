/* 共用一个观察器，只让可见及临近视口的行读取子节点宽度。
 * DOM 与 tabindex 全保留，滚动/键盘把行带进视口时正常补量。 */
const listeners = new Map<Element, (visible: boolean) => void>()
let observer: IntersectionObserver | null = null

export function observeRowVisibility(row: Element, onVisible: (visible: boolean) => void): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    onVisible(true)
    return () => {}
  }
  observer ??= new IntersectionObserver(entries => {
    for (const entry of entries) listeners.get(entry.target)?.(entry.isIntersecting)
  }, { rootMargin: '120px' })
  listeners.set(row, onVisible)
  observer.observe(row)
  return () => {
    observer?.unobserve(row)
    listeners.delete(row)
    if (!listeners.size) { observer?.disconnect(); observer = null }
  }
}
