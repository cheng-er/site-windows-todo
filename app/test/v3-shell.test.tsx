/* v3 外观底座（P1 批次 3）：页面导航、索引栏收起、详情两种形态（1.4.4 起主题只剩浅色一套）
 *
 * 整页挂 App ＋ 内存后端。window.api 把 `app.*` 桌面方法拦在这里：
 * getUiState 回给定的偏好（模拟旧文件 / 新文件），setUiState 记下每次提交的补丁，
 * 用来验「存下来的是什么」和「重开之后是什么样」。
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import postcss from 'postcss'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import App from '../src/App'
import { today } from '../src/lib/date'
import { createMockTransport } from '../src/lib/mock-transport'
import { detailLayout } from '../src/lib/nav'
import type { UiPrefs } from '../src/lib/ui-prefs'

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

/** 假的 matchMedia：模拟「系统是深色」，用来确认 1.4.4 起界面不再跟着系统换色 */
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

/** <html> 上的 data-* 属性：1.4.4 起不再写任何主题标记 */
const htmlData = () => ({ ...document.documentElement.dataset })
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
  for (const k of Object.keys(document.documentElement.dataset)) delete document.documentElement.dataset[k]
})
afterEach(() => {
  delete window.api
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('S7 本页上下文是以页面名称标记的导航地标，收起后不渲染', async () => {
  await ready()
  /* 1.4.4 B3：我的一天的侧栏上下文（月历、日志）撤掉，只有全部事项还有视图与清单 */
  expect(screen.queryByRole('navigation', { name: '我的一天' })).toBeNull()
  expect(document.querySelector('.side-ctx')).toBeTruthy()
  fireEvent.click(railBtn('全部事项'))
  expect(screen.getByRole('navigation', { name: '全部事项' })).toHaveClass('side-ctx')
  fireEvent.click(railBtn('收起侧栏'))
  expect(screen.queryByRole('navigation', { name: '全部事项' })).toBeNull()
})

/* ─────────────────────────────── 主题 ─────────────────────────────── */

describe('主题：1.4.4 起只有浅色一套', () => {
  test('不跟系统换色：系统是深色时 <html> 也不写主题标记，也不注册系统深浅监听', async () => {
    const sys = fakeSystem(true)
    await ready()
    expect(htmlData()).toEqual({})
    expect(sys.listenerCount()).toBe(0)
    sys.set(false)
    expect(htmlData()).toEqual({})
    expect(saves.some(s => 'theme' in s)).toBe(false)
  })

  test('旧偏好带 theme（dark / system）时静默丢掉，其余字段照常生效，也不写回 theme', async () => {
    for (const theme of ['dark', 'system']) {
      fakeSystem(true)
      await ready({ theme, page: 'all', view: 'all', indexCollapsed: true } as unknown as UiPrefs)
      expect(htmlData()).toEqual({})
      expect(h1()).toHaveTextContent('全部事项')
      expect(screen.queryByRole('navigation', { name: '全部事项' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '展开侧栏' }))
      await waitFor(() => expect(persisted().indexCollapsed).toBe(false))
      expect(saves.some(s => 'theme' in s)).toBe(false)
      cleanup()
    }
  })

  test('设置里没有主题组；「常规」是启动 / 关闭两组（1.4.4 B5b）', async () => {
    await ready()
    fireEvent.click(railBtn('设置'))
    const dlg = await screen.findByRole('dialog')
    expect(within(dlg).queryByRole('group', { name: '主题' })).toBeNull()
    expect(within(dlg).queryByRole('button', { name: '纸色' })).toBeNull()
    expect(within(dlg).getByText('开机自动启动', { selector: '.set-label' })).toBeInTheDocument()
    expect(within(dlg).getByText('点窗口的关闭按钮时', { selector: '.set-label' })).toBeInTheDocument()
  })
})

/* ─────────────────────────────── 导航 ─────────────────────────────── */

describe('侧栏：每个页面', () => {
  test('默认页是全部事项的「今天」', async () => {
    await ready()
    expect(railBtn('全部事项')).toHaveAttribute('aria-current', 'page')
    expect(h1()).toHaveTextContent('今天')
    expect(document.querySelector('.item-table')).toBeTruthy()
  })

  test.each([

    ['全部事项', () => {
      /* 视图清单进了侧栏的「本页上下文」段（v4 S1：图标栏 + 索引栏合并）。
       * 1.6 段 2 起从别的页面进「全部事项」默认落在「今天」。 */
      expect(document.querySelector('.side-ctx')).toBeTruthy()
      expect(sideCtx().getByRole('button', { name: /^今天/ })).toHaveAttribute('aria-current', 'true')
    }],

    ['搜索', () => {
      expect(h1()).toHaveTextContent('搜索')
      expect(screen.getByRole('textbox', { name: '搜索事项' })).toBeInTheDocument()
    }],
    ['设置', () => {
      expect(screen.getByRole('dialog', { name: '常规' })).toBeInTheDocument()
      expect(screen.getByRole('navigation', { name: '设置分组' })).toBeInTheDocument()
      expect(h1()).toHaveTextContent('搜索')
    }],

  ] as const)('点「%s」进到对应页面，按钮带 aria-current，展开态图标加名字', async (name, check) => {
    await ready({ page: name === '搜索' ? 'all' : 'find' })
    const btn = railBtn(name)
    expect(btn.tabIndex).toBe(0)                 // 键盘 Tab 能走到
    expect(btn.getAttribute('title')).toMatch(new RegExp(`^${name}`))  // 设置的 title 带「（Ctrl+,）」尾巴
    expect(btn.querySelector('.label')).toHaveTextContent(name)   // v4：侧栏展开时图标带名字
    fireEvent.click(btn)
    if (name === '设置') {
      expect(btn).not.toHaveAttribute('aria-current')
      expect(document.querySelector('.side [aria-current="page"]')).toHaveAttribute('aria-label', '搜索')
    } else await waitFor(() => expect(railBtn(name)).toHaveAttribute('aria-current', 'page'))
    check()
    /* 同一时刻只有一个选中 */
    expect(document.querySelectorAll('.side button[aria-current="page"]')).toHaveLength(1)
  })

  test('没有上下文内容的页面那段不渲染，留白把底栏顶下去', async () => {
    await ready()
    /* 我的一天现在有上下文（月历+日志），不在这份名单里 */
    for (const name of ['搜索']) {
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
    ['今天', '今天', 'today'],
    ['全部', '全部事项', 'all'],
    ['待办', '待办', 'WORK_TASK'],
    ['问题', '问题', 'SITE_ISSUE'],
    ['记录', '记录', 'WORK_NOTE'],

  ] as const)('点「%s」：标题换成「%s」、带 aria-current、记进偏好', async (label, title, view) => {
    await ready({ page: 'all', view: label === '全部' ? 'WORK_TASK' : 'all' })
    fireEvent.click(idx().getByRole('button', { name: new RegExp(`^${label}`) }))
    await waitFor(() => expect(h1()).toHaveTextContent(title))
    expect(idx().getByRole('button', { name: new RegExp(`^${label}`) })).toHaveAttribute('aria-current', 'true')
    await waitFor(() => expect(persisted()).toMatchObject({ page: 'all', view }))
  })
})

describe('设置对话框（v4 批次 3）', () => {
  test('分组齐全，保留原页上下文；「常规」里没有主题（1.4.4）', async () => {
    await ready({ page: 'all' })
    fireEvent.click(railBtn('设置'))
    expect(document.querySelector('.side-ctx')).toBeTruthy()
    expect(screen.getByRole('navigation', { name: '设置分组' })).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: '常规' })).toBeInTheDocument()
    for (const id of ['set-general', 'set-widget', 'set-remind', 'set-sync', 'set-backup', 'set-remote', 'set-status', 'set-advanced']) {
      expect(document.getElementById(id), `#${id}`).toBeTruthy()
    }
    expect(document.getElementById('set-danger')).toBeNull()
    expect(document.getElementById('set-ai')).toBeNull()
    /* 1.4.4：主题开关删掉；B5b 起「常规」是启动 / 关闭两组 */
    const general = document.getElementById('set-general')!.closest('section')!
    expect(within(general).queryByRole('group', { name: '主题' })).toBeNull()
    expect(within(general).getByText('点窗口的关闭按钮时', { selector: '.set-label' })).toBeInTheDocument()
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
    /* 统计页永不停靠（LIST_MIN 9999） */
    /* 1024 窄窗（侧栏 220、详情 360）：我的一天 / 全部 / 找回停靠，四象限 / 日历抽屉 */
    const work = 1024 - 220
    expect(detailLayout(work, 'all', true)).toBe('inline')      // 400 + 360 = 760 ≤ 804
    expect(detailLayout(work, 'find', true)).toBe('inline')     // 780 ≤ 804
    /* 临界值与兜底 */
    expect(detailLayout(760, 'all', true)).toBe('inline')
    expect(detailLayout(759, 'all', true)).toBe('drawer')
    /* 主区还没量出来（0）时按窄的算 */
    expect(detailLayout(0, 'all', false)).toBe('drawer')
  })

  const openFirst = async () => {
    const row = await waitFor(() => {
      const r = document.querySelector<HTMLElement>('.listpane-rows .row[data-item-id], .item-table [data-item-id]')
      if (!r) throw new Error('还没有行')
      return r
    })
    // 待办表格（1.6 段 1）的行是 <tr>，标题列里有「打开」按钮；
    // 列表页仍是点整行。两种入口都打开同一份详情。
    if (row.tagName === 'TR') {
      fireEvent.click(row.querySelector<HTMLElement>('.it-open')!)
    } else {
      fireEvent.click(row)
      expect(row.querySelector('.row-line > .grow')).toBeNull()
    }
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeTruthy())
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

  test('列表页（问题）：主区够宽时详情停靠，不遮列表', async () => {
    await fakeWorkWidth(1136, async () => {
      await ready({ page: 'all', view: 'SITE_ISSUE' })
      await openFirst()
      const host = document.querySelector('.detail-host')!
      expect(host).toHaveClass('inline')
      expect(host).not.toHaveClass('drawer')
      expect(host).not.toHaveClass('peek')
      expect(document.querySelector('.detail-backdrop')).toBeNull()
      expect(document.querySelector('.app-shell')).toHaveClass('detail-inline')
      fireEvent.click(document.querySelector<HTMLElement>('.detail-close')!)
      await waitFor(() => expect(document.querySelector('.detailpane')).toBeNull())
    })
  })

  test('列表页（问题）：窄窗详情从右侧滑出，带遮罩；点遮罩关闭', async () => {
    await fakeWorkWidth(700, async () => {
      await ready({ page: 'all', view: 'SITE_ISSUE' })
      await openFirst()
      const host = document.querySelector('.detail-host')!
      expect(host).toHaveClass('drawer')
      expect(host).not.toHaveClass('inline')
      expect(document.querySelector('.detail-backdrop')).toBeTruthy()
      fireEvent.click(document.querySelector<HTMLElement>('.detail-backdrop')!)
      await waitFor(() => expect(document.querySelector('.detailpane')).toBeNull())
    })
  })

  test('待办表格：详情浮在表格上，不挤压表格、没有遮罩；× 与 Esc 都能关', async () => {
    await fakeWorkWidth(700, async () => {
      await ready({ page: 'all', view: 'WORK_TASK' })
      await openFirst()
      const host = document.querySelector('.detail-host')!
      // 1.6 段 1 规格 12：这一页一律浮窗，不再随 .work 宽度在 inline / drawer 之间切。
      expect(host).toHaveClass('peek')
      expect(host).not.toHaveClass('inline')
      expect(host).not.toHaveClass('drawer')
      expect(document.querySelector('.detail-backdrop')).toBeNull()
      expect(document.querySelector('.app-shell')).not.toHaveClass('detail-inline')
      // 表格还在原地：浮窗是绝对定位，不参与主栏的 flex 计算。
      expect(document.querySelector('.mainwrap .item-table')).toBeTruthy()
      fireEvent.click(document.querySelector<HTMLElement>('.detail-close')!)
      await waitFor(() => expect(document.querySelector('.detailpane')).toBeNull())
      expect(document.querySelector('.detail-backdrop')).toBeNull()

      await openFirst()
      fireEvent.keyDown(document, { key: 'Escape' })
      await waitFor(() => expect(document.querySelector('.detailpane')).toBeNull())
    })
  })

  test('待办表格：主区够宽也不改成停靠，仍是浮窗；属性区和备注都在', async () => {
    await fakeWorkWidth(1136, async () => {
      await ready({ page: 'all', view: 'WORK_TASK' })
      await openFirst()
      expect(document.querySelector('.detail-host')).toHaveClass('peek')
      expect(document.querySelector('.detail-backdrop')).toBeNull()
      const detail = document.querySelector('.detailpane')!
      expect(detail.querySelector('.card')).toBeNull()
      expect(detail.querySelector('.props .pr')).toBeTruthy()
      expect(detail.querySelector('.dsec h4')).toBeTruthy()
      fireEvent.keyDown(document, { key: 'Escape' })
      await waitFor(() => expect(document.querySelector('.detailpane')).toBeNull())
    })
  })
})
