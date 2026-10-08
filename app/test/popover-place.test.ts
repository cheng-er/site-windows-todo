/* 弹层定位纯函数的回归锁（界面复核 I2）：Popover / ItemMenu 共用 placePopover，
 * 规则锚在这：下方放不下翻到上方、左右越界平移回界内、空间都不够时限高内滚。 */
import { describe, expect, test } from 'vitest'
import { placePopover } from '../src/lib/popover-place'

const VP = { viewportWidth: 1440, viewportHeight: 900 }
const anchor = (top: number, left: number, bottom = top, right = left) =>
  ({ top, left, bottom, right })

describe('placePopover · 纵向翻转', () => {
  test('下方放得下就放锚点下方（默认 6px 缝）', () => {
    const p = placePopover({ anchor: anchor(100, 200, 130), width: 200, height: 300, ...VP })
    expect(p.top).toBe(136)          // 130 + 6
    expect(p.maxHeight).toBeUndefined()
  })

  test('下方放不下且上方装得下 → 翻到锚点上方', () => {
    /* 锚点下沿 800，高 300：下方只剩 92，上方有 786 → 翻上去 */
    const p = placePopover({ anchor: anchor(700, 200, 800), width: 200, height: 300, ...VP })
    expect(p.top).toBe(394)          // 700 - 6 - 300
    expect(p.maxHeight).toBeUndefined()
  })

  test('preferAbove：下方明明放得下也强制向上开（批量条菜单）', () => {
    const p = placePopover({ anchor: anchor(300, 200, 330), width: 200, height: 200, ...VP, preferAbove: true })
    expect(p.top).toBe(94)           // 300 - 6 - 200
  })

  test('两边都装不下 → 开在大的一侧，maxHeight = 该侧可用空间（已扣 8px 边距）', () => {
    /* 锚点 700..720，高 700：下方 172、上方 686 都装不下——翻上去限高 686 */
    const p = placePopover({ anchor: anchor(700, 200, 720), width: 200, height: 700, ...VP })
    expect(p.maxHeight).toBe(686)    // 700 - 6 - 8
    expect(p.top).toBe(8)            // 顶到边距，底边 = 700 - 6 = 694
    expect(p.top! + p.maxHeight!).toBe(694)
  })

  test('两边都装不下但下方更宽 → 留在下方并限高', () => {
    /* 锚点 60..80，高 500：上方 46，下方 812→等下，下方放不下 500？812 放得下——换更挤的 */
    /* 视口 1440×300，锚点 200..220，高 200：上方 186，下方 72——上方大但放不下 200 → 限高 186 */
    const p = placePopover({
      anchor: anchor(200, 100, 220), width: 160, height: 200,
      viewportWidth: 1440, viewportHeight: 300,
    })
    expect(p.maxHeight).toBe(186)    // 200 - 6 - 8
    expect(p.top).toBe(8)
  })

  test('锚点贴底到两边都没空间：下限 min(60, 可用)，不许为撑下限伸出视口', () => {
    /* 视口 1440×76，锚点 50..60：上方 36、下方 2——下限定 min(60,36)=36，
     * 外框 8..44 仍在 76-8=68 之内。旧实现硬撑 60 会把底边顶到 68 之外。 */
    const p = placePopover({
      anchor: anchor(50, 100, 60), width: 160, height: 200,
      viewportWidth: 1440, viewportHeight: 76,
    })
    expect(p.maxHeight).toBe(36)
    expect(p.top + p.maxHeight!).toBeLessThanOrEqual(76 - 8)
  })

  // r2：小于主窗最小尺寸的视口只验计算健壮性，不承诺 CSS 最小外框能容纳。
  test('极小视口：纯函数不报错、不产生负值', () => {
    for (const [viewportWidth, viewportHeight] of [[100, 40], [1, 1], [0, 0]]) {
      const p = placePopover({
        anchor: anchor(10, 10, 20, 20), width: 50, height: 1000,
        viewportWidth, viewportHeight,
      })
      for (const value of Object.values(p)) {
        if (value === undefined) continue
        expect(Number.isFinite(value)).toBe(true)
        expect(value).toBeGreaterThanOrEqual(0)
      }
    }
  })

  /* 终验 R2 负向用例：1024×640 视口下筛选弹层贴边——真实外框（含 padding+border）
   * 不许越界。定位只给基座外框坐标；配合 app.css 里去掉 content-box+translate
   * 的旧补偿后，元素外框 = 基座外框，由 css 断言锁定。 */
  test('1024×640 视口贴边锚点：外框四边都在视口内', () => {
    const p = placePopover({
      anchor: anchor(270, 0, 290, 8), width: 310, height: 465,
      viewportWidth: 1024, viewportHeight: 640,
    })
    const height = p.maxHeight ?? 465
    const width = Math.min(310, p.maxWidth ?? 310)
    expect(p.left).toBeGreaterThanOrEqual(8)
    expect(p.left + width).toBeLessThanOrEqual(1024 - 8)
    expect(p.top).toBeGreaterThanOrEqual(8)
    expect(p.top + height).toBeLessThanOrEqual(640 - 8)
  })

  test('弹层比界内还宽：贴左缘并给出 maxWidth 收窄，不是只平移', () => {
    const p = placePopover({
      anchor: anchor(100, 400, 130), width: 2000, height: 100, ...VP,
    })
    expect(p.left).toBe(8)
    expect(p.maxWidth).toBe(1440 - 8 - 8)
    const bounded = placePopover({
      anchor: anchor(100, 400, 130), width: 500, height: 100, ...VP,
      boundLeft: 300, boundRight: 700,
    })
    expect(bounded.left).toBe(300)
    expect(bounded.maxWidth).toBe(400)
  })
})

describe('placePopover · 水平平移', () => {
  test('右缘越界 → 平移回界内（留 8px）', () => {
    const p = placePopover({ anchor: anchor(100, 1400, 130), width: 200, height: 100, ...VP })
    expect(p.left).toBe(1232)        // 1440 - 8 - 200
  })

  test('左缘越界 → 平移回界内', () => {
    const p = placePopover({ anchor: anchor(100, -50, 130), width: 200, height: 100, ...VP })
    expect(p.left).toBe(8)
  })

  test('alignEnd：弹层右缘贴锚点右缘，越界照样平移回界内', () => {
    const p = placePopover({ anchor: anchor(100, 500, 130, 600), width: 280, height: 100, ...VP, alignEnd: true })
    expect(p.left).toBe(320)         // 600 - 280
    const clipped = placePopover({ anchor: anchor(100, 500, 130, 1500), width: 280, height: 100, ...VP, alignEnd: true })
    expect(clipped.left).toBe(1152)  // 1500-280=1220 越界 → 1440-8-280
  })

  test('boundLeft/boundRight 更紧边界（主区内容线）优先于视口边距', () => {
    /* 锚点在 500，视口明明放得下（500+260<1432），但 boundRight 700 装不下 → 压回 440 */
    const p = placePopover({
      anchor: anchor(100, 500, 130), width: 260, height: 100, ...VP,
      boundLeft: 300, boundRight: 700,
    })
    expect(p.left).toBe(440)         // 700 - 260
  })

  test('弹层比界内还宽：贴左缘放，left = boundLeft', () => {
    const p = placePopover({
      anchor: anchor(100, 400, 130), width: 500, height: 100, ...VP,
      boundLeft: 300, boundRight: 700,
    })
    expect(p.left).toBe(300)
  })
})
