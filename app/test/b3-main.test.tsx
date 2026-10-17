import { hoverValue, expectHoverMotion } from './hover-motion'
/* 1.4.4 B3 · 主窗口：侧栏、列表行、空 / 载入 / 出错状态
 *
 * 任务单「测试」一节要求新增的回归，逐条落实：
 *   · items.list 失败 → 出错态（没能载入事项 + 原因 + 重试），没有「开始使用」、没有「还没有事项」；重试后恢复
 *   · 载入中侧栏不显示计数（I3）
 *   · 行尾拼接与丢段：只有逾期赭红、「未处理」省略、被丢段进 title
 *   · 问题圆点颜色：严重度高赭红，其余 ink3
 *   · 「今天新记」默认 4 条并可展开
 *   · 收起态的域切换：一颗按钮 + tooltip，点开选三项
 *   · 记录仍可从全部事项筛出
 *   · 悬停按钮：在 DOM 里、可聚焦、:focus-within 时可见（平时透明且不接指针）
 * 另钉几处本批定下的值：标题栏带 48、启动骨架、AI 链接墨色、四象限发丝线分格。 */
import { readFileSync } from 'node:fs'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { ItemRow } from '../src/components/ItemRow'
import { QuadView } from '../src/components/QuadView'
import { addDays, setToday } from '../src/lib/date'
import { rowTail } from '../src/lib/row-tail'
import type { Transport } from '@core/client.ts'
import type { Item } from '../src/types'
import type { UiPrefs } from '../src/lib/ui-prefs'
import { cs, cssSource, declared, injectAppCss } from './css-cascade'

const DAY = '2026-09-29'
/* App 的 TanStack QueryClient 是模块级单例：上一条用例的缓存（空库 / 出错后的数据）会盖住
 * 下一条的「载入中 / 出错」首帧。每条用例 resetModules 后重新载入 App 及它用的 date 模块，
 * 让每次挂载都从空缓存起步；React 等外部依赖不受影响。 */
type AppMod = typeof import('../src/App')
type DateMod = typeof import('../src/lib/date')
type MockMod = typeof import('../src/lib/mock-transport')
let App: AppMod['default']
let appDate: DateMod
let createMockTransport: MockMod['createMockTransport']
const today = () => appDate.today()
let transport: Transport
let calls: string[] = []
/** items.list 的拦截：返回 'fail' 走失败，返回 Promise 就挂起到它 resolve */
let listHook: (() => 'fail' | Promise<void> | null) | null = null
let saves: UiPrefs[] = []

