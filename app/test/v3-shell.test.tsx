/* v3 外观底座（P1 批次 3）：主题三态、页面导航、索引栏收起、详情两种形态
 *
 * 整页挂 App ＋ 内存后端。window.api 把 `app.*` 桌面方法拦在这里：
 * getUiState 回给定的偏好（模拟旧文件 / 新文件），setUiState 记下每次提交的补丁，
 * 用来验「存下来的是什么」和「重开之后是什么样」。
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import postcss from 'postcss'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import App from '../src/App'
import { today } from '../src/lib/date'
import { createMockTransport } from '../src/lib/mock-transport'
import { dayTitle, detailLayout, isoWeek, resolveNav } from '../src/lib/nav'
import { resolveTheme } from '../src/lib/theme'
import type { UiPrefs } from '../src/lib/ui-prefs'

const FIRST = '补测 B 区 3 层混凝土回弹'

let saves: UiPrefs[] = []
let calls: string[] = []

function mountApi(prefs: UiPrefs = {}) {
  const transport = createMockTransport({ scenario: 'normal', net: 'instant', today })
  saves = []
  calls = []
  window.api = {
    request: async (method: string, params: unknown) => {
      calls.push(method)
      if (method === 'app.startupStatus') return { ok: true as const, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
      if (method === 'app.getUiState') return { ok: true as const, value: { prefs, warning: null } }
      if (method === 'app.setUiState') { saves.push(params as UiPrefs); return { ok: true as const, value: {} } }
      try { return { ok: true as const, value: await transport.send(method, params) } }
      catch (e) { return { ok: false as const, code: 'ERR', message: String((e as Error).message ?? e) } }
    },
    subscribe: cb => transport.onChange(cb),
    onFocusItem: () => () => {},
    onQuickAdd: () => () => {},
  }
  return transport
}

/** 把几次提交合成「文件里现在是什么」 */
const persisted = (): UiPrefs => Object.assign({}, ...saves)

/** 假的 matchMedia：只管「系统是不是深色」，可以当场切换 */
function fakeSystem(dark: boolean) {
  const state = { dark }
  const listeners = new Set<() => void>()
  const darkMq = {
    media: '(prefers-color-scheme: dark)',
    get matches() { return state.dark },
    addEventListener: (_: string, cb: () => void) => { listeners.add(cb) },
    removeEventListener: (_: string, cb: () => void) => { listeners.delete(cb) },
  }
  vi.stubGlobal('matchMedia', vi.fn((q: string) => q === '(prefers-color-scheme: dark)'
    ? darkMq
    : { media: q, matches: false, addEventListener() {}, removeEventListener() {} }))
  return {
    set(d: boolean) { act(() => { state.dark = d; listeners.forEach(l => l()) }) },
    listenerCount: () => listeners.size,
  }
}

const shownTheme = () => document.documentElement.getAttribute('data-theme')
const rail = () => within(screen.getByRole('navigation', { name: '页面' }))
const railBtn = (name: string) => rail().getByRole('button', { name })
/* v4 S2：页面标题进了标题栏带（.tb）。内容区我的一天另有 .greet 问候语 */
const h1 = () => document.querySelector<HTMLElement>('.tb .tb-title')!
const sideCtx = () => within(document.querySelector<HTMLElement>('.side-ctx')!)

async function ready(prefs: UiPrefs = {}) {
  mountApi(prefs)
  render(<App />)
  await waitFor(() => expect(calls).toContain('items.list'))
  await waitFor(() => expect(document.querySelector('.app-shell')).toBeTruthy())
}

