/* P1 批次 4 · 阶段 A：归属切换、安排日、我的一天页、我的一天索引栏
 *
 * 钉住的语义（任务单 §3.3 / §3.4）：
 *   · 归属切「工程 / 日常 / 全部」过滤一切列表与计数；日常下没有「问题」入口
 *   · 「要做」＝哪天做等于所看那天，加今天到期/逾期及未来当天到期，四象限排序
 *   · 之前安排只在今天出现；到期事项已经在要做，不重复；都挪到今天不动截止
 *   · 索引栏月历画点 + 日志最近 7 天，点哪天纸页换哪天，「回到今天」只在非当天出现
 *     （1.4.4 B3：侧栏月历与日志撤掉，改从日历页点日期数字进我的一天看那天）
 *   · 旧偏好 view=today 落到我的一天（v3-shell.test.tsx 已覆盖）
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import App from '../src/App'
import { addDays, today } from '../src/lib/date'
import { businessDateTimeParts, businessReminderInstant, parseReminderInstant } from '@core/domain/date.ts'
import type { Transport } from '@core/client.ts'
import { createMockTransport } from '../src/lib/mock-transport'
import type { Item } from '../src/types'
import type { UiPrefs } from '../src/lib/ui-prefs'

const FIRST = '补测 B 区 3 层混凝土回弹'

let saves: UiPrefs[] = []
let calls: string[] = []
let transport: Transport

function mountApi(prefs: UiPrefs = { page: 'all', view: 'all' }) {
  transport = createMockTransport({ scenario: 'normal', net: 'instant', today })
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
}

const persisted = (): UiPrefs => Object.assign({}, ...saves)
const rail = () => within(screen.getByRole('navigation', { name: '页面' }))
const railBtn = (name: string) => rail().getByRole('button', { name })
/* v4 S2：页面标题在标题栏带；「正在看哪天」的日期是内容区的 .greet */
/* 全部事项页的侧栏上下文（视图与保存的清单）仍在 */
const sideCtx = () => within(document.querySelector<HTMLElement>('.side-ctx')!)
const rows = () => [...document.querySelectorAll<HTMLElement>('.listpane-rows .row[data-item-id]')]
const rowTexts = () => rows().map(r => r.querySelector('.row-title')!.textContent)
const seg = () => screen.getByRole('group', { name: '归属' })

async function ready(prefs: UiPrefs = { page: 'all', view: 'all' }) {
  mountApi(prefs)
  render(<App />)
  await waitFor(() => expect(calls).toContain('items.list'))
  await waitFor(() => expect(document.querySelector('.app-shell')).toBeTruthy())
}

/** 我的一天页要等「要做」出来再说话 */
async function mydayReady(prefs: UiPrefs = { page: 'all', view: 'all' }) {
  await ready(prefs)
  await screen.findByText(FIRST)
}

