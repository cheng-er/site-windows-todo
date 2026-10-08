/* 弹层定位的纯函数（界面复核 I2）：Popover 与 ItemMenu 共用这一份，
 * 不许再各自实现一套再各自漂移。
 *
 * 规则（写死，测试锚在 popover-place.test.ts）：
 *   · 下方放得下就放锚点下方；preferAbove 例外——强制向上开；
 *   · 下方放不下且上方更宽 → 翻到锚点上方；
 *   · 两边都装不下 → 开在大的一侧，最大高度 = 该侧可用空间
 *     （可用空间本身已扣掉 8px 视口边距），超出的内容在弹层内部滚；
 *   · 水平方向越出视口（或调用方给的更紧边界）→ 平移回界内。 */

export interface AnchorBox { top: number; right: number; bottom: number; left: number }

export interface PlaceInput {
  /** 锚点框；点状锚点（右键）传 top === bottom 的那点 */
  anchor: AnchorBox
  /** 弹层宽——min-width 等样式生效后的实际宽 */
  width: number
  /** 内容自然高（scrollHeight，未限高） */
  height: number
  viewportWidth: number
  viewportHeight: number
  /** 与锚点之间的缝，默认 6 */
  gap?: number
  /** 视口边缘留白，默认 8 */
  edge?: number
  /** 弹层右缘对齐锚点右缘（行右侧的紧凑选择器用） */
  alignEnd?: boolean
  /** 强制向上开（底部浮条里向上的菜单） */
  preferAbove?: boolean
  /** 水平方向的更紧边界（如 .mainwrap 的内容区），已含边界自身想留的空 */
  boundLeft?: number
  boundRight?: number
}

export interface Placement {
  top: number
  left: number
  /** 需要限高才有值；undefined = 内容整个放得下 */
  maxHeight?: number
  /** 弹层比界内还宽才有值：调用方必须写成 max-width，让实际外框收进界内 */
  maxWidth?: number
}

/* 锚点贴边、上下都没多少空间时想给的下限——只是「想给」，不许为撑它把
 * 外框顶出视口：下限本身按 min(60, 可用空间) 取，可用空间不到 60 就以可用为准。 */
const MIN_HEIGHT = 60

export function placePopover(i: PlaceInput): Placement {
  const gap = i.gap ?? 6
  const edge = i.edge ?? 8
  /* 锚点整个滚出视口（或给了视口外的坐标）时，先钳回视口内再算——
   * 不然「上方空间巨大」会让弹层贴着看不见的锚点开到视口外。 */
  const anchor: AnchorBox = {
    top: Math.min(Math.max(i.anchor.top, edge), i.viewportHeight - edge),
    bottom: Math.min(Math.max(i.anchor.bottom, edge), i.viewportHeight - edge),
    left: Math.min(Math.max(i.anchor.left, edge), i.viewportWidth - edge),
    right: Math.min(Math.max(i.anchor.right, edge), i.viewportWidth - edge),
  }
  const belowTop = anchor.bottom + gap
  /* 可用空间：锚点到视口边的距离，减 8px 边距。maxHeight 不许超过它——
   * 超了弹层就伸出视口，里面滚也救不回来。 */
  const roomBelow = Math.max(0, i.viewportHeight - edge - belowTop)
  const roomAbove = Math.max(0, anchor.top - gap - edge)
  const fitsBelow = i.height <= roomBelow
  const fitsAbove = i.height <= roomAbove
  /* 下限 min(60, 可用空间)：可用空间比 60 还小时，硬撑 60 外框必然越界（R2） */
  const floor = (room: number) => Math.min(MIN_HEIGHT, room)

  let top: number
  let maxHeight: number | undefined
  if (i.preferAbove || (!fitsBelow && (fitsAbove || roomAbove >= roomBelow))) {
    if (fitsAbove) {
      top = anchor.top - gap - i.height
    } else {
      maxHeight = Math.max(floor(roomAbove), roomAbove)
      top = Math.max(edge, anchor.top - gap - maxHeight)
    }
  } else if (fitsBelow) {
    top = belowTop
  } else {
    maxHeight = Math.max(floor(roomBelow), roomBelow)
    top = Math.min(belowTop, Math.max(edge, i.viewportHeight - edge - maxHeight))
  }

  /* 水平：越界就平移回界内。弹层比界内宽时贴左缘放、并给出 maxWidth——
   * 只平移不收宽，右缘照样在界外（R2）。 */
  const lo = Math.max(edge, i.boundLeft ?? edge)
  const hi = Math.min(i.viewportWidth - edge, i.boundRight ?? i.viewportWidth - edge)
  const want = i.alignEnd ? anchor.right - i.width : anchor.left
  const tooWide = i.width > hi - lo
  const left = tooWide ? lo : Math.min(Math.max(lo, want), hi - i.width)

  return { top, left, maxHeight, ...(tooWide ? { maxWidth: Math.max(0, hi - lo) } : {}) }
}
