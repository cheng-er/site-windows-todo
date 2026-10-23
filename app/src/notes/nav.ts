/* 笔记导航事件（1.7 第三波）：任何组件请求「打开某篇笔记」，由笔记界面线在 App 里订阅并切页。
 * 事件只携带笔记 ID，不携带内容；未订阅时调用无副作用。 */

const EVENT = 'shanji:open-note'

export function openNote(noteId: string): void {
  window.dispatchEvent(new CustomEvent<string>(EVENT, { detail: noteId }))
}

/** 订阅打开笔记请求；返回退订函数（组件卸载时必须调用）。 */
export function onOpenNote(handler: (noteId: string) => void): () => void {
  const listener = (event: Event) => {
    const id = (event as CustomEvent<unknown>).detail
    if (typeof id === 'string' && id) handler(id)
  }
  window.addEventListener(EVENT, listener)
  return () => window.removeEventListener(EVENT, listener)
}
