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
const h1 = () => screen.getByRole('heading', { level: 1 })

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

  test('右上角按钮：切到和当前显示相反的主题并固定下来', async () => {
    const sys = fakeSystem(true)
    await ready()
    expect(shownTheme()).toBe('dark')
    const btn = screen.getByRole('button', { name: '换成纸色' })
    fireEvent.click(btn)
    expect(shownTheme()).toBe('light')
    await waitFor(() => expect(persisted().theme).toBe('light'))
    /* 固定下来了：系统再怎么切都不动 */
    sys.set(false)
    sys.set(true)
    expect(shownTheme()).toBe('light')
    fireEvent.click(screen.getByRole('button', { name: '换成暖墨' }))
    expect(shownTheme()).toBe('dark')
    await waitFor(() => expect(persisted().theme).toBe('dark'))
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

describe('图标栏：每个页面', () => {
  test('默认页是我的一天：眉题第 N 周，标题是当天日期', async () => {
    await ready()
    expect(railBtn('我的一天')).toHaveAttribute('aria-current', 'page')
    expect(h1()).toHaveTextContent(dayTitle(today()))
    /* 眉题带当前归属：「工程 · 第 N 周」 */
    expect(screen.getByText(new RegExp(`工程 · 第 ${isoWeek(today())} 周`))).toBeInTheDocument()
    const heading = screen.getByRole('heading', { level: 2, name: /要做/ })
    expect(heading).toBeInTheDocument()
    expect(heading).toHaveClass('h2row')
    expect(within(heading).getByRole('button', { name: '筛选' })).toBeInTheDocument()
    expect(within(heading).getByRole('button', { name: '多选' })).toBeInTheDocument()
  })

  test.each([
    ['日历', () => expect(document.querySelector('.calview')).toBeTruthy()],
    ['全部事项', () => expect(screen.getByRole('navigation', { name: '全部事项' })).toBeInTheDocument()],
    ['统计', () => expect(h1()).toHaveTextContent('统计')],
    ['找回', () => {
      expect(h1()).toHaveTextContent('找回')
      expect(screen.getByRole('textbox', { name: '搜索事项' })).toBeInTheDocument()
    }],
    ['设置', () => {
      expect(h1()).toHaveTextContent('设置')
      expect(screen.getByRole('navigation', { name: '设置' })).toBeInTheDocument()
    }],
    ['我的一天', () => expect(h1()).toHaveTextContent(dayTitle(today()))],
  ] as const)('点「%s」进到对应页面，按钮带 aria-current，只有图标', async (name, check) => {
    await ready({ page: name === '我的一天' ? 'stats' : 'myday' })
    const btn = railBtn(name)
    expect(btn.tabIndex).toBe(0)                 // 键盘 Tab 能走到
    expect(btn).toHaveAttribute('title', name)
    expect(btn.textContent).toBe('')             // 不带文字
    fireEvent.click(btn)
    await waitFor(() => expect(railBtn(name)).toHaveAttribute('aria-current', 'page'))
    check()
    /* 同一时刻只有一个选中 */
    expect(rail().getAllByRole('button').filter(b => b.getAttribute('aria-current') === 'page')).toHaveLength(1)
  })

  test('没有索引内容的页面整列不显示，也没有收起按钮', async () => {
    await ready()
    /* 我的一天现在有索引（月历+日志），不在这份名单里 */
    for (const name of ['日历', '统计', '找回']) {
      fireEvent.click(railBtn(name))
      await waitFor(() => expect(railBtn(name)).toHaveAttribute('aria-current', 'page'))
      expect(document.querySelector('.idx')).toBeNull()
      expect(screen.queryByRole('button', { name: '收起这一栏' })).toBeNull()
      expect(screen.queryByRole('button', { name: '展开这一栏' })).toBeNull()
    }
  })
})

describe('索引栏：全部事项的每一项', () => {
  const idx = () => within(screen.getByRole('navigation', { name: '全部事项' }))

  test.each([
    ['全部', '全部事项', 'all'],
    ['待办', '待办', 'WORK_TASK'],
    ['问题', '问题', 'SITE_ISSUE'],
    ['记录', '记录', 'WORK_NOTE'],
    ['计划内', '计划内', 'plan'],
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

describe('设置的索引栏', () => {
  test('分节齐全，点一节就滚到那一节', async () => {
    const scrolled: string[] = []
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this.id) }
    await ready({ page: 'settings' })
    const idx = within(screen.getByRole('navigation', { name: '设置' }))
    const names = idx.getAllByRole('button').map(b => b.textContent)
    /* 批次 7 r1：「随手记」一节进索引，排在常规后面（和页面上的位置一致） */
    expect(names.slice(0, 7)).toEqual(['常规', '随手记', '提醒与系统', '与手机同步', '用手机浏览器打开', '备份与导出', '常用清单'])
    fireEvent.click(idx.getByRole('button', { name: '随手记' }))
    expect(scrolled.at(-1)).toBe('set-capture')
    expect(idx.getByRole('button', { name: '随手记' })).toHaveAttribute('aria-current', 'true')
    fireEvent.click(idx.getByRole('button', { name: '备份与导出' }))
    expect(scrolled.at(-1)).toBe('set-backup')
    expect(idx.getByRole('button', { name: '备份与导出' })).toHaveAttribute('aria-current', 'true')
    /* 主题开关从「提醒与系统」移到了「常规」 */
    const general = document.getElementById('set-general')!.closest('section')!
    expect(within(general).getByRole('group', { name: '主题' })).toBeInTheDocument()
  })
})

describe('旧的界面偏好落到新页面', () => {
  test('旧的「列表 + 我的一天」→ 我的一天', async () => {
    await ready({ page: 'list', view: 'myday' })
    expect(railBtn('我的一天')).toHaveAttribute('aria-current', 'page')
    expect(h1()).toHaveTextContent(dayTitle(today()))
  })

  test('旧的「列表 + today」→ 我的一天', async () => {
    await ready({ page: 'list', view: 'today' })
    expect(railBtn('我的一天')).toHaveAttribute('aria-current', 'page')
    expect(h1()).toHaveTextContent(dayTitle(today()))
  })

  test.each([
    ['SITE_ISSUE', '问题'],
    ['WORK_TASK', '待办'],
    ['WORK_NOTE', '记录'],
    ['plan', '计划内'],
    ['all', '全部'],
  ] as const)('旧的「列表 + %s」→ 全部事项下的「%s」', async (view, label) => {
    await ready({ page: 'list', view })
    expect(railBtn('全部事项')).toHaveAttribute('aria-current', 'page')
    const idx = within(screen.getByRole('navigation', { name: '全部事项' }))
    expect(idx.getByRole('button', { name: new RegExp(`^${label}`) })).toHaveAttribute('aria-current', 'true')
  })

  test.each([
    ['calendar', '日历'],
    ['stats', '统计'],
    ['settings', '设置'],
  ] as const)('旧的 %s 照旧', async (page, label) => {
    await ready({ page, view: 'WORK_TASK' })
    expect(railBtn(label)).toHaveAttribute('aria-current', 'page')
  })

  test('不认识的值回到我的一天', async () => {
    expect(resolveNav({ page: 'bogus' } as unknown as UiPrefs)).toEqual({ page: 'myday', view: 'all' })
    expect(resolveNav({ page: 'list' })).toEqual({ page: 'myday', view: 'all' })
    expect(resolveNav({})).toEqual({ page: 'myday', view: 'all' })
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
  test('跳到「找回」并把焦点放进搜索框', async () => {
    await ready({ page: 'stats' })
    fireEvent.keyDown(document.body, { key: 'f', ctrlKey: true })
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '搜索事项' })))
    expect(railBtn('找回')).toHaveAttribute('aria-current', 'page')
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

describe('索引栏收起', () => {
  test('收起后主区左上角出现展开按钮；重开软件仍然是收起的', async () => {
    await ready({ page: 'all' })
    fireEvent.click(screen.getByRole('button', { name: '收起这一栏' }))
    await waitFor(() => expect(screen.queryByRole('navigation', { name: '全部事项' })).toBeNull())
    expect(screen.getByRole('button', { name: '展开这一栏' })).toBeInTheDocument()
    await waitFor(() => expect(persisted().indexCollapsed).toBe(true))

    /* 重开：用刚才存下的偏好 */
    const prefs = persisted()
    act(() => { document.body.innerHTML = '' })
    await ready(prefs)
    expect(screen.queryByRole('navigation', { name: '全部事项' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '展开这一栏' }))
    expect(screen.getByRole('navigation', { name: '全部事项' })).toBeInTheDocument()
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
    /* v4：停靠栏用 flex，媒体查询只调内部留白/缩略图，不决定停靠形态。 */
    expect(v3).toMatch(/\.detail-host\.inline\s*\{[^}]*width:\s*var\(--detail-w\)[^}]*display:\s*flex/)
    expect(v3).toMatch(/\.detail-host \.detailpane\s*\{[^}]*flex:\s*1;[^}]*min-height:\s*0/)
  })

  test('判断逻辑看主区宽度：放得下 620 纸页 + 20 间距 + 440 详情（加两侧 28）才是卡片', () => {
    expect(detailLayout(1136, 620, 20)).toBe('inline')
    expect(detailLayout(1135, 620, 20)).toBe('drawer')
    /* 1440 宽窗口、索引栏展开：主区 1440 − 68 − 236 = 1136，刚好放得下 */
    expect(detailLayout(1440 - 68 - 236, 620, 20)).toBe('inline')
    /* 1024 宽窗口：抽屉 */
    expect(detailLayout(1024 - 68 - 236, 620, 20)).toBe('drawer')
    /* 纸页更宽的页面按它自己的规定宽度算：先改抽屉，纸页不先变窄 */
    expect(detailLayout(1372, 720, 28)).toBe('inline')
    expect(detailLayout(1243, 720, 28)).toBe('drawer')
    expect(detailLayout(1372, 980, 28)).toBe('drawer')
    /* 主区还没量出来（0）时按窄的算 */
    expect(detailLayout(0, 620, 20)).toBe('drawer')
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

  test('主区不够宽：从右侧滑出，背后有半透明层，点一下就关；Esc 也能关', async () => {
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

  test('主区够宽：纸页右边的一张卡，没有半透明层；Esc 能关', async () => {
    const orig = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get(this: HTMLElement) { return this.classList.contains('mainwrap') ? 1136 : 0 },
    })
    try {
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
    } finally {
      if (orig) Object.defineProperty(HTMLElement.prototype, 'clientWidth', orig)
      else Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth')
    }
  })

  test('我的一天的行也能打开详情', async () => {
    await ready()
    await screen.findByText(FIRST)
    const text = document.querySelector('.listpane-rows .row[data-item-id] .row-title')!.textContent
    await openFirst()
    expect((screen.getByLabelText('标题') as HTMLTextAreaElement).value).toBe(text)
  })
})
