/* 焦点圈画在外层容器上的输入框（新建行、搜索页搜索框）——返工 r2 · F2。
 *
 * 这些输入框本身不画焦点框，焦点圈画在外层容器（:focus-within）上，外扩 4px。
 * 浏览器的自动滚动只保证 <input> 自己进入视口，外框和圈的底边会留在视口外。
 * 所以拿到焦点时，把整个容器滚进来；容器的 scroll-margin（v3.css）给圈留出位置。
 * 全应用只此一处，由 App 挂到 document 上。 */

/** 焦点圈画在外层的容器 */
export const RING_BOXES = '.newl, .find-search'

/** focus 没换元素时不会再发 focusin；切页后的快捷新建也走同一处滚动。 */
export function revealFocusRing(target: Element | null): void {
  const box = target?.closest<HTMLElement>(RING_BOXES)
  if (box && typeof box.scrollIntoView === 'function') box.scrollIntoView({ block: 'nearest' })
}

/** 挂 focusin 监听，返回卸载函数 */
export function installRingReveal(doc: Document): () => void {
  const onFocusIn = (e: FocusEvent) => {
    revealFocusRing(e.target as Element | null)
  }
  doc.addEventListener('focusin', onFocusIn)
  return () => doc.removeEventListener('focusin', onFocusIn)
}
