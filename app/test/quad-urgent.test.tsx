/* 四象限 v4 · 「重要且紧急」放得进去
 *
 * 钉住的行为（任务单 quad-urgent）：
 *   · 自动紧急放宽到「截止日在后天及以前（含逾期）」；没截止日也能手动标紧急；
 *   · 体检规则 3 只对真正落在第 2 格的事项出；
 *   · 四格间上下左右都能拖：一次落下只发一次 patch（priority 与 manualUrgent 一起）；
 *     自动紧急的移不出紧急列，落了只弹提示、一个 patch 都不发；
 *   · 行内「标紧急 / 取消紧急」与右键「标为紧急 / 取消紧急」同一套显示规则。
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import App from '../src/App'
import { QuadView } from '../src/components/QuadView'
import { addDays, today } from '../src/lib/date'
import { autoUrgent, isUrgent, myDaySort, quadrant } from '../src/lib/item'
import { quadCheckup, quadDrop, urgentToggle, URGENT_LOCKED_TEXT } from '../src/lib/quad'
import type { Transport } from '@core/client.ts'
import { createMockTransport } from '../src/lib/mock-transport'
import type { Item } from '../src/types'

const T = '2026-10-15'
const mkItem = (id: string, patch: Partial<Item> = {}): Item => ({
  id, text: id, type: 'WORK_TASK', status: 'OPEN', createdBy: 'pc',
  businessDate: T, createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
  photos: [], tags: [], timeline: [], domain: 'work', manualUrgent: false, ...patch,
})

describe('规则（纯函数）', () => {
  test('quadrant：t+2 截止 → 紧急、t+3 → 不紧急、逾期 → 紧急、无截止 + 手动标 → 紧急', () => {
    const q = (p: Partial<Item>) => quadrant(mkItem('x', p), T)
    expect(q({ dueAt: addDays(T, 2) })).toBe(3)
    expect(q({ dueAt: addDays(T, 2), priority: 'high' })).toBe(1)
    expect(q({ dueAt: addDays(T, 3) })).toBe(4)
    expect(q({ dueAt: addDays(T, 3), priority: 'high' })).toBe(2)
    expect(q({ dueAt: addDays(T, -5) })).toBe(3)
    expect(q({ dueAt: T, priority: 'high' })).toBe(1)
    expect(q({})).toBe(4)
    expect(q({ manualUrgent: true })).toBe(3)
    expect(q({ manualUrgent: true, priority: 'high' })).toBe(1)
    expect(q({ manualUrgent: true, dueAt: addDays(T, 10) })).toBe(3)
    /* 旧对象没有这个字段（undefined）当未标 */
    expect(quadrant({ ...mkItem('old'), manualUrgent: undefined } as unknown as Item, T)).toBe(4)
  })

  test('autoUrgent / isUrgent 分得开：手动标不算自动；截止临近算自动', () => {
    expect(autoUrgent(mkItem('a', { dueAt: addDays(T, 2) }), T)).toBe(true)
    expect(autoUrgent(mkItem('a', { dueAt: addDays(T, 3) }), T)).toBe(false)
    expect(autoUrgent(mkItem('a', { manualUrgent: true }), T)).toBe(false)
    expect(isUrgent(mkItem('a', { manualUrgent: true }), T)).toBe(true)
    expect(isUrgent(mkItem('a'), T)).toBe(false)
  })

  test('「我的一天」组序跟着变：手动紧急的排在不紧急前面', () => {
    const list = [mkItem('plain'), mkItem('manual', { manualUrgent: true }), mkItem('important', { priority: 'high' })]
    expect(myDaySort(list, T).map(it => it.id)).toEqual(['important', 'manual', 'plain'])
  })

  test('quadCheckup 规则 3 新边界：t+2 不出、t+3 出、手动紧急不出', () => {
    const unplanned = (p: Partial<Item>) => quadCheckup([mkItem('f', { priority: 'high', ...p })], T)
      .filter(x => x.kind === 'unplanned').length
    expect(unplanned({ dueAt: addDays(T, 2) })).toBe(0)
    expect(unplanned({ dueAt: addDays(T, 3) })).toBe(1)
    expect(unplanned({ dueAt: addDays(T, 7) })).toBe(1)
    expect(unplanned({ dueAt: addDays(T, 8) })).toBe(0)
    expect(unplanned({ dueAt: addDays(T, 3), manualUrgent: true })).toBe(0)
    expect(unplanned({ dueAt: addDays(T, 3), myDayDate: addDays(T, 1) })).toBe(0)
    /* 规则 1 按新四格数：手动紧急的重要事项算进第 1 格 */
    const six = Array.from({ length: 6 }, (_, i) => mkItem(`m${i}`, { priority: 'high', manualUrgent: true }))
    expect(quadCheckup(six, T).map(x => x.kind)).toEqual(['over5'])
  })

  test('quadDrop：进紧急列设标记、出紧急列清标记、自动紧急拒绝、对角一次两字段', () => {
    const plain = mkItem('p'), manual = mkItem('m', { manualUrgent: true })
    const auto = mkItem('a', { dueAt: T }), both = mkItem('b', { dueAt: T, manualUrgent: true })
    expect(quadDrop(plain, 3, T)).toEqual({ kind: 'move', patch: { manualUrgent: true } })
    expect(quadDrop(plain, 1, T)).toEqual({ kind: 'move', patch: { priority: 'high', manualUrgent: true } })
    expect(quadDrop(plain, 2, T)).toEqual({ kind: 'move', patch: { priority: 'high' } })
    expect(quadDrop(plain, 4, T)).toEqual({ kind: 'stay' })
    expect(quadDrop(manual, 4, T)).toEqual({ kind: 'move', patch: { manualUrgent: false } })
    expect(quadDrop(manual, 2, T)).toEqual({ kind: 'move', patch: { priority: 'high', manualUrgent: false } })
    /* 已经紧急的进紧急列：不动标记，只改优先级 */
    expect(quadDrop(auto, 1, T)).toEqual({ kind: 'move', patch: { priority: 'high' } })
    expect(quadDrop(manual, 1, T)).toEqual({ kind: 'move', patch: { priority: 'high' } })
    /* 自动紧急往不紧急列：整次拒绝，什么都不改；手动标记也在的顺带清掉，格子不变、优先级不改 */
    expect(quadDrop(auto, 4, T)).toEqual({ kind: 'locked', patch: null })
    expect(quadDrop({ ...auto, priority: 'high' }, 4, T)).toEqual({ kind: 'locked', patch: null })
    expect(quadDrop(both, 4, T)).toEqual({ kind: 'locked', patch: { manualUrgent: false } })
    expect(quadDrop({ ...both, priority: 'high' }, 2, T)).toEqual({ kind: 'locked', patch: { manualUrgent: false } })
  })

  test('urgentToggle：手动标了 → 取消；没标且不自动 → 标上；自动且没手动 → 不给入口', () => {
    expect(urgentToggle(mkItem('m', { manualUrgent: true }), T)).toBe(false)
    expect(urgentToggle(mkItem('b', { manualUrgent: true, dueAt: T }), T)).toBe(false)
    expect(urgentToggle(mkItem('p', { dueAt: addDays(T, 3) }), T)).toBe(true)
    expect(urgentToggle(mkItem('a', { dueAt: addDays(T, 2) }), T)).toBeNull()
  })
})

