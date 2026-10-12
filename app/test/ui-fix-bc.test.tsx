/* 前端显示修复 · B、C 级的回归锁（能用 jsdom 锁的那些；布局、居中、对比度实测见实机截图）。
 * 层叠做法见 css-cascade.ts。业务日钉死在 2026-09-29，不跟真实日期走。 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Item } from '../src/types'
import { ItemRow } from '../src/components/ItemRow'
import { DetailPane } from '../src/components/DetailPane'
import { CalendarView } from '../src/components/CalendarView'
import { StatsView } from '../src/components/StatsView'
import { ConfirmDialog, Popover } from '../src/components/Popover'
import { DatePicker, DatePanel } from '../src/components/pickers'
import { PhotoImage } from '../src/components/PhotoImage'
import { dateHeading, dayLabel, dueText, md, setToday, stampLabel } from '../src/lib/date'
import { planLabel } from '../src/lib/item'
import { installRingReveal } from '../src/lib/focus-ring'
import { TbContext } from '../src/components/TbContext'
import { cs, cssSource, injectAppCss } from './css-cascade'
import { assertSingleLightTheme, tokenContrast } from './light-tokens'

let removeCss: () => void
beforeAll(() => { removeCss = injectAppCss(); setToday('2026-09-29') })
afterAll(() => { removeCss(); setToday(null) })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const noop = () => {}
const base: Item = {
  id: 'bc-1', type: 'WORK_TASK', status: 'OPEN', text: '修复单测试事项', businessDate: '2026-09-29',
  createdBy: 'pc', createdAtMs: Date.UTC(2026, 8, 29, 11, 45), updatedAtMs: 1, statusUpdatedAtMs: 1,
  photos: [], tags: [], timeline: [], steps: [],
}
const renderRow = (item: Item) => render(
  <div className="sheet">
    <ItemRow item={item} view="all" selected={false} pending={false} selecting={false}
      checked={false} focusable onSelect={noop} onNavigate={noop} onToggle={noop}
      onCheck={noop} onCheckRange={noop} onEnterMulti={noop} onMenu={noop}
      onFocusRow={noop} onOpenPhoto={noop} />
  </div>,
)
const renderDetail = (item: Item) => render(
  <div className="detail-host drawer">
    <DetailPane item={item} onPatch={vi.fn().mockResolvedValue(true)} onToggle={noop} onStatus={noop}
      onPlanDate={noop} onDomain={noop} onDelete={noop} onOpenPhoto={noop} onClose={noop} drafts={new Map()} />
  </div>,
)

describe('1 图标与符号', () => {
  /* 1.4.4 B3：行上去掉类型图标和旗标。问题改由行首外侧 6px 圆点表示（只给严重度高、赭红），
   * 标题改回吃剩余宽（行尾靠右贴边，L4）。高还在行尾写「严重度高」（设计准则修正 ②）。 */
  test('1-1 问题行首外侧圆点只给严重度高：6px、绝对定位不占行宽、赭红；中、低不画点、行尾也不写', () => {
    const { container } = renderRow({ ...base, type: 'SITE_ISSUE', severity: 'high' })
    expect(container.querySelector('.ty')).toBeNull()
    const dot = container.querySelector('.idot')!
    expect(dot).toHaveClass('hi')
    expect(cs(dot).position).toBe('absolute')
    expect(cs(dot).width).toBe('6px')
    expect(cs(dot).height).toBe('6px')
    expect(cs(dot).background).toBe('var(--red)')
    /* 高不只靠点——行尾写出「严重度高」（赭红，和逾期同色） */
    const sev = [...container.querySelectorAll<HTMLElement>('.row-meta .ms')].find(s => s.textContent === '严重度高')
    expect(sev).toBeTruthy()
    expect(sev!).toHaveClass('red')
    for (const severity of ['mid', 'low'] as const) {
      const c = renderRow({ ...base, id: `bc-${severity}`, type: 'SITE_ISSUE', severity }).container
      expect(c.querySelector('.idot')).toBeNull()
      expect(c.querySelector('.row-meta')).not.toHaveTextContent('严重度高')
      cleanup()
    }
  })

  test('1-2 不再画旗标：标题吃剩余宽，行尾不伸缩', () => {
    const { container } = renderRow({ ...base, priority: 'high' })
    expect(container.querySelector('.row-flag')).toBeNull()
    expect(cs(container.querySelector('.row-title')!).flexGrow).toBe('1')
  })

  test('1-3 翻页用图标，不用 ‹ › 字符', () => {
    const { container } = render(<DatePicker onPick={noop} />)
    const head = container.querySelector('.cal-head')!
    expect(head.textContent).not.toMatch(/[‹›]/)
    expect(head.querySelectorAll('button svg.i')).toHaveLength(2)
    expect(cs(head.querySelector('button')!).display).toBe('grid')
  })

  test('1-4 详情的收起、删除是线条图标，不是 ✕ 字符和 🗑 emoji', () => {
    const { container } = renderDetail(base)
    expect(container.textContent).not.toMatch(/[✕🗑]/u)
    expect(screen.getByRole('button', { name: '收起详情' }).querySelector('svg.i')).toBeTruthy()
    const del = screen.getByRole('button', { name: '删除' })
    expect(del.querySelector('svg.i')).toBeTruthy()
    /* 1.4.4 B4（N01 .dfoot）：底栏删除改成只有图标的灰色按钮 */
    expect(del).toHaveClass('ib', 'detail-del')
  })
})

