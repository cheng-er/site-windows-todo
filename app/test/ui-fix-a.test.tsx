/* 前端显示修复 · A 级 7 条（3-1、10-1、12-1、12-2、12-5、13-1、15-1）的回归锁。
 * 层叠的做法见 css-cascade.ts；定位、尺寸这类要真实布局才能看的，另有实机截图（docs/history/p1/display-fixes/前端显示修复-交付说明.md（历史证据出处））。 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import type { Item } from '../src/types'
import { CompletionButton } from '../src/components/CompletionButton'
import { ItemRow } from '../src/components/ItemRow'
import { BatchBar } from '../src/components/BatchBar'
import { setToday } from '../src/lib/date'
import { cs, cssSource, injectAppCss } from './css-cascade'

let removeCss: () => void
/* 业务日钉死，不跟真实日期走 */
beforeAll(() => { removeCss = injectAppCss(); setToday('2026-09-29') })
afterAll(() => { removeCss(); setToday(null) })

const baseItem: Item = {
  id: 'ui-fix-1',
  type: 'SITE_ISSUE',
  status: 'OPEN',
  text: '行尾小标很多的一条问题',
  businessDate: '2026-09-29',
  createdBy: 'pc',
  createdAtMs: 1,
  updatedAtMs: 1,
  statusUpdatedAtMs: 1,
  photos: [],
  tags: ['一号楼', '二号楼', '三号楼', '四号楼', '五号楼', '六号楼', '七号楼'],
  timeline: [],
}

const noop = () => {}
const renderRow = (item: Item) => render(
  <div className="sheet">
    <ItemRow item={item} view="all" selected={false} pending={false} selecting={false}
      checked={false} focusable onSelect={noop} onNavigate={noop} onToggle={noop}
      onCheck={noop} onCheckRange={noop} onEnterMulti={noop} onMenu={noop}
      onFocusRow={noop} onOpenPhoto={noop} />
  </div>,
)