beforeEach(() => {
  Element.prototype.scrollIntoView = function () {}
  document.documentElement.removeAttribute('data-theme')
})
afterEach(() => {
  delete window.api
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('S7 本页上下文是以页面名称标记的导航地标，收起后不渲染', async () => {
  await ready()
  expect(screen.getByRole('navigation', { name: '我的一天' })).toHaveClass('side-ctx')
  fireEvent.click(railBtn('全部事项'))
  expect(screen.getByRole('navigation', { name: '全部事项' })).toHaveClass('side-ctx')
  fireEvent.click(railBtn('收起侧栏'))
  expect(screen.queryByRole('navigation', { name: '全部事项' })).toBeNull()
})

/* ─────────────────────────────── 主题 ─────────────────────────────── */

describe('主题：纸色 / 暖墨 / 跟随系统', () => {
  test('三种状态的换算', () => {
    expect(resolveTheme('light', true)).toBe('light')
    expect(resolveTheme('dark', false)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
    expect(resolveTheme('system', true)).toBe('dark')
  })

  test('没存过 = 跟随系统；系统切换深浅时立即换', async () => {
    const sys = fakeSystem(false)
    await ready()
    expect(shownTheme()).toBe('light')
    sys.set(true)
    expect(shownTheme()).toBe('dark')
    sys.set(false)
    expect(shownTheme()).toBe('light')
    /* 跟随系统是默认，不需要为此写一次偏好 */
    expect(saves.some(s => 'theme' in s)).toBe(false)
  })

  test('旧值 dark / light 仍然有效，而且不跟系统走', async () => {
    const sys = fakeSystem(false)
    await ready({ theme: 'dark' })
    expect(shownTheme()).toBe('dark')
    sys.set(true)
    sys.set(false)
    expect(shownTheme()).toBe('dark')
  })

  test('旧值 light 在深色系统下仍是纸色', async () => {
    fakeSystem(true)
    await ready({ theme: 'light' })
    expect(shownTheme()).toBe('light')
  })

  test('右上角主题按钮撤掉了（v4 §13 D4）：主题只在设置 › 常规 › 外观里切', async () => {
    const sys = fakeSystem(true)
    await ready()
    expect(shownTheme()).toBe('dark')
    /* 外壳上不再有这个入口 */
    expect(screen.queryByRole('button', { name: /换成(纸色|暖墨)/ })).toBeNull()
    /* 走设置页切：固定成纸色后，系统再怎么切都不动 */
    fireEvent.click(railBtn('设置'))
    const group = await screen.findByRole('group', { name: '主题' })
    fireEvent.click(within(group).getByRole('button', { name: '纸色' }))
    expect(shownTheme()).toBe('light')
    await waitFor(() => expect(persisted().theme).toBe('light'))
    sys.set(false)
    sys.set(true)
    expect(shownTheme()).toBe('light')
  })

  test('设置 → 常规 → 主题：三态可选，选回跟随系统就重新跟系统走', async () => {
    const sys = fakeSystem(false)
    await ready({ theme: 'dark' })
    fireEvent.click(railBtn('设置'))
    const group = await screen.findByRole('group', { name: '主题' })
    expect(within(group).getByRole('button', { name: '暖墨' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(within(group).getByRole('button', { name: '纸色' }))
    expect(shownTheme()).toBe('light')
    await waitFor(() => expect(persisted().theme).toBe('light'))
    fireEvent.click(within(group).getByRole('button', { name: '跟随系统' }))
    await waitFor(() => expect(persisted().theme).toBe('system'))
    expect(within(group).getByRole('button', { name: '跟随系统' })).toHaveAttribute('aria-pressed', 'true')
    sys.set(true)
    expect(shownTheme()).toBe('dark')
  })
})

/* ─────────────────────────────── 导航 ─────────────────────────────── */

describe('侧栏：每个页面', () => {
  test('默认页是我的一天：标题栏带是「我的一天 · 第 N 周」（不带归属），问候语是当天日期', async () => {
    await ready()
    expect(railBtn('我的一天')).toHaveAttribute('aria-current', 'page')
    expect(h1()).toHaveTextContent('我的一天')
    /* v4 S5：副标题不带归属前缀（归属在侧栏顶部一直看得见） */
    const sub = document.querySelector('.tb .tb-sub')!
    expect(sub).toHaveTextContent(`第 ${isoWeek(today())} 周`)
    expect(sub.textContent).not.toMatch(/工程 ·|日常 ·|全部 ·/)
    /* 当天的日期是内容区的宋体问候语 */
    expect(document.querySelector('.greet')).toHaveTextContent(dayTitle(today()))
    const heading = screen.getByRole('heading', { level: 2, name: /要做/ })
    expect(heading).toBeInTheDocument()
    expect(heading).toHaveClass('h2row')
    expect(within(heading).getByRole('button', { name: '筛选' })).toBeInTheDocument()
    expect(within(heading).getByRole('button', { name: '多选' })).toBeInTheDocument()
  })

  test.each([
    ['日历', () => expect(document.querySelector('.calview')).toBeTruthy()],
    ['全部事项', () => {
      /* 视图清单进了侧栏的「本页上下文」段（v4 S1：图标栏 + 索引栏合并） */
      expect(document.querySelector('.side-ctx')).toBeTruthy()
      expect(sideCtx().getByRole('button', { name: /^全部/ })).toHaveAttribute('aria-current', 'true')
    }],
    ['统计', () => expect(h1()).toHaveTextContent('统计')],
    ['搜索', () => {
      expect(h1()).toHaveTextContent('搜索')
      expect(screen.getByRole('textbox', { name: '搜索事项' })).toBeInTheDocument()
    }],
    ['设置', () => {
      expect(screen.getByRole('dialog', { name: '常规' })).toBeInTheDocument()
      expect(screen.getByRole('navigation', { name: '设置分组' })).toBeInTheDocument()
      expect(h1()).toHaveTextContent('我的一天')
    }],
    ['我的一天', () => expect(document.querySelector('.greet')).toHaveTextContent(dayTitle(today()))],
  ] as const)('点「%s」进到对应页面，按钮带 aria-current，展开态图标加名字', async (name, check) => {
    await ready({ page: name === '我的一天' ? 'stats' : 'myday' })
    const btn = railBtn(name)
    expect(btn.tabIndex).toBe(0)                 // 键盘 Tab 能走到
    expect(btn.getAttribute('title')).toMatch(new RegExp(`^${name}`))  // 设置的 title 带「（Ctrl+,）」尾巴
    expect(btn.querySelector('.label')).toHaveTextContent(name)   // v4：侧栏展开时图标带名字
    fireEvent.click(btn)
    if (name === '设置') {
      expect(btn).not.toHaveAttribute('aria-current')
      expect(document.querySelector('.side [aria-current="page"]')).toHaveAttribute('aria-label', '我的一天')
    } else await waitFor(() => expect(railBtn(name)).toHaveAttribute('aria-current', 'page'))
    check()
    /* 同一时刻只有一个选中 */
    expect(document.querySelectorAll('.side button[aria-current="page"]')).toHaveLength(1)
  })

  test('没有上下文内容的页面那段不渲染，留白把底栏顶下去', async () => {
    await ready()
    /* 我的一天现在有上下文（月历+日志），不在这份名单里 */
    for (const name of ['日历', '统计', '搜索']) {
      fireEvent.click(railBtn(name))
      await waitFor(() => expect(railBtn(name)).toHaveAttribute('aria-current', 'page'))
      expect(document.querySelector('.side-ctx')).toBeNull()
      /* 收起/展开是整个侧栏的事，任何页面都在 */
      expect(screen.getByRole('button', { name: '收起侧栏' })).toBeInTheDocument()
    }
  })
})

describe('侧栏上下文：全部事项的每一项', () => {
  const idx = () => sideCtx()

  test.each([
    ['全部', '全部事项', 'all'],
    ['待办', '待办', 'WORK_TASK'],
    ['问题', '问题', 'SITE_ISSUE'],
    ['记录', '记录', 'WORK_NOTE'],
    ['有截止', '有截止', 'plan'],
  ] as const)('点「%s」：标题换成「%s」、带 aria-current、记进偏好', async (label, title, view) => {
    await ready({ page: 'all', view: label === '全部' ? 'WORK_TASK' : 'all' })
    fireEvent.click(idx().getByRole('button', { name: new RegExp(`^${label}`) }))
    await waitFor(() => expect(h1()).toHaveTextContent(title))
    expect(idx().getByRole('button', { name: new RegExp(`^${label}`) })).toHaveAttribute('aria-current', 'true')
    await waitFor(() => expect(persisted()).toMatchObject({ page: 'all', view }))
  })

  test('清单：把当前筛选存成清单 → 出现在索引栏 → 点开 → 删除', async () => {
    await ready({ page: 'all', view: 'all' })
    const saveBtn = idx().getByRole('button', { name: '把当前筛选存成清单' })
    /* 没有筛选条件时存不了 */
    expect(saveBtn).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '筛选', exact: true }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '问题', exact: true }))
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    fireEvent.click(idx().getByRole('button', { name: '把当前筛选存成清单' }))
    const name = idx().getByRole('textbox', { name: '清单名称' })
    fireEvent.change(name, { target: { value: '只看问题' } })
    fireEvent.keyDown(name, { key: 'Enter' })
    await waitFor(() => expect(calls).toContain('filters.save'))

    const saved = await waitFor(() => idx().getByRole('button', { name: '只看问题' }))
    fireEvent.click(saved)
    await waitFor(() => expect(h1()).toHaveTextContent('只看问题'))
    expect(idx().getByRole('button', { name: '只看问题' })).toHaveAttribute('aria-current', 'true')

    fireEvent.click(idx().getByRole('button', { name: '删除清单 只看问题' }))
    await waitFor(() => expect(idx().queryByRole('button', { name: '只看问题' })).toBeNull())
    expect(calls).toContain('filters.delete')
  })
})

describe('设置对话框（v4 批次 3）', () => {
  test('分组齐全，保留原页上下文；主题在「常规」', async () => {
    await ready({ page: 'all' })
    fireEvent.click(railBtn('设置'))
    expect(document.querySelector('.side-ctx')).toBeTruthy()
    expect(screen.getByRole('navigation', { name: '设置分组' })).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: '常规' })).toBeInTheDocument()
    for (const id of ['set-general', 'set-capture', 'set-remind', 'set-sync', 'set-remote', 'set-backup', 'set-templates', 'set-status']) {
      expect(document.getElementById(id), `#${id}`).toBeTruthy()
    }
    expect(document.getElementById('set-danger')).toBeNull()
    /* 主题开关在「常规」 */
    const general = document.getElementById('set-general')!.closest('section')!
    expect(within(general).getByRole('group', { name: '主题' })).toBeInTheDocument()
  })
})