describe('2 文字与按键提示', () => {
  test('2-1 归属切换按钮内容垂直居中（v4：.top-controls .seg → 侧栏 .side-dom.segment）', () => {
    const { container } = render(<div className="side-dom segment"><button type="button">工程<b className="ct">5</b></button></div>)
    expect(cs(container.querySelector('button')!).alignItems).toBe('center')
    expect(cs(container.querySelector('.ct')!).lineHeight).toBe('1')
  })

  test('2-3 kbd 是小键帽', () => {
    const { container } = render(<div className="sheet"><div className="newl"><kbd>Enter</kbd></div></div>)
    const k = container.querySelector('kbd')!
    expect(cs(k).height).toBe('18px')
    expect(cs(k).border).toBe('1px solid var(--fline)')
    expect(cs(k).background).toBe('var(--raise)')
  })
})

describe('3 框选符号', () => {
  test('3-2 步骤：14px 圆框，勾上提示灰实心；「添加步骤」是加号', () => {
    const { container } = renderDetail({ ...base, steps: [{ id: 's1', text: '一步', done: true }, { id: 's2', text: '两步', done: false }] })
    const [on, off] = [...container.querySelectorAll('.step-box')]
    expect(cs(off!).width).toBe('14px')
    expect(cs(off!).border).toMatch(/^1\.5px solid var\(--box\)/)
    expect(cs(on!).backgroundColor).toBe('var(--ink3)')
    expect(cs(on!).borderColor).toBe('var(--ink3)')
    expect(cs(on!).color).toBe('var(--raise)')
    expect(container.querySelector('.step-add svg.i')).toBeTruthy()
    expect(container.querySelector('.step-box.add')).toBeNull()
  })

  test('3-3 跟进中：方框里一个实心点；旧 .row-circle 死规则已删', () => {
    const { container } = renderRow({ ...base, status: 'FOLLOW_UP' })
    expect(container.querySelector('.row-box.follow')).toBeTruthy()
    expect(cssSource('app.css')).toMatch(/\.row-box\.follow::after\s*\{[^}]*content:\s*''/)
    expect(cssSource('app.css')).not.toMatch(/^\.row-circle/m)
  })
})