beforeEach(() => {
  Element.prototype.scrollIntoView = function () {}
})
afterEach(() => {
  delete window.api
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/* ─────────────────────────────── 归属切换 ─────────────────────────────── */

describe('归属切换', () => {
  test('默认工程，设置打开后归属切换仍在', async () => {
    await mydayReady()
    expect(within(seg()).getByRole('button', { name: '工程' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(railBtn('设置'))
    expect(within(seg()).getByRole('button', { name: '工程' })).toBeInTheDocument()
  })
  test('切归属过滤列表，存进偏好；重开恢复', async () => {
    await mydayReady()
    fireEvent.click(within(seg()).getByRole('button', { name: '日常' }))
    await waitFor(() => expect(persisted().domain).toBe('daily'))
    await screen.findByText('买打印纸和墨盒')
    expect(rowTexts()).not.toContain(FIRST)
    const prefs = persisted()
    cleanup()
    await ready(prefs)
    expect(within(seg()).getByRole('button', { name: '日常' })).toHaveAttribute('aria-pressed', 'true')
    await screen.findByText('买打印纸和墨盒')
  })

  test('「全部」是两边一起看：工程和日常的都在', async () => {
    await mydayReady()
    fireEvent.click(within(seg()).getByRole('button', { name: '全部' }))
    await waitFor(() => expect(persisted().domain).toBe('all'))
    await waitFor(() => expect(rowTexts()).toContain('买打印纸和墨盒'))
    expect(rowTexts()).toContain('外架安全网破损未及时更换')
    /* v4 S5：副标题不带归属 */
    expect(document.querySelector('.tb .tb-sub')).not.toHaveTextContent('第')
  })

  test('日常一边没有「问题」：索引栏、筛选面板都不出', async () => {
    await ready({ page: 'all', view: 'all' })
    const allIdx = () => sideCtx()
    expect(allIdx().getByRole('button', { name: /^问题/ })).toBeInTheDocument()

    fireEvent.click(within(seg()).getByRole('button', { name: '日常' }))
    await waitFor(() =>
      expect(allIdx().queryByRole('button', { name: /^问题/ })).toBeNull())

    /* 筛选面板里问题类型与问题专属条件都不出 */
    fireEvent.click(screen.getByRole('button', { name: '筛选' }))
    const dlg = await screen.findByRole('dialog')
    expect(within(dlg).queryByRole('button', { name: '问题', exact: true })).toBeNull()
    expect(within(dlg).queryByText('问题分类')).toBeNull()
    expect(within(dlg).queryByText('严重度')).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    /* 列表里也没有问题行 */
    expect(rowTexts().some(t => t.includes('脚手架连墙件'))).toBe(false)
  })

  test('新建事项归当前归属；「全部」下归工程', async () => {
    await ready({ page: 'all', view: 'all' })
    const box = () => screen.getByRole('textbox', { name: '添加待办' })

    /* 日常下新建 → create 之后补一笔 setDomain daily */
    fireEvent.click(within(seg()).getByRole('button', { name: '日常' }))
    fireEvent.change(box(), { target: { value: '给物业打电话' } })
    fireEvent.keyDown(box(), { key: 'Enter' })
    await waitFor(() => expect(calls).toContain('items.setDomain'))
    const items = await transport.send('items.list', {}) as Item[]
    expect(items.find(i => i.text === '给物业打电话')!.domain).toBe('daily')

    /* 「全部」下新建归工程——setDomain 不再多走 */
    calls = []
    fireEvent.click(within(seg()).getByRole('button', { name: '全部' }))
    fireEvent.change(box(), { target: { value: '全部下建的事' } })
    fireEvent.keyDown(box(), { key: 'Enter' })
    await waitFor(() => expect(calls).toContain('items.create'))
    await waitFor(async () =>
      expect((await transport.send('items.list', {}) as Item[])
        .some(i => i.text === '全部下建的事' && i.domain === 'work')).toBe(true))
    expect(calls).not.toContain('items.setDomain')
  })

  test('搜索页也吃归属：日常下搜不到工程的事', async () => {
    await ready()
    fireEvent.click(within(seg()).getByRole('button', { name: /^日常/ }))
    fireEvent.keyDown(document.body, { key: 'f', ctrlKey: true })
    const box = await screen.findByRole('textbox', { name: '搜索事项' })
    fireEvent.change(box, { target: { value: '打印纸' } })
    /* 命中词被 <mark> 包起来了，按节点 textContent 对（批次 5 起命中句分节点渲染） */
    await screen.findByText((_, el) =>
      el?.classList.contains('t') === true && el.textContent === '买打印纸和墨盒')
    fireEvent.change(box, { target: { value: '回弹' } })
    await screen.findByText('没有找到「回弹」')
  })
})

/* ─────────────────────────── 安排日：详情 / 右键 / 批量 ─────────────────────────── */

describe('改安排日', () => {
  const openDetail = async (text: string) => {
    const row = rows().find(r => r.querySelector('.row-title')!.textContent === text)!
    fireEvent.click(row)
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeTruthy())
  }

  test('详情统一日期面板：四项快捷，不标算延期；清安排仍由截止进入要做', async () => {
    await mydayReady()
    await openDetail('整理本周监理例会纪要')
    fireEvent.click(within(document.querySelector('.detailpane') as HTMLElement).getByRole('button', { name: /哪天做/ }))
    const pop = await screen.findByRole('dialog', { name: '哪天做' })
    for (const name of ['今天', '明天', '下周一', '以后再说'])
      expect(within(pop).getByRole('button', { name: new RegExp(`^${name}，`) })).toBeInTheDocument()
    expect(within(pop).getByRole('grid')).toBeInTheDocument()
    expect(pop.textContent).not.toContain('算延期')
    fireEvent.click(within(pop).getByRole('button', { name: /^以后再说，/ }))
    await waitFor(() => expect(calls).toContain('items.setPlanDate'))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(rowTexts()).toContain('整理本周监理例会纪要')
    expect((await transport.send('items.list', {}) as Item[]).find(i => i.text === '整理本周监理例会纪要')!.myDayDate).toBeUndefined()
  })

  test('详情「归属」行：待办可切，问题锁死在工程', async () => {
    await mydayReady()
    await openDetail(FIRST)
    let detail = document.querySelector('.detailpane')!
    const segRow = within(detail as HTMLElement).getByText('归属').closest('.pr')!
    /* 1.4.4 B4：归属改成点值弹出选择——先点开值，再在弹层里选「日常」 */
    fireEvent.click(within(segRow as HTMLElement).getByRole('button', { name: /^归属：/ }))
    fireEvent.click(within(screen.getByRole('group', { name: '归属选项' })).getByRole('button', { name: '日常' }))
    await waitFor(() => expect(calls).toContain('items.setDomain'))
    /* 工程归属下这条被切走了——详情对账把它关掉 */
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeNull())

    /* 问题：固定工程 + 说明，没有可点的段选 */
    cleanup()
    await ready({ page: 'all', view: 'SITE_ISSUE' })
    await screen.findByText('三层脚手架连墙件缺失，东侧 2 处')
    const row = rows().find(r => r.textContent!.includes('三层脚手架连墙件缺失'))!
    fireEvent.click(row)
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeTruthy())
    detail = document.querySelector('.detailpane')!
    const issueRow = within(detail as HTMLElement).getByText('归属').closest('.pr')!
    expect(issueRow.textContent).toContain('问题一律归工程')
    expect(issueRow.querySelector('button')).toBeNull()
  })

  test('右键「改日…」弹同一份选择器', async () => {
    await mydayReady()
    const row = rows().find(r => r.textContent!.includes('整理本周监理例会纪要'))!
    fireEvent.contextMenu(row)
    const menu = await screen.findByRole('menu')
    fireEvent.click(within(menu).getByRole('menuitem', { name: '改日…' }))
    const pop = await screen.findByRole('dialog')
    fireEvent.click(within(pop).getByRole('button', { name: /^以后再说，/ }))
    await waitFor(() => expect(calls).toContain('items.setPlanDate'))
    await waitFor(async () => expect((await transport.send('items.list', {}) as Item[]).find(i => i.text === '整理本周监理例会纪要')!.myDayDate).toBeUndefined())
    expect(rowTexts()).toContain('整理本周监理例会纪要')
  })

  test('右键「移出今天」＝安排日清空；别的事「加到今天」＝设今天', async () => {
    await mydayReady()
    const row = rows().find(r => r.textContent!.includes('整理本周监理例会纪要'))!
    fireEvent.contextMenu(row)
    const menu = await screen.findByRole('menu')
    fireEvent.click(within(menu).getByRole('menuitem', { name: '移出今天' }))
    await waitFor(async () => expect((await transport.send('items.list', {}) as Item[]).find(i => i.text === '整理本周监理例会纪要')!.myDayDate).toBeUndefined())
    expect(rowTexts()).toContain('整理本周监理例会纪要')

    /* 全部事项里挑一件没排的加进来 */
    fireEvent.click(railBtn('全部事项'))
    await screen.findByText('催甲方确认外墙涂料样板')
    const other = rows().find(r => r.textContent!.includes('催甲方确认外墙涂料样板'))!
    fireEvent.contextMenu(other)
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: '加到今天' }))
    await waitFor(() => expect(calls).toContain('items.setPlanDate'))
    fireEvent.click(railBtn('全部事项'))
    await waitFor(() => expect(rowTexts()).toContain('催甲方确认外墙涂料样板'))
  })

  test('批量「加到今天」把安排日设成今天', async () => {
    await ready({ page: 'all', view: 'WORK_TASK' })
    await screen.findByText('催甲方确认外墙涂料样板')
    /* 待办视图 1.6 起是表格：行同样带 data-item-id，但不在 .listpane-rows 里。 */
    const row = [...document.querySelectorAll<HTMLElement>('.item-table [data-item-id]')]
      .find(r => r.textContent!.includes('催甲方确认外墙涂料样板'))!
    fireEvent.click(row, { ctrlKey: true })
    await waitFor(() => expect(document.querySelector('.batchbar')).toBeTruthy())
    fireEvent.click(within(document.querySelector('.batchbar') as HTMLElement)
      .getByRole('button', { name: '都加到今天' }))
    /* 阶段 B：批量加到今天走同一条 requestPlanDate 闸门——这条没截止，直接 setPlanDate */
    await waitFor(() => expect(calls).toContain('items.setPlanDate'))
    const items = await transport.send('items.list', {}) as Item[]
    expect(items.find(i => i.text === '催甲方确认外墙涂料样板')!.myDayDate).toBe(today())
  })

  test('提醒在别的日子的：安排日挪走，提醒不动并弹提示', async () => {
    await mydayReady()
    const items = await transport.send('items.list', {}) as Item[]
    /* 回电话没有截止日——挪安排日不构成延期，走的还是普通 setPlanDate + 提醒提示 */
    const it = items.find(i => i.text === '给监理回电话')!
    /* 给它一个下周的提醒（别的日子），安排日仍是今天 */
    await transport.send('items.patch', { id: it.id, remindAt: businessReminderInstant(addDays(today(), 6), 9, 0) })

    await openDetail('给监理回电话')
    fireEvent.click(within(document.querySelector('.detailpane') as HTMLElement)
      .getByRole('button', { name: /哪天做/ }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^明天/ }))
    await waitFor(() =>
      expect(document.querySelector('.toast-stack')!.textContent).toContain('没跟着挪'))
  })

  test('提醒在原安排日那天的：跟着挪过去，钟点不变', async () => {
    await mydayReady()
    await openDetail('给监理回电话')   /* 今天 15:00 的提醒，安排日今天 */
    fireEvent.click(within(document.querySelector('.detailpane') as HTMLElement)
      .getByRole('button', { name: /哪天做/ }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^明天/ }))
    await waitFor(() => expect(calls).toContain('items.setPlanDate'))
    const items = await transport.send('items.list', {}) as Item[]
    const it = items.find(i => i.text === '给监理回电话')!
    const inst = parseReminderInstant(it.remindAt!)!
    const p = businessDateTimeParts(inst)
    expect(p).toEqual({ date: addDays(today(), 1), hour: 15, minute: 0 })
    /* 跟着挪的不弹「没跟着挪」 */
    expect(document.querySelector('.toast-stack')!.textContent).not.toContain('没跟着挪')
  })
})