function mountApi(prefs: UiPrefs = {}, scenario: 'normal' | 'empty' = 'normal') {
  transport = createMockTransport({ scenario, net: 'instant', today })
  calls = []
  saves = []
  window.api = {
    request: async (method: string, params: unknown) => {
      calls.push(method)
      if (method === 'app.startupStatus') return { ok: true as const, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
      if (method === 'app.getUiState') return { ok: true as const, value: { prefs, warning: null } }
      if (method === 'app.setUiState') { saves.push(params as UiPrefs); return { ok: true as const, value: {} } }
      if (method === 'items.list' && listHook) {
        const h = listHook()
        if (h === 'fail') return { ok: false as const, code: 'INTERNAL', message: 'database is locked' }
        if (h) await h
      }
      try { return { ok: true as const, value: await transport.send(method, params) } }
      catch (e) { return { ok: false as const, code: 'ERR', message: String((e as Error).message ?? e) } }
    },
    subscribe: cb => transport.onChange(cb),
    onFocusItem: () => () => {},
    onQuickAdd: () => () => {},
  }
}

const rail = () => within(screen.getByRole('navigation', { name: '页面' }))

beforeEach(async () => {
  vi.resetModules()
  appDate = await import('../src/lib/date')
  App = (await import('../src/App')).default
  createMockTransport = (await import('../src/lib/mock-transport')).createMockTransport
  appDate.setToday(DAY)
  setToday(DAY)
  Element.prototype.scrollIntoView = function () {}
  listHook = null
})
afterEach(() => {
  cleanup()
  delete window.api
  appDate.setToday(null)
  setToday(null)
  vi.restoreAllMocks()
})

/* ─────────────────────────────── 出错态（I1） ─────────────────────────────── */

test('B4 r1：详情更多操作和行菜单完全一致，Esc 只关菜单并归还焦点', async () => {
  mountApi()
  render(<App />)
  await waitFor(() => expect(document.querySelector('.row-menu')).toBeTruthy())
  const rowMore = document.querySelector<HTMLButtonElement>('.row-menu')!
  rowMore.focus()
  fireEvent.click(rowMore)
  const snapshot = () => screen.getAllByRole('menuitem').map(e => ({ text: e.textContent, disabled: (e as HTMLButtonElement).disabled }))
  const rowActions = snapshot()
  fireEvent.keyDown(document.body, { key: 'Escape' })
  const more = screen.getByRole('button', { name: '详情更多操作' })
  more.focus()
  fireEvent.click(more)
  expect(more).toHaveAttribute('aria-expanded', 'true')
  expect(snapshot()).toEqual(rowActions)
  expect(screen.getAllByRole('menuitem')[0]).toHaveFocus()
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
  expect(screen.getAllByRole('menuitem')[1]).toHaveFocus()
  fireEvent.keyDown(document.body, { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
  expect(screen.getByRole('region', { name: '详情' })).toBeInTheDocument()
  expect(more).toHaveFocus()
  expect(more).toHaveAttribute('aria-expanded', 'false')
  fireEvent.keyDown(document.body, { key: 'Escape' })
  expect(screen.queryByRole('region', { name: '详情' })).toBeNull()
})

test('B4 r1 M2：未完成待办点完成，权威回包成功后显示成功 toast', async () => {
  mountApi()
  const request = window.api!.request
  let release!: () => void
  const replyGate = new Promise<void>(resolve => { release = resolve })
  let writing = false
  vi.spyOn(window.api!, 'request').mockImplementation(async (method, params) => {
    if (method === 'items.toggleDone') { writing = true; await replyGate }
    return request(method, params)
  })
  render(<App />)
  const complete = (await screen.findAllByRole('button', { name: '标记完成', exact: true }))[0]!
  fireEvent.click(complete)
  await waitFor(() => expect(writing).toBe(true))
  expect(document.querySelector('.toast')).toBeNull()
  release()
  await waitFor(() => expect(document.querySelector('.toast:not(.err)')).toHaveTextContent('已完成'))
  expect(calls).toContain('items.toggleDone')
})

test('B4 r1 M2：完成写入失败只显示失败反馈，不误报已完成', async () => {
  mountApi()
  const request = window.api!.request
  vi.spyOn(window.api!, 'request').mockImplementation(async (method, params) => {
    if (method === 'items.toggleDone') return { ok: false as const, code: 'ERR', message: '本轮测试拒绝写入' }
    return request(method, params)
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  render(<App />)
  const complete = (await screen.findAllByRole('button', { name: '标记完成', exact: true }))[0]!
  fireEvent.click(complete)
  await waitFor(() => expect(document.querySelector('.toast')).toHaveTextContent('操作没有完成，请重试。'))
  expect([...document.querySelectorAll('.toast')].some(e => e.textContent?.includes('已完成'))).toBe(false)
})

describe('I1 items.list 出错', () => {
  test('出错态：没能载入事项 + 中文原因（不带错误码）+ 重试；不说「还没有事项」、不出「开始使用」、不给添加行；重试后恢复', async () => {
    let fail = true
    listHook = () => (fail ? 'fail' : null)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    /* 空库场景：要是把出错当成空库，就会出「开始使用」卡——正是这条要防的 */
    mountApi({}, 'empty')
    render(<App />)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveClass('empty-state', 'load-error')
    expect(within(alert).getByText('没能载入事项')).toBeInTheDocument()
    /* 返工 r1（设计方裁定）：界面只给中文原因，错误码和英文原文不上屏，只进日志 */
    expect(alert.querySelector('.es-h')!.textContent).toBe('操作没有完成，请重试。')
    expect(document.body.textContent).not.toMatch(/错误码|INTERNAL|database is locked/)
    expect(warn.mock.calls.some(args => JSON.stringify(args).includes('INTERNAL'))).toBe(true)
    /* 出错态下没有添加行 */
    expect(document.querySelector('.newl')).toBeNull()
    expect(screen.queryByRole('textbox', { name: /添加/ })).toBeNull()
    expect(screen.queryByText('还没有事项')).toBeNull()
    expect(screen.queryByText('今天还没有安排')).toBeNull()
    expect(screen.queryByRole('complementary', { name: '开始使用' })).toBeNull()
    expect(document.querySelector('.onboard')).toBeNull()
    /* 载入失败时侧栏也不报计数（不是 0） */
    expect(within(screen.getByRole('group', { name: '归属' })).getByRole('button', { name: '工程' })).toBeInTheDocument()

    fail = false
    fireEvent.click(within(alert).getByRole('button', { name: '重试' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(screen.queryByText('没能载入事项')).toBeNull()
    /* 恢复后按空库走：这时才轮到「开始使用」，添加行也回来 */
    await waitFor(() => expect(document.querySelector('.onboard')).toBeTruthy())
    expect(document.querySelector('.newl')).toBeTruthy()
    expect(calls.filter(c => c === 'items.list').length).toBeGreaterThanOrEqual(2)
  })

  /* 返工 r1 · I1：先成功拉到空列表，之后重拉失败——空缓存不能当成空库 */
  test('空缓存再拉取失败：进出错态（不出「开始使用」、不给添加行、不带错误码）；重试后恢复成真数据', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    mountApi({}, 'empty')
    render(<App />)
    await waitFor(() => expect(document.querySelector('.onboard')).toBeTruthy())
    expect(screen.queryByRole('alert')).toBeNull()
    /* 后台新增一条 → 订阅触发重拉，这次 items.list 失败 */
    listHook = () => 'fail'
    await transport.send('items.create', { type: 'WORK_TASK', text: '后台新增的一条' })
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText('没能载入事项')).toBeInTheDocument()
    expect(alert.querySelector('.es-h')!.textContent).not.toMatch(/错误码|INTERNAL/)
    expect(document.querySelector('.onboard')).toBeNull()
    expect(document.querySelector('.newl')).toBeNull()
    expect(screen.queryByText('还没有事项')).toBeNull()
    /* 重试成功：拿到真数据，出错态和「开始使用」都不在 */
    listHook = null
    fireEvent.click(within(alert).getByRole('button', { name: '重试' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(document.querySelector('.onboard')).toBeNull()
    expect(document.querySelector('.newl')).toBeTruthy()
    /* 那条在「全部事项」里（创建日跟真实时钟走，不一定落在钉住的「今天新记」里） */
    fireEvent.click(rail().getByRole('button', { name: '全部事项' }))
    await waitFor(() => expect([...document.querySelectorAll('.row-title')].some(t => t.textContent === '后台新增的一条')).toBe(true))
  })

  test('缓存里有旧事项时重拉失败：照旧显示旧数据，只弹失败提示，不进出错态', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    mountApi()
    render(<App />)
    await screen.findByText('补测 B 区 3 层混凝土回弹')
    listHook = () => 'fail'
    await transport.send('items.create', { type: 'WORK_TASK', text: '后台新增的一条' })
    await waitFor(() => expect(calls.filter(c => c === 'items.list').length).toBeGreaterThanOrEqual(2))
    await waitFor(() => expect(document.querySelector('.toast')).toBeTruthy())
    expect(document.querySelector('.toast')!.textContent).not.toMatch(/错误码|INTERNAL/)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('补测 B 区 3 层混凝土回弹')).toBeInTheDocument()
    expect(document.querySelector('.newl')).toBeTruthy()
  })

  test('其余页（全部事项 / 四象限 / 日历 / 统计 / 搜索）也走同一个出错态，不画空网格', async () => {
    listHook = () => 'fail'
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    mountApi({ page: 'all' }, 'empty')
    render(<App />)
    await screen.findByRole('alert')
    expect(screen.queryByText('还没有事项')).toBeNull()
    /* 六页（全部事项、我的一天清单、四象限、日历、统计、搜索）都不带错误码，也都没有添加行 */
    const check = () => {
      expect(screen.getByRole('alert')).toHaveTextContent('没能载入事项')
      expect(screen.getByRole('alert').textContent).not.toMatch(/错误码|INTERNAL/)
      expect(document.querySelector('.newl')).toBeNull()
    }
    check()
    fireEvent.click(rail().getByRole('button', { name: '我的一天' }))
    await waitFor(check)
    fireEvent.click(screen.getByRole('button', { name: '四象限' }))
    await waitFor(check)
    expect(document.querySelector('.qc4')).toBeNull()
    for (const name of ['日历', '统计', '搜索']) {
      fireEvent.click(rail().getByRole('button', { name }))
      await waitFor(check)
      expect(document.querySelector('.cg, .kpi')).toBeNull()
    }
  })
})

/* ─────────────────────────────── 载入中（I3 / I2） ─────────────────────────────── */

describe('I3 载入中侧栏不显示计数', () => {
  test('items.list 没回来：归属按钮、我的一天都不带数字；回来后才出真数', async () => {
    let release!: () => void
    const pending = new Promise<void>(r => { release = r })
    listHook = () => pending
    mountApi()
    render(<App />)
    await waitFor(() => expect(document.querySelector('.app-shell')).toBeTruthy())
    expect(calls).toContain('items.list')
    const seg = within(screen.getByRole('group', { name: '归属' }))
    expect(seg.getByRole('button', { name: '工程' }).querySelector('.ct')).toBeNull()
    expect(seg.getByRole('button', { name: '日常' }).querySelector('.ct')).toBeNull()
    expect(rail().getByRole('button', { name: '我的一天' }).querySelector('.ct')).toBeNull()
    expect(document.querySelector('.skeleton')).toBeTruthy()
    release()
    await waitFor(() => expect(seg.getByRole('button', { name: /^工程 ?\d+$/ })).toBeInTheDocument())
    expect(rail().getByRole('button', { name: '我的一天' }).querySelector('.ct')).toBeTruthy()
  })

  test('I2 启动自检没回来时先画窗口骨架：侧栏、标题栏带、内容列都在，不挂业务外壳标记', async () => {
    window.api = {
      request: () => new Promise(() => {}),
      subscribe: () => () => {},
      onFocusItem: () => () => {},
      onQuickAdd: () => () => {},
    }
    render(<App />)
    const skel = await screen.findByRole('status', { name: '正在打开数据' })
    expect(skel).toHaveClass('app', 'startup-skel')
    expect(skel).not.toHaveClass('app-shell')
    expect(skel.querySelector('nav.side')).toBeTruthy()
    expect(skel.querySelector('header.tb')).toBeTruthy()
    expect(skel.querySelector('.sheet .skeleton')).toBeTruthy()
  })
})

/* ─────────────────────────────── 侧栏 ─────────────────────────────── */

describe('侧栏', () => {
  test('只留域切换、五个页面、设置和同步：我的一天没有月历、日志', async () => {
    mountApi()
    render(<App />)
    await screen.findByText('补测 B 区 3 层混凝土回弹')
    expect([...document.querySelectorAll('.side-nav button')].map(b => b.getAttribute('aria-label')))
      .toEqual(['我的一天', '全部事项', '日历', '统计', '搜索'])
    expect(document.querySelector('.side-ctx, .mg, .je')).toBeNull()
    /* 设置和同步并成一行：设置在前（左）、同步在后（右），Tab 顺序与屏幕一致；不再有 kbd 方框 */
    const foot = document.querySelector('.side-foot')!
    expect(foot.firstElementChild).toBe(within(foot as HTMLElement).getByRole('button', { name: '设置' }))
    expect(foot.querySelector('kbd')).toBeNull()
    expect(within(foot as HTMLElement).getByRole('button', { name: '设置' })).toHaveAttribute('title', '设置（Ctrl+,）')
  })

  test('收起态的域切换：一颗按钮带 tooltip，点开是三项单选菜单，选了就切并收起', async () => {
    mountApi({ indexCollapsed: true })
    render(<App />)
    await screen.findByText('补测 B 区 3 层混凝土回弹')
    expect(screen.queryByRole('group', { name: '归属' })).toBeNull()
    const btn = screen.getByRole('button', { name: '归属：工程' })
    expect(btn).toHaveAttribute('title', '归属：工程（点击切换）')
    expect(btn).toHaveAttribute('aria-haspopup', 'menu')
    expect(btn).toHaveAttribute('aria-expanded', 'false')
    expect(btn.closest('.side-dom-one')).toBeTruthy()
    fireEvent.click(btn)
    expect(btn).toHaveAttribute('aria-expanded', 'true')
    const menu = screen.getByRole('menu', { name: '归属' })
    const items = within(menu).getAllByRole('menuitemradio')
    expect(items.map(i => i.textContent!.replace('✓', ''))).toEqual(['工程', '日常', '全部'])
    expect(items[0]).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: /日常/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: '归属：日常' })).toBeInTheDocument())
    expect(screen.queryByRole('menu', { name: '归属' })).toBeNull()
    await waitFor(() => expect(Object.assign({}, ...saves).domain).toBe('daily'))
  })

  test('记录并入全部事项：筛选类型选「记录」只剩记录', async () => {
    mountApi({ page: 'all', view: 'all' })
    render(<App />)
    const title = (t: string) => [...document.querySelectorAll('.row-title')].some(el => el.textContent!.includes(t))
    await waitFor(() => expect(title('今日进场螺纹钢 12 吨')).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: '筛选' }))
    const dlg = await screen.findByRole('dialog')
    fireEvent.click(within(dlg).getByRole('button', { name: '记录' }))
    await waitFor(() => expect(screen.queryByText('补测 B 区 3 层混凝土回弹')).toBeNull())
    const rows = [...document.querySelectorAll<HTMLElement>('.listpane-rows .row[data-item-id]')]
    expect(rows.length).toBeGreaterThan(0)
    const all = await transport.send('items.list', {}) as Item[]
    for (const r of rows) expect(all.find(i => i.id === r.dataset.itemId)!.type).toBe('WORK_NOTE')
    expect(title('今日进场螺纹钢 12 吨')).toBe(true)
  })
})

/* ─────────────────────────────── 我的一天：今天新记 ─────────────────────────────── */

describe('今天新记', () => {
  /* 新记按上海创建日算，mock 的 items.create 用真实时钟——这两条不钉 DAY，跟随真实今天 */
  test('挪到要做后面、不是描边盒；默认露 4 条，「展开其余 N 条」后全露，可收起', async () => {
    appDate.setToday(null)
    mountApi({}, 'empty')
    for (let i = 1; i <= 6; i++) await transport.send('items.create', { type: 'WORK_TASK', text: `新记 ${i}` })
    await transport.send('items.create', { type: 'WORK_TASK', text: '今天要做' }).then(async r =>
      transport.send('items.setPlanDate', { id: (r as { item: Item }).item.id, date: today() }))
    render(<App />)
    const box = await screen.findByRole('listbox', { name: '今天新记' })
    const grp = box.closest('.new-grp')!
    expect(grp).toBeTruthy()
    expect(box.closest('.sticky')).toBeNull()
    /* 在「要做」之后 */
    const todo = screen.getByRole('listbox', { name: '我的一天' })
    expect(todo.compareDocumentPosition(grp) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(grp.querySelector('h2')).toHaveTextContent(/今天新记\s*6/)
    expect(box.querySelectorAll('.row')).toHaveLength(4)
    const more = screen.getByRole('button', { name: '展开其余 2 条' })
    expect(more).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(more)
    expect(box.querySelectorAll('.row')).toHaveLength(6)
    const less = screen.getByRole('button', { name: '收起' })
    expect(less).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(less)
    expect(box.querySelectorAll('.row')).toHaveLength(4)
  })

  test('不超过 4 条时没有展开入口', async () => {
    appDate.setToday(null)
    mountApi({}, 'empty')
    for (let i = 1; i <= 4; i++) await transport.send('items.create', { type: 'WORK_TASK', text: `新记 ${i}` })
    render(<App />)
    const box = await screen.findByRole('listbox', { name: '今天新记' })
    expect(box.querySelectorAll('.row')).toHaveLength(4)
    expect(screen.queryByRole('button', { name: /展开其余/ })).toBeNull()
  })
})

/* ─────────────────────────────── 行尾与圆点（纯函数 + 样式） ─────────────────────────────── */

const mk = (patch: Partial<Item> = {}): Item => ({
  id: 'b3', type: 'WORK_TASK', status: 'OPEN', text: 'B3 事项', businessDate: DAY,
  createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
  photos: [], tags: [], timeline: [], steps: [], domain: 'work', ...patch,
})

describe('行尾拼接（lib/row-tail）', () => {
  test('顺序：步骤 → 时间词 → 问题 → 严重度 → 分类 → 状态 → 其余；逾期和严重度高红；未处理省略', () => {
    const segs = rowTail(mk({
      type: 'SITE_ISSUE', category: '安全', severity: 'high', status: 'FOLLOW_UP',
      steps: [{ id: 'a', text: 'a', done: true }, { id: 'b', text: 'b', done: false }],
      dueAt: addDays(DAY, -2), remindAt: DAY + 'T15:00:00+08:00', tags: ['交接'], repeat: { kind: 'weekly' },
    }), { typeTag: true, unanswered: true })
    expect(segs.map(s => s.key)).toEqual(['stp', 'due', 'ty', 'sev', 'cat', 'st', 'unans', 'rp', 'tg'])
    expect(segs.map(s => s.label).slice(0, 6)).toEqual(['1/2', '逾期 2 天', '问题', '严重度高', '安全', '跟进中'])
    expect(segs.filter(s => s.red).map(s => s.key)).toEqual(['due', 'sev'])
    expect(segs.find(s => s.key === 'unans')!.label).toBe('提醒没回应')
    /* 「严重度高」排在分类前面；中、低不占段 */
    expect(rowTail(mk({ type: 'SITE_ISSUE', severity: 'mid' }), { typeTag: true }).map(s => s.label)).toEqual(['问题'])
    expect(rowTail(mk({ type: 'SITE_ISSUE', severity: 'low' }), { typeTag: true }).map(s => s.label)).toEqual(['问题'])

    /* 未处理省略；今天截止不红；没截止取提醒，提醒和哪天做只取一个 */
    const open = rowTail(mk({ dueAt: DAY }), { typeTag: false })
    expect(open.map(s => s.label)).toEqual(['今天截止'])
    expect(open[0]!.red).toBeUndefined()
    const rm = rowTail(mk({ myDayDate: addDays(DAY, 2), remindAt: addDays(DAY, 2) + 'T09:00:00+08:00' }), { typeTag: false })
    expect(rm.map(s => s.key)).toEqual(['rm'])
    /* 已完成：截止不再算，状态写「已完成 / 已闭环」 */
    expect(rowTail(mk({ status: 'DONE', dueAt: addDays(DAY, -5) }), { typeTag: false }).map(s => s.label)).toEqual(['已完成'])
    expect(rowTail(mk({ type: 'SITE_ISSUE', status: 'DONE' }), { typeTag: false }).map(s => s.label)).toEqual(['已闭环'])
    /* 记录：日期段在行尾（分节页不写），混排时类型写「记录」 */
    expect(rowTail(mk({ type: 'WORK_NOTE' }), { typeTag: true }).map(s => s.key)).toEqual(['date', 'ty'])
    expect(rowTail(mk({ type: 'WORK_NOTE' }), { typeTag: false, dateGrouped: true })).toEqual([])
  })
})

describe('行与状态的样式（注入真实 CSS）', () => {
  let removeCss: () => void
  beforeAll(() => { removeCss = injectAppCss() })
  afterAll(() => removeCss())

  const noop = () => {}
  const renderRow = (item: Item, extra: { onAction?: (id: string) => void; focusable?: boolean } = {}) => render(
    <div className="sheet"><div className="listpane-rows">
      <ItemRow item={item} view="all" selected={false} pending={false} selecting={false} checked={false}
        focusable={extra.focusable ?? true} onSelect={noop} onNavigate={noop} onToggle={noop} onCheck={noop}
        onCheckRange={noop} onEnterMulti={noop} onMenu={noop} onFocusRow={noop} onOpenPhoto={noop}
        onAction={extra.onAction} actionLabel={extra.onAction ? '加到今天' : undefined} />
    </div></div>,
  )

  test('行尾：段间「 · 」由 CSS 画；逾期赭红，其余 ink3；没有图标与小标底', () => {
    const { container } = renderRow(mk({ type: 'SITE_ISSUE', dueAt: addDays(DAY, -1), category: '质量' }))
    const segs = [...container.querySelectorAll<HTMLElement>('.row-meta .ms')]
    expect(segs.map(s => s.textContent)).toEqual(['逾期 1 天', '问题', '质量'])
    expect(segs.map(s => s.textContent).join('')).not.toContain('·')
    expect(cs(segs[1]!, '::before').content).toMatch(/·/)
    expect(cs(segs[0]!).color).toBe('var(--red)')
    expect(cs(segs[1]!).color).toBe('var(--ink3)')
    expect(container.querySelector('.row-meta svg, .row-meta .c, .ty, .row-flag')).toBeNull()
  })

  test('放不下从后往前丢，被丢段进行尾 title；标题保底 45%', () => {
    const ow = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!.get!
    const cw = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth')!.get!
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.matches('.row-meta .ms')) return 60
      if (this.matches('.row-box, .row-check')) return 17
      return ow.call(this) as number
    })
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) {
      return this.matches('.row-line') ? 360 : cw.call(this) as number
    })
    const { container } = renderRow(mk({ type: 'SITE_ISSUE', dueAt: addDays(DAY, -1), category: '质量', status: 'FOLLOW_UP' }))
    fireEvent(window, new Event('resize'))
    const meta = container.querySelector<HTMLElement>('.row-meta')!
    /* 预算 = 360 − 162（标题 45%）− 在流兄弟与间距 → 只够两段 */
    const shown = [...meta.querySelectorAll('.ms')].map(s => s.textContent)
    expect(shown).toEqual(['逾期 1 天', '问题'])
    expect(meta).toHaveAttribute('title', '逾期 1 天 · 问题 · 质量 · 跟进中')
    expect(meta).toHaveAttribute('data-dropped', '2')
    expect(cs(container.querySelector('.row-title')!).flexGrow).toBe('1')
  })

  test('问题圆点：行首外侧 6px、只给严重度高（赭红）；中 / 低 / 未设不画点、行尾不写；记录行左槽留空对齐（L5）', () => {
    const { container: hi } = renderRow(mk({ id: 's-high', type: 'SITE_ISSUE', severity: 'high' }))
    const dot = hi.querySelector<HTMLElement>('.idot')!
    expect(dot).toHaveClass('hi')
    expect(dot).toHaveAttribute('role', 'img')
    expect(dot.getAttribute('aria-label')).toMatch(/^问题/)
    expect(cs(dot).background).toBe('var(--red)')
    expect(cs(dot).position).toBe('absolute')
    expect(hi.querySelector('.row-meta')).toHaveTextContent('严重度高')
    cleanup()
    for (const severity of ['mid', 'low', undefined] as const) {
      const c = renderRow(mk({ id: `s-${severity}`, type: 'SITE_ISSUE', severity })).container
      expect(c.querySelector('.idot')).toBeNull()
      expect(c.querySelector('.row-meta')).not.toHaveTextContent('严重度高')
      cleanup()
    }
    expect(renderRow(mk({ id: 'task' })).container.querySelector('.idot')).toBeNull()
    cleanup()
    const note = renderRow(mk({ id: 'note', type: 'WORK_NOTE' })).container
    expect(note.querySelector('.row-date')).toHaveAttribute('aria-hidden', 'true')
    expect(note.querySelector('.row-date')!.textContent).toBe('')
  })

  /* 返工 r1 · I2 / I3 / I4：显隐只有一套，四种行逐个钉——
   *   · 平时 opacity 0 + pointer-events none；悬停、行内有焦点、选中（含勾选）时 1 + auto；
   *   · 每颗操作按钮在所在行可聚焦时都在 Tab 顺序里（tabIndex 0），Tab 到它时（:focus-within）显出来。
   * jsdom 的 :hover / :focus-within 不可靠：把同优先级的状态换成测试类，按完整层叠验证。
   * 「实际能点到」（elementFromPoint 命中按钮）在隐藏窗口里另测，见交付说明返工 r1。 */
  const inState = (row: Element, state: ':hover' | ':focus-within', fn: () => void) => {
    const cls = state === ':hover' ? 'r1-hv' : 'r1-fw'
    const style = document.createElement('style')
    style.textContent = cssSource('v3.css').replaceAll(state, `.${cls}`)
    document.head.appendChild(style)
    row.classList.add(cls)
    try { fn() } finally { row.classList.remove(cls); style.remove() }
  }
  const shown = (el: Element, why: string) => {
    expect(hoverValue(el, 'opacity'), why).toBe('1')
    expectHoverMotion(el, '--hover-opacity')
    if (why !== ':hover') expect(cs(el).opacity).toBe('1')
    expect(cs(el).pointerEvents, why).toBe('auto')
  }
  const hidden = (el: Element, why: string) => {
    expect(hoverValue(el, 'opacity'), why).toBe('0')
    expectHoverMotion(el, '--hover-opacity')
    expect(cs(el).pointerEvents, why).toBe('none')
  }
  /** 行内能 Tab 到的按钮（DOM 顺序 = Tab 顺序） */
  const tabButtons = (row: Element) => [...row.querySelectorAll<HTMLElement>('button, [tabindex]')]
    .filter(el => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled)
  const nameOf = (el: Element) => el.getAttribute('aria-label') ?? el.textContent!.trim()
  /** 一种行：平时隐藏；悬停 / 行内焦点显出；切成选中（没悬停）也显出 */
  const checkStates = (row: Element, layers: () => Element[], selectRow: () => void) => {
    /* 先把前面聚焦按钮留下的焦点拿走——不然 jsdom 的 :focus-within 让「平时」也显出 */
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    for (const l of layers()) hidden(l, '平时')
    for (const state of [':hover', ':focus-within'] as const) inState(row, state, () => { for (const l of layers()) shown(l, state) })
    selectRow()
    for (const l of layers()) shown(l, '选中、没悬停')
  }

  test('普通行：⋯ 在当前可聚焦行进 Tab 顺序；平时隐藏，悬停 / 聚焦 / 选中显出', () => {
    const node = (selected: boolean) => <div className="sheet"><div className="listpane-rows">
      <ItemRow item={mk({ id: 'p' })} view="all" selected={selected} pending={false} selecting={false} checked={false}
        focusable onSelect={noop} onNavigate={noop} onToggle={noop} onCheck={noop}
        onCheckRange={noop} onEnterMulti={noop} onMenu={noop} onFocusRow={noop} onOpenPhoto={noop} />
    </div></div>
    const { container, rerender } = render(node(false))
    const row = container.querySelector('.row')!
    expect(row).toHaveAttribute('tabindex', '0')
    expect(tabButtons(row).map(nameOf)).toEqual(['B3 事项 的更多操作'])
    const menu = container.querySelector<HTMLElement>('.row-menu')!
    expect(menu.tabIndex).toBe(0)
    menu.focus()
    expect(menu).toHaveFocus()
    checkStates(row, () => [container.querySelector('.row-menu')!], () => rerender(node(true)))
    expect(container.querySelector('.row')).toHaveAttribute('aria-selected', 'true')
    cleanup()
    /* 不是当前可聚焦行：⋯ 不进 Tab 顺序（Tab 环不变长） */
    expect(renderRow(mk({ id: 'q' }), { focusable: false }).container.querySelector<HTMLElement>('.row-menu')!.tabIndex).toBe(-1)
  })

  test('今天新记行：「加到今天」和 ⋯ 都进 Tab 顺序；平时隐藏，悬停 / 聚焦 / 选中显出', () => {
    const onMenu = vi.fn()
    const node = (selected: boolean) => <div className="sheet"><div className="listpane-rows">
      <ItemRow item={mk({ id: 'n' })} view="myday" selected={selected} pending={false} selecting={false} checked={false}
        focusable onSelect={noop} onNavigate={noop} onToggle={noop} onCheck={noop}
        onCheckRange={noop} onEnterMulti={noop} onMenu={onMenu} onFocusRow={noop} onOpenPhoto={noop}
        onAction={noop} actionLabel="加到今天" />
    </div></div>
    const { container, rerender } = render(node(false))
    const row = container.querySelector('.row')!
    expect(tabButtons(row).map(nameOf)).toEqual(['加到今天', 'B3 事项 的更多操作'])
    for (const b of tabButtons(row)) { expect(b.tabIndex).toBe(0); b.focus(); expect(b).toHaveFocus() }
    checkStates(row, () => [container.querySelector('.row-acts')!], () => rerender(node(true)))
    fireEvent.click(within(container.querySelector<HTMLElement>('.row-acts')!).getByRole('button', { name: /的更多操作$/ }))
    expect(onMenu).toHaveBeenCalledTimes(1)
    cleanup()
    const off = renderRow(mk({ id: 'n2' }), { onAction: noop, focusable: false }).container
    expect([...off.querySelectorAll<HTMLElement>('.row-acts button')].map(b => b.tabIndex)).toEqual([-1, -1])
  })

  test('四象限行：「↑ 重要」「☀ 今天」和 ⋯ 都进 Tab 顺序；.qops 和 ⋯ 平时透明且不接指针，悬停 / 聚焦 / 选中显出', () => {
    const props = { viewDay: DAY, domain: 'work' as const, pendingIds: new Set<string>(), onSelect: noop, onNavigate: noop,
      onToggle: noop, onMenu: noop, onPriority: noop, onPlan: noop, toast: noop }
    const it = mk({ id: 'qa', text: '四象限一条', dueAt: DAY })
    const { container, rerender } = render(<div className="sheet"><QuadView items={[it]} selectedId={null} {...props} /></div>)
    const row = container.querySelector('.qrow')!
    expect(row).toHaveAttribute('tabindex', '0')
    expect(tabButtons(row).map(nameOf)).toEqual(['↑ 重要', '☀ 今天', '四象限一条 的更多操作'])
    for (const b of tabButtons(row)) { expect(b.tabIndex).toBe(0); b.focus(); expect(b).toHaveFocus() }
    checkStates(row, () => [container.querySelector('.qops')!, container.querySelector('.qrow .row-menu')!],
      () => rerender(<div className="sheet"><QuadView items={[it]} selectedId="qa" {...props} /></div>))
    expect(container.querySelector('.qrow')).toHaveAttribute('aria-selected', 'true')
  })

  test('搜索结果 .hit：⋯ 进 Tab 顺序；平时透明且不接指针，悬停 / 聚焦 / 选中（没悬停）显出', async () => {
    mountApi({ page: 'find' })
    render(<App />)
    const input = await waitFor(() => { const i = document.querySelector<HTMLInputElement>('.find-search input'); expect(i).toBeTruthy(); return i! })
    fireEvent.change(input, { target: { value: '混凝土' } })
    const hit = await waitFor(() => { const h = document.querySelector<HTMLElement>('.hit'); expect(h).toBeTruthy(); return h! })
    expect(hit).toHaveAttribute('tabindex', '0')
    const menu = hit.querySelector<HTMLElement>('.row-menu')!
    expect(tabButtons(hit).map(nameOf)).toEqual([menu.getAttribute('aria-label')])
    expect(menu.tabIndex).toBe(0)
    menu.focus()
    expect(menu).toHaveFocus()
    checkStates(hit, () => [document.querySelector('.hit .row-menu')!], () => { fireEvent.click(hit) })
    expect(document.querySelector('.hit')).toHaveAttribute('aria-selected', 'true')
    /* ⋯ 不压标题和命中句：右侧固定留 32px */
    expect(cs(hit.querySelector('.b0')!).paddingRight).toBe('32px')
  })

  test('行尾让位：按钮出现的四种状态下补 --acts-w 右内边距、.ms-ao 整段藏掉；平时都露', () => {
    const { container } = renderRow(mk({ id: 'y', dueAt: DAY, tags: ['交接'] }))
    const meta = container.querySelector<HTMLElement>('.row-meta')!
    const seg = meta.querySelector('.ms')!
    seg.classList.add('ms-ao')
    expect(cs(seg).display).not.toBe('none')
    expect(cs(meta).paddingRight || '0px').toBe('0px')
    const row = container.querySelector('.row')!
    for (const state of [':hover', ':focus-within'] as const) inState(row, state, () => {
      expect(cs(seg).display, state).toBe('none')
      expect(cs(meta).paddingRight, state).toBe('var(--acts-w, 0px)')
    })
    for (const mark of ['checked']) {
      row.classList.add(mark)
      expect(cs(seg).display).toBe('none')
      row.classList.remove(mark)
    }
    row.setAttribute('aria-selected', 'true')
    expect(cs(seg).display).toBe('none')
    expect(cs(meta).paddingRight).toBe('var(--acts-w, 0px)')
  })

  test('行高 40、内容列最宽 760 居中；网格页放宽 1120', () => {
    expect(declared(document.documentElement, '--row-h')).toBe('40px')
    const { container } = render(<div className="sheet" />)
    expect(cs(container.firstElementChild!).maxWidth).toBe('var(--sheet-max, 760px)')
    expect(cssSource('v3.css')).toMatch(/\.page-myday\.view-quad \.sheet, \.page-calendar \.sheet, \.page-stats \.sheet \{ --sheet-max: 1120px; \}/)
  })

  test('统一空状态模板：标题 16/600 墨色、提示 ink2、按钮在下；出错态同一模板', () => {
    const { container } = render(<div className="sheet"><div className="empty-state">
      <strong className="es-t">标题</strong><p className="es-h">提示</p><button className="b sm es-b">按钮</button>
    </div></div>)
    const box = container.querySelector('.empty-state')!
    expect(cs(box).display).toBe('flex')
    expect(cs(box).flexDirection).toBe('column')
    expect(cs(box).alignItems).toBe('center')
    expect(cs(container.querySelector('.es-t')!).color).toBe('var(--ink)')
    expect(cs(container.querySelector('.es-t')!).fontWeight).toBe('600')
    expect(cs(container.querySelector('.es-h')!).color).toBe('var(--ink2)')
  })

  test('侧栏底部一行：设置靠左、同步小字靠右；未开启 / 已同步不带图标，失败带图标；收起态竖排', () => {
    const foot = (state: string) => render(<nav className="side"><div className="side-foot">
      <button className="sn"><svg className="i" /><span className="label">设置</span></button>
      <button className="side-sync" data-state={state}><svg className="i" /><span className="label">x</span></button>
    </div></nav>).container
    const off = foot('off')
    expect(cs(off.querySelector('.side-foot')!).display).toBe('flex')
    expect(cs(off.querySelector('.side-foot')!).flexDirection || 'row').toBe('row')
    expect(cs(off.querySelector('.side-foot .sn')!).width).toBe('auto')
    expect(cs(off.querySelector('.side-sync')!).marginLeft).toBe('auto')
    expect(cs(off.querySelector('.side-sync svg')!).display).toBe('none')
    expect(cs(foot('fail').querySelector('.side-sync svg')!).display).not.toBe('none')
    expect(cssSource('v3.css')).toMatch(/\.side-collapsed \.side-foot \{ flex-direction: column;/)
  })

  test('分组标题按 .gh：12/600 提示灰、高 28；「我的一天」计数 12 号常规提示灰', () => {
    const { container } = render(<div className="app"><nav className="side"><button className="sn on" aria-current="page">
      <span className="label">我的一天</span><span className="ct num">6</span></button></nav>
      <div className="sheet"><div className="h2row">要做<small>6 条</small></div><div className="group-head">今天</div></div></div>)
    for (const sel of ['.h2row', '.group-head']) {
      const h = container.querySelector(sel)!
      expect(cs(h).color).toBe('var(--ink3)')
      expect(cs(h).height).toBe('28px')
    }
    const ct = container.querySelector('.sn .ct')!
    expect(cs(ct).color).toBe('var(--ink3)')
    expect(cs(ct).fontWeight).toBe('400')
    expect(cs(ct).fontSize).toBe('var(--fs-xs)')
  })

  test('四象限去染底：格子透明、无圆角，十字发丝线分格；h3 不再有色块', () => {
    const { container } = render(<div className="sheet"><div className="qd">
      {[1, 2, 3, 4].map(q => <div key={q} className={`qc4 q${q}`}><h3>格</h3></div>)}
    </div></div>)
    const cell = (q: number) => container.querySelector(`.qc4.q${q}`)!
    for (const q of [1, 2, 3, 4]) {
      expect(cs(cell(q)).background, `q${q}`).toBe('transparent')
      expect(cs(cell(q)).borderRadius, `q${q}`).toMatch(/^0(px)?$/)
    }
    expect(cs(cell(1)).borderRightWidth).toBe('1px')
    expect(cs(cell(1)).borderBottomWidth).toBe('1px')
    expect(cs(cell(2)).borderBottomWidth).toBe('1px')
    expect(cs(cell(3)).borderRightWidth).toBe('1px')
    expect(cs(cell(4)).borderRightWidth || '0').toMatch(/^0(px)?$/)
    expect(cs(container.querySelector('.qc4 h3')!, '::before').content || 'none').toMatch(/^(none|normal|)$/)
  })

  test('AI 链接改墨色：今日摘要的链接、链接按钮都是 ink；焦点圈 2px --ring、offset 2', () => {
    const css = cssSource('v3.css')
    expect(css).toMatch(/\.gloss \.ga \.lk \{ color: var\(--ink\); \}/)
    expect(css).toMatch(/button\.lk \{[^}]*color: var\(--ink\);/)
    expect(css).toMatch(/button\.lk:focus-visible \{ outline: 2px solid var\(--ring\); outline-offset: 2px;/)
    expect(css).toMatch(/\.gloss \.sgn \.gt:focus-visible \{ outline: 2px solid var\(--ring\); outline-offset: 2px;/)
    /* 主窗口样式里不再用 --ai（设置页的两处归 B5b，不在 v3.css） */
    expect(css.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/var\(--ai\)/)
  })

  test('日历页日期数字（去我的一天看那天的入口）有悬停和按下两态', () => {
    const views = cssSource('views.css')
    expect(views).toMatch(/\.cd:not\(\.t\) \.dn-go:hover > span \{/)
    expect(views).toMatch(/\.cd:not\(\.t\) \.dn-go:active > span \{/)
  })
})

/* ─────────────────────────────── 标题栏带 ─────────────────────────────── */

describe('标题栏带 48', () => {
  test('--tb-h 48；main.ts 的 titleBarOverlay 高度跟着改，其余不动', () => {
    expect(readFileSync('app/src/styles/tokens.css', 'utf8')).toMatch(/--tb-h:\s+48px;/)
    const main = readFileSync('main/src/main.ts', 'utf8')
    expect(main).toMatch(/const TITLEBAR_H = 48\b/)
    expect(main).toMatch(/height: TITLEBAR_H - 1/)
  })
})

/* ─────────────────────────────── 返工 r2：量宽替身下的行尾 / 按钮层回归 ─────────────────────────────── */

/* jsdom 没有布局：这里装一套「量宽替身」——宽度和位置按 DOM 当下的状态算，显隐走注入的真实 CSS 层叠
 * （declared 判 display:none），所以 RowMeta 自己挂的 .ms-ao / .nopri 会真的让对应元素量出 0。
 *   · .row-line：宽 W（clientWidth / 矩形）；勾选框 17、体检标点 6；行 gap 12（RowMeta 的回退值）
 *   · 行尾段：每段 SEG_W，被藏（display:none）时 0
 *   · 浮动按钮按 v3.css 的定位排：⋯ 在 [W−32, W−4]；.row-acts 里「加到今天」64 + gap 2 贴在 ⋯ 左边；
 *     .qops 右缘 W−32、内边距 4、按钮间 4，「↑ 重要」70、「↓ 不重要」82、「☀ 今天」56
 *   · 标题：flex:1 吃剩余，四象限另有 min-width 45%——titleBox 按这个模型算出标题矩形，
 *     natural 是不受 45% 下限托底时的宽（用来验「保底一直成立」）。 */
// 量宽替身逐档重渲染，空闲约 2s，并行全套时可到 5s 以上；单独放宽超时，不改断言
describe('返工 r2 · 量宽替身：行尾段宽缓存（R1）与按钮层按行宽取舍（R2）', { timeout: 20_000 }, () => {
  let removeCss: () => void
  beforeAll(() => { removeCss = injectAppCss() })
  afterAll(() => removeCss())
  const noop = () => {}
  const SEG_W = 45
  const GAP = 12
  const BTN: Record<string, number> = { '↑ 重要': 70, '↓ 不重要': 82, '☀ 今天': 56, '加到今天': 64 }
  let W = 600

  /** 元素自己或到 .row-line 为止的祖先被 CSS 藏掉 */
  const gone = (el: Element) => {
    for (let e: Element | null = el; e && !e.matches('.row-line'); e = e.parentElement) if (declared(e, 'display') === 'none') return true
    return false
  }
  const box = (left: number, right: number) => ({ left, right, width: Math.max(0, right - left), top: 0, bottom: 32, height: 32, x: left, y: 0, toJSON: () => ({}) }) as DOMRect
  const zero = box(0, 0)
  /** 浮动按钮的矩形（没在版面上 = 0） */
  const rectOf = (el: Element): DOMRect | null => {
    if (el.matches('.row-line')) return box(0, W)
    if (!el.closest('.row-line')) return null
    if (el.matches('.row-line > .row-menu, .row-acts .tbb.icon')) return gone(el) ? zero : box(W - 32, W - 4)
    if (el.matches('.row-acts .tbb.tool')) return gone(el) ? zero : box(W - 34 - BTN['加到今天']!, W - 34)
    if (el.matches('.row-acts')) {
      const kids = [...el.children].map(k => rectOf(k)!).filter(r => r.width > 0)
      return kids.length ? box(Math.min(...kids.map(r => r.left)), W - 4) : zero
    }
    if (el.matches('.qops')) {
      if (gone(el)) return zero
      const ws = [...el.querySelectorAll('.b')].filter(b => !gone(b)).map(b => BTN[b.textContent!.trim()] ?? 60)
      const total = ws.reduce((s, w) => s + w, 0) + 4 * Math.max(0, ws.length - 1) + 8
      return box(W - 32 - total, W - 32)
    }
    if (el.matches('.qops .b')) {
      const q = el.parentElement!
      if (gone(el)) return zero
      const qr = rectOf(q)!
      let x = qr.left + 4
      for (const b of [...q.querySelectorAll('.b')].filter(k => !gone(k))) {
        const w = BTN[b.textContent!.trim()] ?? 60
        if (b === el) return box(x, x + w)
        x += w + 4
      }
    }
    return null
  }
  beforeEach(() => {
    const ow = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!.get!
    const cw = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth')!.get!
    const gb = Element.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.matches('.row-meta .ms')) return gone(this) ? 0 : SEG_W
      if (this.matches('.row-line > .row-box')) return 17
      /* 体检标点 .mk2 已改绝对定位（设计准则修正 ⑥），不占行宽，不参与量宽 */
      return ow.call(this) as number
    })
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) {
      return this.matches('.row-line') ? W : cw.call(this) as number
    })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return rectOf(this) ?? gb.call(this)
    })
  })

  /** 按钮出现的状态（悬停 / 行内焦点用测试类代替伪类，同优先级完整层叠） */
  const inState = (row: Element, state: ':hover' | ':focus-within', fn: () => void) => {
    const cls = state === ':hover' ? 'r2-hv' : 'r2-fw'
    const style = document.createElement('style')
    style.textContent = cssSource('v3.css').replaceAll(state, `.${cls}`)
    document.head.appendChild(style)
    row.classList.add(cls)
    try { fn() } finally { row.classList.remove(cls); style.remove() }
  }
  const remeasure = () => fireEvent(window, new Event('resize'))

  /** 按 flex 模型算标题矩形：左边是在流的勾选框 + gap（体检标点 .mk2 绝对定位，不占流）；
   * 右边让给行尾（露出的段 + 按钮出现时的 --acts-w） */
  const titleBox = (line: Element) => {
    const meta = line.querySelector<HTMLElement>('.row-meta')!
    let left = 0
    for (const c of [...line.children]) {
      if (c.matches('.row-title')) break
      if (c.matches('.row-box')) left += 17 + GAP
    }
    const segsW = [...meta.querySelectorAll<HTMLElement>('.ms')].reduce((s, m) => s + m.offsetWidth, 0)
    const pad = declared(meta, 'padding-right') === 'var(--acts-w, 0px)' ? parseFloat(meta.style.getPropertyValue('--acts-w') || '0') : 0
    const gapMeta = meta.classList.contains('empty') ? 0 : GAP
    const natural = W - left - gapMeta - segsW - pad
    const quad = !!line.closest('.qc4')
    const width = quad ? Math.max(natural, W * 0.45) : Math.max(0, natural)
    return { left, right: left + width, natural }
  }
  /** 当前真的显出来的按钮（opacity 1 的层里、没被藏）的矩形 */
  const liveButtons = (line: Element) => [...line.querySelectorAll<HTMLElement>('.row-menu, .row-acts button, .qops .b')]
    .map(b => ({ name: b.getAttribute('aria-label') ?? b.textContent!.trim(), r: b.getBoundingClientRect() }))
    .filter(x => x.r.width > 0)
  /** 标题与每颗真实按钮不相交，标题自然宽不低于 45% */
  const assertClear = (line: Element, why: string) => {
    const t = titleBox(line)
    for (const b of liveButtons(line)) expect(t.right, `${why}：标题右缘 ${t.right} 压到「${b.name}」左缘 ${b.r.left}`).toBeLessThanOrEqual(b.r.left)
    expect(t.natural, `${why}：标题自然宽 ${t.natural} 低于 45%（${W * 0.45}）`).toBeGreaterThanOrEqual(W * 0.45 - 0.5)
  }

  /* 一条段多的新记行：步骤、逾期、分类、跟进中四段……平时全露，按钮出现后要藏两段 */
  const busy = (id = 'r2') => mk({ id, text: '协调土建与安装交叉作业的工序交接——涉及二层走廊桥架和喷淋', dueAt: addDays(DAY, -1),
    status: 'FOLLOW_UP', category: '质量', tags: ['交接', '安装'], steps: [{ id: 's1', text: 'a', done: true }, { id: 's2', text: 'b', done: false }] })
  const newRow = (item: Item, selected = false) => <div className="sheet"><div className="listpane-rows">
    <ItemRow item={item} view="myday" selected={selected} pending={false} selecting={false} checked={false}
      focusable onSelect={noop} onNavigate={noop} onToggle={noop} onCheck={noop}
      onCheckRange={noop} onEnterMulti={noop} onMenu={noop} onFocusRow={noop} onOpenPhoto={noop}
      onAction={noop} actionLabel="加到今天" />
  </div></div>

  test('R1：悬停 / 选中 / 聚焦时触发重测再恢复，藏着的段不把 0 写回缓存；让位段数稳定、标题 45% 一直成立', () => {
    /* 行宽 480：预算 223，四段 180 平时全露；按钮出现后让位 106，只够露两段 */
    W = 480
    const { container, rerender } = render(newRow(busy()))
    remeasure()
    const meta = () => container.querySelector<HTMLElement>('.row-meta')!
    const row = () => container.querySelector<HTMLElement>('.row')!
    const line = () => container.querySelector<HTMLElement>('.row-line')!
    const total = meta().querySelectorAll('.ms').length
    expect(total).toBe(4)
    /* 平时全露；按钮出现后 RowMeta 自己给尾段挂 .ms-ao（不是手工加类） */
    expect(meta().querySelectorAll('.ms-ao').length).toBeGreaterThan(0)
    const yieldN = meta().getAttribute('data-yield')
    expect(yieldN).not.toBeNull()
    assertClear(line(), '平时')
    for (const state of [':hover', ':focus-within'] as const) inState(row(), state, () => {
      expect(meta().querySelectorAll('.ms-ao').length, state).toBe(Number(yieldN))
      /* 藏掉的段此刻量出来是 0——连着重测三次，结果不能变（旧实现第一次就把它们当免费段放回） */
      for (let i = 0; i < 3; i++) {
        remeasure()
        expect(meta().getAttribute('data-yield'), `${state} 第 ${i + 1} 次重测`).toBe(yieldN)
        assertClear(line(), `${state} 重测 ${i + 1}`)
      }
    })
    rerender(newRow(busy(), true))
    expect(row()).toHaveAttribute('aria-selected', 'true')
    for (let i = 0; i < 3; i++) {
      remeasure()
      expect(meta().getAttribute('data-yield'), `选中 第 ${i + 1} 次重测`).toBe(yieldN)
      assertClear(line(), `选中 重测 ${i + 1}`)
    }
    /* 恢复：取消选中再重测，平时仍全露，让位口径不变 */
    rerender(newRow(busy(), false))
    remeasure()
    expect(meta().querySelectorAll('.ms').length).toBe(total)
    expect(meta().getAttribute('data-yield')).toBe(yieldN)
    assertClear(line(), '恢复')
    /* 窗口变窄再放宽（重测发生在藏段状态下）也回到同一结果 */
    inState(row(), ':hover', () => { W = 420; remeasure(); assertClear(line(), '悬停中变窄'); W = 480; remeasure() })
    remeasure()
    expect(meta().getAttribute('data-yield')).toBe(yieldN)
  })

  /* 四象限：一条不重要、逾期、没安排到今天的问题 → 「↑ 重要」「☀ 今天」⋯ 三颗；体检展开时行首多一个标点 */
  const quadProps = { viewDay: DAY, domain: 'work' as const, pendingIds: new Set<string>(), onNavigate: noop,
    onToggle: noop, onMenu: noop, onPriority: noop, onPlan: noop, toast: noop, client: null }
  const quadItem = mk({ id: 'qa', type: 'SITE_ISSUE', severity: 'high', text: '三层顶板东侧后浇带钢筋保护层厚度复核与整改回复', dueAt: addDays(DAY, -2) })
  const renderQuad = (selectedId: string | null) => render(<div className="sheet">
    <QuadView items={[quadItem]} selectedId={selectedId} onSelect={noop} {...quadProps} />
  </div>)

  test('R2：四象限窄格整套按钮层放不下就藏主按钮、只留 ⋯；行宽够时照常；不看整窗宽度', () => {
    for (const [w, nopri] of [[300, true], [324, true], [380, true], [440, false], [600, false]] as const) {
      W = w
      const { container, unmount } = renderQuad(null)
      remeasure()
      const line = container.querySelector<HTMLElement>('.qrow .row-line')!
      const meta = line.querySelector<HTMLElement>('.row-meta')!
      expect(meta.classList.contains('nopri'), `行宽 ${w}`).toBe(nopri)
      expect(declared(container.querySelector('.qops')!, 'display') === 'none', `行宽 ${w} 主按钮藏`).toBe(nopri)
      const row = container.querySelector<HTMLElement>('.qrow')!
      for (const state of [':hover', ':focus-within'] as const) inState(row, state, () => assertClear(line, `行宽 ${w} ${state}`))
      /* ⋯ 一直在，菜单里有「加到今天」「标记为高优先级」 */
      expect(container.querySelector('.qrow .row-menu')).not.toBeNull()
      unmount()
    }
    /* 899 / 901 两侧：同样的行宽，结论只由行宽定 */
    for (const iw of [899, 901]) {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: iw })
      for (const [w, nopri] of [[324, true], [440, false]] as const) {
        W = w
        const { container, unmount } = renderQuad(null)
        remeasure()
        expect(container.querySelector('.row-meta')!.classList.contains('nopri'), `窗宽 ${iw} 行宽 ${w}`).toBe(nopri)
        inState(container.querySelector('.qrow')!, ':hover', () => assertClear(container.querySelector('.qrow .row-line')!, `窗宽 ${iw} 行宽 ${w} 悬停`))
        unmount()
      }
    }
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 })
  })

  test('R2：1024 悬停、1440 选中后详情停靠（格宽 324）、展开体检多出标点——标题与真实按钮矩形都不相交', () => {
    /* 1440 选中：详情停靠后格宽同样只剩 324，选中态（没悬停）也要成立 */
    W = 324
    const sel = renderQuad('qa')
    remeasure()
    expect(sel.container.querySelector('.qrow')).toHaveAttribute('aria-selected', 'true')
    assertClear(sel.container.querySelector('.qrow .row-line')!, '选中 324')
    sel.unmount()
    /* 展开体检：逾期没安排的会被体检点到，行首外侧多一个标点。设计准则修正 ⑥：
     * 标点改成绝对定位、不占行宽——行宽 410 时整套按钮照样放得下，不再被标点挤出去。 */
    W = 410
    const { container } = renderQuad(null)
    remeasure()
    const meta = () => container.querySelector<HTMLElement>('.qrow .row-meta')!
    expect(meta().classList.contains('nopri')).toBe(false)
    inState(container.querySelector('.qrow')!, ':hover', () => assertClear(container.querySelector('.qrow .row-line')!, '410 无标点 悬停'))
    fireEvent.click(screen.getByRole('button', { name: /^体检：/ }))
    const mk2 = container.querySelector<HTMLElement>('.qrow .mk2')!
    expect(mk2).not.toBeNull()
    expect(cs(mk2).position).toBe('absolute')
    remeasure()
    expect(meta().classList.contains('nopri')).toBe(false)
    for (const state of [':hover', ':focus-within'] as const)
      inState(container.querySelector('.qrow')!, state, () => assertClear(container.querySelector('.qrow .row-line')!, `410 有标点 ${state}`))
  })

  test('R2：列表行「加到今天」也按行宽取舍；窄到放不下只留 ⋯，悬停 / 选中都不压标题', () => {
    /* 预算 = 0.55W − 41；整套按钮层（「加到今天」+ ⋯）让位 106 → W < 267 时只留 ⋯ */
    for (const [w, nopri] of [[240, true], [260, true], [300, false], [712, false]] as const) {
      W = w
      const { container, unmount, rerender } = render(newRow(busy(`l${w}`)))
      remeasure()
      const meta = container.querySelector<HTMLElement>('.row-meta')!
      expect(meta.classList.contains('nopri'), `行宽 ${w}`).toBe(nopri)
      const tool = container.querySelector('.row-acts .tbb.tool')!
      expect(declared(tool, 'display') === 'none', `行宽 ${w} 「加到今天」藏`).toBe(nopri)
      const line = () => container.querySelector<HTMLElement>('.row-line')!
      inState(container.querySelector('.row')!, ':hover', () => { remeasure(); assertClear(line(), `行宽 ${w} 悬停`) })
      rerender(newRow(busy(`l${w}`), true))
      remeasure()
      assertClear(line(), `行宽 ${w} 选中`)
      unmount()
    }
  })
})