describe('3-1 勾选框的对勾是线条，不是默认黑色填充', () => {
  const svgOf = (container: HTMLElement) => container.querySelector('.row-box svg')!

  test('列表行：没勾、做完两种状态，对勾都是 fill:none + currentColor 描边 2.4', () => {
    for (const status of ['OPEN', 'DONE'] as const) {
      const { container, unmount } = renderRow({ ...baseItem, status })
      const box = container.querySelector('.row-box')!
      const svg = svgOf(container)
      expect(cs(svg).fill).toBe('none')
      expect(cs(svg).stroke.toLowerCase()).toBe('currentcolor')
      expect(cs(svg).strokeWidth).toBe('2.4')
      /* 做完：墨色底 + --btnfg 颜色的勾；没勾：--ink2 */
      if (status === 'DONE') {
        expect(box).toHaveClass('is-done')
        expect(cs(box).color).toBe('var(--btnfg)')
        expect(cs(box).backgroundColor).toBe('var(--btn)')
        expect(cs(svg).opacity).toBe('1')
      } else {
        expect(cs(box).color).toBe('var(--ink2)')
        expect(cs(svg).opacity).toBe('0')
      }
      unmount()
    }
  })

  test('详情标题前的勾选框走同一套规则，只另设尺寸', () => {
    const { container } = render(
      <div className="detail-host drawer"><div className="detail-title">
        <CompletionButton done onToggle={noop} />
      </div></div>,
    )
    const box = container.querySelector('.row-box')!
    const svg = box.querySelector('svg')!
    expect(cs(svg).fill).toBe('none')
    expect(cs(svg).stroke.toLowerCase()).toBe('currentcolor')
    expect(cs(svg).strokeWidth).toBe('2.4')
    expect(cs(box).color).toBe('var(--btnfg)')
    expect(cs(box).width).toBe('18px')
    /* 同一种样式只写一处：详情不再各写一份 hover/is-done */
    expect(cssSource('v3.css')).not.toMatch(/\.detail-title \.row-box[^{]*(:hover|\.is-done)/)
  })
})

describe('10-1 完成动效挂在方框上', () => {
  test('点下「标记完成」：绿色确认 + 弹一下 + 勾线生长；点「撤销」：回弹', () => {
    vi.useFakeTimers()
    try {
      const { unmount } = render(<div className="sheet"><CompletionButton done={false} onToggle={noop} /></div>)
      const box = screen.getByRole('button', { name: '标记完成' })
      fireEvent.click(box)
      expect(box).toHaveClass('motion-success', 'motion-committing')
      expect(cs(box).backgroundColor).toBe('var(--ok)')
      expect(cs(box).borderColor).toBe('var(--ok)')
      expect(cs(box).animationName).toMatch(/^completion-pop\b/)
      const svg = box.querySelector('svg')!
      expect(cs(svg).opacity).toBe('1')
      const path = svg.querySelector('path')!
      expect(cs(path).strokeDasharray).toBe('20')
      expect(cs(path).animationName).toMatch(/^completion-draw\b/)
      act(() => { vi.runAllTimers() })
      unmount()

      render(<div className="sheet"><CompletionButton done onToggle={noop} /></div>)
      /* 默认叫法「完成」（待办）；问题说「闭环」，见修复单 6-4 */
      const doneBox = screen.getByRole('button', { name: '撤销完成' })
      fireEvent.click(doneBox)
      expect(doneBox).toHaveClass('motion-reopening')
      expect(cs(doneBox).animationName).toMatch(/^completion-reopen\b/)
      expect(cs(doneBox.querySelector('svg')!).animationName).toMatch(/^completion-check-out\b/)
      act(() => { vi.runAllTimers() })
    } finally {
      vi.useRealTimers()
    }
  })

  test('减少动态时方框的动效也一并关掉', () => {
    /* 这个收口在最后加载的 v3.css 末尾，才压得过 v3 里的动画规则 */
    const app = cssSource('v3.css')
    const media = app.slice(app.indexOf('@media (prefers-reduced-motion: reduce)'))
    const block = media.slice(0, media.indexOf('}') + 1)
    for (const sel of ['.row-box.motion-committing', '.row-box.motion-committing svg path',
      '.row-box.motion-reopening', '.row-box.motion-reopening svg']) {
      expect(block).toContain(sel)
    }
    expect(block).toMatch(/animation:\s*none/)
  })
})

describe('12 滚动：主区随内容长高、详情不跟列表滚走、侧栏收折不滚走', () => {
  test('12-1 主区是唯一竖滚容器；v4 去纸页后 .sheet 无阴影', () => {
    const { container } = render(<div className="maincol"><div className="mainwrap"><div className="sheet" /></div></div>)
    expect(cs(container.querySelector('.mainwrap')!).overflowY).toBe('auto')
    /* 纸页（底板 + 阴影）撤掉：.sheet 裸块不带 box-shadow（注意别误伤 .sheet .xxx 行内规则） */
    expect(cssSource('v3.css')).not.toMatch(/\.sheet\s*\{[^}]*box-shadow/)
  })

  test('12-2 详情不进滚动容器：停靠时是 .work 里 .maincol 的右兄弟，天然不跟列表滚走', () => {
    /* v4 §5.4：sticky 吸顶的旧做法作废——详情在滚动容器外，flex 排开 */
    const { container } = render(<div className="work"><div className="maincol" /><div className="detail-host inline" /></div>)
    const host = container.querySelector('.detail-host')!
    expect(cs(host).display).toBe('flex')
    expect(cs(host).width).toBe('var(--detail-w)')
    /* flex: none 展开成 0 0 auto——锁的就是不收不伸 */
    expect(cs(host).flexGrow).toBe('0')
    expect(cs(host).flexShrink).toBe('0')
    expect(cs(host).borderLeft).toContain('var(--rule)')
    /* 抽屉形态：绝对定位从标题栏带下沿起贴右缘 */
    const { container: c2 } = render(<div className="work"><div className="detail-host drawer" /></div>)
    const d = c2.querySelector('.detail-host')!
    expect(cs(d).position).toBe('absolute')
    expect(cs(d).top).toBe('var(--tb-h)')
  })

  test('12-5 侧栏收起钮钉在 .side-tb 里（flex:none），不跟上下文段滚走', () => {
    const { container } = render(
      <nav className="side"><div className="side-tb">
        <button type="button" className="ib" aria-label="展开侧栏" />
      </div><div className="side-ctx" /></nav>,
    )
    const tb = container.querySelector('.side-tb')!
    expect(cs(tb).flexGrow).toBe('0')
    expect(cs(tb).flexShrink).toBe('0')
    /* 滚动的是 .side-ctx，不是整条侧栏 */
    expect(cs(container.querySelector('.side-ctx')!).overflowY).toBe('auto')
  })
})

describe('13-1 行尾文字：按顺序露出、放不下从后往前丢（1.4.4 B3：小标改成一段提示灰文字），和四象限同一个函数', () => {
  /* jsdom 没有布局：只替身几何读数（行宽、每段文字宽、标题自然宽），其余走真实组件 */
  const layout = (rowW: number, segW: (el: HTMLElement) => number, titleW = 120) => {
    const ow = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!.get!
    const cw = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth')!.get!
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.matches('.row-meta .ms')) return segW(this)
      if (this.matches('.row-title')) return titleW
      if (this.matches('.row-box')) return 17
      return ow.call(this) as number
    })
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) {
      return this.matches('.row-line') ? rowW : cw.call(this) as number
    })
  }
  afterEach(() => { vi.restoreAllMocks() })
  const segs = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>('.row-meta > .ms')]

  test('样式：标题吃掉剩余宽度（截断与否行尾不挪，L4）、行尾不伸缩靠右；⋯ 浮在行右端不占行宽', () => {
    const { container } = renderRow(baseItem)
    const title = container.querySelector('.row-title')!
    expect(cs(title).flexGrow).toBe('1')
    expect(cs(title).flexShrink).toBe('1')
    const meta = container.querySelector('.row-meta')!
    expect(cs(meta).flexGrow).toBe('0')
    expect(cs(meta).flexShrink).toBe('0')
    expect(cs(meta).marginLeft).toBe('auto')
    expect(cs(container.querySelector('.row-menu')!).position).toBe('absolute')
  })

  test('顺序：时间词（截止优先于提醒，只取一个）→ 问题 → 分类 → 状态 → 标签；标签限宽 160、省略号、全文在 title', () => {
    const { container } = renderRow({
      ...baseItem, severity: 'high', category: '安全', dueAt: '2026-09-20',
      remindAt: '2026-09-29T15:00:00+08:00', status: 'FOLLOW_UP',
    })
    const keys = segs(container).map(c => c.textContent!)
    expect(keys).toEqual(['逾期 9 天', '问题', '严重度高', '安全', '跟进中', baseItem.tags.map(t => `#${t}`).join(' ')])
    /* 有截止就不显示提醒；「严重度高」成段、排在分类前面（中、低不占段） */
    expect(container.querySelector('.row-meta')!.textContent).not.toContain('15:00')
    const tags = segs(container).at(-1)!
    expect(tags).toHaveAttribute('title', baseItem.tags.map(t => `#${t}`).join(' '))
    expect(cs(tags).maxWidth).toBe('160px')
    expect(cs(tags).textOverflow).toBe('ellipsis')
    expect(cs(tags).overflow).toBe('hidden')
  })

  test('窄行：从后往前丢段，不出「+N」，被丢的写进行尾 title；标题保底 45%', async () => {
    /* 行宽 400：标题保底 180，勾选框 17 + 间距 12×2 → 文字预算 400−180−41 = 179；每段 60 → 露两段 */
    layout(400, () => 60)
    const { container } = renderRow({
      ...baseItem, severity: 'high', category: '安全', dueAt: '2026-09-20', status: 'FOLLOW_UP',
    })
    act(() => { window.dispatchEvent(new Event('resize')) })
    await waitFor(() => expect(segs(container)).toHaveLength(2))
    expect(segs(container).map(c => c.textContent)).toEqual(['逾期 9 天', '问题'])
    expect(container.textContent).not.toMatch(/\+\d/)
    const meta = container.querySelector<HTMLElement>('.row-meta')!
    expect(meta.title).toContain('安全')
    expect(meta.title).toContain('跟进中')
    expect(meta.title).toContain('#一号楼')
  })

  test('返工 r1：标题再长也只保底 45%，放得下的段必须显示', async () => {
    layout(400, () => 60, 600)
    const { container } = renderRow({
      ...baseItem, severity: 'high', category: '安全', dueAt: '2026-09-20',
    })
    act(() => { window.dispatchEvent(new Event('resize')) })
    await waitFor(() => expect(segs(container)).toHaveLength(2))
    expect(segs(container)[0]!.textContent).toMatch(/逾期/)
  })

  test('宽行：全部放下，行尾不挂 title（没有被丢的段）', async () => {
    layout(900, () => 44)
    const { container } = renderRow({ ...baseItem, severity: 'high', dueAt: '2026-09-20' })
    act(() => { window.dispatchEvent(new Event('resize')) })
    await waitFor(() => expect(segs(container)).toHaveLength(4))
    expect(segs(container).map(c => c.textContent)).toContain('严重度高')
    expect(container.querySelector('.row-meta')!.hasAttribute('title')).toBe(false)
  })

  test('四象限用的是同一个组件与同一份拼接，没有第二份量宽逻辑', () => {
    const quad = readFileSync(join(process.cwd(), 'app', 'src', 'components', 'QuadView.tsx'), 'utf8')
    expect(quad).toContain("import { RowMeta } from './RowMeta'")
    expect(quad).toContain("import { issueDotLabel, rowTail } from '../lib/row-tail'")
    expect(quad).not.toMatch(/function QRowMeta/)
    const row = readFileSync(join(process.cwd(), 'app', 'src', 'components', 'ItemRow.tsx'), 'utf8')
    expect(row).toContain("import { RowMeta } from './RowMeta'")
    expect(row).toContain("import { issueDotLabel, rowTail } from '../lib/row-tail'")
  })
})

