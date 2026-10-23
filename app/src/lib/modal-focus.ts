import { useLayoutEffect, type RefObject } from 'react'

type Layer = { dialog: HTMLElement; opener: HTMLElement | null; lastFocus: HTMLElement | null }
type Scope = {
  layers: Layer[]
  inert: Map<HTMLElement, string | null>
  observer: MutationObserver
  onKey: (event: KeyboardEvent) => void
  onFocus: (event: FocusEvent) => void
}
const scopes = new WeakMap<Document, Scope>()
const TABBABLE = 'button, input, select, textarea, a[href], area[href], summary, iframe, [tabindex], [contenteditable="true"]'

function available(el: HTMLElement): boolean {
  if (el.matches(':disabled') || el.closest('[inert], [hidden], [aria-hidden="true"]')) return false
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    const style = getComputedStyle(node)
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false
  }
  return true
}

function tabStops(dialog: HTMLElement): HTMLElement[] {
  return [...dialog.querySelectorAll<HTMLElement>(TABBABLE)]
    .filter(el => el.tabIndex >= 0 && available(el))
    .sort((a, b) => (a.tabIndex || Infinity) - (b.tabIndex || Infinity))
}

function restoreInert(scope: Scope): void {
  for (const [el, original] of scope.inert) {
    if (original === null) el.removeAttribute('inert')
    else el.setAttribute('inert', original)
  }
  scope.inert.clear()
}

/** 沿弹窗到 body 的分支，隔离每层的兄弟；不把包含弹窗的根节点 inert。 */
function isolate(scope: Scope): void {
  restoreInert(scope)
  const top = scope.layers.at(-1)
  if (!top) return
  for (let node = top.dialog; node.parentElement; node = node.parentElement) {
    for (const sibling of [...node.parentElement.children]) {
      if (sibling === node || !(sibling instanceof HTMLElement)) continue
      scope.inert.set(sibling, sibling.getAttribute('inert'))
      sibling.setAttribute('inert', '')
    }
    if (node.parentElement === top.dialog.ownerDocument.body) break
  }
}

function createScope(doc: Document): Scope {
  const scope: Scope = {
    layers: [], inert: new Map(), observer: new MutationObserver(() => isolate(scope)),
    onKey: event => {
      const top = scope.layers.at(-1)
      if (!top || event.key !== 'Tab') return
      const stops = tabStops(top.dialog)
      const current = stops.indexOf(doc.activeElement as HTMLElement)
      const next = event.shiftKey
        ? stops[(current <= 0 ? stops.length : current) - 1]
        : stops[(current + 1) % stops.length]
      event.preventDefault()
      event.stopPropagation()
      ;(next ?? top.dialog).focus()
    },
    onFocus: event => {
      const top = scope.layers.at(-1)
      if (!top) return
      const target = event.target as HTMLElement
      if (top.dialog.contains(target)) { top.lastFocus = target; return }
      const last = top.lastFocus
      ;(last?.isConnected && available(last) ? last : tabStops(top.dialog)[0] ?? top.dialog).focus()
    },
  }
  doc.addEventListener('keydown', scope.onKey, true)
  doc.addEventListener('focusin', scope.onFocus, true)
  scope.observer.observe(doc.body, { childList: true, subtree: true })
  scopes.set(doc, scope)
  return scope
}

/** 模态焦点生命周期；只管 Tab/inert/归还，Esc 继续由 esc-stack 管。
 * 打开动作会禁用触发按钮时，调用方应在点击事件中保存并传入 restoreTarget。 */
export function useModalFocus(
  ref: RefObject<HTMLElement | null>, initial?: RefObject<HTMLElement | null>, restoreTarget?: HTMLElement | null,
): void {
  useLayoutEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    const doc = dialog.ownerDocument
    const scope = scopes.get(doc) ?? createScope(doc)
    const layer: Layer = { dialog, opener: restoreTarget ?? doc.activeElement as HTMLElement | null, lastFocus: null }
    scope.layers.push(layer)
    isolate(scope)
    ;(initial?.current ?? tabStops(dialog)[0] ?? dialog).focus()
    return () => {
      const wasTop = scope.layers.at(-1) === layer
      scope.layers = scope.layers.filter(entry => entry !== layer)
      isolate(scope)
      if (!scope.layers.length) {
        scope.observer.disconnect()
        doc.removeEventListener('keydown', scope.onKey, true)
        doc.removeEventListener('focusin', scope.onFocus, true)
        scopes.delete(doc)
      }
      if (wasTop && layer.opener?.isConnected && available(layer.opener)) layer.opener.focus()
    }
  }, [ref, initial, restoreTarget])
}
