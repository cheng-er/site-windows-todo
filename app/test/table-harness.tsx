/* 待办表格测试的共用挂载器（1.6 · 段 1）。
 *
 * 不走 ListPane：直接挂真 App + 内存后端，这样页面分流、详情浮窗、
 * 偏好落盘和现有动作都是真路径。数据用 `seeds` 从空库重造，避免种子数据干扰断言。
 */
import { act, render, waitFor } from '@testing-library/react'
import { expect } from 'vitest'
import App from '../src/App'
import { setToday } from '../src/lib/date'
import { createMockTransport } from '../src/lib/mock-transport'
import type { UiPrefs } from '../src/lib/ui-prefs'
import type { Item, Priority, RepeatRule } from '../src/types'
import { businessReminderInstant } from '@core/domain/date.ts'

export const DAY = '2026-10-17'

export interface Seed {
  text: string
  /** 默认 WORK_TASK；「今天」视图要混排问题时传 SITE_ISSUE。 */
  type?: Item['type']
  status?: Item['status']
  due?: string
  plan?: string
  priority?: Priority
  category?: Item['category']
  severity?: Item['severity']
  steps?: { text: string; done: boolean }[]
  tags?: string[]
  note?: string
  /** [日期, 时, 分] */
  remind?: [string, number, number]
  repeat?: RepeatRule
  domain?: 'work' | 'daily'
  photos?: string[]
}

export interface MountOptions {
  prefs?: UiPrefs
  seeds?: Seed[]
}

export interface TableHarness {
  transport: ReturnType<typeof createMockTransport>
  saves: UiPrefs[]
  calls: string[]
  quickAdd: () => void
  unmount: () => void
}

export const persisted = (saves: UiPrefs[]): UiPrefs => Object.assign({}, ...saves) as UiPrefs

export async function seedItems(
  transport: ReturnType<typeof createMockTransport>, seeds: Seed[],
): Promise<void> {
  const all = await transport.send('items.list', {}) as Item[]
  for (const it of all) await transport.send('items.delete', { id: it.id })
  for (const seed of seeds) {
    const created = await transport.send('items.create', {
      type: seed.type ?? 'WORK_TASK', text: seed.text,
    }) as { item: Item }
    const id = created.item.id
    if (seed.plan) await transport.send('items.setPlanDate', { id, date: seed.plan })
    const patch: Record<string, unknown> = {}
    if (seed.due) patch['dueAt'] = seed.due
    if (seed.priority) patch['priority'] = seed.priority
    if (seed.category) patch['category'] = seed.category
    if (seed.severity) patch['severity'] = seed.severity
    if (seed.tags) patch['tags'] = seed.tags
    if (seed.note !== undefined) patch['note'] = seed.note
    if (seed.steps) patch['steps'] = seed.steps.map((s, i) => ({ id: `s${i}`, text: s.text, done: s.done }))
    if (seed.repeat) patch['repeat'] = seed.repeat
    if (seed.remind) patch['remindAt'] = businessReminderInstant(seed.remind[0], seed.remind[1], seed.remind[2])
    if (seed.photos) patch['photos'] = seed.photos
    if (Object.keys(patch).length) await transport.send('items.patch', { id, ...patch })
    if (seed.status && seed.status !== 'OPEN') await transport.send('items.setStatus', { id, status: seed.status })
    if (seed.domain === 'daily') await transport.send('items.setDomain', { id, domain: 'daily' })
  }
}

/** 挂真 App。默认偏好＝「全部事项 → 待办」、工程归属。 */
export async function mountTable(opts: MountOptions = {}): Promise<TableHarness> {
  setToday(DAY)
  const transport = createMockTransport({ scenario: 'normal', net: 'instant', today: () => DAY })
  await seedItems(transport, opts.seeds ?? [])
  const prefs: UiPrefs = opts.prefs ?? { page: 'all', view: 'WORK_TASK', domain: 'work' }
  const saves: UiPrefs[] = []
  const calls: string[] = []
  let quickAdd: () => void = () => {}
  window.api = {
    request: async (method: string, params: unknown) => {
      calls.push(method)
      if (method === 'app.startupStatus') {
        return { ok: true as const, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
      }
      if (method === 'app.getUiState') return { ok: true as const, value: { prefs: { ...prefs }, warning: null } }
      if (method === 'app.setUiState') { saves.push(params as UiPrefs); return { ok: true as const, value: {} } }
      if (method === 'sync.settings') return { ok: true as const, value: { enabled: false } }

      if (method === 'widget.settings') return { ok: true as const, value: { accelerator: 'Ctrl+Alt+D', status: 'ok' } }
      try { return { ok: true as const, value: await transport.send(method, params) } }
      catch (e) { return { ok: false as const, code: 'ERR', message: String((e as Error).message ?? e) } }
    },
    subscribe: (cb: (rev: number) => void) => transport.onChange(cb),
    onFocusItem: () => () => {},
    onQuickAdd: (cb: () => void) => { quickAdd = cb; return () => {} },
  }
  const utils = render(<App />)
  await waitFor(() => expect(document.querySelector('.app-shell')).toBeTruthy())
  await waitFor(() => expect(document.querySelector('.skeleton')).toBeNull())
  await waitFor(() => expect(document.querySelector('.item-table, .listpane')).toBeTruthy())
  return {
    transport, saves, calls,
    quickAdd: () => act(() => quickAdd()),
    unmount: utils.unmount,
  }
}

/* ── 表格的读屏助手 ─────────────────────────────────────── */

export const tableRows = (): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>('.item-table tr.it-row[data-item-id]')]

export const rowTitles = (): (string | null | undefined)[] =>
  tableRows().map(r => r.querySelector('.it-ttl .t')?.textContent)

export const rowByTitle = (text: string): HTMLElement => {
  const row = tableRows().find(r => r.textContent?.includes(text))
  if (!row) throw new Error(`没有找到行：${text}`)
  return row
}

export const cellOf = (row: HTMLElement, key: string): HTMLElement => {
  const td = row.querySelector<HTMLElement>(`td[data-k="${key}"]`)
  if (!td) throw new Error(`没有找到格子：${key}`)
  return td
}

export const headerTexts = (): (string | null)[] =>
  [...document.querySelectorAll<HTMLElement>('.item-table thead th')]
    .map(th => th.querySelector('.it-h > span:not(.it-arr)')?.textContent ?? '')

/** 打开工具栏上的「排序 / 分组 / 列」弹层，并返回弹层节点。 */
export async function openToolMenu(kind: '排序' | '分组' | '列'): Promise<HTMLElement> {
  const button = [...document.querySelectorAll<HTMLButtonElement>('.tb .tbb')]
    .find(b => b.textContent?.trim().startsWith(kind))
  if (!button) throw new Error(`没有工具栏按钮：${kind}`)
  act(() => { button.click() })
  await waitFor(() => expect(document.querySelector('.popover.it-menu')).toBeTruthy())
  return document.querySelector<HTMLElement>('.popover.it-menu')!
}