describe('15-1 批量栏：v4 浅色浮条，对准主区中线、不进索引栏', () => {
  const props = {
    count: 3, allDone: false, onStatus: vi.fn(), onPriority: vi.fn(), onMyDay: noop,
    onDelete: noop, onClear: noop, onSaveTemplate: noop,
  }

  test('fixed、bottom 20px、raise 底、按钮 30px 圆角 6（v4）', () => {
    const { container } = render(<div className="sheet"><section className="listpane"><BatchBar {...props} /></section></div>)
    const bar = container.querySelector('.bbar')!
    expect(cs(bar).position).toBe('fixed')
    expect(cs(bar).bottom).toBe('20px')
    expect(cs(bar).transform).toBe('translateX(-50%)')
    expect(cs(bar).backgroundColor).toBe('var(--raise)')
    expect(cs(bar).color).toBe('var(--ink)')
    expect(cs(bar).borderRadius).toBe('var(--r-md)')
    expect(cs(bar).whiteSpace).toBe('nowrap')
    const btn = bar.querySelector('button')!
    expect(cs(btn).height).toBe('30px')
    expect(cs(btn).borderRadius).toBe('var(--r-sm)')
    /* 1.4.4 B4：分组只留 8px 间隔，不画竖线 */
    expect(cs(bar.querySelector('.sep')!).width).toBe('8px')
    expect(cs(bar.querySelector('.sep')!).background).toBe('none')
    /* 旧的静态 .batchbar 样式已删，不再和 .bbar 打架 */
    expect(cssSource('app.css')).not.toMatch(/^\.batchbar\s*\{/m)
  })

  test('按钮：加到今天、完成/闭环（带 ▾ 改状态）、优先级 ▾、存为模板、删除、取消——功能一个不少', () => {
    const onStatus = vi.fn(), onPriority = vi.fn()
    render(<div className="sheet"><BatchBar {...props} kinds={{ task: 2, issue: 0 }} onStatus={onStatus} onPriority={onPriority} /></div>)
    const bar = screen.getByRole('toolbar', { name: '批量操作' })
    const names = [...bar.querySelectorAll('button')].map(b => b.getAttribute('aria-label') ?? b.textContent)
    expect(names).toEqual(['都加到今天', '完成', '改状态', '优先级', '存为模板', '删除', '取消选择'])
    fireEvent.click(within(bar).getByRole('button', { name: '完成' }))
    expect(onStatus).toHaveBeenLastCalledWith('DONE')
    fireEvent.click(within(bar).getByRole('button', { name: '优先级' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '高' }))
    expect(onPriority).toHaveBeenLastCalledWith('high')
    fireEvent.click(within(bar).getByRole('button', { name: '优先级' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '普通' }))
    expect(onPriority).toHaveBeenLastCalledWith(undefined)
    fireEvent.click(within(bar).getByRole('button', { name: '改状态' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '改成跟进中' }))
    expect(onStatus).toHaveBeenLastCalledWith('FOLLOW_UP')
    fireEvent.click(within(bar).getByRole('button', { name: '改状态' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '改回未处理' }))
    expect(onStatus).toHaveBeenLastCalledWith('OPEN')
  })

  test('叫法跟着选中的类型走：全是问题说「闭环」，混选说「完成 / 闭环」，全做完了是撤销', () => {
    const { rerender } = render(<BatchBar {...props} kinds={{ task: 0, issue: 2 }} />)
    expect(screen.getByRole('button', { name: '闭环' })).toBeInTheDocument()
    rerender(<BatchBar {...props} kinds={{ task: 1, issue: 1 }} />)
    expect(screen.getByRole('button', { name: '完成 / 闭环' })).toBeInTheDocument()
    rerender(<BatchBar {...props} allDone kinds={{ task: 1, issue: 0 }} />)
    expect(screen.getByRole('button', { name: '撤销完成' })).toBeInTheDocument()
  })

  test('left 取纸页中线；纸页移动后重量；栏比纸页宽时往右让，不压进索引栏', () => {
    const { container } = render(<div className="mainwrap"><div className="sheet"><section className="listpane"><BatchBar {...props} /></section></div></div>)
    const sheet = container.querySelector<HTMLElement>('.sheet')!
    const host = container.querySelector<HTMLElement>('.mainwrap')!
    const bar = container.querySelector<HTMLElement>('.bbar')!
    const box = (left: number, width: number) => () => ({ left, width, top: 0, right: left + width, bottom: 0, height: 0, x: left, y: 0, toJSON: noop }) as DOMRect
    let barW = 560
    Object.defineProperty(bar, 'offsetWidth', { configurable: true, get: () => barW })
    host.getBoundingClientRect = box(304, 1136)
    sheet.getBoundingClientRect = box(332, 620)
    act(() => { window.dispatchEvent(new Event('resize')) })
    expect(bar.style.left).toBe(`${332 + 310}px`)
    /* 收起索引栏：纸页左移 236 */
    host.getBoundingClientRect = box(68, 1372)
    sheet.getBoundingClientRect = box(96, 620)
    act(() => { window.dispatchEvent(new Event('resize')) })
    expect(bar.style.left).toBe(`${96 + 310}px`)
    /* 返工 r2 · F1：栏比主区可用宽度（1024 − 8 − 312 = 704）还宽 → 切紧凑态，
       位置夹在 [主区左缘 + 8, 视口右缘 − 8] 之间，两边都不越界 */
    barW = 750
    host.getBoundingClientRect = box(304, 720)
    sheet.getBoundingClientRect = box(332, 620)
    act(() => { window.dispatchEvent(new Event('resize')) })
    expect(bar).toHaveClass('compact')
    barW = 600   /* 紧凑后实际宽度 */
    act(() => { window.dispatchEvent(new Event('resize')) })
    const l = parseFloat(bar.style.left)
    expect(l - 300).toBeGreaterThanOrEqual(304 + 8)
    expect(l + 300).toBeLessThanOrEqual(1024 - 8)
    /* 窗口放宽到放得下完整栏（750）→ 退出紧凑态 */
    vi.stubGlobal('innerWidth', 1440)
    host.getBoundingClientRect = box(304, 1136)
    act(() => { window.dispatchEvent(new Event('resize')) })
    expect(bar).not.toHaveClass('compact')
    vi.unstubAllGlobals()
  })

  test('返工 r2 · F1：右边界也夹住——纸页中线偏右时栏不越过视口右缘', () => {
    const { container } = render(<div className="mainwrap"><div className="sheet"><section className="listpane"><BatchBar {...props} /></section></div></div>)
    const sheet = container.querySelector<HTMLElement>('.sheet')!
    const host = container.querySelector<HTMLElement>('.mainwrap')!
    const bar = container.querySelector<HTMLElement>('.bbar')!
    const box = (left: number, width: number) => () => ({ left, width, top: 0, right: left + width, bottom: 0, height: 0, x: left, y: 0, toJSON: noop }) as DOMRect
    Object.defineProperty(bar, 'offsetWidth', { configurable: true, get: () => 500 })
    host.getBoundingClientRect = box(68, 956)
    sheet.getBoundingClientRect = box(700, 300)   /* 中线 850，栏右缘会到 1100 */
    act(() => { window.dispatchEvent(new Event('resize')) })
    expect(bar).not.toHaveClass('compact')
    expect(parseFloat(bar.style.left) + 250).toBeLessThanOrEqual(1024 - 8)
  })

  test('返工 r2 · F1：紧凑态按钮只留图标，名字在 title 和 aria-label 里，键盘照样能点', () => {
    const onClear = vi.fn()
    render(<div className="sheet"><BatchBar {...props} onClear={onClear} kinds={{ task: 1, issue: 1 }} /></div>)
    const bar = screen.getByRole('toolbar', { name: '批量操作' })
    for (const name of ['都加到今天', '完成 / 闭环', '优先级', '存为模板', '删除', '取消选择']) {
      const b = within(bar).getByRole('button', { name })
      expect(b).toHaveAttribute('title', name)
    }
    expect(cs(bar.querySelector('.lb')!).display).not.toBe('none')
    bar.classList.add('compact')
    expect(cs(bar.querySelector('.lb')!).display).toBe('none')
    fireEvent.click(within(bar).getByRole('button', { name: '存为模板' }))
    expect(cs(bar.querySelector('.bbar-name input')!).width).toBe('88px')
    fireEvent.click(within(bar).getByRole('button', { name: '取消选择' }))
    expect(onClear).toHaveBeenCalledTimes(1)
  })
})