describe('旧的界面偏好落到新页面', () => {
  test('旧的「列表 + 我的一天」→ 我的一天', async () => {
    await ready({ page: 'list', view: 'myday' })
    expect(railBtn('我的一天')).toHaveAttribute('aria-current', 'page')
    expect(document.querySelector('.greet')).toHaveTextContent(dayTitle(today()))
  })

  test('旧的「列表 + today」→ 我的一天', async () => {
    await ready({ page: 'list', view: 'today' })
    expect(railBtn('我的一天')).toHaveAttribute('aria-current', 'page')
    expect(document.querySelector('.greet')).toHaveTextContent(dayTitle(today()))
  })

  test.each([
    ['SITE_ISSUE', '问题'],
    ['WORK_TASK', '待办'],
    ['WORK_NOTE', '记录'],
    ['plan', '有截止'],
    ['all', '全部'],
  ] as const)('旧的「列表 + %s」→ 全部事项下的「%s」', async (view, label) => {
    await ready({ page: 'list', view })
    expect(railBtn('全部事项')).toHaveAttribute('aria-current', 'page')
    expect(sideCtx().getByRole('button', { name: new RegExp(`^${label}`) })).toHaveAttribute('aria-current', 'true')
  })

  test.each([
    ['calendar', '日历'],
    ['stats', '统计'],
  ] as const)('旧的 %s 照旧', async (page, label) => {
    await ready({ page, view: 'WORK_TASK' })
    expect(railBtn(label)).toHaveAttribute('aria-current', 'page')
  })

  test('不认识的值回到我的一天', async () => {
    expect(resolveNav({ page: 'bogus' } as unknown as UiPrefs)).toEqual({ page: 'myday', view: 'all', mydayView: 'list' })
    expect(resolveNav({ page: 'list' })).toEqual({ page: 'myday', view: 'all', mydayView: 'list' })
    expect(resolveNav({})).toEqual({ page: 'myday', view: 'all', mydayView: 'list' })
    await ready({ page: 'bogus', view: 'nope' } as unknown as UiPrefs)
    expect(railBtn('我的一天')).toHaveAttribute('aria-current', 'page')
  })

  test('新界面不再写旧值 list', async () => {
    await ready({ page: 'list', view: 'SITE_ISSUE' })
    fireEvent.click(railBtn('统计'))
    await waitFor(() => expect(persisted().page).toBe('stats'))
    expect(saves.every(s => s.page !== 'list')).toBe(true)
  })
})

