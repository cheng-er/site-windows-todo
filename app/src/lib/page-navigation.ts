/** 滚动视口的可见高度；列表可能撑到几万像素，不能拿列表自身高度当一屏。 */
function visibleHeight(row: HTMLElement): number {
  const view = row.ownerDocument.defaultView!
  let top = 0
  let bottom = view.innerHeight
  for (let parent = row.parentElement; parent; parent = parent.parentElement) {
    const overflow = view.getComputedStyle(parent).overflowY
    if (!/^(auto|scroll|overlay|hidden|clip)$/.test(overflow)) continue
    const rect = parent.getBoundingClientRect()
    const innerTop = rect.top + parent.clientTop
    top = Math.max(top, innerTop)
    bottom = Math.min(bottom, innerTop + parent.clientHeight)
  }
  return Math.max(0, bottom - top)
}

/** 从当前行移一屏，取行顶最接近目标纵坐标的行；等距时沿翻页方向走。
 * rows 必须是导航顺序。直接使用实际位置，照片行、分组标题和行间距都计入。
 * 只量目标附近的行，避免翻页时强制布局整个长列表。 */
export function pageRowIndex(rows: readonly HTMLElement[], current: number, direction: 1 | -1): number {
  if (rows.length === 0) return -1
  const start = Math.max(0, Math.min(rows.length - 1, current))
  const row = rows[start]!
  const target = row.getBoundingClientRect().top + direction * visibleHeight(row)
  let nearest = start
  let distance = Number.POSITIVE_INFINITY
  for (let index = start + direction; index >= 0 && index < rows.length; index += direction) {
    const top = rows[index]!.getBoundingClientRect().top
    const delta = Math.abs(top - target)
    if (delta <= distance) { nearest = index; distance = delta }
    if (direction * (top - target) >= 0) break
  }
  return nearest
}