describe('4 对齐和节奏', () => {
  test('4-2 缩略图和标题对齐，和下一行留距', () => {
    const { container } = renderRow({ ...base, photos: ['2026-09-29/原图/bc-1/01.png'] })
    /* 1.4.4 B3：标题起点 = 勾选框 17 + 间距 12 = 29px */
    expect(cs(container.querySelector('.row-thumbs')!).margin).toBe('0px 0px 8px 29px')
  })

  test('4-3 日历、统计的说明进标题栏带副标题（.tb-sub），不再是贴着内容的眉题/副行', () => {
    /* v4 S2：页头搬进 .tb，说明文字是 .tb-sub；S5：副标题不带归属前缀 */
    for (const node of [
      <CalendarView key="c" items={[]} selectedId={null} onSelect={noop} />,
      <StatsView key="s" items={[]} domain="work" />,
    ]) {
      const host = document.createElement('div')
      const view = render(<TbContext.Provider value={host}><div className="sheet">{node}</div></TbContext.Provider>)
      const sub = host.querySelector('.tb-sub')
      expect(sub).toBeTruthy()
      expect(sub!.textContent).not.toMatch(/工程 ·|日常 ·|全部 ·/)
      /* 内容区不再有旧眉题/副行 */
      expect(view.container.querySelector('.page-head .eye')).toBeNull()
      expect(view.container.querySelector('.sub')).toBeNull()
      view.unmount()
    }
  })

  test('4-6 记录左空位与勾选框同宽 17px', () => {
    expect(cssSource('app.css')).toMatch(/\.row-date \{\s*width: 17px;/)
  })
})

describe('5 尺寸一致', () => {
  test('5-1 按钮走 ctl-h / sm / lg 三档、圆角 r-sm；.btn 和 .b 同一套', () => {
    const { container } = render(<div><button className="btn">a</button><button className="b sm">b</button><button className="b lg">c</button><button className="btn danger">d</button></div>)
    const [a, b, c, d] = [...container.querySelectorAll('button')]
    expect(cs(a!).height).toBe('var(--ctl-h)')
    expect(cs(a!).borderRadius).toBe('var(--r-sm)')
    expect(cs(b!).height).toBe('var(--ctl-h-sm)')
    expect(cs(c!).height).toBe('var(--ctl-h-lg)')
    expect(cs(d!).color).toBe('var(--red)')
  })

  test('5-3 设置「外观」是黑体 12px、600 字重的小节标题', () => {
    const { container } = render(<section className="set-group"><h3 className="set-sub">外观</h3></section>)
    expect(cs(container.querySelector('h3')!).font).toBe('600 12px/1.5 var(--sans)')
  })
})

describe('6 文字', () => {
  test('6-1 日期统一：M/D、M/D 周X、M/D HH:mm，跨年才带年份', () => {
    expect(md('2026-10-04')).toBe('10/4')
    expect(md('2027-01-02')).toBe('2027/1/2')
    expect(dayLabel('2026-10-04')).toBe('10/4 周日')
    expect(stampLabel('2026-09-29', 9, 5)).toBe('9/29 09:05')
    expect(stampLabel('2025-12-31', 19, 45)).toBe('2025/12/31 19:45')
    expect(dueText('2026-10-08')!.text).toBe('10/8 截止')
    expect(dateHeading('2026-09-27')).toBe('9/27 周日')
    expect(planLabel('2026-09-29')).toBe('今天')
    expect(planLabel('2026-10-05')).toBe('10/5 周一')
  })

  test('6-2 日历页脚不再写「今天是 今天」', () => {
    const { container } = render(<CalendarView items={[]} selectedId={null} onSelect={noop} />)
    expect(container.textContent).not.toContain('今天是')
  })

  test('6-4 待办说「完成」，问题说「闭环」', () => {
    const { unmount } = renderRow({ ...base, status: 'DONE' })
    expect(screen.getByText('已完成')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '撤销完成' })).toBeInTheDocument()
    unmount()
    renderRow({ ...base, type: 'SITE_ISSUE', status: 'OPEN' })
    expect(screen.getByRole('button', { name: '标记闭环' })).toBeInTheDocument()
  })

  test('6-5 读不到失败体但服务有回应 → 照片文件找不到；连回应都没有 → 无法连接照片服务', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError('cors'))   /* 普通 fetch 读不到 */
      .mockResolvedValueOnce({ ok: false, status: 0 }) /* no-cors 探测有回应 */
    vi.stubGlobal('fetch', fetchMock)
    const { unmount } = render(<PhotoImage itemId="x" refPath="2026-09-29/原图/x/01.png" index={0} alt="图" />)
    fireEvent.error(screen.getByRole('img', { name: '图' }))
    expect(await screen.findByRole('button', { name: '照片文件找不到 · 重试' })).toBeInTheDocument()
    expect(fetchMock.mock.calls[1]![1]).toEqual({ mode: 'no-cors' })
    unmount()
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('down')))
    render(<PhotoImage itemId="x" refPath="2026-09-29/原图/x/01.png" index={0} alt="图" />)
    fireEvent.error(screen.getByRole('img', { name: '图' }))
    expect(await screen.findByRole('button', { name: '无法连接照片服务 · 重试' })).toBeInTheDocument()
  })
})