/* ── 界面：直接渲染 QuadView，看行内按钮与拖放发出的回调 ── */

const dataTransfer = (id?: string) => {
  const data: Record<string, string> = id ? { 'text/plain': id } : {}
  return { data, effectAllowed: '', setData(t: string, v: string) { data[t] = v }, getData(t: string) { return data[t] } }
}
const cellOf = (q: 1 | 2 | 3 | 4) => document.querySelector(`.qc4.q${q}`) as HTMLElement
const rowOf = (text: string) => [...document.querySelectorAll<HTMLElement>('.qrow')]
  .find(r => r.querySelector('.row-title')!.textContent === text)!

function renderQuad(items: Item[]) {
  const onPatch = vi.fn(), onPriority = vi.fn(), toast = vi.fn()
  render(<QuadView items={items} viewDay={today()} domain="work" selectedId={null} pendingIds={new Set()} client={null}
    onSelect={vi.fn()} onNavigate={vi.fn()} onToggle={vi.fn()} onMenu={vi.fn()}
    onPriority={onPriority} onPatch={onPatch} onPlan={vi.fn()} toast={toast} />)
  return { onPatch, onPriority, toast }
}

describe('QuadView', () => {
  const t = today()
  const items = () => [
    mkItem('没截止的', {}),
    mkItem('手动紧急的', { manualUrgent: true }),
    mkItem('今天截止的', { dueAt: t }),
    mkItem('手动又临近的', { dueAt: addDays(t, 1), manualUrgent: true }),
    mkItem('后天截止的', { dueAt: addDays(t, 2), priority: 'high' }),
  ]

  test('格子：后天截止的重要事项在「重要且紧急」；手动紧急在紧急列', () => {
    renderQuad(items())
    expect(within(cellOf(1)).getByText('后天截止的')).toBeTruthy()
    expect(within(cellOf(3)).getByText('手动紧急的')).toBeTruthy()
    expect(within(cellOf(4)).getByText('没截止的')).toBeTruthy()
  })

  test('拖放：不紧急 → 紧急设标记，一次 patch', () => {
    const { onPatch, toast } = renderQuad(items())
    fireEvent.dragStart(rowOf('没截止的'), { dataTransfer: dataTransfer() })
    fireEvent.drop(cellOf(3), { dataTransfer: dataTransfer('没截止的') })
    expect(onPatch.mock.calls).toEqual([['没截止的', { manualUrgent: true }]])
    expect(toast).not.toHaveBeenCalled()
  })

  test('拖放：手动紧急 → 不紧急清标记', () => {
    const { onPatch } = renderQuad(items())
    fireEvent.dragStart(rowOf('手动紧急的'), { dataTransfer: dataTransfer() })
    fireEvent.drop(cellOf(4), { dataTransfer: dataTransfer('手动紧急的') })
    expect(onPatch.mock.calls).toEqual([['手动紧急的', { manualUrgent: false }]])
  })

  test('拖放：自动紧急 → 不紧急被拒，不发 patch，弹提示', () => {
    const { onPatch, onPriority, toast } = renderQuad(items())
    fireEvent.dragStart(rowOf('今天截止的'), { dataTransfer: dataTransfer() })
    fireEvent.drop(cellOf(2), { dataTransfer: dataTransfer('今天截止的') })
    expect(onPatch).not.toHaveBeenCalled()
    expect(onPriority).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith(URGENT_LOCKED_TEXT)
    expect(URGENT_LOCKED_TEXT).toBe('截止日在后天及以前，自动算紧急；要移出请改截止日')
  })

  test('拖放：手动标了又自动紧急 → 格子不变，只顺带清手动标记，同样提示', () => {
    const { onPatch, toast } = renderQuad(items())
    fireEvent.dragStart(rowOf('手动又临近的'), { dataTransfer: dataTransfer() })
    fireEvent.drop(cellOf(2), { dataTransfer: dataTransfer('手动又临近的') })
    expect(onPatch.mock.calls).toEqual([['手动又临近的', { manualUrgent: false }]])
    expect(toast).toHaveBeenCalledWith(URGENT_LOCKED_TEXT)
  })

  test('拖放：第 4 格 → 第 1 格一次 patch 改两个字段', () => {
    const { onPatch, onPriority } = renderQuad(items())
    fireEvent.dragStart(rowOf('没截止的'), { dataTransfer: dataTransfer() })
    fireEvent.drop(cellOf(1), { dataTransfer: dataTransfer('没截止的') })
    expect(onPatch.mock.calls).toEqual([['没截止的', { priority: 'high', manualUrgent: true }]])
    expect(onPriority).not.toHaveBeenCalled()
  })

  test('拖动高亮按同一套规则：自动紧急的不紧急列 drop-no、紧急列 drop-ok；没截止的四格都可落', () => {
    renderQuad(items())
    fireEvent.dragStart(rowOf('今天截止的'), { dataTransfer: dataTransfer() })
    expect(cellOf(1)).toHaveClass('drop-ok')
    expect(cellOf(3).className).not.toMatch(/drop-/)
    expect(cellOf(2)).toHaveClass('drop-no')
    expect(cellOf(4)).toHaveClass('drop-no')
    fireEvent.dragEnd(rowOf('今天截止的'))
    fireEvent.dragStart(rowOf('没截止的'), { dataTransfer: dataTransfer() })
    for (const q of [1, 2, 3] as const) expect(cellOf(q)).toHaveClass('drop-ok')
    expect(cellOf(4).className).not.toMatch(/drop-/)
  })

  test('行内按钮：没标且不自动 →「标紧急」；手动标了 →「取消紧急」；自动且没手动 → 没按钮；点了只发 manualUrgent', () => {
    const { onPatch } = renderQuad(items())
    const btn = (text: string, name: string) => within(rowOf(text)).queryByRole('button', { name })
    expect(btn('没截止的', '标紧急')).toBeTruthy()
    expect(btn('没截止的', '取消紧急')).toBeNull()
    expect(btn('手动紧急的', '取消紧急')).toBeTruthy()
    expect(btn('手动紧急的', '标紧急')).toBeNull()
    expect(btn('手动又临近的', '取消紧急')).toBeTruthy()
    for (const text of ['今天截止的', '后天截止的']) {
      expect(btn(text, '标紧急')).toBeNull()
      expect(btn(text, '取消紧急')).toBeNull()
    }
    /* tabIndex 与「重要」按钮同一套：非当前行 -1 */
    expect(btn('没截止的', '标紧急')!.tabIndex).toBe(within(rowOf('没截止的')).getByRole('button', { name: '↑ 重要' }).tabIndex)
    fireEvent.click(btn('没截止的', '标紧急')!)
    fireEvent.click(btn('手动紧急的', '取消紧急')!)
    expect(onPatch.mock.calls).toEqual([['没截止的', { manualUrgent: true }], ['手动紧急的', { manualUrgent: false }]])
  })

  test('文案：两根轴与「?」写明新规则，不再有「只能上下拖」', () => {
    renderQuad(items())
    const axes = [...document.querySelectorAll('.qax')].map(el => el.textContent)
    expect(axes[0]).toContain('后天及以前')
    expect(axes[0]).toContain('手动标紧急')
    const help = document.querySelector<HTMLElement>('.quad-help')!
    for (const text of [help.getAttribute('aria-label')!, help.getAttribute('title')!]) {
      expect(text).toContain('后天及以前')
      expect(text).toContain('上下左右都能拖')
      expect(text).toContain('移不出紧急列')
      expect(text).not.toContain('只能上下拖')
    }
  })
})