/* ─────────────────────────────── 返工 r2 · R3：四象限 / 搜索的游走焦点 ─────────────────────────────── */

describe('返工 r2 · R3 四象限和搜索：事项行操作区游走焦点，行内 Tab 停靠数不随行数增长（体检建议区见 p144-b4-detail-overlays）', { timeout: 20_000 }, () => {
  const noop = () => {}
  const tabStops = (root: Element) => [...root.querySelectorAll<HTMLElement>('button, [tabindex], input, a[href]')]
    .filter(el => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled)
  const quadProps = { viewDay: DAY, domain: 'work' as const, pendingIds: new Set<string>(), onSelect: noop, onNavigate: noop,
    onToggle: noop, onMenu: noop, onPriority: noop, onPlan: noop, toast: noop, client: null }
  const many = (n: number) => Array.from({ length: n }, (_, i) => mk({ id: `q${i}`, text: `四象限第 ${i + 1} 条`,
    dueAt: i % 2 ? addDays(DAY, 5) : DAY, priority: i % 3 ? 'normal' : 'high' }))

  test('四象限：只有当前行和它的操作按钮在 Tab 顺序里；3 行和 12 行的行内停靠数相同；↑/↓ 换行，按钮跟着换', () => {
    /* 行里的停靠点（行本身 + 它的操作按钮）只来自一行，3 行和 12 行一样多；
     * 行外的（体检那一行）跟事项多少有关，单独不计 */
    const counts: number[] = []
    for (const n of [3, 12]) {
      const { container, unmount } = render(<div className="sheet"><QuadView items={many(n)} selectedId={null} {...quadProps} /></div>)
      const rows = [...container.querySelectorAll<HTMLElement>('.qrow')]
      expect(rows).toHaveLength(n)
      expect(rows.filter(r => r.tabIndex === 0)).toHaveLength(1)
      const inRows = tabStops(container.querySelector('.quad-view')!).filter(el => el.closest('.qrow'))
      expect(new Set(inRows.map(el => el.closest('.qrow'))).size).toBe(1)
      expect(inRows.length).toBeLessThanOrEqual(4)
      counts.push(inRows.length)
      unmount()
    }
    expect(counts[0]).toBe(counts[1])

    const { container } = render(<div className="sheet"><QuadView items={many(6)} selectedId={null} {...quadProps} /></div>)
    const rows = () => [...container.querySelectorAll<HTMLElement>('.qrow')]
    const cur = rows().find(r => r.tabIndex === 0)!
    /* 当前行的每颗操作按钮都能 Tab 到（tabIndex 0、能 focus），其余行的按钮 -1 */
    const curBtns = [...cur.querySelectorAll<HTMLElement>('.qops button, .row-menu')]
    expect(curBtns.length).toBeGreaterThanOrEqual(2)
    for (const b of curBtns) { expect(b.tabIndex).toBe(0); b.focus(); expect(b).toHaveFocus() }
    for (const r of rows().filter(r => r !== cur)) for (const b of r.querySelectorAll<HTMLElement>('.qops button, .row-menu')) expect(b.tabIndex).toBe(-1)
    /* ↓：焦点到下一行，Tab 入口跟着过去 */
    cur.focus()
    const order = rows()
    const i = order.indexOf(cur)
    fireEvent.keyDown(cur, { key: 'ArrowDown' })
    const next = order[i + 1]!
    expect(next).toHaveFocus()
    expect(next.tabIndex).toBe(0)
    expect(cur.tabIndex).toBe(-1)
    for (const b of next.querySelectorAll<HTMLElement>('.qops button, .row-menu')) expect(b.tabIndex).toBe(0)
    fireEvent.keyDown(next, { key: 'ArrowUp' })
    expect(cur).toHaveFocus()
    fireEvent.keyDown(cur, { key: 'End' })
    expect(order[order.length - 1]).toHaveFocus()
    /* 选中行优先做入口 */
    cleanup()
    const s = render(<div className="sheet"><QuadView items={many(6)} selectedId="q4" {...quadProps} /></div>)
    expect(s.container.querySelector<HTMLElement>('.qrow[data-item-id="q4"]')!.tabIndex).toBe(0)
    expect([...s.container.querySelectorAll<HTMLElement>('.qrow')].filter(r => r.tabIndex === 0)).toHaveLength(1)
  })

  test('搜索：多条命中只有一个行入口 + 它的 ⋯；↑/↓ 在命中行之间换', async () => {
    mountApi({ page: 'find' })
    render(<App />)
    const input = await waitFor(() => { const i = document.querySelector<HTMLInputElement>('.find-search input'); expect(i).toBeTruthy(); return i! })
    fireEvent.change(input, { target: { value: '层' } })
    const hits = await waitFor(() => { const h = [...document.querySelectorAll<HTMLElement>('.hit')]; expect(h.length).toBeGreaterThanOrEqual(2); return h })
    const body = document.querySelector('.find-body')!
    const hitStops = tabStops(body).filter(el => el.closest('.hit'))
    expect(hitStops).toHaveLength(2)
    const first = hits.find(h => h.tabIndex === 0)!
    expect(hitStops[0]).toBe(first)
    expect(hitStops[1]).toBe(first.querySelector('.row-menu'))
    first.focus()
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    const second = [...document.querySelectorAll<HTMLElement>('.hit')][hits.indexOf(first) + 1]!
    expect(second).toHaveFocus()
    expect(second.tabIndex).toBe(0)
    expect(second.querySelector<HTMLElement>('.row-menu')!.tabIndex).toBe(0)
    expect(first.tabIndex).toBe(-1)
    expect(first.querySelector<HTMLElement>('.row-menu')!.tabIndex).toBe(-1)
  })
})