describe('7 状态', () => {
  test('7-1 侧栏上下文滚动区有内边距，项的焦点圈不被容器边裁掉', () => {
    /* v4：.idx/.idx-body 合成一段 .side-ctx（padding 4px 8px 8px，盖过 2px 焦点圈） */
    const { container } = render(<div className="side"><div className="side-ctx" /></div>)
    expect(cs(container.querySelector('.side-ctx')!).padding).toBe('4px 8px 8px')
  })

  test('7-2 新建行：里面的输入框不画框，整个虚线框聚焦时变实线、边框换墨色，不叠外环', () => {
    const v3 = cssSource('v3.css')
    expect(v3).toMatch(/\.sheet \.newl input:focus-visible \{ outline: 0; \}/)
    expect(v3).toMatch(/\.sheet \.newl:focus-within \{[^}]*border-style: solid; border-color: var\(--ink\);/)
    // 1.4.4 设计令牌 §7：输入框聚焦只换边框色，不再叠外环
    expect(v3).not.toMatch(/\.newl(?::focus-within|:has\([^)]*\))[^{]*\{[^}]*outline/)
  })

  test('7-3 日期选择器：选中的那天墨色实心', () => {
    const { container } = render(<DatePicker value="2026-09-30" onPick={noop} />)
    const picked = container.querySelector('.cal-day.plan span')!
    expect(cs(picked).backgroundColor).toBe('var(--btn)')
    expect(cs(picked).color).toBe('var(--btnfg)')
  })

  test('7-4 列表行、日志、月历日期鼠标是手形', () => {
    const { container } = renderRow(base)
    expect(cs(container.querySelector('.row')!).cursor).toBe('pointer')
  })
})

describe('8 出错与提示', () => {
  test('8-1 缩略图出错只放一个破图图标，原因进 title；小框里不给重试（点缩略图照常开查看器）', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404, text: async () => '{"status":"missing","message":"云端没有找到照片原文件"}' }))
    const onOpenPhoto = vi.fn()
    const { container } = render(
      <div className="sheet">
        <ItemRow item={{ ...base, photos: ['2026-09-29/原图/bc-1/01.png'] }} view="all" selected={false} pending={false} selecting={false}
          checked={false} focusable onSelect={noop} onNavigate={noop} onToggle={noop}
          onCheck={noop} onCheckRange={noop} onEnterMulti={noop} onMenu={noop}
          onFocusRow={noop} onOpenPhoto={onOpenPhoto} />
      </div>,
    )
    fireEvent.error(container.querySelector('img')!)
    const el = await screen.findByTitle('云端没有找到照片原文件')
    expect(el).toHaveClass('photo-compact')
    expect(el.querySelector('svg.i')).toBeTruthy()
    expect(within(container).queryByRole('button', { name: /重试/ })).toBeNull()
    fireEvent.click(el)
    expect(onOpenPhoto).toHaveBeenCalledTimes(1)
  })

  test('8-2 提示条前置状态图标：成功提示灰、失败赭红，删除左色条（1.4.4 取消绿色）', () => {
    const { container } = render(<div><div className="toast">备份已生成</div><div className="toast err">备份失败</div></div>)
    const [ok, err] = [...container.querySelectorAll('.toast')]
    expect(cs(ok!).borderLeft).toBe('')
    expect(cs(err!).borderLeftColor).toBe('')
    expect(cs(ok!, '::before').background).toBe('var(--ink3)')
    expect(cs(err!, '::before').background).toBe('var(--red)')
  })
})

