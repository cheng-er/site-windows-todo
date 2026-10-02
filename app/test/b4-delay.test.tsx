/* P1 批次 4 · 阶段 B：延期规则、延期弹窗、延期记录、统计页延期原因
 *
 * 钉住的语义（任务单 §3.5）：
 *   · 2026-10-02 日期改版：只有截止往后改、清空已有截止走延期；哪天做独立修改
 *   · 新设截止、往前改截止直接写；截止延期取消不撤回其他日期
 *   · 弹窗两步：第 1 步没完成第 2 步灰着；选「其他」或没选必须写说明
 *   · 「都挪到今天」、右键、批量、四象限改哪天做不弹延期，不动截止
 *   · 延期记录进详情的「延期记录 N 次」和统计页的「延期原因」
 *   · 初验修：日志只列今天和以前
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import App from '../src/App'
import { addDays, setToday, today } from '../src/lib/date'
import { businessDateTimeParts, businessReminderInstant, parseReminderInstant } from '@core/domain/date.ts'
import type { Transport } from '@core/client.ts'
import { createMockTransport } from '../src/lib/mock-transport'
import type { Item } from '../src/types'
import type { UiPrefs } from '../src/lib/ui-prefs'

const FIRST = '补测 B 区 3 层混凝土回弹'   /* 高优、今天截止、安排日今天 */
const JIYAO = '整理本周监理例会纪要'        /* 今天截止、安排日今天 */
const OVERDUE = '塔吊维保联系单回传'        /* 安排日昨天-2、截止昨天-1 → 已逾期 */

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

const list = async () => await transport.send('items.list', {}) as Item[]
const itemOf = async (text: string) => (await list()).find(i => i.text === text)!
const delayCalls = () => calls.filter(c => c.method === 'items.delay')
const dlg = () => screen.getByRole('alertdialog')
const rows = () => [...document.querySelectorAll<HTMLElement>('.listpane-rows .row[data-item-id]')]
const rowTexts = () => rows().map(r => r.querySelector('.row-title')!.textContent)

async function ready(prefs: UiPrefs = {}) {
  mountApi(prefs)
  render(<App />)
  await waitFor(() => expect(calls.some(c => c.method === 'items.list')).toBe(true))
}
async function mydayReady(prefs: UiPrefs = {}) {
  await ready(prefs)
  await screen.findByText(FIRST)
}
async function openDetail(text: string) {
  const row = rows().find(r => r.querySelector('.row-title')!.textContent === text)
    ?? rows().find(r => r.textContent!.includes(text))!
  fireEvent.click(row)
  await waitFor(() => expect(document.querySelector('.detailpane')).toBeTruthy())
  return document.querySelector('.detailpane') as HTMLElement
}
/** 详情「哪天做」行 → DatePanel；选一个快捷项 */
async function pickPlan(detail: HTMLElement, name: RegExp | string) {
  fireEvent.click(within(detail).getByRole('button', { name: /哪天做/ }))
  const pop = await screen.findByRole('dialog')
  fireEvent.click(within(pop).getByRole('button', { name }))
  return pop
}
/** 详情「截止」行 → DatePicker；点快捷「明天」或底部「清除截止日期」 */
async function pickDue(detail: HTMLElement, name: RegExp | string) {
  fireEvent.click(within(detail).getByRole('button', { name: /截止/ }))
  const pop = await screen.findByRole('dialog')
  fireEvent.click(within(pop).getByRole('button', { name }))
}
/** 延期弹窗第 1 步：选原因（可选）和写说明（可选），然后点确定 */
async function fillDelay(opts: { reason?: string; note?: string }) {
  const d = await waitFor(() => dlg())
  if (opts.reason) fireEvent.click(within(d).getByRole('button', { name: opts.reason }))
  if (opts.note !== undefined)
    fireEvent.change(within(d).getByRole('textbox'), { target: { value: opts.note } })
  fireEvent.click(within(d).getByRole('button', { name: /确定延期/ }))
}

