/* P1 批次 5 · 找回页搜索扩展
 *
 * 钉住的行为（任务单 §3.2）：
 *   · 搜五处：标题 / 步骤 / 备注 / 标签 / 时间线，命中按位置分组，带出命中的那句
 *   · 命中的字包 <mark>
 *   · 筛选：类型（待办/问题/记录）、近 7 天 / 近 30 天、包括已完成
 *   · 另一边归属有命中时给提示，点「过去看」切过去
 *   · 行上保留操作：圆圈完成、⋯菜单（加到今天/改日…）、点开详情
 *   · 接口走 items.search（mock transport 与真库同一套语义），不改 items.list
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import App from '../src/App'
import { addDays, today } from '../src/lib/date'
import type { Transport } from '@core/client.ts'
import { createMockTransport } from '../src/lib/mock-transport'
import type { Item } from '../src/types'
import type { UiPrefs } from '../src/lib/ui-prefs'

let calls: { method: string; params: unknown }[] = []
let transport: Transport

function mountApi(prefs: UiPrefs = {}) {
  transport = createMockTransport({ scenario: 'normal', net: 'instant', today })
  calls = []
  window.api = {
    request: async (method: string, params: unknown) => {
      calls.push({ method, params })
      if (method === 'app.startupStatus') return { ok: true as const, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
      if (method === 'app.getUiState') return { ok: true as const, value: { prefs, warning: null } }
      if (method === 'app.setUiState') return { ok: true as const, value: {} }
      try { return { ok: true as const, value: await transport.send(method, params) } }
      catch (e) { return { ok: false as const, code: 'ERR', message: String((e as Error).message ?? e) } }
    },
    subscribe: cb => transport.onChange(cb),
    onFocusItem: () => () => {},
    onQuickAdd: () => () => {},
  }
}

const itemByText = async (text: string) =>
  (await transport.send('items.list', {}) as Item[]).find(i => i.text === text)!

async function ready(prefs: UiPrefs = {}) {
  mountApi(prefs)
  render(<App />)
  await waitFor(() => expect(calls.some(c => c.method === 'items.list')).toBe(true))
}

const searchInput = () => screen.getByRole('textbox', { name: '搜索事项' }) as HTMLInputElement

async function goFind(q = '') {
  await ready()
  fireEvent.click(screen.getByRole('button', { name: '搜索' }))
  const input = await screen.findByRole('textbox', { name: '搜索事项' })
  if (q) {
    fireEvent.change(input, { target: { value: q } })
    /* 等结果回来——命中行或「没有命中」出现才算数（.rsum 在数据到达前就渲染） */
    await waitFor(() => expect(document.querySelector('.hit, .find-empty')).toBeTruthy())
    /* 缓存里若还是上一用例的结果（每例新建一套种子，版本戳不同），过期窗口内内容不等的非标题片段
       按设计暂不显示；等 aria-busy 去掉，即当前版本的结果已上屏，再做断言 */
    await waitFor(() => expect(document.querySelector('.find-body')?.getAttribute('aria-busy') ?? null).toBeNull())
  }
  return input
}

const hits = () => [...document.querySelectorAll<HTMLElement>('.hit')]
const hitTexts = () => hits().map(h => h.querySelector('.t')!.textContent)
const groups = () => [...document.querySelectorAll<HTMLElement>('.hg')].map(h => h.textContent)
const findCalls = () => calls.filter(c => c.method === 'items.search')

