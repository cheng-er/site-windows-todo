/** 主窗提示条按实际外框定位；主区/内容列由 DOM 提供，不猜窗口断点。 */
export interface ToastBox { left: number; top: number; right: number; bottom: number }
interface ToastGeometry {
  viewportWidth: number
  viewportHeight: number
  main: ToastBox
  sheet: ToastBox
  add?: ToastBox
  width: number
  height: number
  obstacles: ToastBox[]
}
export interface ToastPlacement {
  left: number
  top: number
  height: number
  mode: 'side' | 'above' | 'bottom'
}
const intersects = (a: ToastBox, b: ToastBox) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top

export function placeToasts(i: ToastGeometry): ToastPlacement | null {
  const main = {
    left: Math.max(0, i.main.left), right: Math.min(i.viewportWidth, i.main.right),
    top: Math.max(0, i.main.top), bottom: Math.min(i.viewportHeight, i.main.bottom),
  }
  const add = i.add && intersects(i.add, main) ? i.add : undefined
  const obstacles = [...i.obstacles, ...(add ? [add] : [])]
  const top = main.top + 8

  // 从首选底边向上找未被遮挡的竖向区间。多条超高时保留可滚动的最大区间。
  const fit = (lefts: number[], bottom: number, mode: ToastPlacement['mode']): ToastPlacement | null => {
    let best: ToastPlacement | null = null
    for (const left of lefts) {
      const crossed = obstacles.filter(o => left < o.right && left + i.width > o.left)
      const ends = [...new Set([bottom, ...crossed.map(o => o.top - 8)])]
        .filter(end => end <= bottom && end > top).toSorted((a, b) => b - a)
      for (const end of ends) {
        if (crossed.some(o => o.top < end && o.bottom > end)) continue
        const start = Math.max(top, ...crossed.filter(o => o.bottom <= end).map(o => o.bottom + 8))
        const height = Math.min(i.height, end - start)
        // 至少容得下一条普通提示；没有合法空间时不压在弹层上。
        if (height < Math.min(i.height, 36) || height <= 0) continue
        const placed = { left, top: end - height, height, mode }
        if (height === i.height) return placed
        if (!best || height > best.height) best = placed
      }
    }
    return best
  }

  const sideLeft = main.right - 16 - i.width
  if (sideLeft >= i.sheet.right + 16) {
    const side = fit([sideLeft], main.bottom - 16, 'side')
    if (side) return side
  }

  const lo = main.left + 16, hi = main.right - 16 - i.width
  if (hi < lo) return null
  const center = (lo + hi) / 2
  const alternatives = [lo, hi, ...obstacles.flatMap(o => [o.left - 8 - i.width, o.right + 8])]
    .filter(left => left >= lo && left <= hi).toSorted((a, b) => Math.abs(a - center) - Math.abs(b - center))
  return fit([center, ...alternatives], add ? add.top - 8 : main.bottom - 20, add ? 'above' : 'bottom')
}
