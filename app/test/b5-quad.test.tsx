/* P1 批次 5 · 四象限视图
 *
 * 钉住的行为（任务单 §3.1）：
 *   · 侧栏顺序：我的一天 / 全部事项 / 日历 / 统计 / 搜索；四象限是我的一天的视图
 *   · 分格：重要=高优先级，紧急=截止日≤后天（逾期也算）或手动标紧急，口径与「我的一天」同一份
 *   · 四格间上下左右都能拖（上下改优先级、左右改手动紧急）；自动紧急往右拖只弹提示、不动数据（四象限 v4）
 *   · 行上保留操作：完成 / ☀ 今天 / ⋯菜单；逾期的「今天」只改哪天做
 *   · 体检：逾期没排进今天 → 「加到今天」；条目可「不用」忽略、整栏可「今天不再显示」
 *   · 「我的一天」标题栏有「清单 / 四象限」分段切换
 */
import { readFileSync } from 'node:fs'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import App from '../src/App'
import { QuadView } from '../src/components/QuadView'
import { addDays, dueText, today } from '../src/lib/date'
import {
  checkupDismissed, checkupHiddenToday, dismissCheckup, fitCount,
  hideCheckupToday, quadCheckup, QUAD_WARN_LIMIT, resetCheckupMemory,
} from '../src/lib/quad'
import { businessReminderInstant } from '@core/domain/date.ts'
import type { Transport } from '@core/client.ts'
import { createMockTransport } from '../src/lib/mock-transport'
import type { Item } from '../src/types'
import type { UiPrefs } from '../src/lib/ui-prefs'

/* 「normal」场景的象限分布（今天 = today()）：
 *   Q1 重要且紧急：三层脚手架连墙件缺失(逾期3天) / 补测B区3层混凝土回弹(今天) —— 只有这两条 priority=high
 *     （「外架安全网」是 severity=high 不是 priority，别混）
 *   Q2 重要不紧急：（没有）
 *   Q3 紧急不重要：B区柱混凝土蜂窝(明天) / 整理本周监理例会纪要(今天) / 提交8月进度款报审表(明天)
 *     / 塔吊维保联系单回传(逾期) / 外架安全网破损(今天) / 每周安全巡检(后天，四象限 v4 起算紧急)
 *   Q4：没截止日或更晚的（含 催甲方确认外墙涂料样板）
 *   记录与已做完不进象限；日常归属的默认看不到。 */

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

const patchCalls = (id?: string) =>
  calls.filter(c => c.method === 'items.patch' && (!id || (c.params as { id: string }).id === id))
const itemByText = async (text: string) =>
  (await transport.send('items.list', {}) as Item[]).find(i => i.text === text)!

async function ready(prefs: UiPrefs = {}) {
  mountApi(prefs)
  render(<App />)
  await waitFor(() => expect(calls.some(c => c.method === 'items.list')).toBe(true))
}

async function goQuad(prefs: UiPrefs = {}) {
  await ready(prefs)
  fireEvent.click(screen.getByRole('button', { name: '四象限' }))
  await waitFor(() => expect(document.querySelector('.qd')).toBeTruthy())
}

const cell = (q: 1 | 2 | 3 | 4) => document.querySelector(`.qc4.q${q}`) as HTMLElement
const cellRows = (q: 1 | 2 | 3 | 4) =>
  [...cell(q).querySelectorAll<HTMLElement>('.qrow .row-title')].map(el => el.textContent)
const rowByText = (text: string) =>
  [...document.querySelectorAll<HTMLElement>('.qrow')].find(r =>
    r.querySelector('.row-title')!.textContent === text)!

const dataTransfer = () => {
  const data: Record<string, string> = {}
  return {
    data,
    effectAllowed: '',
    setData(t: string, v: string) { data[t] = v },
    getData(t: string) { return data[t] },
  }
}

/* 终验 T1：任务单 §4.2 要求项目测试覆盖的体检回归，逐条落实——
 * 纯函数测规则边界，DOM 测提示/圆点/归属排除的可见行为。 */
const mkItem = (id: string, patch: Partial<Item> = {}): Item => ({
  id, text: id, type: 'WORK_TASK', status: 'OPEN', createdBy: 'pc',
  businessDate: '2026-09-29', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
  photos: [], tags: [], timeline: [], domain: 'work', ...patch,
})

