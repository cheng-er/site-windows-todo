/* 设计准则修正（渲染稿落地）的回归锁：
 *  ② 四象限行只有严重度高才有行首红点 + 行尾「严重度高」（列表行侧见 ui-fix-bc「1-1」）
 *  ③ 详情头第一个按钮是「收起详情」，点击收起；Esc 照旧能收
 *  ⑦ 四象限格名新写法，桌面组件 widget/logic.ts 同一组名
 *  ⑨ 说明句收进左上「?」；体检行只留结论，附注挪进 title
 *  ⑩ 「高优先级」单独成「优先级」组，不在「截止日」组里
 *  ⑪ 完成提示条带「撤销」，撤销走 items.undoDone 恢复服务端记录的原状态；重复待办不弹
 *  ⑫ 提示条按实际边界避开添加框，覆盖滚到底场景
 * ⑧（旧安排组默认收起 / 展开 / 收起态可点「都挪到今天」）见 v4-b2-wiring「S9」。 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from '../src/App'
import { DetailPane } from '../src/components/DetailPane'
import { FilterPopover } from '../src/components/FilterPopover'
import { QuadView } from '../src/components/QuadView'
import { addDays, setToday, today } from '../src/lib/date'
import { resetCheckupMemory } from '../src/lib/quad'
import { createMockTransport } from '../src/lib/mock-transport'
import { QUAD_NAME } from '../src/widget/logic'
import { injectAppCss } from './css-cascade'
import { intersects, mockToastGeometry } from './toast-geometry'
import type { UiPrefs } from '../src/lib/ui-prefs'
import type { Item } from '../src/types'

const DAY = '2026-10-02'
const noop = () => {}
const item = (patch: Partial<Item> = {}): Item => ({
  id: 'dg', type: 'WORK_TASK', status: 'OPEN', text: '待办一条', domain: 'work',
  businessDate: DAY, createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
  tags: [], steps: [], photos: [], timeline: [], ...patch,
})
const quadProps = (items: Item[]) => ({
  items, domain: 'work' as const, selectedId: null, pendingIds: new Set<string>(), client: null,
  onSelect: noop, onNavigate: noop, onToggle: noop, onMenu: noop, onPriority: noop, onPlan: noop,
  toast: noop,
})

beforeEach(() => { setToday(DAY); resetCheckupMemory(); Element.prototype.scrollIntoView = noop })
afterEach(() => { cleanup(); delete window.api; setToday(null); vi.restoreAllMocks() })

test('② 四象限行：严重度高才有行首红点、行尾写「严重度高」；中、低都没有', () => {
  const { container } = render(<div className="sheet"><QuadView {...quadProps([
    item({ id: 'q-hi', type: 'SITE_ISSUE', severity: 'high' }),
    item({ id: 'q-mid', type: 'SITE_ISSUE', severity: 'mid' }),
    item({ id: 'q-low', type: 'SITE_ISSUE', severity: 'low' }),
  ])} /></div>)
  const row = (id: string) => container.querySelector(`.qrow[data-item-id="${id}"]`)!
  expect(row('q-hi').querySelector('.idot.hi')).toBeTruthy()
  expect(row('q-hi').querySelector('.qmeta')).toHaveTextContent('严重度高')
  for (const id of ['q-mid', 'q-low']) {
    expect(row(id).querySelector('.idot')).toBeNull()
    expect(row(id).querySelector('.qmeta')).not.toHaveTextContent('严重度高')
  }
})

test('③ 详情头第一个按钮是「收起详情」，面板图标，点击收起', () => {
  const close = vi.fn()
  const { container } = render(<div className="detail-host drawer">
    <DetailPane item={item()} drafts={new Map()} onPatch={async () => true} onToggle={noop}
      onStatus={noop} onPlanDate={noop} onDomain={noop} onDelete={noop} onOpenPhoto={noop}
      onClose={close} onMenu={noop} />
  </div>)
  const head = container.querySelector<HTMLElement>('.detail-head')!
  const btn = head.querySelector('button')!
  expect(head.firstElementChild).toBe(btn)
  expect(btn).toHaveAttribute('aria-label', '收起详情')
  expect(btn).toHaveAttribute('title', '收起详情（Esc）')
  expect(btn.querySelector('svg.i')).toBeTruthy()
  /* 面包屑跟在收起后面 */
  expect(btn.nextElementSibling).toHaveClass('crumb')
  fireEvent.click(btn)
  expect(close).toHaveBeenCalledTimes(1)
})

