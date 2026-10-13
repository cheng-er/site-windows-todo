import { vi } from 'vitest'
import { declared } from './css-cascade'

export const rectangle = (left: number, top: number, width: number, height: number) => new DOMRect(left, top, width, height)
export const intersects = (a: DOMRect, b: DOMRect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top

/** jsdom 只替身布局边界；定位值读取产品真实写入的 style / CSS。 */
export function mockToastGeometry() {
  const layout = {
    main: rectangle(208, 48, 816, 592), sheet: rectangle(236, 48, 760, 536),
    add: rectangle(260, 544, 712, 40), bar: rectangle(300, 580, 632, 40),
    detail: rectangle(684, 48, 340, 592), overlay: rectangle(400, 330, 400, 220),
    toastWidth: 240, toastHeight: 40,
  }
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1024)
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(640)
  const naturalHeight = (el: HTMLElement) => {
    const n = el.children.length
    return n * layout.toastHeight + Math.max(0, n - 1) * 8
  }
  const original = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.matches('.mainwrap, .maincol')) return layout.main
    if (this.matches('.sheet')) return layout.sheet
    if (this.matches('.newl')) return layout.add
    if (this.matches('.bbar')) return layout.bar
    if (this.matches('.detail-host')) return layout.detail
    if (this.matches('.popover, .ctx-menu, [role="dialog"], [role="alertdialog"], .viewer')) return layout.overlay
    if (this.matches('.toast-stack')) {
      const value = (prop: string) => this.style.getPropertyValue(prop) || declared(this, prop)
      const width = Math.min(layout.toastWidth, parseFloat(value('max-width')) || Infinity)
      const height = Math.min(naturalHeight(this), parseFloat(value('max-height')) || Infinity)
      const leftValue = value('left'), left = leftValue.endsWith('%') ? window.innerWidth * parseFloat(leftValue) / 100 : parseFloat(leftValue) || 0
      return rectangle(left - (value('transform').includes('translateX') ? width / 2 : 0),
        window.innerHeight - (parseFloat(value('bottom')) || 0) - height, width, height)
    }
    if (this.matches('.toast')) return rectangle(0, 0, layout.toastWidth, layout.toastHeight)
    return original.call(this)
  })
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.matches('.toast-stack') ? naturalHeight(this) : 0
  })
  return layout
}