describe('四象限视图', () => {
  test('体检三条规则逐条边界（终验 T1·纯函数）', () => {
    const t = '2026-09-29'
    /* 规则 1：重要且紧急 5 件不提示，第 6 件才提示 */
    const five = Array.from({ length: QUAD_WARN_LIMIT }, (_, i) =>
      mkItem(`u${i}`, { priority: 'high', dueAt: t }))
    expect(quadCheckup(five, t)).toHaveLength(0)
    const six = quadCheckup([...five, mkItem('six', { priority: 'high', dueAt: t })], t)
    expect(six.map(x => x.kind)).toEqual(['over5'])
    expect(six[0]!.itemId).toBeUndefined()

    /* 规则 2：逾期没排进今天才提示——排了的、今天截止的不算 */
    expect(quadCheckup([mkItem('ov', { dueAt: '2026-09-28' })], t)[0]!.kind).toBe('overdue')
    expect(quadCheckup([mkItem('ov', { dueAt: '2026-09-28', myDayDate: t })], t)).toHaveLength(0)
    expect(quadCheckup([mkItem('d', { dueAt: t })], t)).toHaveLength(0)

    /* 规则 3：重要不紧急、7 天内截止、没安排日（四象限 v4：只对真正落在第 2 格的）
       +1/+2 天＝紧急列不归这条；+3/+7 报；+8 不报；排了日子的不报；普通优先级不报 */
    const cases: [string, string | null, 'high' | 'normal', number][] = [
      ['2026-09-30', null, 'high', 0],
      ['2026-10-01', null, 'high', 0],
      ['2026-10-02', null, 'high', 1],
      ['2026-10-06', null, 'high', 1],
      ['2026-10-07', null, 'high', 0],
      ['2026-10-02', '2026-10-03', 'high', 0],
      ['2026-10-02', null, 'normal', 0],
    ]
    for (const [due, plan, pri, n] of cases) {
      expect(quadCheckup([mkItem('f', { dueAt: due, myDayDate: plan ?? undefined, priority: pri })], t)
        .filter(x => x.kind === 'unplanned'), `due=${due} plan=${plan} pri=${pri}`)
        .toHaveLength(n)
    }
  })

  test('「不用」与「今天不再显示」按天失效（终验 T1·纯函数）', () => {
    const t = '2026-09-29'
    resetCheckupMemory()
    dismissCheckup('ov:x', t)
    expect(checkupDismissed('ov:x', t)).toBe(true)
    expect(checkupDismissed('ov:y', t)).toBe(false)
    expect(checkupDismissed('ov:x', '2026-09-30')).toBe(false, '跨天自动恢复')
    hideCheckupToday(t)
    expect(checkupHiddenToday(t)).toBe(true)
    expect(checkupHiddenToday('2026-09-30')).toBe(false, '跨天自动恢复')
    resetCheckupMemory()
    expect(checkupDismissed('ov:x', t)).toBe(false)
    expect(checkupHiddenToday(t)).toBe(false)
  })

  test('分格与排序和「我的一天」共用同一函数（终验 T1·源码钉）', () => {
    /* 行为上两边各有一张表来测，这里是锁「同一个函数」这个事实本身：
       QuadView 的分格/格内排序调用的是 lib/item 的 quadrant / myDaySort */
    const qv = readFileSync('app/src/components/QuadView.tsx', 'utf8')
    expect(qv).toContain("from '../lib/item'")
    expect(qv).toMatch(/myDaySort\(items\.filter\(it => quadrant\(it, t\)/)
    const item = readFileSync('app/src/lib/item.ts', 'utf8')
    const body = item.match(/export function myDaySort[\s\S]*?\n\}/)![0]!
    expect(body).toContain('quadrant(')
  })

  test('侧栏导航顺序：我的一天、全部事项、日历、统计、搜索；四象限在页内切换', async () => {
    await ready()
    const labels = [...document.querySelectorAll<HTMLElement>('.side-nav .sn')]
      .map(b => b.getAttribute('aria-label'))
    expect(labels).toEqual(['我的一天', '全部事项', '日历', '统计', '搜索'])
  })

  test('「我的一天」标题栏分段切换四象限，仍在我的一天页', async () => {
    await ready()
    await screen.findByText('补测 B 区 3 层混凝土回弹')
    fireEvent.click(within(screen.getByRole('group', { name: '我的一天视图' })).getByRole('button', { name: '四象限' }))
    await waitFor(() => expect(document.querySelector('.qd')).toBeTruthy())
    expect(document.querySelector('.app-shell')).toHaveClass('page-myday', 'view-quad')
  })

  test('分格口径：重要×紧急，与我的一天同一份', async () => {
    await goQuad()
    expect(cellRows(1)).toEqual([
      '三层脚手架连墙件缺失，东侧 2 处', '补测 B 区 3 层混凝土回弹',
    ])
    expect(cellRows(2)).toHaveLength(0)
    expect(cell(2).querySelector('.qc-empty')).toBeTruthy()
    expect(cellRows(3)).toEqual(expect.arrayContaining([
      'B 区柱混凝土蜂窝，需凿除重浇', '整理本周监理例会纪要', '提交 8 月进度款报审表',
      '塔吊维保联系单回传', '外架安全网破损未及时更换', '每周安全巡检',
    ]))
    expect(cellRows(3)).toHaveLength(6)
    expect(cellRows(4)).not.toContain('每周安全巡检')
    expect(cellRows(4)).toContain('催甲方确认外墙涂料样板')
    /* 记录与已闭环不进象限 */
    expect(document.querySelectorAll('.qrow')).not.toHaveLength(0)
    expect(cellRows(4)).not.toContain('钢筋进场未见质保书')
    expect(cellRows(4)).not.toContain('今日进场螺纹钢 12 吨，卸货于北侧堆场')
  })

  test('「↑ 重要」按钮把行往上挪（= 改优先级），格号不变列', async () => {
    await goQuad()
    const it = await itemByText('催甲方确认外墙涂料样板')
    const btn = within(rowByText('催甲方确认外墙涂料样板')).getByRole('button', { name: '↑ 重要' })
    fireEvent.click(btn)
    await waitFor(() => expect(patchCalls(it.id).length).toBe(1))
    expect((patchCalls(it.id)[0]!.params as { priority: string }).priority).toBe('high')
    await waitFor(() => expect(cellRows(2)).toContain('催甲方确认外墙涂料样板'))
    expect(cellRows(4)).not.toContain('催甲方确认外墙涂料样板')
  })

  test('上下拖改优先级（只发 priority）；自动紧急往不紧急列拖：只提示不动数据', async () => {
    await goQuad()
    const back = await itemByText('催甲方确认外墙涂料样板')
    /* Q4 → Q2：同列（不紧急列），上下换格 = 改优先级 */
    fireEvent.dragStart(rowByText('催甲方确认外墙涂料样板'), { dataTransfer: dataTransfer() })
    fireEvent.drop(cell(2), { dataTransfer: (() => { const d = dataTransfer(); d.setData('text/plain', back.id); return d })() })
    await waitFor(() => expect(patchCalls(back.id).length).toBe(1))
    expect(patchCalls(back.id)[0]!.params).toEqual({ id: back.id, priority: 'high' })

    /* Q1 → Q2：今天截止，自动紧急，落下去只弹提示（四象限 v4） */
    const q1item = await itemByText('补测 B 区 3 层混凝土回弹')
    const before = patchCalls(q1item.id).length
    fireEvent.dragStart(rowByText('补测 B 区 3 层混凝土回弹'), { dataTransfer: dataTransfer() })
    fireEvent.drop(cell(2), { dataTransfer: (() => { const d = dataTransfer(); d.setData('text/plain', q1item.id); return d })() })
    await waitFor(() => expect(screen.getByText('截止日在后天及以前，自动算紧急；要移出请改截止日')).toBeTruthy())
    expect(patchCalls(q1item.id)).toHaveLength(before)
    expect(cellRows(1)).toContain('补测 B 区 3 层混凝土回弹')
  })

  test('「☀ 今天」改安排不改逾期截止，也不弹延期', async () => {
    await goQuad()
    const it = await itemByText('塔吊维保联系单回传')
    fireEvent.click(within(rowByText(it.text)).getByRole('button', { name: '☀ 今天' }))
    await waitFor(async () => expect((await itemByText(it.text)).myDayDate).toBe(today()))
    expect((await itemByText(it.text)).dueAt).toBe(it.dueAt)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(calls.filter(c => c.method === 'items.delay')).toHaveLength(0)
  })

  test('体检：逾期直接加今天不延期；另一条可「不用」忽略', async () => {
    resetCheckupMemory()
    await goQuad()
    fireEvent.click(screen.getByRole('button', { name: /体检：有 2 处可以调整/ }))
    const box = document.querySelector('.chk-box') as HTMLElement
    expect(within(box).getByText(/「三层脚手架连墙件缺失，东侧 2 处」逾期 3 天/)).toBeTruthy()
    const row = [...box.querySelectorAll<HTMLElement>('.chk-row')].find(r => r.textContent!.includes('三层脚手架连墙件'))!
    fireEvent.click(within(row).getByRole('button', { name: '加到今天' }))
    await waitFor(() => expect(box.textContent).not.toContain('三层脚手架连墙件缺失'))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    const other = [...box.querySelectorAll<HTMLElement>('.chk-row')].find(r => r.textContent!.includes('塔吊维保'))!
    fireEvent.click(within(other).getByRole('button', { name: '不用' }))
    await waitFor(() => expect(document.querySelector('.chk-box')?.textContent ?? '').not.toContain('塔吊维保'))
  })

  test('体检：高优未排期事项在页面出「设哪天做」，统一弹窗实际写计划', async () => {
    resetCheckupMemory()
    await ready()
    const it = await itemByText('催甲方确认外墙涂料样板')
    await transport.send('items.patch', { id: it.id, priority: 'high', dueAt: addDays(today(), 3) })
    fireEvent.click(screen.getByRole('button', { name: '四象限' }))
    fireEvent.click(await screen.findByRole('button', { name: /体检：有 3 处可以调整/ }))
    const row = [...document.querySelectorAll<HTMLElement>('.chk-row')].find(r => r.textContent!.includes(it.text))!
    fireEvent.click(within(row).getByRole('button', { name: '设哪天做' }))
    fireEvent.click(screen.getByRole('button', { name: /^明天，/ }))
    await waitFor(async () => expect((await itemByText(it.text)).myDayDate).toBe(addDays(today(), 1)))
    expect((await itemByText(it.text)).dueAt).toBe(addDays(today(), 3))
    expect(calls.filter(c => c.method === 'items.delay')).toHaveLength(0)
  })

  test('行尾放不下时从后往前丢段、被丢的进 title，不挤压标题（r1＋终验 D4；1.4.4 B3 去掉「+N」）', async () => {
    /* 纯函数：按段**宽度**逐个累计（不再用 offsetLeft——offsetParent 是 .qrow，
       offsetLeft 里混着标题宽，r2 时把全行收掉的就是它）。
       旧口径（默认参数：段间 6px、预留「+N」徽标）仍是纯函数的行为： */
    expect(fitCount([80, 80, 80], 300)).toBe(3)    /* 80×3+6×2=252 ≤ 300 全放 */
    expect(fitCount([80, 80, 80], 200)).toBe(1)    /* 全放超了 → 预留徽标后只够 1 个 */
    expect(fitCount([80, 80], 80)).toBe(0)
    expect(fitCount([40, 40, 40], 140)).toBe(3)
    expect(fitCount([], 100)).toBe(0)
    /* 1.4.4 B3 行尾的调用：分隔符画在段里（gap=0），没有「+N」（moreW=0） */
    expect(fitCount([80, 80, 80], 240, 0, 0)).toBe(3)
    expect(fitCount([80, 80, 80], 200, 0, 0)).toBe(2)
    expect(fitCount([80, 80], 79, 0, 0)).toBe(0)

    /* DOM：jsdom 布局量全是 0 → 不丢段；模拟窄行宽后触发重测 */
    await goQuad()
    const meta = document.querySelector<HTMLElement>('.qc4.q1 .qrow .qmeta')!
    const segs = [...meta.querySelectorAll<HTMLElement>('.ms')]
    const all = segs.map(s => s.textContent)
    expect(segs.length).toBeGreaterThan(0)
    expect(meta.querySelector('.c, .more')).toBeNull()
    expect(meta).not.toHaveAttribute('title')

    for (const c of segs)
      Object.defineProperty(c, 'offsetWidth', { configurable: true, value: 80 })
    Object.defineProperty(meta.parentElement!, 'clientWidth', { configurable: true, value: 100 })
    fireEvent(window, new Event('resize'))
    /* 一段都放不下：全部丢掉，但全文进行尾 title，不出「+N」 */
    await waitFor(() => expect(meta.querySelectorAll('.ms')).toHaveLength(0))
    expect(meta.getAttribute('title')).toBe(all.join(' · '))
    expect(meta.textContent).toBe('')
    /* 标题元素还在，宽度不被行尾挤掉（min-width:45% 是 CSS，DOM 侧只验丢段语义） */
    expect(meta.parentElement!.querySelector('.row-title')).toBeTruthy()
  })

  test('行尾：没截止日但有提醒要显示提醒；时间词只取一个，截止优先（终验 D4；1.4.4 B3）', async () => {
    await goQuad()
    /* mock「给监理回电话」：只有提醒（今天 15:00）＋排在今天，没有截止日 */
    const segs = [...rowByText('给监理回电话')
      .querySelectorAll('.qmeta .ms')].map(c => c.textContent)
    expect(segs[0]).toContain('15:00')
    expect(segs).toHaveLength(1)

    /* 截止日+提醒同在时：时间词取截止，提醒不再另占一段；截止排最前（步骤之后），状态随后 */
    const dueLabel = dueText(addDays(today(), 3))!.text
    const it = await itemByText('催甲方确认外墙涂料样板')
    await transport.send('items.patch', {
      id: it.id, dueAt: addDays(today(), 3), remindAt: businessReminderInstant(today(), 15, 30),
    })
    await waitFor(() => {
      const cs = [...rowByText('催甲方确认外墙涂料样板')
        .querySelectorAll('.qmeta .ms')].map(c => c.textContent)
      expect(cs).toEqual([dueLabel, '跟进中'])
      expect(cs.join(' ')).not.toContain('15:30')
    })
  })

  test('窄行宽丢段时截止日必须保住（终验 D4；1.4.4 B3）', async () => {
    /* 三段：截止（时间词只取一个，提醒与哪天做不再另占段）+ 跟进中 + 归属（全部归属下） */
    await ready({ domain: 'all' })
    const it = await itemByText('催甲方确认外墙涂料样板')
    await transport.send('items.patch', {
      id: it.id, dueAt: addDays(today(), 3), remindAt: businessReminderInstant(today(), 15, 30),
    })
    await transport.send('items.setPlanDate', { id: it.id, date: today() })
    fireEvent.click(screen.getByRole('button', { name: '四象限' }))
    await waitFor(() => expect(document.querySelector('.qd')).toBeTruthy())

    const row = rowByText('催甲方确认外墙涂料样板')
    const meta = row.querySelector<HTMLElement>('.qmeta')!
    const dueLabel = dueText(addDays(today(), 3))!.text
    expect([...meta.querySelectorAll('.ms')].map(c => c.textContent))
      .toEqual([dueLabel, '跟进中', '工程'])

    /* 模拟只放得下两段的行宽：预算=行宽−标题保底45%−兄弟−间距
       （rowW=320 → 320−144−兄弟与间距（jsdom 无样式，操作钮也算在流，≈48）=128，两段 60 放得下，第三段起丢）。
       截止在最前，必须留下；被丢的「工程」进行尾 title */
    for (const c of meta.querySelectorAll<HTMLElement>('.ms'))
      Object.defineProperty(c, 'offsetWidth', { configurable: true, value: 60 })
    const rowLine = meta.closest('.row-line') as HTMLElement
    Object.defineProperty(rowLine, 'clientWidth', { configurable: true, value: 320 })
    fireEvent(window, new Event('resize'))
    await waitFor(() => {
      const cs = [...meta.querySelectorAll<HTMLElement>('.ms')].map(c => c.textContent)
      expect(cs).toEqual([dueLabel, '跟进中'])
      /* 被丢的段进 title，丢段不丢信息；不出「+N」 */
      expect(meta.getAttribute('title')).toContain('工程')
      expect(meta.querySelector('.more')).toBeNull()
    })
  })

  describe('行内容与容器宽度回归（返工 r4）', () => {
    const longTitle = '需要把这项长标题逐字检查确认现场所有材料表格签字完整再通知有关人员安排下一阶段复核'

    afterEach(() => {
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    })

    /* jsdom 没有布局：只替代几何读数和 ResizeObserver 边界；
       数据、详情编辑、保存广播和折叠组件全部走真实应用路径。
       341/369 是终验 8.3 的 1024/1440 实测行宽。 */
    function layout() {
      let rowWidth = 341
      const observers = new Set<{ callback: ResizeObserverCallback; targets: Set<Element> }>()
      vi.stubGlobal('innerWidth', 1024)
      vi.stubGlobal('ResizeObserver', class {
        targets = new Set<Element>()
        constructor(public callback: ResizeObserverCallback) { observers.add(this) }
        observe(target: Element) { this.targets.add(target) }
        unobserve(target: Element) { this.targets.delete(target) }
        disconnect() { observers.delete(this) }
      })
      const offsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!.get!
      const clientWidth = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth')!.get!
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
        if (!this.closest('.qrow')) return offsetWidth.call(this) as number
        if (this.classList.contains('row-title')) return this.textContent!.length > 30 ? 600 : rowWidth * 0.45
        if (this.matches('.row-box')) return 17
        if (this.matches('.row-check')) return 18
        /* 1.4.4 B3：行尾是文字段（含 CSS 画的「 · 」），宽度按段给 */
        if (this.matches('.qmeta .ms')) {
          if (this.dataset.k === 'due') return 60
          if (this.dataset.k === 'st') return 56
          if (this.dataset.k === 'dom') return 44
          return 48
        }
        return offsetWidth.call(this) as number
      })
      vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) {
        return this.matches('.qrow .row-line') ? rowWidth : clientWidth.call(this) as number
      })
      const computedStyle = window.getComputedStyle.bind(window)
      vi.spyOn(window, 'getComputedStyle').mockImplementation(el => {
        const style = computedStyle(el)
        if (el.matches('.qops, .row-menu')) style.position = 'absolute'
        if (el.matches('.qrow .row-line')) style.gap = '12px'
        return style
      })
      return {
        widenWindow() {
          vi.stubGlobal('innerWidth', 1440)
          rowWidth = 369
          fireEvent(window, new Event('resize'))
        },
        widenContainer() {
          rowWidth = 369
          act(() => {
            for (const observer of observers) {
              const entries = [...observer.targets].filter(el => el.matches('.qrow .row-line'))
                .map(target => ({ target }) as ResizeObserverEntry)
              if (entries.length) observer.callback(entries, observer as unknown as ResizeObserver)
            }
          })
        },
      }
    }

    async function fourChips(title: string) {
      await ready({ domain: 'all' })
      const it = await itemByText('催甲方确认外墙涂料样板')
      await transport.send('items.patch', {
        id: it.id, text: title, priority: 'high', dueAt: today(),
        remindAt: businessReminderInstant(addDays(today(), 2), 23, 40),
      })
      await transport.send('items.setPlanDate', { id: it.id, date: today() })
      fireEvent.click(screen.getByRole('button', { name: '四象限' }))
      await waitFor(() => expect(rowByText(title)).toBeTruthy())
      return rowByText(title)
    }

    async function editTitle(row: HTMLElement, text: string) {
      fireEvent.click(row)
      const input = await screen.findByRole('textbox', { name: '标题' })
      fireEvent.focus(input)
      fireEvent.change(input, { target: { value: text } })
      fireEvent.blur(input) // Tab 移开时提交的同一个 onBlur 路径
      await waitFor(async () => expect((await transport.send('items.list', {}) as Item[])
        .find(it => it.id === row.dataset.itemId)!.text).toBe(text))
      fireEvent.click(screen.getByRole('button', { name: '收起详情' }))
      await waitFor(() => expect(document.querySelector('.detailpane')).toBeNull())
      expect(rowByText(text)).toBe(row)
    }

    const labels = (row: HTMLElement) => [...row.querySelectorAll('.qmeta .ms')].map(c => c.textContent)
    /* 1.4.4 B3：三段 截止(60)+跟进中(56)+工程(44)=160。
       341 宽：预算 341−153.45−(18+12×2)=145.55 → 露两段，「工程」丢进 title；
       369 宽：预算 369−166.05−42=160.95 → 三段全露。 */
    const due = () => dueText(today())!.text
    const narrow = (row: HTMLElement) => {
      expect(labels(row)).toEqual([due(), '跟进中'])
      expect(row.querySelector('.qmeta')!.getAttribute('title')).toContain('工程')
    }

    test('终验 8.3：长标题改成「回传」并保存收起详情，原行立即展开截止日（r4）', async () => {
      layout()
      const row = await fourChips(longTitle)
      /* 修复单返工 r1（设计方定 Q-1 口径）：标题只保底 45%，不按自然宽度先占位——
         长标题下放得下的截止日也必须显示。 */
      narrow(row)
      await editTitle(row, '回传')
      await waitFor(() => narrow(row))
    })

    test('短标题改成长标题并保存，原行立即收起小标（r4）', async () => {
      layout()
      const row = await fourChips('回传')
      narrow(row)
      await editTitle(row, longTitle)
      /* 返工 r1：同上，长标题不再把截止日挤掉 */
      await waitFor(() => narrow(row))
    })

    test('窗口从 1024 放宽到 1440，原行展开其余段且保持截止日优先（r4）', async () => {
      const geometry = layout()
      const row = await fourChips('回传')
      narrow(row)
      geometry.widenWindow()
      await waitFor(() => expect(labels(row)).toEqual([due(), '跟进中', '工程']))
      expect(row.querySelector('.qmeta')).not.toHaveAttribute('title')
    })

    test('窗口不变、仅行容器变宽，ResizeObserver 展开原行小标（r4）', async () => {
      const geometry = layout()
      const row = await fourChips('回传')
      narrow(row)
      geometry.widenContainer()
      await waitFor(() => expect(labels(row)).toEqual([due(), '跟进中', '工程']))
      expect(window.innerWidth).toBe(1024)
    })
  })

  test('琥珀点只在体检展开时出现；收起、「不用」、整栏隐藏都会摘掉（终验 T1·DOM）', async () => {
    resetCheckupMemory()
    await goQuad()
    const dots = () => document.querySelectorAll('.qrow .mk2').length
    /* 收着：一条圆点都不许有 */
    expect(dots()).toBe(0)
    /* 展开：normal 场景两条逾期没排今天 → 两颗 */
    fireEvent.click(screen.getByRole('button', { name: /体检：有 2 处可以调整/ }))
    await waitFor(() => expect(dots()).toBe(2))
    /* 「不用」摘掉一条 → 少一颗 */
    const row = [...document.querySelectorAll<HTMLElement>('.chk-row')]
      .find(r => r.textContent!.includes('三层脚手架连墙件'))!
    fireEvent.click(within(row).getByRole('button', { name: '不用' }))
    await waitFor(() => expect(dots()).toBe(1))
    /* 收起 → 全摘 */
    fireEvent.click(within(document.querySelector('.chk-box') as HTMLElement)
      .getByRole('button', { name: /收起/ }))
    await waitFor(() => expect(dots()).toBe(0))
    /* 再展开 → 「今天不再显示体检」整栏摘掉 */
    fireEvent.click(screen.getByRole('button', { name: /体检：有 1 处可以调整/ }))
    await waitFor(() => expect(document.querySelector('.chk-box')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: '今天不再显示体检' }))
    await waitFor(() => {
      expect(screen.queryByText(/体检：/)).toBeNull()
      expect(dots()).toBe(0)
    })
    resetCheckupMemory()
  })

  test('Q1 五件不提示，第六件才出格内提示与体检总条（终验 T1·DOM）', async () => {
    resetCheckupMemory()
    await ready()
    /* normal 的 Q1 本来 2 件。补 3 条到「高优＋今天截止」→ 正好 5 件：不该提示 */
    for (const t of ['催甲方确认外墙涂料样板', '核对钢筋下料单与图纸', '提交 8 月进度款报审表']) {
      const it = await itemByText(t)
      await transport.send('items.patch', { id: it.id, priority: 'high', dueAt: today() })
    }
    fireEvent.click(screen.getByRole('button', { name: '四象限' }))
    await waitFor(() => expect(document.querySelector('.qd')).toBeTruthy())
    await waitFor(() => expect(cellRows(1)).toHaveLength(5))
    expect(cell(1).querySelector('.qw')).toBeNull()
    expect(document.querySelector('.chk-line, .chk-zero')!.textContent).not.toContain('超过')

    /* 再补一条 → 6 件：格内警告 + 体检总条都出现 */
    const it = await itemByText('每周安全巡检')
    await transport.send('items.patch', { id: it.id, priority: 'high', dueAt: today() })
    await waitFor(() => expect(cell(1).querySelector('.qw')?.textContent)
      .toContain('重要且紧急的事项超过 5 条'))
    expect(document.querySelector('.chk-line')!.textContent).toContain('体检：有')
    fireEvent.click(document.querySelector('.chk-line')!)
    await waitFor(() => expect(screen.getByText(/重要且紧急的事项超过 5 条（现有 6 条）/)).toBeTruthy())
  })

  test('切到日常归属：四象限只列日常事项，工程/记录/完成项都不进（终验 T1·DOM）', async () => {
    await goQuad({ domain: 'daily' })
    /* v4：归属只看侧栏分段按下态（副标题 S5 不带归属） */
    expect(screen.getByRole('button', { name: '日常', exact: true })).toHaveAttribute('aria-pressed', 'true')
    const titles = [...document.querySelectorAll('.qrow .row-title')].map(el => el.textContent)
    /* 日常域未闭环待办就这两条；记录（宽带报修）与工程项不许出现 */
    expect(titles.toSorted()).toEqual(['买打印纸和墨盒', '给车续保询价'].toSorted())
    expect(titles).not.toContain('家里宽带报修，已约周六上午上门')
    expect(titles).not.toContain('补测 B 区 3 层混凝土回弹')
  })


  test('标题占满剩余宽度（返工 r2）：flex 规则钉死，无小标行不留占位', async () => {
    /* jsdom 不做真实布局，把宽度契约钉在样式源上：
       标题 flex:1 1 auto + min-width:45%（≥45% 且占满剩余），
       小标容器不吃 auto margin（否则自由空间全被 margin 抢走，grow 失效——r1 的 bug 就这个） */
    const css = readFileSync('app/src/styles/v3.css', 'utf8')
    const titleRule = css.match(/\.qc4 \.row-title \{([^}]*)\}/)![1]!
    expect(titleRule).toContain('flex: 1 1 auto')
    expect(titleRule).toContain('min-width: 45%')
    const metaRule = css.match(/\.qrow \.qmeta \{([^}]*)\}/)![1]!
    expect(metaRule).toContain('margin-left: 0')
    /* 操作钮悬浮不占布局宽——否则「行宽 − 勾选框 − 间距」不成立 */
    expect(css.match(/\.qrow \.qops \{([^}]*)\}/)![1]!).toContain('position: absolute')
    /* 修复单 4-1：⋯ 的浮动规则提成列表与四象限共用的 .sheet .row-menu（.qrow 也是 .row） */
    expect(css.match(/\.sheet \.row-menu \{([^}]*)\}/)![1]!).toContain('position: absolute')

    /* 没行尾的行（无步骤、无截止/提醒/哪天做、未处理、无标签、非 all 域）行尾容器是空的（返工 r1：
       留着只为按钮出现时补让位内边距）——平时没有段、左外边距 −12 抵掉行内间距，
       标题的可用宽度仍 = 行宽 − 勾选框 − 间距，由 flex-grow 占满。
       1.4.4 B3：mock 里「催甲方…」是跟进中，行尾会写「跟进中」，这里改用一条光秃的待办 */
    render(<QuadView items={[mkItem('光秃待办')]} viewDay={today()} domain="work" selectedId={null} pendingIds={new Set()}
      onSelect={vi.fn()} onNavigate={vi.fn()} onToggle={vi.fn()} onMenu={vi.fn()} onPriority={vi.fn()} onPlan={vi.fn()} toast={vi.fn()} />)
    const bare = rowByText('光秃待办')
    const emptyMeta = bare.querySelector('.qmeta')!
    expect(emptyMeta).toHaveClass('empty')
    expect(emptyMeta.querySelector('.ms')).toBeNull()
    expect(emptyMeta.textContent).toBe('')
    expect(css).toMatch(/\.sheet \.row-line \.row-meta\.empty \{ margin-left: -12px; \}/)
    expect(bare.querySelector('.row-title')).toBeTruthy()
  })

  test('日期小标保留：同日提醒合并、无提醒按上下文隐藏日期，截止冲突给出原因', async () => {
    mountApi()
    const base = await itemByText('补测 B 区 3 层混凝土回弹')
    const day = addDays(today(), 4)
    const aligned = { ...base, id: 'future-aligned', text: '未来同日提醒', myDayDate: day, dueAt: null, remindAt: businessReminderInstant(day, 9, 0) }
    const plain = { ...base, id: 'future-plain', text: '未来无提醒', myDayDate: day, dueAt: null, remindAt: null }
    const automatic = { ...base, id: 'future-due', text: '未来截止并入', myDayDate: null, dueAt: day, remindAt: null }
    const conflict = { ...plain, id: 'future-conflict', text: '未来安排超过截止', dueAt: addDays(day, -1) }
    render(<QuadView items={[aligned, plain, automatic, conflict]} viewDay={day} domain="work" selectedId={null} pendingIds={new Set()}
      onSelect={vi.fn()} onNavigate={vi.fn()} onToggle={vi.fn()} onMenu={vi.fn()} onPriority={vi.fn()} onPlan={vi.fn()} toast={vi.fn()} />)
    /* 1.4.4 B3：base 带两条步骤，行尾第一段是「0/2」；这里只看时间词那一段 */
    const timeSegs = (text: string) => [...rowByText(text).querySelectorAll('.qmeta .ms')]
      .filter(s => ['due', 'rm', 'plan'].includes((s as HTMLElement).dataset.k!)).map(s => s.textContent)
    expect(timeSegs(aligned.text)).toEqual(['9:00'])
    expect(timeSegs(plain.text)).toEqual([])
    expect(rowByText(automatic.text).querySelector('[data-k="due"]')).toHaveAttribute('title', '截止到了，自动列进我的一天')
    expect(rowByText(conflict.text).querySelector('[data-k="due"]')).toHaveAttribute('title', `截止早于哪天做 ${day.slice(5).replace('-', '/')}`)
    /* 只有逾期用赭红：截止早于哪天做但没逾期，原因写在 title，不再染红 */
    expect(rowByText(conflict.text).querySelector('[data-k="due"]')).not.toHaveClass('red')
  })

  test('点开详情：行点击选中，详情栏出现', async () => {
    await goQuad()
    fireEvent.click(rowByText('补测 B 区 3 层混凝土回弹'))
    await waitFor(() => expect(document.querySelector('.detailpane')).toBeTruthy())
  })
})
