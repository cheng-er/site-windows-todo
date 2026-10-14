import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import App from '../src/App'
import { useActions } from '../src/lib/queries'
import { BatchBar } from '../src/components/BatchBar'
import { DetailPane } from '../src/components/DetailPane'
import { SettingsView } from '../src/components/SettingsView'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { openDb } from '../../core/src/db.ts'
import { ItemService } from '../../core/src/service/items.ts'
import { TemplateService } from '../../core/src/service/templates.ts'
import { Rpc } from '../../core/src/rpc.ts'
import { FilterService } from '../../core/src/service/filters.ts'
import { downloadRemotePhotos } from '../src/lib/photo-download'
import type { ComponentProps } from 'react'

const RAW = 'INTERNAL ENGLISH RAW SQLITE_DIAGNOSTIC_143B'
function makeHarness() {
  const db = openDb(':memory:')
  db.exec(readFileSync(resolve('core/schema/001-init.sql'), 'utf8'))
  let seq = 0
  const id = () => `r3-${++seq}`
  const svc = new ItemService({ db, clock: { nowMs: () => 1791446400000, today: () => '2026-10-08' }, ids: { item: id, timeline: id, batch: id } })
  const templates = new TemplateService(db, id)
  const rpc = new Rpc({ items: svc, templates, filters: new FilterService(db, id), sync: null, saveFile: null, remote: null })
  return { db, svc, rpc }
}
afterEach(() => { cleanup(); delete window.api; vi.restoreAllMocks(); vi.unstubAllGlobals() })

test('r3 M3 同类出口：照片下载逐条成功返回不夹带异常原文，原文进日志', async () => {
  const error = new Error(RAW), log = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('fetch', vi.fn(async () => { throw error }))
  expect(await downloadRemotePhotos('synthetic', [0])).toEqual([{ index: 0, ok: false, message: '操作没有完成，请重试。' }])
  expect(log.mock.calls.some(args => args.includes(error))).toBe(true)
})

test('r3 M3 真实模板service经RPC成功返回：界面无异常原文，日志有原文', async () => {
  const h = makeHarness(), error = new Error(RAW), log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const template = h.rpc.dispatch('templates.save', { name: '合成模板', rows: [{ type: 'WORK_TASK', text: '合成事项' }] }) as { id: string }
  vi.spyOn(h.svc, 'create').mockImplementation(() => { throw error })
  const client = { request: async () => [], mutate: async (method: string, params: unknown) => h.rpc.dispatch(method, params), subscribe: () => () => {}, invalidate: () => {} }
  const toast = vi.fn(), q = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const { result } = renderHook(() => useActions(client as never, toast), {
    wrapper: ({ children }) => <QueryClientProvider client={q}>{children}</QueryClientProvider>,
  })
  try {
    act(() => result.current.applyTemplate(template.id))
    await waitFor(() => expect(toast).toHaveBeenCalled())
    expect(toast.mock.calls.flat().join('')).not.toContain(RAW)
    expect(toast).toHaveBeenCalledWith('已建 0 条，1 条失败：操作没有完成，请重试。', { tone: 'error' })
    expect(log.mock.calls.some(args => args.includes(error))).toBe(true)
  } finally { h.db.close(); q.clear() }
})

test('r3 M3 模板成功信封夹带英文失败诊断也不进入toast', async () => {
  const client = { request: async () => [], mutate: async () => ({ created: [], failed: [`合成事项：${RAW}`] }), subscribe: () => () => {}, invalidate: () => {} }
  const toast = vi.fn(), q = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const { result } = renderHook(() => useActions(client as never, toast), {
    wrapper: ({ children }) => <QueryClientProvider client={q}>{children}</QueryClientProvider>,
  })
  act(() => result.current.applyTemplate('synthetic'))
  await waitFor(() => expect(toast).toHaveBeenCalled())
  expect(toast).toHaveBeenCalledWith('已建 0 条，1 条失败：操作没有完成，请重试。', { tone: 'error' })
  expect(toast.mock.calls.flat().join('')).not.toContain(RAW)
  q.clear()
})