/* ── 整个应用：真实 patch 往返、右键菜单 ── */

let calls: { method: string; params: unknown }[] = []
let transport: Transport
function mountApi() {
  transport = createMockTransport({ scenario: 'normal', net: 'instant', today })
  calls = []
  window.api = {
    request: async (method: string, params: unknown) => {
      calls.push({ method, params })
      if (method === 'app.startupStatus') return { ok: true as const, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
      if (method === 'app.getUiState') return { ok: true as const, value: { prefs: {}, warning: null } }
      if (method === 'app.setUiState') return { ok: true as const, value: {} }
      try { return { ok: true as const, value: await transport.send(method, params) } }
      catch (e) { return { ok: false as const, code: 'ERR', message: String((e as Error).message ?? e) } }
    },
    subscribe: cb => transport.onChange(cb),
    onFocusItem: () => () => {},
    onQuickAdd: () => () => {},
  }
}
const patchCalls = (id: string) => calls.filter(c => c.method === 'items.patch' && (c.params as { id: string }).id === id)
const itemByText = async (text: string) => (await transport.send('items.list', {}) as Item[]).find(i => i.text === text)!
const cellRows = (q: 1 | 2 | 3 | 4) => [...cellOf(q).querySelectorAll('.qrow .row-title')].map(el => el.textContent)
async function goQuad() {
  mountApi()
  render(<App />)
  await waitFor(() => expect(calls.some(c => c.method === 'items.list')).toBe(true))
  fireEvent.click(screen.getByRole('button', { name: '四象限' }))
  await waitFor(() => expect(document.querySelector('.qd')).toBeTruthy())
}

describe('应用内往返', () => {
  test('拖到左列：发一次 patch，截止日不变，换格；「取消紧急」再拖回', async () => {
    await goQuad()
    const it = await itemByText('催甲方确认外墙涂料样板')
    fireEvent.dragStart(rowOf(it.text), { dataTransfer: dataTransfer() })
    fireEvent.drop(cellOf(1), { dataTransfer: dataTransfer(it.id) })
    await waitFor(() => expect(patchCalls(it.id)).toHaveLength(1))
    expect(patchCalls(it.id)[0]!.params).toEqual({ id: it.id, priority: 'high', manualUrgent: true })
    await waitFor(() => expect(cellRows(1)).toContain(it.text))
    const after = await itemByText(it.text)
    expect(after).toMatchObject({ manualUrgent: true, priority: 'high' })
    expect(after.dueAt).toBe(it.dueAt)
    fireEvent.click(within(rowOf(it.text)).getByRole('button', { name: '取消紧急' }))
    await waitFor(() => expect(cellRows(2)).toContain(it.text))
    expect(patchCalls(it.id)[1]!.params).toEqual({ id: it.id, manualUrgent: false })
  })

  test('自动紧急的往右拖：不发 patch，弹提示，仍在紧急列', async () => {
    await goQuad()
    const it = await itemByText('补测 B 区 3 层混凝土回弹')
    fireEvent.dragStart(rowOf(it.text), { dataTransfer: dataTransfer() })
    fireEvent.drop(cellOf(4), { dataTransfer: dataTransfer(it.id) })
    await waitFor(() => expect(screen.getByText(URGENT_LOCKED_TEXT)).toBeTruthy())
    expect(patchCalls(it.id)).toHaveLength(0)
    expect(cellRows(1)).toContain(it.text)
  })

  test('右键菜单：没标且不自动 →「标为紧急」发 patch；手动标了 →「取消紧急」；自动紧急没这一项', async () => {
    await goQuad()
    const it = await itemByText('催甲方确认外墙涂料样板')
    fireEvent.contextMenu(rowOf(it.text), { clientX: 100, clientY: 100 })
    expect(screen.queryByRole('menuitem', { name: '取消紧急' })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: '标为紧急' }))
    await waitFor(() => expect(patchCalls(it.id)).toHaveLength(1))
    expect(patchCalls(it.id)[0]!.params).toEqual({ id: it.id, manualUrgent: true })
    await waitFor(() => expect(cellRows(3)).toContain(it.text))
    expect((await itemByText(it.text)).dueAt).toBe(it.dueAt)

    fireEvent.contextMenu(rowOf(it.text), { clientX: 100, clientY: 100 })
    expect(screen.queryByRole('menuitem', { name: '标为紧急' })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: '取消紧急' }))
    await waitFor(() => expect(patchCalls(it.id)).toHaveLength(2))
    expect(patchCalls(it.id)[1]!.params).toEqual({ id: it.id, manualUrgent: false })
    await waitFor(() => expect(cellRows(4)).toContain(it.text))

    const auto = await itemByText('补测 B 区 3 层混凝土回弹')
    fireEvent.contextMenu(rowOf(auto.text), { clientX: 100, clientY: 100 })
    expect(screen.getByRole('menuitem', { name: '取消高优先级' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: '标为紧急' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: '取消紧急' })).toBeNull()
  })
})