describe('Ctrl+F', () => {
  test('跳到「搜索」并把焦点放进搜索框', async () => {
    await ready({ page: 'stats' })
    fireEvent.keyDown(document.body, { key: 'f', ctrlKey: true })
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '搜索事项' })))
    expect(railBtn('搜索')).toHaveAttribute('aria-current', 'page')
  })

  test('找回的范围是全部事项：搜得到不在「我的一天」里的事项', async () => {
    await ready()
    fireEvent.keyDown(document.body, { key: 'f', ctrlKey: true })
    const box = await screen.findByRole('textbox', { name: '搜索事项' })
    fireEvent.change(box, { target: { value: '塔吊司机' } })
    /* 命中词被 <mark> 包起来了，按节点 textContent 对（批次 5 起命中句分节点渲染） */
    await screen.findByText((_, el) =>
      el?.classList.contains('t') === true && el.textContent === '塔吊司机证件复印件未上墙')
    /* Esc：有词先清词，没词就松开焦点 */
    act(() => box.focus())
    fireEvent.keyDown(box, { key: 'Escape' })
    expect((box as HTMLInputElement).value).toBe('')
    expect(document.activeElement).toBe(box)
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(document.activeElement).not.toBe(box)
  })
})

describe('侧栏收起', () => {
  test('收起成 52px 图标栏：上下文段不渲染；重开软件仍然是收起的', async () => {
    await ready({ page: 'all' })
    expect(document.querySelector('.side-ctx')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '收起侧栏' }))
    const app = document.querySelector('.app')!
    await waitFor(() => expect(app).toHaveClass('side-collapsed'))
    /* v4：收起是整根侧栏变窄，上下文段整个不渲染 */
    expect(document.querySelector('.side-ctx')).toBeNull()
    expect(screen.getByRole('button', { name: '展开侧栏' })).toBeInTheDocument()
    await waitFor(() => expect(persisted().indexCollapsed).toBe(true))

    /* 重开：用刚才存下的偏好 */
    const prefs = persisted()
    act(() => { document.body.innerHTML = '' })
    await ready(prefs)
    expect(document.querySelector('.app')).toHaveClass('side-collapsed')
    expect(document.querySelector('.side-ctx')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '展开侧栏' }))
    await waitFor(() => expect(document.querySelector('.app')).not.toHaveClass('side-collapsed'))
    expect(document.querySelector('.side-ctx')).toBeTruthy()
    await waitFor(() => expect(persisted().indexCollapsed).toBe(false))
  })
})

