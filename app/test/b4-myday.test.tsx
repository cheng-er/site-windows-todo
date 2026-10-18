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
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import App from '../src/App'
import { addDays, setToday, today } from '../src/lib/date'
import { businessDateTimeParts, businessReminderInstant, parseReminderInstant } from '@core/domain/date.ts'
import type { Transport } from '@core/client.ts'
import { createMockTransport } from '../src/lib/mock-transport'
import { dayTitle, isoWeek } from '../src/lib/nav'
import type { Item } from '../src/types'
import type { UiPrefs } from '../src/lib/ui-prefs'

const FIRST = '补测 B 区 3 层混凝土回弹'

let saves: UiPrefs[] = []
let calls: string[] = []
let transport: Transport

function mountApi(prefs: UiPrefs = {}) {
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
const h1 = () => document.querySelector<HTMLElement>('.greet')!
/* 全部事项页的侧栏上下文（视图与保存的清单）仍在 */
const sideCtx = () => within(document.querySelector<HTMLElement>('.side-ctx')!)
/** 1.4.4 B3：侧栏月历撤掉后，看别的日子 = 日历页点那天的日期数字（回到我的一天、切到那天） */
async function openDay(date: string) {
  fireEvent.click(railBtn('日历'))
  await waitFor(() => expect(document.querySelector('.calview')).toBeTruthy())
  const monthGap = (Number(date.slice(0, 4)) - Number(today().slice(0, 4))) * 12
    + Number(date.slice(5, 7)) - Number(today().slice(5, 7))
  for (let i = 0; i < Math.abs(monthGap); i++)
    fireEvent.click(screen.getByRole('button', { name: monthGap < 0 ? '上个月' : '下个月' }))
  fireEvent.click(screen.getByRole('button',
    { name: `在我的一天查看 ${Number(date.slice(5, 7))} 月 ${Number(date.slice(8, 10))} 日` }))
  await waitFor(() => expect(h1()).toHaveTextContent(dayTitle(date)))
}
const rows = () => [...document.querySelectorAll<HTMLElement>('.listpane-rows .row[data-item-id]')]
const rowTexts = () => rows().map(r => r.querySelector('.row-title')!.textContent)
const seg = () => screen.getByRole('group', { name: '归属' })

async function ready(prefs: UiPrefs = {}) {
  mountApi(prefs)
  render(<App />)
  await waitFor(() => expect(calls).toContain('items.list'))
  await waitFor(() => expect(document.querySelector('.app-shell')).toBeTruthy())
}

/** 我的一天页要等「要做」出来再说话 */
async function mydayReady(prefs: UiPrefs = {}) {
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
  test('默认工程；我的一天页上工程/日常各带今天剩几件；设置页不出', async () => {
    await mydayReady()
    /* normal 场景：工程今天 4 件没做完（外架/补测/纪要/回电话），日常 1 件（买打印纸） */
    expect(within(seg()).getByRole('button', { name: /^工程 ?6$/ })).toHaveAttribute('aria-pressed', 'true')
    expect(within(seg()).getByRole('button', { name: /^日常 ?1$/ })).toBeInTheDocument()
    expect(within(seg()).getByRole('button', { name: '全部' })).toBeInTheDocument()

    /* 别的页面不显示件数 */
    fireEvent.click(railBtn('全部事项'))
    await waitFor(() => expect(within(seg()).getByRole('button', { name: '工程' })).toBeInTheDocument())
    expect(within(seg()).queryByRole('button', { name: /工程 \d/ })).toBeNull()

    /* v4 S1：归属切换钉在侧栏顶部，所有页面都在（设置页也在）；件数仍只我的一天显示 */
    fireEvent.click(railBtn('设置'))
    await waitFor(() => expect(within(seg()).getByRole('button', { name: '工程' })).toBeInTheDocument())
    expect(within(seg()).queryByRole('button', { name: /工程 \d/ })).toBeNull()
  })

  test('切归属过滤列表和眉题，存进偏好；重开恢复', async () => {
    await mydayReady()
    fireEvent.click(within(seg()).getByRole('button', { name: /^日常 ?1$/ }))
    await waitFor(() => expect(persisted().domain).toBe('daily'))
    expect(h1()).toHaveTextContent(dayTitle(today()))
    /* v4 S5：标题栏带副标题不带归属——归属只看侧栏分段的按下态 */
    const sub = document.querySelector('.tb .tb-sub')!
    expect(sub).toHaveTextContent(`第 ${isoWeek(today())} 周`)
    expect(sub.textContent).not.toMatch(/日常 ·|工程 ·|全部 ·/)
    /* 日常「要做」只剩打印纸；工程的外架/补测不见了 */
    await waitFor(() => expect(rowTexts()).toEqual(['买打印纸和墨盒']))
    /* 但「记录」里是日常的宽带报修 */
    expect(document.querySelector('.logs')!.textContent).toContain('家里宽带报修')

    /* 重开恢复日常 */
    const prefs = persisted()
    act(() => { document.body.innerHTML = '' })
    await ready(prefs)
    await screen.findByText('买打印纸和墨盒')
    expect(within(seg()).getByRole('button', { name: /^日常 ?\d+$/ })).toHaveAttribute('aria-pressed', 'true')
    expect(rowTexts()).toEqual(['买打印纸和墨盒'])
  })

  test('「全部」是两边一起看：工程和日常的都在', async () => {
    await mydayReady()
    fireEvent.click(within(seg()).getByRole('button', { name: '全部' }))
    await waitFor(() => expect(persisted().domain).toBe('all'))
    await waitFor(() => expect(rowTexts()).toContain('买打印纸和墨盒'))
    expect(rowTexts()).toContain('外架安全网破损未及时更换')
    /* v4 S5：副标题不带归属 */
    expect(document.querySelector('.tb .tb-sub')).toHaveTextContent(`第 ${isoWeek(today())} 周`)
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

/* ─────────────────────────────── 我的一天页 ─────────────────────────────── */

describe('我的一天页', () => {
  test('「要做」四象限排序：重要且紧急 → 重要 → 紧急 → 其他，不分组', async () => {
    await mydayReady()
    /* normal 场景要做序：补测（高优+今天截止）→ 外架（今天截止、建的早）
       → 纪要（今天截止）→ 回电话（没截止没高优） */
    expect(rowTexts()).toEqual([
      '三层脚手架连墙件缺失，东侧 2 处',
      '补测 B 区 3 层混凝土回弹',
      '塔吊维保联系单回传',
      '外架安全网破损未及时更换',
      '整理本周监理例会纪要',
      '给监理回电话',
    ])
    /* 不分组标题。1.4.4 B3：行上去掉图标与旗标（高优先级只决定排序和四象限分格，不再画旗） */
    const first = rows()[0]!
    expect(first.querySelector('.row-flag, .ty')).toBeNull()
    expect(document.querySelector('.listpane-rows .group-head')).toBeNull()
  })

  test('导语：还剩 N 件、K 件今天截止、下一条提醒', async () => {
    await mydayReady()
    const lede = document.querySelector('.lede')!
    expect(lede.textContent).toMatch(/好。还剩 6 件/)
    expect(lede.textContent).toContain('3 件今天截止')
    /* mock 里的 15:00 提醒可能已过点——按业务时区把它挪到一小时后（本机时区≠业务时区） */
    const items = await transport.send('items.list', {}) as Item[]
    const it = items.find(i => i.text === '给监理回电话')!
    const b = businessDateTimeParts(Date.now())
    const hm = b.hour >= 23 ? { h: 23, m: 59 } : { h: b.hour + 1, m: b.minute }
    await transport.send('items.patch', { id: it.id, remindAt: businessReminderInstant(today(), hm.h, hm.m) })
    await waitFor(() => expect(document.querySelector('.lede')!.textContent)
      .toMatch(new RegExp(`${String(hm.h).padStart(2, '0')}:${String(hm.m).padStart(2, '0')} 有提醒`)))
  })

  /* 返工 r2-D3（终验复现）：已完成事项保留的今天提醒，不抢「下一条提醒」。 */
  test('导语下一条提醒只算没做完的：完成的排掉，全做完就省掉这句', async () => {
    await mydayReady()
    const items = await transport.send('items.list', {}) as Item[]
    const open = items.find(i => i.text === '给监理回电话')!           /* 未完成 */
    const done = items.find(i => i.text === '三层回弹报告发给技术部')!   /* 「做完了」里那条 */
    expect(done.status).toBe('DONE')

    /* 完成的 23:58（更早）、没做完的 23:59——照原实现导语会指到完成的那条 */
    await transport.send('items.patch', { id: done.id, remindAt: businessReminderInstant(today(), 23, 58) })
    await transport.send('items.patch', { id: open.id, remindAt: businessReminderInstant(today(), 23, 59) })
    await waitFor(() => {
      const t = document.querySelector('.lede')!.textContent!
      expect(t).toContain('23:59 有提醒')
      expect(t).not.toContain('23:58 有提醒')
      expect(t).not.toContain('三层回弹报告')
    })

    /* 把最后一条未完成提醒也做完 → 提醒短句整句省掉 */
    await transport.send('items.toggleDone', { id: open.id })
    await waitFor(() => {
      const t = document.querySelector('.lede')!.textContent!
      expect(t).not.toMatch(/\d{2}:\d{2} 要/)
    })
  })

  test('截止逾期进要做，便签只保留非到期的旧安排；全部挪动不延期', async () => {
    await mydayReady()
    const grp = document.querySelector('.carry-grp')!
    const tog = grp.querySelector<HTMLElement>('.carry-tog')!
    expect(tog).toHaveAttribute('aria-expanded', 'false')
    expect(tog.querySelector('small.num')).toHaveTextContent('1')
    /* 默认收起：点开组头才看条目 */
    fireEvent.click(tog)
    expect(grp.textContent).toContain('整理隐蔽验收影像归档')
    expect(grp.textContent).not.toContain('塔吊维保联系单回传')
    expect(rowTexts()).toContain('塔吊维保联系单回传')
    fireEvent.click(within(grp as HTMLElement).getByRole('button', { name: '都挪到今天' }))
    await waitFor(() => expect(rowTexts()).toContain('整理隐蔽验收影像归档'))
    expect(document.querySelector('.carry-grp')).toBeNull()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(calls).toContain('items.setPlanDate')
  })

  test('「做完了」一行删除线；「记录」是当天的流水', async () => {
    await mydayReady()
    const dn = document.querySelector('.dn')!
    expect(dn.textContent).toContain('做完了')
    expect(dn.textContent).toContain('三层回弹报告发给技术部')
    const logs = document.querySelector('.logs')!
    expect(logs.textContent).toContain('B 区 3 层顶板浇筑完成')
    expect(logs.textContent).toContain('今日进场螺纹钢 12 吨')
    expect(logs.textContent).not.toContain('监理巡场记录')   // 昨天的不进今天
    /* 点日志行能开详情（正文被标签/照片计数拆成几个节点，用按钮名匹配） */
    fireEvent.click(within(logs as HTMLElement).getByRole('button', { name: /今日进场螺纹钢 12 吨/ }))
    await waitFor(() => expect(document.querySelector('.detailpane')?.textContent).toContain('今日进场螺纹钢 12 吨'))
  })
})

/* ─────────────────────────────── 索引栏：月历和日志 ─────────────────────────────── */

describe('看别的日子（1.4.4 B3：侧栏月历与日志撤掉，入口改在日历页）', () => {
  test('我的一天侧栏只剩域切换和页面：没有月历、日志；日历页今天格的日期数字可点', async () => {
    await mydayReady()
    expect(document.querySelector('.side-ctx')).toBeNull()
    expect(document.querySelectorAll('.mg, .je')).toHaveLength(0)
    fireEvent.click(railBtn('日历'))
    await waitFor(() => expect(document.querySelector('.calview')).toBeTruthy())
    expect(screen.getByRole('button', { name: '上个月' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '下个月' })).toBeInTheDocument()
    const todayCell = document.querySelector<HTMLElement>('.cd.t')!
    expect(todayCell).toBeTruthy()
    expect(within(todayCell).getByRole('button', { name: /^在我的一天查看/ }).getAttribute('title')).toMatch(/^在我的一天查看这一天/)
  })

  /* 返工 r1（S1 裁定保留）：原侧栏月历「有安排的日子画点」的等价断言，搬到日历页——
   * 明天有安排（报下周劳务实名制人数，myDayDate=明天、没有截止）→ 明天格有 .pl 灰点 */
  test('日历页：有「哪天做」落在这天的日子画安排灰点（替代原侧栏月历标点）', async () => {
    await mydayReady()
    fireEvent.click(railBtn('日历'))
    await waitFor(() => expect(document.querySelector('.calview')).toBeTruthy())
    const tomorrow = addDays(today(), 1)
    if (tomorrow.slice(0, 7) !== today().slice(0, 7)) fireEvent.click(screen.getByRole('button', { name: '下个月' }))
    const cell = screen.getByRole('button', { name: `在我的一天查看 ${Number(tomorrow.slice(5, 7))} 月 ${Number(tomorrow.slice(8, 10))} 日` }).closest('.cd')!
    expect(cell).toHaveClass('pl')
    expect(cell.querySelector('.dn-go')).toHaveAttribute('title', '在我的一天查看这一天（有安排）')
    const all = await transport.send('items.list', {}) as Item[]
    const plannedDays = new Set(all.filter(it => it.type !== 'WORK_NOTE' && it.myDayDate).map(it => it.myDayDate!))
    /* 画点的格子都对应真有「哪天做」的日子；没有安排的格子不画 */
    const marked = [...document.querySelectorAll<HTMLElement>('.cd.pl .dn-go')].map(b => b.getAttribute('aria-label')!)
    expect(marked.length).toBeGreaterThan(0)
    for (const label of marked) {
      const [, m, d] = label.match(/(\d+) 月 (\d+) 日/)!
      expect([...plannedDays].some(k => Number(k.slice(5, 7)) === Number(m) && Number(k.slice(8, 10)) === Number(d)), label).toBe(true)
    }
    expect(document.querySelectorAll('.cd:not(.pl)').length).toBeGreaterThan(0)
  })

  test('日历页点明天的日期 → 回到我的一天、纸页换成那天；「回到今天」回来', async () => {
    /* 返工 r2-(b) 同款：业务日一跨月，「明天」的号数（次月 1 号）会撞本月
     * 同名格 → 点到 9/1 而不是 10/1。钉月中固定日，断言不放宽。 */
    setToday('2026-02-10')
    try {
      await mydayReady()
      const tomorrow = addDays(today(), 1)
      await openDay(tomorrow)
      expect(railBtn('我的一天')).toHaveAttribute('aria-current', 'page')
      /* 那天的「要做」是劳务实名制 */
      await waitFor(() => expect(rowTexts()).toEqual(['B 区柱混凝土蜂窝，需凿除重浇', '提交 8 月进度款报审表', '报下周劳务实名制人数']))
      /* 导语只在当天出现 */
      expect(document.querySelector('.lede')).toBeNull()
      /* 「回到今天」出现，点它回到今天 */
      const back = screen.getByRole('button', { name: '回到今天' })
      fireEvent.click(back)
      await waitFor(() => expect(h1()).toHaveTextContent(dayTitle(today())))
      expect(screen.queryByRole('button', { name: '回到今天' })).toBeNull()
      await waitFor(() => expect(rowTexts()).toContain(FIRST))
    } finally {
      setToday(null)
    }
  })

  test('回看过去：日历页昨天格列着那天的记录，点日期数字换成昨天的纸页', async () => {
    /* 原「侧栏日志最近 7 天」随侧栏一起撤掉；回看过去的入口是日历页（记录按记录日期上格） */
    await mydayReady()
    const yesterday = addDays(today(), -1)
    fireEvent.click(railBtn('日历'))
    await waitFor(() => expect(document.querySelector('.calview')).toBeTruthy())
    if (yesterday.slice(0, 7) !== today().slice(0, 7))
      fireEvent.click(screen.getByRole('button', { name: '上个月' }))
    const dn = screen.getByRole('button',
      { name: `在我的一天查看 ${Number(yesterday.slice(5, 7))} 月 ${Number(yesterday.slice(8, 10))} 日` })
    expect(dn.closest('.cd')!.textContent).toContain('监理巡场记录')
    fireEvent.click(dn)
    await waitFor(() => expect(h1()).toHaveTextContent(dayTitle(yesterday)))
    /* 昨天的记录节里看得到巡场记录 */
    await waitFor(() => expect(document.querySelector('.logs')?.textContent).toContain('监理巡场记录'))
  })

  test('收起侧栏照旧', async () => {
    await mydayReady()
    fireEvent.click(screen.getByRole('button', { name: '收起侧栏' }))
    await waitFor(() => expect(document.querySelector('.side-ctx')).toBeNull())
    await waitFor(() => expect(persisted().indexCollapsed).toBe(true))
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
    fireEvent.click(railBtn('我的一天'))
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
