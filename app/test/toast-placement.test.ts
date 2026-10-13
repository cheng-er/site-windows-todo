import { expect, test } from 'vitest'
import { placeToasts, type ToastBox } from '../src/lib/toast-place'

const box = (left: number, top: number, width: number, height: number): ToastBox =>
  ({ left, top, right: left + width, bottom: top + height })
const overlaps = (a: ToastBox, b: ToastBox) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
const setup = () => ({
  viewportWidth: 1440, viewportHeight: 900,
  main: box(208, 48, 1232, 852), sheet: box(444, 48, 760, 796),
  width: 160, height: 40, add: box(464, 804, 720, 40), obstacles: [] as ToastBox[],
})
const rect = (p: NonNullable<ReturnType<typeof placeToasts>>, width: number) => box(p.left, p.top, width, p.height)

test('R2: 宽窗口在内容列右侧，距主区右/底各 16，两侧留白且矩形不交', () => {
  const input = setup(), placed = placeToasts(input)!
  expect(placed.mode).toBe('side')
  const r = rect(placed, input.width)
  expect(input.main.right - r.right).toBe(16)
  expect(input.main.bottom - r.bottom).toBe(16)
  expect(r.left - input.sheet.right).toBeGreaterThanOrEqual(16)
  expect(overlaps(r, input.sheet)).toBe(false)
  expect(overlaps(r, input.add)).toBe(false)
})

test('R2: AI 实际宽度放不下右侧空白就转添加框上方，不按窗口断点猜', () => {
  const input = { ...setup(), width: 360, height: 66 }, placed = placeToasts(input)!
  const r = rect(placed, input.width)
  expect(placed.mode).toBe('above')
  expect(input.add.top - r.bottom).toBe(8)
  expect(overlaps(r, input.add)).toBe(false)
})

test('R2: 实测宽度加两侧各 16px 恰好可容纳时用右侧，多 1px 就回添加框上方', () => {
  const input = { ...setup(), width: 204 }
  const placed = placeToasts(input)!
  expect(placed.mode).toBe('side')
  expect(placed.left - input.sheet.right).toBe(16)
  expect(overlaps(rect(placed, input.width), input.sheet)).toBe(false)
  const wider = { ...input, width: 205 }, above = placeToasts(wider)!
  expect(above.mode).toBe('above')
  expect(overlaps(rect(above, wider.width), input.add)).toBe(false)
})

test.each([600, 544])('R2: 1024×640 窄窗添加框实际上沿 %i，滚动中间/到底均不相交', top => {
  const input = { ...setup(), viewportWidth: 1024, viewportHeight: 640,
    main: box(208, 48, 816, 592), sheet: box(236, 48, 760, 536), add: box(260, top, 712, 40) }
  const r = rect(placeToasts(input)!, input.width)
  expect(r.bottom).toBe(top - 8)
  expect(overlaps(r, input.add)).toBe(false)
})

test('R2: 多选底栏与添加框同时避让，底栏较高时也按实际边界', () => {
  const bar = box(300, 780, 800, 80)
  const input = { ...setup(), width: 360, obstacles: [bar] }
  const r = rect(placeToasts(input)!, input.width)
  expect(overlaps(r, input.add)).toBe(false)
  expect(overlaps(r, bar)).toBe(false)
  expect(r.bottom).toBe(bar.top - 8)
})

test.each(['inline', 'drawer'])('R2: %s 详情的整个矩形都不能被提示压住', mode => {
  const panel = box(1100, 0, 340, 900)
  const input = { ...setup(), width: 260, obstacles: [panel],
    ...(mode === 'inline' ? { main: box(208, 48, 892, 852), sheet: box(274, 48, 760, 796) } : {}) }
  const r = rect(placeToasts(input)!, input.width)
  expect(overlaps(r, panel)).toBe(false)
  expect(overlaps(r, input.add)).toBe(false)
})

test('R2: 多条提示按整体实测高度向上堆叠，不与内容列或底栏相交', () => {
  const input = { ...setup(), height: 184, obstacles: [box(480, 840, 760, 40)] }
  const placed = placeToasts(input)!, r = rect(placed, input.width)
  expect(placed.mode).toBe('side')
  expect(r.bottom).toBe(884)
  expect(r.top).toBe(700)
  expect(overlaps(r, input.sheet)).toBe(false)
  expect(overlaps(r, input.obstacles[0])).toBe(false)
})

test.each([undefined, box(440, 950, 740, 40), box(440, -40, 740, 40)])('R2: 添加框缺失/完全离开可视区时底 20 居中', add => {
  const input = { ...setup(), width: 360, add }
  const r = rect(placeToasts(input)!, input.width)
  expect(r.bottom).toBe(880)
  expect(r.left + input.width / 2).toBe((input.main.left + input.main.right) / 2)
})

test('R2: 已打开弹层挡住首选位置时避让弹层、添加框和底栏', () => {
  const popover = box(620, 620, 340, 200), bar = box(460, 840, 720, 40)
  const input = { ...setup(), width: 360, height: 120, obstacles: [popover, bar] }
  const r = rect(placeToasts(input)!, input.width)
  for (const obstacle of [popover, bar, input.add]) expect(overlaps(r, obstacle)).toBe(false)
  expect(r.left).toBeGreaterThanOrEqual(input.main.left)
  expect(r.top).toBeGreaterThanOrEqual(input.main.top)
})

test('R2: 网格页内容宽 1120 按真实边界计算，不侵占内容列', () => {
  const input = { ...setup(), sheet: box(264, 48, 1120, 796) }
  expect(placeToasts(input)!.mode).toBe('above')
})

test('R2: 提示总高超可用空间时限高，仍避开添加框且不越顶', () => {
  const input = { ...setup(), width: 360, height: 1200 }, placed = placeToasts(input)!
  const r = rect(placed, input.width)
  expect(placed.height).toBeLessThan(input.height)
  expect(r.top).toBeGreaterThanOrEqual(input.main.top)
  expect(overlaps(r, input.add)).toBe(false)
})

test('R2: 弹层占满主区时没有合法矩形，不让提示压在弹层上', () => {
  const input = setup()
  expect(placeToasts({ ...input, obstacles: [input.main] })).toBeNull()
})