test('⑦ 四象限格名去掉逗号；格内计数纯数字；桌面组件同一组名', () => {
  const { container } = render(<div className="sheet"><QuadView {...quadProps([
    item({ id: 'q1', priority: 'high', dueAt: DAY }),
    item({ id: 'q3a', dueAt: DAY }), item({ id: 'q3b', dueAt: DAY }),
  ])} /></div>)
  const label = (q: number) => container.querySelector(`.qc4.q${q}`)!.getAttribute('aria-label')
  expect(label(1)).toBe('重要且紧急')
  expect(label(2)).toBe('重要不紧急')
  expect(label(3)).toBe('紧急不重要')
  expect(label(4)).toBe('不重要不紧急')
  /* 格内计数：「3 条」→「3」 */
  expect(container.querySelector('.qc4.q3 h3 .num')!.textContent).toBe('2')
  expect(container.querySelector('.qc4.q1 h3 .num')!.textContent).toBe('1')
  expect(QUAD_NAME).toEqual({ 1: '重要且紧急', 2: '重要不紧急', 3: '紧急不重要', 4: '不重要不紧急' })
})

test('⑨ 说明句不常驻；「?」按钮的 aria-label 带规则；体检行只留结论、附注进 title', () => {
  const { container } = render(<div className="sheet"><QuadView {...quadProps([
    item({ id: 'q-ov', text: '逾期待办', dueAt: addDays(DAY, -3) }),
  ])} /></div>)
  /* 原来那句说明不再渲染在内容区 */
  expect(container.querySelector('.quad-view > .lede')).toBeNull()
  const help = container.querySelector<HTMLElement>('.quad-help')!
  expect(help.getAttribute('aria-label')).toContain('格子之间上下左右都能拖')
  expect(help.getAttribute('title')).toContain('格子之间上下左右都能拖')
  /* 体检行没有 <small> 附注，附注落在该行的 title 上 */
  fireEvent.click(screen.getByRole('button', { name: /体检：有 1 处可以调整/ }))
  const row = container.querySelector<HTMLElement>('.chk-row')!
  expect(row.querySelector('.t small')).toBeNull()
  expect(row.querySelector('.t')).toHaveTextContent('「逾期待办」逾期 3 天，还没排进今天')
  expect(row).toHaveAttribute('title', '只改哪天做，截止日保留；要挪截止请在详情里修改。')
})

test('⑩ 「高优先级」单独成「优先级」组，不再和截止日挤一组', () => {
  const { container } = render(<FilterPopover filter={{}} tags={[]} onChange={noop} onSave={noop} onClear={noop} />)
  const groups = [...container.querySelectorAll<HTMLElement>('.filter-group')]
  const byLabel = (name: string) => groups.find(g => g.querySelector('.filter-label')?.textContent === name)
  const prio = byLabel('优先级')!
  expect(prio).toBeTruthy()
  expect(within(prio).getByRole('button', { name: /高优先级/ })).toBeTruthy()
  expect(within(byLabel('截止日')!).queryByRole('button', { name: /高优先级/ })).toBeNull()
})

/* ── ⑪ 走真 App + mock transport（真 domain 逻辑）：提示条与撤销 ── */