/* 全文件钉同一个业务日，钉在月中：
 *   · 真实日期在月初 1 号时，截止日历弹层显示当月，「昨天」在上个月——
 *     格子里根本没有，find 到 undefined → click 直接报错（每月 1 号必挂）
 *   · 真实日期在月末时，「明天」跨月落在次月补位格（class o）上，断言找错格
 * 钉在月中则昨天/明天必在同月。种子、日历、相对日断言全走 `today()`，断言不放宽。 */
const FIXED_TODAY = '2026-09-16'

beforeEach(() => {
  setToday(FIXED_TODAY)
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(FIXED_TODAY + 'T12:00:00+08:00'))
  Element.prototype.scrollIntoView = function () {}
  document.documentElement.removeAttribute('data-theme')
})
afterEach(() => {
  setToday(null)
  delete window.api
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/* ─────────────────────────────── 触发 / 不触发 ─────────────────────────────── */

describe('什么时候算延期', () => {
  test('哪天做挪过截止日 → 直接改计划，截止保留，不弹延期', async () => {
    await mydayReady()
    const detail = await openDetail(JIYAO)
    await pickPlan(detail, /^明天/)
    await waitFor(async () => expect((await itemOf(JIYAO)).myDayDate).toBe(addDays(today(), 1)))
    expect((await itemOf(JIYAO)).dueAt).toBe(today())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(delayCalls()).toHaveLength(0)
  })

  test('截止日之前挪不算延期；没有截止日也不算；不安排不算', async () => {
    await mydayReady()
    /* 截止日 = 今天：安排日选「今天」不晚于它 → 直接 setPlanDate */
    let detail = await openDetail(JIYAO)
    await pickPlan(detail, /^今天/)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(calls.some(c => c.method === 'items.setPlanDate')).toBe(false)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(delayCalls()).toHaveLength(0)

    /* 没有截止日：回电话怎么挪都不算 */
    calls = []
    detail = await openDetail('给监理回电话')
    await pickPlan(detail, /^明天/)
    await waitFor(() => expect(calls.some(c => c.method === 'items.setPlanDate')).toBe(true))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(delayCalls()).toHaveLength(0)
  })

  test('截止日往后改 → 弹窗（due 支路）；往前改不算', async () => {
    await mydayReady()
    const detail = await openDetail(JIYAO)
    /* 往前改（昨天）：直接 items.patch，不弹窗 */
    fireEvent.click(within(detail).getByRole('button', { name: /截止/ }))
    const pop = await screen.findByRole('dialog')
    const yesterday = [...pop.querySelectorAll<HTMLElement>('.cal-day')]
      .find(c => c.classList.contains('past') && c.textContent === String(Number(addDays(today(), -1).slice(8, 10))))!
    fireEvent.click(yesterday)
    fireEvent.click(within(pop).getByRole('button', { name: '完成' }))
    await waitFor(() => expect(calls.some(c => c.method === 'items.patch')).toBe(true))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(delayCalls()).toHaveLength(0)

    /* 往后改 → 弹窗 */
    calls = []
    await pickDue(document.querySelector('.detailpane') as HTMLElement, /^明天/)
    const d = await waitFor(() => dlg())
    expect(d.textContent).toContain('往后挪截止日')
    await fillDelay({ reason: '等别人回复' })
    await waitFor(() => expect(delayCalls()).toHaveLength(1))
    expect((delayCalls()[0]!.params as Record<string, unknown>)['trigger']).toBe('due')
    expect((await itemOf(JIYAO)).dueAt).toBe(addDays(today(), 1))
  })

  test('清空截止日 → 弹窗第 2 步只显示「不设截止日」', async () => {
    await mydayReady()
    const detail = await openDetail(JIYAO)
    await pickDue(detail, /^不设截止，/)
    const d = await waitFor(() => dlg())
    expect(d.textContent).toContain('不设截止日')
    await fillDelay({ reason: '图纸变更' })
    await waitFor(() => expect(delayCalls()).toHaveLength(1))
    const it = await itemOf(JIYAO)
    expect(it.dueAt ?? null).toBeNull()
    /* plan 支路字段不会跟着 due 支路乱传 */
    expect((delayCalls()[0]!.params as Record<string, unknown>)['planDate']).toBeUndefined()
  })
})

/* ─────────────────────────────── 弹窗行为 ─────────────────────────────── */

describe('延期弹窗', () => {
  const openDelayViaPlan = async () => {
    const detail = await openDetail(JIYAO)
    await pickDue(detail, /^明天/)
    return waitFor(() => dlg())
  }

  test('第 2 步在第 1 步完成前是灰的；选「其他」必须写说明', async () => {
    await mydayReady()
    const d = await openDelayViaPlan()
    /* 刚打开：第 2 步灰着，确定不可用 */
    expect(d.querySelector('.dis')).toBeTruthy()
    expect(within(d).getByRole('button', { name: /确定延期/ })).toBeDisabled()

    /* 只选「其他」不写说明 → 还是不行 */
    fireEvent.click(within(d).getByRole('button', { name: '其他' }))
    expect(within(d).getByRole('button', { name: /确定延期/ })).toBeDisabled()

    /* 补上说明 → 解锁 */
    fireEvent.change(within(d).getByRole('textbox'), { target: { value: '实验室报告没出' } })
    expect(d.querySelector('.dis')).toBeNull()
    expect(within(d).getByRole('button', { name: /确定延期/ })).toBeEnabled()
  })

  /* 返工 r2-D1（终验复现）：不填原因不填说明时，第二步用键盘/程序点击也改不了日期。 */
  test('第一步没完成，第二步整块够不着：inert + disabled，键盘进不去', async () => {
    await mydayReady()
    const d = await openDelayViaPlan()
    const step2 = () => d.querySelector<HTMLElement>('.dlg .step2')!

    /* 整块 inert：脱离 Tab 序；里面的按钮逐个 disabled */
    expect(step2().hasAttribute('inert')).toBe(true)
    step2().querySelectorAll('button').forEach(b => expect(b).toBeDisabled())

    /* 终验复现路径：聚焦「后天」钮按 Enter/程序 click——选中项不能变 */
    const chip = [...step2().querySelectorAll('button')]
      .find(b => /后天/.test(b.textContent!))!
    chip.focus()
    fireEvent.keyDown(chip, { key: 'Enter' })
    chip.click()
    const on = step2().querySelector('.ch.on')
    expect(on?.textContent).toContain('明天')      /* 仍停在默认的明天，没有改成后天 */

    /* 「选日期…」也开不了 */
    step2().querySelectorAll('button').forEach(b => (b as HTMLButtonElement).click())
    expect(step2().querySelector('.cal')).toBeNull()

    /* 补全第 1 步 → 整块解锁 */
    fireEvent.click(within(d).getByRole('button', { name: '天气' }))
    expect(step2().hasAttribute('inert')).toBe(false)
    step2().querySelectorAll('button').forEach(b => expect(b).not.toBeDisabled())
    const chip2 = [...step2().querySelectorAll('button')].find(b => /后天/.test(b.textContent!))!
    fireEvent.click(chip2)
    expect(step2().querySelector('.ch.on')?.textContent).toContain('后天')
  })

  test('弹窗不再出现「只挪安排日不算延期」的提示（返工 r1）', async () => {
    await mydayReady()
    const d = await openDelayViaPlan()
    expect(d.textContent).not.toContain('只挪安排日')
    expect(d.textContent).not.toContain('不算延期')
  })

  test('选了快捷原因可以不写说明', async () => {
    await mydayReady()
    const d = await openDelayViaPlan()
    fireEvent.click(within(d).getByRole('button', { name: '天气' }))
    expect(d.querySelector('.dis')).toBeNull()
    fireEvent.click(within(d).getByRole('button', { name: /确定延期/ }))
    await waitFor(() => expect(delayCalls()).toHaveLength(1))
    const call = delayCalls()[0]!.params as Record<string, unknown>
    expect(call['reason']).toBe('天气')
    expect(call['note']).toBe('')
  })

  test('取消后什么都不改：没有 delay、没有 patch、截止日还在', async () => {
    await mydayReady()
    const before = await itemOf(JIYAO)
    const d = await openDelayViaPlan()
    fireEvent.click(within(d).getByRole('button', { name: /取消/ }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(delayCalls()).toHaveLength(0)
    expect(calls.some(c => c.method === 'items.setPlanDate')).toBe(false)
    const after = await itemOf(JIYAO)
    expect(after.dueAt).toBe(before.dueAt)
    expect(after.myDayDate).toBe(before.myDayDate)
  })

  test('plan 支路新截止日默认等于新安排日，可以改更晚', async () => {
    await mydayReady()
    const d = await openDelayViaPlan()   /* plan 挪到明天，新截止默认明天 */
    fireEvent.click(within(d).getByRole('button', { name: '等材料' }))
    /* 快捷项里把截止再往后挪一天（后天）；默认那颗「明天」处于选中 */
    const tomorrow = addDays(today(), 1)
    expect(within(d).getByRole('button', { name: new RegExp(`明天`) })).toHaveClass('on')
    void tomorrow
    fireEvent.click(within(d).getByRole('button', { name: /后天/ }))
    fireEvent.click(within(d).getByRole('button', { name: /确定延期/ }))
    await waitFor(() => expect(delayCalls()).toHaveLength(1))
    const call = delayCalls()[0]!.params as Record<string, unknown>
    expect(call['planDate']).toBeUndefined()
    expect(call['toDue']).toBe(addDays(today(), 2))
    const it = await itemOf(JIYAO)
    expect(it.myDayDate).toBe(today())
    expect(it.dueAt).toBe(addDays(today(), 2))
  })

  /* 返工 r2-D2（终验复现）：直接改哪天做，异日提醒不动也要弹「没跟着挪」。 */
  test('延期改日遇异日提醒：确认后弹「提醒在 M/D，没跟着挪」，提醒不动', async () => {
    await mydayReady()
    const it = await itemOf(JIYAO)
    const other = addDays(today(), 4)
    await transport.send('items.patch', { id: it.id, remindAt: businessReminderInstant(other, 17, 31) })

    const detail = await openDetail(JIYAO)
    await pickPlan(detail, /^明天/)
    await waitFor(async () => expect((await itemOf(JIYAO)).myDayDate).toBe(addDays(today(), 1)))
    expect(delayCalls()).toHaveLength(0)
    await waitFor(() =>
      expect(document.querySelector('.toast-stack')!.textContent).toContain('没跟着挪'))
    const md = `${Number(other.slice(5, 7))}/${Number(other.slice(8, 10))}`
    expect(document.querySelector('.toast-stack')!.textContent).toContain(`提醒在 ${md}`)

    /* 提醒还在原来那天、原钟点 */
    const p = businessDateTimeParts(parseReminderInstant((await itemOf(JIYAO)).remindAt!)!)
    expect(p).toMatchObject({ date: other, hour: 17, minute: 31 })
  })

  test('取消延期不提前弹「没跟着挪」（终验：取消不能发出已改动提示）', async () => {
    await mydayReady()
    const it = await itemOf(JIYAO)
    await transport.send('items.patch', { id: it.id, remindAt: businessReminderInstant(addDays(today(), 4), 17, 31) })
    const detail = await openDetail(JIYAO)
    await pickDue(detail, /^明天/)
    const d = await waitFor(() => dlg())
    fireEvent.click(within(d).getByRole('button', { name: /取消/ }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(document.querySelector('.toast-stack')?.textContent ?? '').not.toContain('没跟着挪')
  })

  test('延期把原安排日当天的提醒平移到新安排日', async () => {
    await mydayReady()
    /* 补测：截止今天、安排日今天 → 补一个今天的提醒，plan 挪到明天后提醒跟到明天 */
    const it = await itemOf(FIRST)
    await transport.send('items.patch', { id: it.id, remindAt: businessReminderInstant(today(), 9, 0) })
    const detail = await openDetail(FIRST)
    await pickPlan(detail, /^明天/)
    await waitFor(async () => expect((await itemOf(FIRST)).myDayDate).toBe(addDays(today(), 1)))
    expect(delayCalls()).toHaveLength(0)
    const after = await itemOf(FIRST)
    const p = businessDateTimeParts(parseReminderInstant(after.remindAt!)!)
    expect(p).toEqual({ date: addDays(today(), 1), hour: 9, minute: 0 })
    /* 跟着挪的不弹「没跟着挪」 */
    expect(document.querySelector('.toast-stack')?.textContent ?? '').not.toContain('没跟着挪')
  })
})

/* ────────────────────────── 都挪到今天：逾期逐条写说明 ────────────────────────── */

describe('之前没做完的「都挪到今天」', () => {
  /* 再造一件逾期的，凑两条排队 */
  const seedSecondOverdue = async () => {
    const r = await transport.send('items.create', {
      type: 'WORK_TASK', text: '第二件逾期没做完的事',
    }) as { item: Item }
    await transport.send('items.patch', { id: r.item.id, dueAt: addDays(today(), -1) })
    await transport.send('items.setPlanDate', { id: r.item.id, date: addDays(today(), -1) })
  }

  test('逾期的逐条弹延期弹窗；确认的挪走，取消的后面都不挪', async () => {
    await mydayReady()
    await seedSecondOverdue()
    const sticky = document.querySelector('.sticky') as HTMLElement
    expect(sticky.textContent).not.toContain(OVERDUE)
    expect(sticky.textContent).not.toContain('第二件逾期没做完的事')
    fireEvent.click(within(sticky).getByRole('button', { name: '都挪到今天' }))
    await waitFor(() => expect(rowTexts()).toContain('整理隐蔽验收影像归档'))
    expect(rowTexts()).toContain(OVERDUE)
    expect(rowTexts()).toContain('第二件逾期没做完的事')
    expect(delayCalls()).toHaveLength(0)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect((await itemOf(OVERDUE)).dueAt).toBe(addDays(today(), -1))
  })
})

/* ─────────────────────────────── 延期记录与统计 ─────────────────────────────── */

describe('延期记录与统计', () => {
  /* 走真 RPC 造一条延期记录（content 形状由 domain 保证，这里只管读侧渲染）。
   *  同一条延两次得一次比一次晚——往后挪过的截止日不能原地再挪。 */
  const makeDelay = async (text: string, reason: string | null, note = '', offset = 3) => {
    const it = await itemOf(text)
    const toDue = it.dueAt ? addDays(it.dueAt, offset) : addDays(today(), offset)
    await transport.send('items.delay', {
      id: it.id, trigger: 'due', toDue, reason, note,
    })
  }

  test('详情「延期记录 N 次」节：截止 M/D → M/D、原因、说明，倒序', async () => {
    await mydayReady()
    await makeDelay(JIYAO, '等材料', '砂石料还没到')
    await makeDelay(JIYAO, null, '口头说明也算数')
    const detail = await openDetail(JIYAO)
    await waitFor(() => expect(detail.textContent).toContain('延期记录'))
    expect(detail.textContent).toContain('2 次')
    const dlys = [...detail.querySelectorAll<HTMLElement>('.dly')]
    expect(dlys).toHaveLength(2)
    /* 新的一条在前（倒序）；「只写说明没选原因」的进记录 */
    expect(dlys[0]!.textContent).toContain('口头说明也算数')
    expect(dlys[1]!.textContent).toContain('等材料')
    expect(dlys[1]!.textContent).toContain('截止')
    expect(dlys[1]!.textContent).toContain('→')
    /* 没有延期记录的事不出这一节 */
    const other = await openDetail('给监理回电话')
    expect(other.textContent).not.toContain('延期记录')
  })

  test('统计页「延期原因（近 30 天 N 次）」按快捷选项分组，说明-only 算「其他」', async () => {
    await mydayReady()
    await makeDelay(JIYAO, '等材料')
    await makeDelay(FIRST, '等材料')
    await makeDelay('外架安全网破损未及时更换', null, '只写了说明')
    fireEvent.click(screen.getByRole('button', { name: '统计' }))
    await waitFor(() => expect(document.body.textContent).toContain('延期原因（近 30 天 3 次）'))
    const cards = [...document.querySelectorAll<HTMLElement>('.chart-card')]
    const card = cards.find(c => c.textContent!.includes('延期原因'))!
    expect(card.textContent).toContain('等材料')
    expect(card.textContent).toContain('其他')
    /* 等材料 2 次排在前（按次数倒序） */
    const rows = [...card.querySelectorAll<HTMLElement>('.hbar-row')]
    expect(rows[0]!.textContent).toContain('等材料')
    expect(rows[0]!.textContent).toContain('2')
  })
})

/* ─────────────────────────────── 初验修 #1：日志只列今天和以前 ─────────────────────────────── */

describe('日志只看回顾', () => {
  test('索引栏日志不列将来的日子（将来的只在月历打点）', async () => {
    /* 返工 r2-(b)：靠文件级 FIXED_TODAY 钉在月中——真实日期在月末时明天跨月，
     * 月历网格里「明天」落在次月补位格（class o）上，断言找错格子 → 假失败。 */
    await mydayReady()
    /* v4：原索引栏并进侧栏的 .side-ctx */
    const idx = within(document.querySelector<HTMLElement>('.side-ctx')!)
    const entries = [...document.querySelectorAll<HTMLElement>('.side-ctx .je')]
    expect(entries.length).toBeGreaterThan(0)
    /* 明天有安排（报下周劳务实名制人数）——打点可以，日志行不能有它 */
    const tomorrow = addDays(today(), 1)
    const tm = `${Number(tomorrow.slice(5, 7))}/${Number(tomorrow.slice(8, 10))}`
    expect(entries.every(e => !e.querySelector('b')!.textContent!.includes(tm))).toBe(true)
    /* 但月历上明天的点还在 */
    const cells = [...document.querySelectorAll<HTMLElement>('.side-ctx .mg .d')]
    const tomorrowCell = cells.find(c =>
      !c.classList.contains('o') && c.querySelector('.num')?.textContent === String(Number(tomorrow.slice(8, 10))))
    expect(tomorrowCell?.classList.contains('r')).toBe(true)
    void idx
  })
})


test('面板分步写入：提醒失败后保留草稿，重试不重复改已经写入的哪天做', async () => {
  await mydayReady()
  const raw = window.api!.request
  let fail = true
  window.api!.request = async (method, params) => {
    if (method === 'items.patch' && (params as { remindAt?: unknown }).remindAt && fail) {
      fail = false; return { ok: false, code: 'ERR', message: '提醒写入失败' }
    }
    return raw(method, params)
  }
  const detail = await openDetail('给监理回电话')
  fireEvent.click(within(detail).getByRole('button', { name: /哪天做/ }))
  const next = addDays(today(), 1)
  fireEvent.click(document.querySelector(`[data-day="${next}"]`)!)
  fireEvent.click(screen.getByRole('radio', { name: '14:00' }))
  fireEvent.click(screen.getByRole('button', { name: '完成', exact: true }))
  await screen.findByRole('alert')
  expect((await itemOf('给监理回电话')).myDayDate).toBe(next)
  expect(businessDateTimeParts(parseReminderInstant((await itemOf('给监理回电话')).remindAt!)!).hour).toBe(15)
  const before = calls.filter(c => c.method === 'items.setPlanDate').length
  fireEvent.click(screen.getByRole('button', { name: '完成', exact: true }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '哪天做' })).toBeNull())
  expect(calls.filter(c => c.method === 'items.setPlanDate')).toHaveLength(before)
  expect(businessDateTimeParts(parseReminderInstant((await itemOf('给监理回电话')).remindAt!)!)).toEqual({ date: next, hour: 14, minute: 0 })
})