describe('9 颜色（1.4.4 起只有浅色一套）', () => {
  test('9-1 开关圆钮：关着 --raise，开着 --btnfg', () => {
    const { container } = render(<div><button className="toggle"><span className="knob" /></button><button className="toggle on"><span className="knob" /></button></div>)
    const [off, on] = [...container.querySelectorAll('.knob')]
    expect(cs(off!).background).toBe('var(--raise)')
    expect(cs(on!).background).toBe('var(--btnfg)')
  })

  test('9-3 浅色：--ink3 对纸页对比度 ≥ 3:1（tokens.css 无深色段）', () => {
    assertSingleLightTheme()
    expect(tokenContrast('ink3', 'sheet')).toBeGreaterThanOrEqual(3)
  })

  test('9-2 侧栏标志是定稿的「日食光环」（v4：标志从图标栏挪进 .side-tb，Sidebar.tsx）', () => {
    const side = readFileSync(join(process.cwd(), 'app', 'src', 'components', 'Sidebar.tsx'), 'utf8')
    expect(side).toContain("import logoUrl from '../assets/eclipse-ring-32.svg'")
    expect(side).not.toContain('className="mark"')
  })
})

describe('10 动效', () => {
  test('10-2 减少动态效果：弹层、确认框、提示条、查看器、抽屉也收', () => {
    const app = cssSource('v3.css')
    const block = app.slice(app.indexOf('@media (prefers-reduced-motion: reduce)'))
    /* 必须在最后加载的样式表的最末尾，才压得过前面同优先级的动画规则 */
    expect(app.trimEnd().endsWith('}')).toBe(true)
    expect(app.lastIndexOf('@media (prefers-reduced-motion: reduce)')).toBe(app.indexOf('@media (prefers-reduced-motion: reduce)'))
    for (const sel of ['.popover', '.ctx-menu', '.toast', '.viewer', '.dim', '.detail-host.drawer', '.detail-backdrop']) {
      expect(block).toContain(sel)
    }
  })

  test('10-3 抽屉滑入、遮罩淡入；14-4 抽屉阴影跟令牌', () => {
    const { container } = render(<div><div className="detail-host drawer" /><div className="detail-backdrop" /></div>)
    const d = container.querySelector('.detail-host')!
    expect(cs(d).animationName).toMatch(/^drawer-in\b/)
    expect(cs(d).boxShadow).toBe('var(--pop)')
    expect(cs(container.querySelector('.detail-backdrop')!).animationName).toMatch(/^fade-in\b/)
  })
})

describe('11 弹层', () => {
  test('11-1 下方还有 240px 就往下开、收高度，不翻上去盖住锚点', () => {
    vi.stubGlobal('innerHeight', 640)
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('popover') ? 500 : 0
    })
    const anchor = { top: 200, bottom: 230, left: 400, right: 480, width: 80, height: 30, x: 400, y: 200, toJSON: noop } as DOMRect
    render(<Popover anchor={anchor} onClose={noop}><div>筛选</div></Popover>)
    const pop = screen.getByRole('dialog')
    expect(pop.style.top).toBe('236px')
    expect(pop.style.maxHeight).toBe(`${640 - 8 - 236}px`)
  })

  test('11-2 删除确认框和延期弹窗同一套外观（.dim > .dlg、胶囊按钮、删除红字）', () => {
    render(<ConfirmDialog title="删除这条？" body="删除不可撤销" onConfirm={noop} onCancel={noop} />)
    const dlg = screen.getByRole('alertdialog', { name: '删除这条？' })
    expect(dlg).toHaveClass('dlg', 'confirm')
    expect(dlg.parentElement).toHaveClass('dim')
    expect(within(dlg).getByRole('heading', { name: '删除这条？' }).tagName).toBe('H3')
    expect(within(dlg).getByRole('button', { name: '删除' })).toHaveClass('b', 'warn')
    expect(within(dlg).getByRole('button', { name: '取消' })).toHaveClass('b', 'ghost')
  })
})