let prefs: UiPrefs
async function mount(entries: { type: string; text: string; repeat?: unknown }[]) {
  prefs = { page: 'all', view: 'all', domain: 'work' }
  const transport = createMockTransport({ scenario: 'empty', net: 'instant', today })
  const ids: Record<string, string> = {}
  for (const entry of entries) {
    const created = await transport.send('items.create', { type: entry.type, text: entry.text }) as { item: Item }
    ids[entry.text] = created.item.id
    if (entry.repeat) await transport.send('items.patch', { id: created.item.id, repeat: entry.repeat })
  }
  window.api = {
    request: async (method, params) => {
      if (method === 'app.startupStatus') return { ok: true, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
      if (method === 'app.getUiState') return { ok: true, value: { prefs: { ...prefs }, warning: null } }
      if (method === 'app.setUiState') { Object.assign(prefs, params); return { ok: true, value: {} } }
      try { return { ok: true, value: await transport.send(method, params) } }
      catch (error) { return { ok: false, code: 'ERR', message: String(error) } }
    },
    subscribe: cb => transport.onChange(cb),
    onFocusItem: () => () => {}, onQuickAdd: () => () => {}, onOpenMyDay: () => () => {},
  }
  render(<App />)
  await waitFor(() => expect(document.querySelector('.app-shell')).toBeTruthy())
  await waitFor(() => expect(document.querySelector('.skeleton')).toBeNull())
  return {
    transport, ids,
    status: async (text: string) => (await transport.send('items.list', {}) as Item[]).find(i => i.id === ids[text])!.status,
  }
}
const markBtn = (text: string, name: string) =>
  within(screen.getByText(text).closest<HTMLElement>('.row')!).getByRole('button', { name })

test('⑪ 完成 OPEN 待办出「已完成」提示条，点撤销回到 OPEN', async () => {
  const h = await mount([{ type: 'WORK_TASK', text: '普通待办' }])
  fireEvent.click(markBtn('普通待办', '标记完成'))
  const undo = await screen.findByRole('button', { name: '撤销' })
  expect(undo.closest('.toast')).toHaveTextContent('已完成')
  expect(await h.status('普通待办')).toBe('DONE')
  fireEvent.click(undo)
  await waitFor(async () => expect(await h.status('普通待办')).toBe('OPEN'))
  const it = (await h.transport.send('items.list', {}) as Item[]).find(i => i.id === h.ids['普通待办'])!
  expect(it.closedAtMs).toBeUndefined()
})

test('⑪ 完成 FOLLOW_UP 问题出「已闭环」，撤销回到 FOLLOW_UP 而不是 OPEN', async () => {
  const h = await mount([{ type: 'SITE_ISSUE', text: '跟进中的问题' }])
  await h.transport.send('items.setStatus', { id: h.ids['跟进中的问题'], status: 'FOLLOW_UP' })
  /* 等行显示 FOLLOW_UP 再从真实主窗完成；原状态由服务端保存。 */
  await waitFor(async () => expect(await screen.findByText('跟进中的问题')).toBeInTheDocument())
  await waitFor(() => expect(screen.getByText('跟进中的问题').closest('.row')!).toHaveTextContent('跟进中'))
  fireEvent.click(markBtn('跟进中的问题', '标记闭环'))
  const undo = await screen.findByRole('button', { name: '撤销' })
  expect(undo.closest('.toast')).toHaveTextContent('已闭环')
  fireEvent.click(undo)
  await waitFor(async () => expect(await h.status('跟进中的问题')).toBe('FOLLOW_UP'))
  /* 行尾回到「跟进中」，不是「未处理」 */
  await waitFor(() => expect(screen.getByText('跟进中的问题').closest('.row')!).toHaveTextContent('跟进中'))
})

test('⑪ 带重复规则的待办完成后不进 DONE，不弹完成提示条', async () => {
  const h = await mount([{ type: 'WORK_TASK', text: '每天巡检', repeat: { kind: 'daily' } }])
  await h.transport.send('items.patch', { id: h.ids['每天巡检'], dueAt: DAY })
  await waitFor(() => expect(screen.getByText('每天巡检')).toBeInTheDocument())
  fireEvent.click(markBtn('每天巡检', '标记完成'))
  /* 完成把截止推到下一次、仍是 OPEN：不给撤销 */
  await waitFor(async () => {
    const it = (await h.transport.send('items.list', {}) as Item[]).find(i => i.id === h.ids['每天巡检'])!
    expect(it.status).toBe('OPEN')
    expect(it.dueAt).toBe(addDays(DAY, 1))
  })
  expect(document.querySelector('.toast-stack .toast')).toBeNull()
  expect(screen.queryByRole('button', { name: '撤销' })).toBeNull()
})

test('⑪ R3 两笔同毫秒完成都有独立入口，撤销一笔不会移除另一笔', async () => {
  const h = await mount([{ type: 'WORK_TASK', text: '同时完成甲' }, { type: 'WORK_TASK', text: '同时完成乙' }])
  vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
  vi.spyOn(performance, 'now').mockReturnValue(100)
  fireEvent.click(markBtn('同时完成甲', '标记完成'))
  fireEvent.click(markBtn('同时完成乙', '标记完成'))
  await waitFor(() => expect(screen.getAllByRole('button', { name: '撤销' })).toHaveLength(2))
  expect(await h.status('同时完成甲')).toBe('DONE')
  expect(await h.status('同时完成乙')).toBe('DONE')
  fireEvent.click(screen.getAllByRole('button', { name: '撤销' })[0])
  await waitFor(() => expect(screen.getAllByRole('button', { name: '撤销' })).toHaveLength(1))
  expect([await h.status('同时完成甲'), await h.status('同时完成乙')].toSorted()).toEqual(['DONE', 'OPEN'])
  fireEvent.click(screen.getByRole('button', { name: '撤销' }))
  await waitFor(async () => {
    expect(await h.status('同时完成甲')).toBe('OPEN')
    expect(await h.status('同时完成乙')).toBe('OPEN')
  })
})

test('⑫ 滚到底时主窗实际提示框与添加框不相交，跟随实际上沿留 8px', async () => {
  const removeCss = injectAppCss()
  const layout = mockToastGeometry()
  try {
    await mount([{ type: 'WORK_TASK', text: '几何验收待办' }])
    fireEvent.click(markBtn('几何验收待办', '标记完成'))
    await screen.findByRole('button', { name: '撤销' })
    const r = document.querySelector('.toast-stack')!.getBoundingClientRect()
    expect(intersects(r, layout.add)).toBe(false)
    expect(layout.add.top - r.bottom).toBe(8)
  } finally { cleanup(); removeCss() }
})