/* ─────────────────────────────── 详情 ─────────────────────────────── */

describe('详情：宽、窄两种形态', () => {
  test('详情定位只由形态类决定，窗口宽度媒体查询不能覆盖它', () => {
    const offenders: string[] = []
    for (const name of ['app.css', 'views.css', 'v3.css']) {
      const source = readFileSync(join(process.cwd(), 'app', 'src', 'styles', name), 'utf8')
      const css = postcss.parse(source, { from: name })
      css.walkAtRules('media', media => {
        if (!/\b(?:min|max)-width\b/.test(media.params)) return
        media.walkRules(rule => {
          if (rule.selectors.some(sel => /\.(?:detail-host(?:\.(?:inline|drawer))?|detailpane|detail-backdrop)$/.test(sel))) offenders.push(`${name}: ${rule.selector}`)
          if (rule.selector.includes('.app')) rule.walkDecls(decl => {
            if (decl.prop === 'display' || decl.prop === 'grid-template-columns') offenders.push(`${name}: ${rule.selector} ${decl.prop}`)
          })
        })
      })
    }
    expect(offenders).toEqual([])
    const v3 = readFileSync(join(process.cwd(), 'app', 'src', 'styles', 'v3.css'), 'utf8')
    /* v4 §5.4：停靠时是 .work 里 .maincol 右边的兄弟（flex 排开，不再 sticky 吸顶）；
     * 抽屉改成绝对定位、从标题栏带下沿起贴右缘 */
    expect(v3).toMatch(/\.detail-host\s*\{[^}]*width:\s*var\(--detail-w\)[^}]*flex:\s*none/)
    expect(v3).toMatch(/\.detail-host\.drawer\s*\{[^}]*position:\s*absolute[^}]*top:\s*var\(--tb-h\)/)
    expect(v3).toMatch(/\.detail-host \.detailpane\s*\{[^}]*flex:\s*1;[^}]*min-height:\s*0/)
  })

  test('判断逻辑看 .work 宽度：放得下「列表最小宽 + 详情宽」才停靠（v4 §5.4）', () => {
    /* 1440 宽窗、侧栏展开：work = 1440 − 240 = 1200，各页都停靠（宽屏详情 400） */
    expect(detailLayout(1440 - 240, 'all', false)).toBe('inline')
    expect(detailLayout(1440 - 240, 'myday', false)).toBe('inline')
    expect(detailLayout(1440 - 240, 'myday', false, 'quad')).toBe('inline')
    expect(detailLayout(1440 - 240, 'calendar', false)).toBe('inline')
    /* 统计页永不停靠（LIST_MIN 9999） */
    expect(detailLayout(1440 - 240, 'stats', false)).toBe('drawer')
    /* 1024 窄窗（侧栏 220、详情 360）：我的一天 / 全部 / 找回停靠，四象限 / 日历抽屉 */
    const work = 1024 - 220
    expect(detailLayout(work, 'myday', true)).toBe('inline')    // 420 + 360 = 780 ≤ 804
    expect(detailLayout(work, 'all', true)).toBe('inline')      // 400 + 360 = 760 ≤ 804
    expect(detailLayout(work, 'find', true)).toBe('inline')     // 780 ≤ 804
    expect(detailLayout(work, 'myday', true, 'quad')).toBe('drawer')     // 960 > 804
    expect(detailLayout(work, 'calendar', true)).toBe('drawer')
    /* 临界值与兜底 */
    expect(detailLayout(760, 'all', true)).toBe('inline')
    expect(detailLayout(759, 'all', true)).toBe('drawer')
    /* 主区还没量出来（0）时按窄的算 */
    expect(detailLayout(0, 'all', false)).toBe('drawer')
  })

  const openFirst = async () => {
    const row = await waitFor(() => {
      const r = document.querySelector<HTMLElement>('.listpane-rows .row[data-item-id]')
      if (!r) throw new Error('还没有行')
      return r
    })
    fireEvent.click(row)
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeTruthy())
    expect(row.querySelector('.row-line > .grow')).toBeNull()
  }

  /** 假装 .work 只有这么宽（jsdom 里 clientWidth 恒为 0，会落到 innerWidth 兜底） */
  const fakeWorkWidth = async (w: number, fn: () => Promise<void>) => {
    const orig = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get(this: HTMLElement) { return this.classList.contains('work') ? w : 0 },
    })
    try { await fn() } finally {
      if (orig) Object.defineProperty(HTMLElement.prototype, 'clientWidth', orig)
      else Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth')
    }
  }

  test('主区不够宽：从右侧滑出，背后有半透明层，点一下就关；Esc 也能关', async () => {
    await fakeWorkWidth(700, async () => {
      await ready({ page: 'all', view: 'WORK_TASK' })
      await openFirst()
    expect(document.querySelector('.detail-host')).toHaveClass('drawer')
    const backdrop = document.querySelector<HTMLElement>('.detail-backdrop')!
    expect(backdrop).toBeTruthy()
    fireEvent.click(backdrop)
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeNull())
    expect(document.querySelector('.detail-backdrop')).toBeNull()

      await openFirst()
      fireEvent.keyDown(document, { key: 'Escape' })
      await waitFor(() => expect(document.querySelector('.detailpane')).toBeNull())
    })
  })

  test('主区够宽：主栏右边停靠的一条，没有半透明层；Esc 能关', async () => {
    await fakeWorkWidth(1136, async () => {
      await ready({ page: 'all', view: 'WORK_TASK' })
      await openFirst()
      expect(document.querySelector('.detail-host')).toHaveClass('inline')
      expect(document.querySelector('.detail-backdrop')).toBeNull()
      const detail = document.querySelector('.detailpane')!
      expect(detail.querySelector('.card')).toBeNull()
      expect(detail.querySelector('.props .pr')).toBeTruthy()
      expect(detail.querySelector('.dsec h4')).toBeTruthy()
      fireEvent.keyDown(document, { key: 'Escape' })
      await waitFor(() => expect(document.querySelector('.detailpane')).toBeNull())
    })
  })

  test('我的一天的行也能打开详情', async () => {
    await ready()
    await screen.findByText(FIRST)
    const text = document.querySelector('.listpane-rows .row[data-item-id] .row-title')!.textContent
    await openFirst()
    expect((screen.getByLabelText('标题') as HTMLTextAreaElement).value).toBe(text)
  })
})