describe('12 滚动', () => {
  test('12-3 滚动条全应用一套细条，主区不再藏', () => {
    const v3 = cssSource('v3.css')
    // 1.4.4：6px 细条写在四扇窗都加载的 controls.css；任何地方写 scrollbar-width / -color 都会让 Chromium 不认 ::-webkit-scrollbar
    for (const f of ['app.css', 'v3.css', 'controls.css', 'views.css', 'tokens.css']) {
      expect(cssSource(f).replace(/\/\*[\s\S]*?\*\//g, ''), f).not.toMatch(/scrollbar-(?:width|color)\s*:/)
    }
    const controls = cssSource('controls.css')
    expect(controls).toMatch(/::-webkit-scrollbar \{ width: 6px; height: 6px; \}/)
    expect(controls).toMatch(/::-webkit-scrollbar-thumb \{ background: color-mix\(in srgb, var\(--ink3\) 28%, transparent\);/)
    expect(controls).toMatch(/::-webkit-scrollbar-thumb:hover \{ background: color-mix\(in srgb, var\(--ink3\) 60%, transparent\); \}/)
    expect(v3).not.toMatch(/scrollbar-width:\s*none/)
    expect(v3).not.toMatch(/\.mainwrap::-webkit-scrollbar\s*\{\s*display:\s*none/)
  })

  test('12-4 备注按内容长高，没有拖拽手柄', () => {
    const { container } = renderDetail({ ...base, note: '一段备注' })
    const note = container.querySelector('.note-area')!
    expect(cs(note).resize).toBe('none')
    expect(cs(note).overflow).toBe('hidden')
    expect(cssSource('controls.css')).toMatch(/\.detail-host \.note-area \{[^}]*field-sizing: content/)
  })
})

describe('14 细节质感', () => {
  /* 1.4.4 B5b：方向稿「少线少框」——行间不再画底细线，靠 12px 上下留白分隔；折叠段同样不画线 */
  test('14-1 设置行之间不画线、上下 12px 留白；折叠段不是带边框和底色的盒子', () => {
    const { container } = render(
      <section className="set-group"><h2>常规</h2><div className="set-row">a</div>
        <details className="set-fold"><summary className="set-fold-summary">更多</summary><div className="set-row">c</div></details><div className="set-row">b</div></section>,
    )
    const rows = [...container.querySelectorAll('.set-row')]
    expect(rows).toHaveLength(3)
    for (const r of rows) {
      expect(cs(r).borderBottom || '0', r.textContent!).toMatch(/^0(px)?$/)
      expect(cs(r).borderTop || '0', r.textContent!).toMatch(/^0(px)?$/)
      expect(cs(r).borderRadius || '0').toMatch(/^0/)
    }
    expect(cs(rows[0]!).padding).toBe('12px 0px')
    const fold = container.querySelector('.set-fold')!
    expect(cs(fold).background).toBe('transparent')
    expect(cs(fold).borderBottom || '0').toMatch(/^0(px)?$/)
  })

  test('14-3 样式令牌都有产品定义', () => {
    const all = ['tokens.css', 'app.css', 'views.css', 'v3.css', 'shapes.css'].map(cssSource).join('\n')
    const defined = new Set([...all.matchAll(/(--[\w-]+)\s*:/g)].map(m => m[1]))
    /* 带兜底值的 var(--x, …) 不算（如 --sbw 由脚本写入，缺省 0） */
    const used = new Set([...all.matchAll(/var\((--[\w-]+)\)/g)].map(m => m[1]))
    const missing = [...used].filter(u => !defined.has(u))
    expect(missing).toEqual([])
  })
})

describe('15 页面按 v3 换装', () => {
  test('15-2 日历：星期在网格里写「周一」，条目是圆点+文字，逾期只点变红', () => {
    const items: Item[] = [
      { ...base, id: 'o', text: '逾期的', dueAt: '2026-09-20' },
      { ...base, id: 'n', text: '正常的', dueAt: '2026-09-30' },
    ]
    const { container } = render(<div className="sheet"><CalendarView items={items} selectedId={null} onSelect={noop} /></div>)
    const heads = [...container.querySelectorAll('.cg > .cw')].map(e => e.textContent)
    expect(heads).toEqual(['周一', '周二', '周三', '周四', '周五', '周六', '周日'])
    const overdue = [...container.querySelectorAll('.ce')].find(e => e.textContent === '逾期的')!
    expect(overdue).toHaveClass('red')
    expect(cs(overdue.querySelector('i')!).background).toBe('var(--red)')
    expect(cs(overdue).color).toBe('var(--ink)')
    expect(cs(container.querySelector('.cd')!).height).toBe('112px')
    expect(container.querySelector('.cd.t')).toBeTruthy()
  })

  test('15-3 统计：KPI 一行、黑体 28px 数字；图不套框；看图/看表是分段选择', () => {
    /* v4 S2：「看图/看表」分段进了标题栏带的 .tb-tools——给它挂个宿主 */
    const tbHost = document.createElement('div')
    /* 统计页事项少于 3 条只显示占位说明（B 批空态），这里凑够 3 条看 KPI */
    const items = [base,
      { ...base, id: 'bc-2', text: '修复单测试事项二', status: 'DONE' as const },
      { ...base, id: 'bc-3', text: '修复单测试事项三' }]
    const { container } = render(<TbContext.Provider value={tbHost}><div className="sheet"><StatsView items={items} /></div></TbContext.Provider>)
    expect(container.querySelectorAll('.kpi > div')).toHaveLength(5)
    expect(cs(container.querySelector('.kpi .v')!).font).toBe('600 var(--fs-num)/1.2 var(--sans)')
    const card = container.querySelector('.chart-card')!
    expect(cs(card).border || 'none').toBe('none')
    const seg = within(tbHost).getByRole('group', { name: '展示方式' })
    expect(seg).toHaveClass('segment')
    fireEvent.click(within(seg).getByRole('button', { name: '看表' }))
    expect(within(seg).getByRole('button', { name: '看表' })).toHaveAttribute('aria-pressed', 'true')
    /* 近 8 周走势紧跟 KPI */
    act(() => { fireEvent.click(within(seg).getByRole('button', { name: '看图' })) })
    expect(container.querySelector('.chart-card .chart-title')!.textContent).toContain('近 8 周')
  })

  test('15-4 分段选择是 r-sm 轨道，选中那格 --onbg 浮起', () => {
    const { container } = render(<span className="segment"><button aria-pressed="true">a</button><button aria-pressed="false">b</button></span>)
    expect(cs(container.querySelector('.segment')!).borderRadius).toBe('var(--r-sm)')
    expect(cs(container.querySelector('.segment')!).background).toBe('var(--chip)')
    const on = container.querySelector('[aria-pressed="true"]')!
    expect(cs(on).background).toBe('var(--onbg)')
    expect(cs(on).boxShadow).toBe('none')  /* 1.4.4：选中格不再投影，只靠 --onbg 浅底区分 */
  })
})

describe('返工 r2 · F2：焦点圈画在外层容器上时，整块滚进视口', () => {
  test('新建行、找回搜索框拿到焦点：对整个容器 scrollIntoView({block:"nearest"})，并留 scroll-margin 容下焦点圈', () => {
    const calls: { el: Element; arg: unknown }[] = []
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true, value(this: Element, arg: unknown) { calls.push({ el: this, arg }) },
    })
    const off = installRingReveal(document)
    const { container } = render(<div className="sheet"><div className="newl"><input aria-label="添加待办" /></div><label className="find-search"><input aria-label="搜索" /></label><input aria-label="别的" /></div>)
    screen.getByRole('textbox', { name: '添加待办' }).focus()
    expect(calls.at(-1)).toEqual({ el: container.querySelector('.newl'), arg: { block: 'nearest' } })
    screen.getByRole('textbox', { name: '搜索' }).focus()
    expect(calls.at(-1)!.el).toBe(container.querySelector('.find-search'))
    const n = calls.length
    screen.getByRole('textbox', { name: '别的' }).focus()
    expect(calls).toHaveLength(n)
    for (const box of container.querySelectorAll('.newl, .find-search')) expect(cs(box).scrollMargin).toBe('8px')
    off()
    delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView
  })
})
describe('新页面补查与追加项', () => {
  test('Q-3 提醒选择器的说明和现状一致：到点弹出提醒卡片', () => {
    render(<DatePanel item={{}} onCommit={noop} onCancel={noop} />)
    expect(screen.getByText('先选哪天做，提醒就在那天响')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('Windows 通知')
  })

  test('N-2 搜索页「包括已完成」开关靠右，折行时不多缩进', () => {
    const { container } = render(<div className="sheet"><div className="find-filters"><span className="tl">x</span></div></div>)
    expect(cs(container.querySelector('.tl')!).marginLeft).toBe('auto')
  })

  test('N-3 设置行说明文字至少占四成，控件区可以收', () => {
    const { container } = render(<div className="set-row"><div className="set-text">a</div><div className="set-control">b</div></div>)
    expect(cs(container.querySelector('.set-text')!).minWidth).toBe('40%')
    expect(cs(container.querySelector('.set-control')!).flexShrink).toBe('1')
  })
})
