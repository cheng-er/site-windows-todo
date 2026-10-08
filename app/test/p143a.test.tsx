/* 1.4.3 A 批 · 复核小修的回归锁（界面部分）。
 * 编号对照：I1 换页滚动归零 / I4 找回搜索输入色 / I5 对比度与控件边框 /
 * m3 添加待办 sticky / m6 批量条留白 / m10 版本号一处 / m13 空分组不渲染标题。
 * 弹层定位（I2）在 popover-place.test.ts；桌面组件（I3）在 widget.test.tsx + widget-shot；
 * AI 总开关置灰（m12）在 ai-settings-ui.test.tsx。 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import App from '../src/App'
import { DetailPane, type DraftStore } from '../src/components/DetailPane'
import { MydayIndex } from '../src/components/IndexPane'
import { Popover } from '../src/components/Popover'
import { setToday, today } from '../src/lib/date'
import { createMockTransport } from '../src/lib/mock-transport'
import type { Item } from '../src/types'
import type { UiPrefs } from '../src/lib/ui-prefs'
import { declared, injectAppCss, cssSource } from './css-cascade'

const noop = () => {}
const base: Item = {
  id: 'a-1', type: 'WORK_TASK', status: 'OPEN', text: '事项', domain: 'work',
  businessDate: '2026-09-30', myDayDate: null, dueAt: null,
  createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
  photos: [], tags: [], timeline: [], steps: [],
}

beforeEach(() => {
  setToday('2026-09-30')
  Element.prototype.scrollIntoView = function () {}
})
afterEach(() => { delete window.api; setToday(null) })

/* ── I1：换页滚动归零 —— 挂真实 App，滚过再翻页 ─────────────── */
async function mountApp(prefs: UiPrefs = { page: 'all' }) {
  const transport = createMockTransport({ scenario: 'normal', net: 'instant', today })
  const calls: string[] = []
  window.api = {
    request: async (method, params) => {
      calls.push(method)
      if (method === 'app.startupStatus') return { ok: true, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
      if (method === 'app.getUiState') return { ok: true, value: { prefs, warning: null } }
      if (method === 'app.setUiState') return { ok: true, value: {} }
      if (method === 'sync.settings') return { ok: true, value: { enabled: false } }
      try { return { ok: true, value: await transport.send(method, params) } }
      catch (e) { return { ok: false, code: 'ERR', message: String(e) } }
    },
    subscribe: cb => transport.onChange(cb),
    onFocusItem: () => () => {}, onQuickAdd: () => () => {},
  }
  render(<App />)
  await waitFor(() => expect(calls).toContain('items.list'))
  await waitFor(() => expect(document.querySelector('.app-shell')).toBeTruthy())
  return calls
}

describe('I1 换页滚动归零', () => {
  test('滚过之后切页（页与视图都算），.mainwrap 回到顶部', async () => {
    await mountApp({ page: 'all' })
    const mainwrap = document.querySelector<HTMLElement>('.mainwrap')!
    expect(mainwrap).toBeTruthy()
    /* 上一页滚到一半 */
    mainwrap.scrollTop = 480
    /* 切到统计页 */
    fireEvent.click(screen.getByRole('button', { name: '统计' }))
    await waitFor(() => expect(document.querySelector('.app-shell')).toHaveClass('page-stats'))
    expect(mainwrap.scrollTop).toBe(0)
    /* 再滚，换回我的一天 */
    mainwrap.scrollTop = 320
    fireEvent.click(screen.getByRole('button', { name: '我的一天' }))
    await waitFor(() => expect(document.querySelector('.app-shell')).toHaveClass('page-myday'))
    expect(mainwrap.scrollTop).toBe(0)
    /* 同页换视图（全部 → 有截止）也归零 */
    fireEvent.click(screen.getByRole('button', { name: '全部事项' }))
    await waitFor(() => expect(document.querySelector('.app-shell')).toHaveClass('page-all'))
    mainwrap.scrollTop = 200
    fireEvent.click(screen.getByRole('button', { name: /有截止/ }))
    expect(mainwrap.scrollTop).toBe(0)
  })
})

/* ── I4 / I5 / m3 / m6：走注入真样式表后的层叠断言 ──────────── */
describe('样式断言（注入真样式表）', () => {
  test('I4：找回搜索框输入文字是正文色，占位符仍是辅助色', () => {
    const remove = injectAppCss()
    try {
      const { container } = render(
        <div className="find-search"><input aria-label="搜索事项" placeholder="搜索全部事项" /></div>)
      const input = container.querySelector('input')!
      expect(declared(input, 'color')).toBe('var(--ink)')
      /* 占位符那条只写源码级断言——declared 不管 ::placeholder 伪元素 */
      const src = cssSource('v3.css')
      expect(src).toMatch(/\.find-search input::placeholder\s*\{[^}]*color:\s*var\(--ink3\)/)
    } finally { remove() }
  })

  test('m3：「添加待办」sticky 钉在列表底部，底色盖住滚过的行', () => {
    const remove = injectAppCss()
    try {
      const { container } = render(
        <div className="sheet"><section className="listpane"><div className="composer newl"><input /></div></section></div>)
      const newl = container.querySelector('.newl')!
      expect(declared(newl, 'position')).toBe('sticky')
      expect(declared(newl, 'bottom')).toMatch(/^0(px)?$/)
      expect(declared(newl, 'background')).toBe('var(--canvas)')
    } finally { remove() }
  })

  test('m6：批量栏出现时列表底部留出占位（≥60px）', () => {
    const remove = injectAppCss()
    try {
      const { container } = render(
        <div className="sheet"><section className="listpane"><div className="bbar">批量栏</div></section></div>)
      expect(declared(container.querySelector('.listpane')!, 'padding-bottom')).toBe('60px')
      /* 没有批量栏时不该有这坨留白 */
      const bare = render(<div className="sheet"><section className="listpane" data-x="1" /></div>)
      expect(declared(bare.container.querySelector('.listpane')!, 'padding-bottom')).not.toBe('60px')
    } finally { remove() }
  })

  test('I5：开关关闭态描边、输入框与文本框边框走 --fieldline', () => {
    const remove = injectAppCss()
    try {
      const { container } = render(<>
        <button className="toggle" role="switch" aria-checked={false} />
        <div className="find-search"><input /></div>
        <div className="dlg"><textarea className="ta" /></div>
      </>)
      expect(declared(container.querySelector('.toggle')!, 'box-shadow')).toContain('var(--fieldline)')
      /* border 是简写，declared 取简写值 */
      expect(declared(container.querySelector('.find-search')!, 'border')).toContain('var(--fieldline)')
      expect(declared(container.querySelector('.ta')!, 'border')).toContain('var(--fieldline)')
    } finally { remove() }
  })
})

/* ── I5：token 对比度数值断言 ──────────────────────────────── */
describe('I5 对比度（token 数值）', () => {
  const tokens = readFileSync(join(process.cwd(), 'app', 'src', 'styles', 'tokens.css'), 'utf8')
  const light = tokens.slice(0, tokens.indexOf(':root[data-theme="dark"] {'))
  const dark = tokens.slice(tokens.indexOf(':root[data-theme="dark"] {'))
  const pick = (block: string, name: string): string => {
    const m = block.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6}|rgba\\([^)]*\\))`, 'i'))
    if (!m) throw new Error(`没有 --${name}`)
    return m[1]!
  }
  const rgb = (v: string): [number, number, number, number] => {
    if (v.startsWith('#')) return [parseInt(v.slice(1, 3), 16), parseInt(v.slice(3, 5), 16), parseInt(v.slice(5, 7), 16), 1]
    const [r, g, b, a] = v.slice(v.indexOf('(') + 1, -1).split(',').map(Number)
    return [r!, g!, b!, a ?? 1]
  }
  const solid = (v: string, under: string): [number, number, number] => {
    const [r, g, b, a] = rgb(v), [R, G, B] = rgb(under)
    return [r * a + R * (1 - a), g * a + G * (1 - a), b * a + B * (1 - a)]
  }
  const lum = (c: [number, number, number]) => {
    const [r, g, b] = c.map(v => v / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  }
  const ratio = (a: [number, number, number], b: [number, number, number]) => {
    const x = lum(a), y = lum(b)
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
  }
  /* 辅助字与控件边框会落的四种底 + 输入框底 */
  const BGS = ['canvas', 'side', 'chip', 'raise'] as const

  test.each([['纸色', light], ['暖墨', dark]] as const)('%s：--ink3 在四种底上 ≥4.5:1', (_, block) => {
    const sheet = pick(block, 'sheet')
    const ink3 = solid(pick(block, 'ink3'), sheet)
    const bad = BGS.map(bg => [bg, ratio(ink3, solid(pick(block, bg), sheet))] as const)
      .filter(([, r]) => r < 4.5).map(([bg, r]) => `ink3/${bg}=${r.toFixed(2)}`)
    expect(bad).toEqual([])
  })

  test.each([['纸色', light], ['暖墨', dark]] as const)('%s：--fieldline 在控件会落的底上 ≥3:1', (_, block) => {
    const sheet = pick(block, 'sheet')
    const line = solid(pick(block, 'fieldline'), sheet)
    /* field 是输入框自己的底（边框贴着它）；dim 是开关轨道色、不是落底，不算进来 */
    const bad = [...BGS, 'field'].map(bg => [bg, ratio(line, solid(pick(block, bg), sheet))] as const)
      .filter(([, r]) => r < 3).map(([bg, r]) => `fieldline/${bg}=${r.toFixed(2)}`)
    expect(bad).toEqual([])
  })
})

/* ── m10：运行状态里版本号只显示一处 ───────────────────────── */
describe('m10 版本号一处', () => {
  test('运行状态页「版本」字样只出现一次（about-id，不再另有「版本」行）', async () => {
    await mountApp({ page: 'all' })
    fireEvent.click(screen.getByRole('button', { name: '设置' }))
    const dlg = await screen.findByRole('dialog')
    fireEvent.click(within(dlg).getByRole('button', { name: '运行状态' }))
    await waitFor(() => expect(dlg).toHaveAttribute('data-section', 'status'))
    const hits = within(dlg).getAllByText(/^版本\s/).filter(el => el.children.length === 0)
    expect(hits).toHaveLength(1)
    expect(within(dlg).queryByText(/^版本$/)).toBeNull()
  })
})

/* ── m13：空分组不渲染标题 ─────────────────────────────────── */
describe('m13 空分组不渲染标题', () => {
  const detailHandlers = () => ({
    onPatch: async () => true, onToggle: noop, onStatus: noop,
    onToggleMyDay: noop, onDelete: noop, onOpenPhoto: noop, onClose: noop,
    drafts: new Map<string, string>() as DraftStore,
  })

  test('详情没有时间线 → 不出现「操作记录」；有了才出现', () => {
    const { rerender } = render(<DetailPane item={base} {...detailHandlers()} />)
    expect(screen.queryByText('操作记录')).toBeNull()
    rerender(<DetailPane {...detailHandlers()} item={{
      ...base,
      timeline: [{ id: 't1', atMs: 1, action: 'create', content: '创建' }],
    }} />)
    expect(screen.getByText('操作记录')).toBeTruthy()
  })

  test('侧栏没有记录 → 不出现「记录」小节标题；有了才出现', () => {
    const { rerender } = render(
      <MydayIndex day="2026-09-30" marked={new Set()} journal={[]} onDay={noop} />)
    expect(screen.queryByText('记录')).toBeNull()
    rerender(<MydayIndex day="2026-09-30" marked={new Set()}
      journal={[{ day: '2026-09-30', titles: ['一条记录'] }]} onDay={noop} />)
    expect(screen.getByText('记录')).toBeTruthy()
  })
})

/* ── R2：弹层外框与统一定位一致 ─────────────────────────────── */
describe('R2 弹层外框收进视口', () => {
  test('筛选弹层不再有 content-box+translate 旧补偿，filter-pop 填满基座内容框', () => {
    /* 旧 CSS 让元素外框比定位宽 10px、再左移 10px，左右各越一次界。
     * 现在基座 border-box 外框 = offsetWidth = 定位函数拿到的宽。 */
    const css = cssSource('app.css')
    expect(css).not.toContain('translate: -10px')
    expect(css).not.toMatch(/\.popover:has\(> \.filter-pop\)[^{]*\{[^}]*content-box/)
    expect(css).toMatch(/\.filter-pop \{[^}]*width: 100%/)
  })

  test('弹层比视口宽：调用方把 placePopover 的 maxWidth 写成样式收窄', async () => {
    /* jsdom 里 offsetWidth=0，width prop 兜底成 2000 → 比 1024 视口宽 → 收 maxWidth */
    render(<Popover anchor={new DOMRect(100, 100, 0, 0)} width={2000} onClose={noop}><div /></Popover>)
    const el = await screen.findByRole('dialog')
    expect(el.style.maxWidth).toBe(`${window.innerWidth - 16}px`)
    expect(el.style.left).toBe('8px')
  })
})

/* ── N3：JSON 导出文案锁定 ──────────────────────────────────── */
describe('N3 JSON 导出提示文案', () => {
  test('设置页写明 JSON 是事项快照、完整备份走「备份」', async () => {
    await mountApp({ page: 'all' })
    fireEvent.click(screen.getByRole('button', { name: '设置' }))
    const dlg = await screen.findByRole('dialog')
    fireEvent.click(within(dlg).getByRole('button', { name: '备份与导出' }))
    await waitFor(() => expect(dlg).toHaveAttribute('data-section', 'backup'))
    expect(within(dlg).getByText(/JSON 是事项快照（不含历史和同步记录，完整备份请用「备份」）/)).toBeTruthy()
  })
})