test('r3 S1 A46/R5 旧库升级说明逐字定稿', async () => {
  window.api = {
    request: async (method: string) => method === 'app.startupStatus'
      ? { ok: true, value: { ok: false, code: 'DB_OPEN_FAILED', dbPath: 'D:/fixture/data.db', reportPath: '', migration: { found: 2, expected: 3, commands: [] } } }
      : { ok: true, value: { prefs: {}, warning: null } },
    subscribe: () => () => {}, onFocusItem: () => () => {}, onQuickAdd: () => () => {},
  } as never
  render(<App />)
  await screen.findByText('需要升级数据')
  expect(document.querySelector('.rf-lede')?.textContent).toBe('这份数据来自旧版闪记。升级时每一步都会先备份，某一步失败时那一步不会改动数据。')
})

test.each(['current', 'legacy'] as const)('r3 S2 真实service时间线%s显示哪天做，旧数据不改库', kind => {
  const h = makeHarness()
  try {
    const id = h.svc.create({ type: 'WORK_TASK', text: '真实时间线' }).item.id
    h.svc.setPlanDate(id, '2026-10-09'); h.svc.setPlanDate(id, null)
    if (kind === 'legacy') {
      // 模拟旧版本已经落库的两条记录，显示兼容不得更新这些行。
      const rows = h.db.all<{ id: string }>("SELECT id FROM timeline WHERE item_id=? AND action='note' ORDER BY rowid", id)
      h.db.run('UPDATE timeline SET content=? WHERE id=?', '安排日改为 2026-10-09', rows[0]!.id)
      h.db.run('UPDATE timeline SET content=? WHERE id=?', '改为不安排', rows[1]!.id)
    }
    const before = h.db.all('SELECT * FROM timeline WHERE item_id=?', id)
    render(<DetailPane item={h.svc.get(id)!} drafts={new Map()} onPatch={async () => true}
      onToggle={() => {}} onStatus={() => {}} onPlanDate={() => {}} onDomain={() => {}}
      onDelete={() => {}} onOpenPhoto={() => {}} onClose={() => {}} />)
    expect(screen.getByText('哪天做改为 2026-10-09')).toBeInTheDocument()
    expect(screen.getByText('取消哪天做')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/安排日改为|改为不安排/)
    expect(h.db.all('SELECT * FROM timeline WHERE item_id=?', id)).toEqual(before)
  } finally { h.db.close() }
})

test('r3 S3 B06 批量今天按钮可见字、读屏和title都为都加到今天', () => {
  render(<BatchBar count={2} allDone={false} kinds={{ task: 2, issue: 0 }} onStatus={() => {}}
    onPriority={() => {}} onMyDay={() => {}} onDelete={() => {}} onClear={() => {}} onSaveTemplate={() => {}} />)
  const button = screen.getByRole('button', { name: '都加到今天' })
  expect(button).toHaveAttribute('title', '都加到今天')
  expect(button).toHaveTextContent('都加到今天')
})

test('r3 S4 A08 只有可信正数积压在正文末尾追加（正数、零、不可信、缺失）', async () => {
  for (const [trusted, backlog, append] of [[true, 2, true], [true, 0, false], [false, 2, false], [undefined, 2, false]] as const) {
    const props = { sync: null, syncStatus: null, onSyncConfigure: () => {},
      onSyncNow: () => {}, onExport: () => {}, templates: [], onTemplateApply: () => {}, onTemplateDelete: () => {},
      remote: null, onRemoteConfigure: () => {}, onAbandonPendingDelivery: () => {} } as ComponentProps<typeof SettingsView>
    render(<SettingsView {...props} syncStatus={{ running: false, lastSummary: '', lastOutcome: 'SUCCESS', lastAtMs: 0,
      stuck: { sinceMs: 7200000, puts: 3, backlog, backlogTrusted: trusted } }} />)
    fireEvent.click(screen.getByRole('button', { name: '重新发送' }))
    const dialog = await screen.findByRole('alertdialog', { name: '重新发送这批改动？' })
    const body = '手机端已 2 小时没有确认收到。重新发送后，如果手机其实已经收到，会再收到一次；改动不会丢失。'
      + (append ? '后面还有 2 条改动在等待。' : '')
    expect(dialog.querySelector('p')?.textContent).toBe(body)
    cleanup()
  }
})