describe('搜索页·搜索扩展', () => {
  test('问题的本地步骤出现在「步骤里」命中组，类型筛选问题后仍保留', async () => {
    await ready()
    const issue = (await transport.send('items.list', {}) as Item[]).find(i => i.type === 'SITE_ISSUE')!
    await transport.send('items.patch', { id: issue.id, steps: [{ id: 'local-step', text: '步骤专项质量复核', done: false }] })
    fireEvent.click(screen.getByRole('button', { name: '搜索' }))
    fireEvent.change(await screen.findByRole('textbox', { name: '搜索事项' }), { target: { value: '专项质量' } })
    const group = await screen.findByRole('group', { name: '步骤里命中' })
    expect(within(group).getByText(issue.text)).toBeInTheDocument()
    fireEvent.click(within(document.querySelector('.find-filters') as HTMLElement).getByRole('button', { name: '问题' }))
    await waitFor(() => expect(within(screen.getByRole('group', { name: '步骤里命中' })).getByText(issue.text)).toBeInTheDocument())
    expect(screen.getByRole('group', { name: '步骤里命中' })).toHaveTextContent('步骤专项质量复核')
  })

  test('接口走 items.search，不动 items.list', async () => {
    await goFind('回弹')
    await waitFor(() => expect(findCalls().length).toBeGreaterThan(0))
    /* items.list 只在启动拉全量时用了一次，不带 search 参数 */
    const lists = calls.filter(c => c.method === 'items.list')
    expect(lists.every(c => !(c.params as { search?: string }).search)).toBe(true)
  })

  test('标题/步骤/备注/标签都搜得到，按位置分组，命中词上 <mark>', async () => {
    await goFind('回弹')
    /* 「补测 B 区 3 层混凝土回弹」标题命中 + 步骤「准备回弹仪」命中 */
    expect(groups()).toEqual(expect.arrayContaining([expect.stringContaining('标题里'), expect.stringContaining('步骤里')]))
    const stepHit = hits().find(h => h.querySelector('.s')!.textContent!.includes('准备回弹仪'))
    expect(stepHit).toBeTruthy()
    expect(stepHit!.querySelector('.s')!.textContent).toContain('步骤 2/2')
    expect(stepHit!.querySelectorAll('mark').length).toBeGreaterThan(0)
    expect(stepHit!.querySelector('mark')!.textContent).toBe('回弹')
  })

  test('「标题里」组不再重复显示命中句（返工 r1）', async () => {
    await goFind('回弹')
    const g = [...document.querySelectorAll<HTMLElement>('[role="group"]')]
      .find(el => el.getAttribute('aria-label')!.includes('标题里'))!
    expect(g).toBeTruthy()
    for (const h of g.querySelectorAll('.hit')) {
      /* 标题命中的行：标题行在（带 mark），命中句行整个不渲染 */
      expect(h.querySelector('.t')).toBeTruthy()
      expect(h.querySelectorAll('.t mark').length).toBeGreaterThan(0)
      expect(h.querySelector('div.s')).toBeNull()
    }
    /* 其他组的命中句照常 */
    const stepG = [...document.querySelectorAll<HTMLElement>('[role="group"]')]
      .find(el => el.getAttribute('aria-label')!.includes('步骤里'))
    if (stepG) expect(stepG.querySelector('.hit div.s')).toBeTruthy()
  })

  test('备注与标签命中各归各的组', async () => {
    await goFind('架子班')
    expect(groups()).toEqual([expect.stringContaining('备注里')])
    expect(hits()[0]!.querySelector('.s')!.textContent).toContain('架子班')

    fireEvent.change(searchInput(), { target: { value: '东区' } })
    await waitFor(() => expect(groups()).toEqual([expect.stringContaining('标签里')]))
    expect(hits()[0]!.querySelector('.s')!.textContent).toBe('标签 · 东区')
  })

  test('时间线命中：create 流水与延期记录里的 note/reason 都搜得到', async () => {
    /* 先造一条带说明的延期记录（trigger=due 把截止日往后挪） */
    await ready()
    const it = await itemByText('核对钢筋下料单与图纸')
    await transport.send('items.delay', {
      id: it.id, trigger: 'due', toDue: addDays(today(), 9),
      reason: null, note: '监理要求补充材料',
    })
    fireEvent.click(screen.getByRole('button', { name: '搜索' }))
    const input = await screen.findByRole('textbox', { name: '搜索事项' })

    /* 延期 JSON 里只有 note 这个语义字段命中，结构字段不误中 */
    fireEvent.change(input, { target: { value: '监理要求' } })
    await waitFor(() => expect(groups()).toEqual([expect.stringContaining('时间线里')]))
    const h = hits()[0]!
    expect(h.querySelector('.s')!.textContent).toContain('监理要求补充材料')
    expect(h.querySelector('.t')!.textContent).toBe('核对钢筋下料单与图纸')
    expect(h.querySelector('.m')!.textContent).toContain('时间线')

    /* 每条事项自带的「创建」流水也能命中 → 时间线组一大片 */
    fireEvent.change(input, { target: { value: '创建' } })
    await waitFor(() => expect(groups()).toEqual([expect.stringContaining('时间线里')]))
  })

  test('筛选：类型 chips 和「包括已完成」', async () => {
    await goFind('回弹')
    const frm = document.querySelector('.find-filters') as HTMLElement
    /* 类型=问题 → 回弹那条是待办，没有命中；无结果态必须带当前查询词和完整提示句 */
    fireEvent.click(within(frm).getByRole('button', { name: '问题' }))
    await waitFor(() => expect(screen.getByText('没有找到「回弹」')).toBeTruthy())
    expect(screen.getByText(/试试其他关键字，或打开「包括已完成」/)).toBeTruthy()
    /* 类型=待办 → 回来 */
    fireEvent.click(within(frm).getByRole('button', { name: '待办' }))
    await waitFor(() => expect(hits().length).toBeGreaterThan(0))
    fireEvent.click(within(frm).getByRole('button', { name: '全部' }))

    /* 「安全教育台账补签」是 DONE——默认搜不到，开了「包括已完成」才出现 */
    fireEvent.change(searchInput(), { target: { value: '台账' } })
    await waitFor(() => expect(screen.getByText('没有找到「台账」')).toBeTruthy())
    expect(screen.getByText(/试试其他关键字，或打开「包括已完成」/)).toBeTruthy()
    fireEvent.click(screen.getByRole('switch', { name: '包括已完成' }))
    await waitFor(() => expect(hitTexts()).toContain('安全教育台账补签'))
  })

  test('近 7 天筛选：条目业务日仍在窗口内的能命中', async () => {
    await goFind('电箱')
    const frm = document.querySelector('.find-filters') as HTMLElement
    /* 「临时用电箱重新编号并挂牌」是 4 天前的记录——近 7 天仍命中 */
    fireEvent.click(within(frm).getByRole('button', { name: '近 7 天' }))
    await waitFor(() => expect(hitTexts()).toContain('临时用电箱重新编号并挂牌'))
    /* 近 30 天也在——放宽只多不少 */
    fireEvent.click(within(frm).getByRole('button', { name: '近 30 天' }))
    await waitFor(() => expect(hitTexts()).toContain('临时用电箱重新编号并挂牌'))
  })

  test('另一边有命中：汇总行给提示，点了切归属', async () => {
    await goFind('打印纸')
    /* 工程里没有「打印纸」，日常里有「买打印纸和墨盒」→ 汇总行尾部给提示 */
    const link = await screen.findByRole('button', { name: /日常里还有 1 条/ })
    expect(screen.getByText(/工程里/).textContent).toContain('0')
    fireEvent.click(link)
    /* 切过去：命中出现在日常侧；工程没有「打印纸」→ 提示收起来 */
    await waitFor(() => expect(hitTexts()).toEqual(['买打印纸和墨盒']))
    expect(screen.queryByRole('button', { name: /里还有/ })).toBeNull()
  })

  test('空输入显示提示而不是全量列表', async () => {
    await goFind()
    expect(screen.getByText(/输入关键字/)).toBeTruthy()
    expect(document.querySelectorAll('.hit')).toHaveLength(0)
  })

  test('行操作：圆圈完成 → 这条的命中都消失', async () => {
    await goFind('回弹')
    const h = hits().find(x => x.querySelector('.t')!.textContent === '补测 B 区 3 层混凝土回弹')!
    /* 这条事项有标题＋步骤两个命中；完成后（默认不含做完的）两条都该走 */
    fireEvent.click(within(h).getByRole('button', { name: /标记完成/ }))
    await waitFor(() => expect(screen.getByText('没有找到「回弹」')).toBeTruthy())
    expect(screen.getByText(/试试其他关键字，或打开「包括已完成」/)).toBeTruthy()
    expect(hitTexts()).not.toContain('补测 B 区 3 层混凝土回弹')
  })

  test('右键命中行 → 同一份事项菜单（加到今天/改日…）', async () => {
    await goFind('下料')
    const h = hits().find(x => x.querySelector('.t')!.textContent === '核对钢筋下料单与图纸')!
    fireEvent.contextMenu(h)
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByText('加到今天')).toBeTruthy()
    expect(within(menu).getByText('改日…')).toBeTruthy()
    fireEvent.click(within(menu).getByText('加到今天'))
    await waitFor(() => expect(calls.some(c => c.method === 'items.setPlanDate')).toBe(true))
  })

  test('日常没有「问题」筛选项；工程选中「问题」切到日常自动回「全部」（终验 D1·seg 路径）', async () => {
    await goFind('打印纸')
    const typeChips = () => document.querySelector('.find-filters .r2') as HTMLElement
    /* 工程：「问题」在 */
    expect(within(typeChips()).getByRole('button', { name: '问题' })).toBeTruthy()
    /* 选中「问题」——工程里搜不到打印纸 → 没有命中 */
    fireEvent.click(within(typeChips()).getByRole('button', { name: '问题' }))
    await waitFor(() => expect(screen.getByText('没有找到「打印纸」')).toBeTruthy())
    expect(screen.getByText(/试试其他关键字，或打开「包括已完成」/)).toBeTruthy()
    /* seg 切日常：「问题」入口消失；残留的选择按「全部」生效——命中不能静默清零 */
    fireEvent.click(screen.getByRole('button', { name: '日常' }))
    await waitFor(() => expect(within(typeChips()).queryByRole('button', { name: '问题' })).toBeNull())
    await waitFor(() => expect(hitTexts()).toEqual(['买打印纸和墨盒']))
    expect(within(typeChips()).getByRole('button', { name: '全部' })
      .getAttribute('aria-pressed')).toBe('true')
    /* 发给后端的参数里不许再带 SITE_ISSUE */
    const last = findCalls().at(-1)!.params as { types?: string[] }
    expect(last.types ?? []).not.toContain('SITE_ISSUE')
  })

  test('点「另一边」切到日常同样没有「问题」入口（终验 D1·oside 路径）', async () => {
    await goFind('打印纸')
    fireEvent.click(await screen.findByRole('button', { name: /日常里还有 1 条/ }))
    await waitFor(() => expect(hitTexts()).toEqual(['买打印纸和墨盒']))
    const typeChips = document.querySelector('.find-filters .r2') as HTMLElement
    expect(within(typeChips).queryByRole('button', { name: '问题' })).toBeNull()
    /* 切回工程，「问题」筛选项照常回来 */
    fireEvent.click(screen.getByRole('button', { name: '工程' }))
    await waitFor(() => expect(
      within(document.querySelector('.find-filters .r2') as HTMLElement)
        .getByRole('button', { name: '问题' }),
    ).toBeTruthy())
  })

  test('Esc 清空搜索框', async () => {
    const input = await goFind('回弹')
    fireEvent.keyDown(input, { key: 'Escape' })
    await waitFor(() => expect(input.value).toBe(''))
    expect(screen.getByText(/输入关键字/)).toBeTruthy()
  })
})
