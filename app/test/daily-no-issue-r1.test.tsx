import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import App from '../src/App'
import { createMockTransport } from '../src/lib/mock-transport'
import { today } from '../src/lib/date'
import type { SavedFilter } from '../src/lib/filter'

let transport: ReturnType<typeof createMockTransport>
let calls: { method: string; params: unknown }[]

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(Date.parse('2026-10-01T10:00:00+08:00'))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  Element.prototype.scrollIntoView = function () {}
  transport = createMockTransport({ scenario: 'normal', net: 'instant', today })
  calls = []
  window.api = {
    request: async (method, params) => {
      calls.push({ method, params })
      if (method === 'app.getUiState') return { ok: true, value: { prefs: { domain: 'work', page: 'all', view: 'all' }, warning: null } }
      if (method === 'app.startupStatus') return { ok: true, value: { ok: true, code: 'READY', dbPath: '', reportPath: '' } }
      if (method === 'app.setUiState') return { ok: true, value: {} }
      try { return { ok: true, value: await transport.send(method, params) } }
      catch (e) { return { ok: false, code: 'ERR', message: String(e) } }
    },
    subscribe: cb => transport.onChange(cb),
  }
})

afterEach(async () => {
  cleanup()
  await act(async () => {})
  delete window.api
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const flush = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(0) }) }
const side = async (name: '工程' | '日常') => {
  fireEvent.click(within(screen.getByRole('group', { name: '归属' })).getByRole('button', { name }))
  await flush()
}
const labels = () => [...document.querySelectorAll('.frow .fb')].map(e => e.textContent)
const rows = () => [...document.querySelectorAll('.listpane [data-item-id]')]
const dailyTexts = ['买打印纸和墨盒', '给车续保询价', '家里宽带报修，已约周六上午上门']
const choose = (name: '问题' | '待办' | '跟进中' | '未处理') => {
  fireEvent.click(screen.getByRole('button', { name: '筛选' }))
  fireEvent.click(within(document.querySelector<HTMLElement>('.filter-pop')!).getByRole('button', { name }))
  fireEvent.keyDown(document.body, { key: 'Escape' })
}
const expectDaily = () => {
  expect(rows()).toHaveLength(3)
  for (const text of dailyTexts) expect(screen.getByText(text)).toBeInTheDocument()
  expect(labels()).not.toContain('问题')
  expect(document.querySelector('.listpane')).not.toHaveTextContent('问题')
}

test('DNI-R1-4 工程临时问题筛选切日常不隐藏事项或显示问题标签，切回恢复', async () => {
  render(<App />); await flush()
  /* 空列表（含载入中）不显示「筛选」（B 批空态）：先等条目出来 */
  await act(async () => { for (let i = 0; i < 20 && rows().length === 0; i++) await vi.advanceTimersByTimeAsync(10) })
  expect(rows().length).toBeGreaterThan(0)
  choose('问题'); await flush()
  const issueIds = rows().map(e => e.getAttribute('data-item-id'))
  expect(issueIds.length).toBeGreaterThan(0)
  expect(labels()).toEqual(['问题'])
  await side('日常'); expectDaily()
  await side('工程')
  expect(labels()).toEqual(['问题'])
  expect(rows().map(e => e.getAttribute('data-item-id'))).toEqual(issueIds)
  expect(calls.some(c => c.method === 'filters.save')).toBe(false)
})

test('DNI-R1-5 混合问题与待办筛选在日常只筛待办并只显示待办标签', async () => {
  render(<App />); await flush()
  choose('问题'); choose('待办'); await flush()
  await side('日常')
  expect(rows()).toHaveLength(2)
  expect(labels()).toEqual(['待办'])
  expect(screen.queryByText(dailyTexts[2])).toBeNull()
  await side('工程')
  expect(labels()).toEqual(['问题／待办'])
})

test('DNI-R1-6 已保存问题清单用同一生效规则，切边不改保存条件', async () => {
  const filter = { types: ['SITE_ISSUE' as const], statuses: ['OPEN' as const] }
  render(<App />); await flush()
  choose('问题'); choose('未处理'); await flush()
  fireEvent.click(screen.getByRole('button', { name: '把当前筛选存成清单' }))
  const name = screen.getByRole('textbox', { name: '清单名称' })
  fireEvent.change(name, { target: { value: '回归清单' } })
  fireEvent.keyDown(name, { key: 'Enter' }); await flush()
  fireEvent.click(screen.getByRole('button', { name: '回归清单' })); await flush()
  const issueIds = rows().map(e => e.getAttribute('data-item-id'))
  expect(issueIds.length).toBeGreaterThan(0)
  await side('日常'); expectDaily()
  expect(labels()).toEqual(['未处理'])
  await side('工程')
  expect(labels()).toEqual(['问题', '未处理'])
  expect(rows().map(e => e.getAttribute('data-item-id'))).toEqual(issueIds)
  const saved = await transport.send('filters.list', {}) as SavedFilter[]
  expect(saved.find(f => f.name === '回归清单')!.filter).toEqual(filter)
  expect(calls.filter(c => c.method === 'filters.save')).toHaveLength(1)
  expect(calls.some(c => c.method === 'filters.delete')).toBe(false)
})

test('DNI-R1-7 日常编辑其他条件不顺带丢失隐藏的原问题类型', async () => {
  render(<App />); await flush()
  choose('问题'); await side('日常')
  choose('跟进中'); await flush()
  expect(labels()).toEqual(['跟进中'])
  await side('工程')
  expect(labels()).toEqual(['问题', '跟进中'])
})

test('DNI-R1-8 索引和搜索选项顺序遵循公共规则，搜索切边保留原条件', async () => {
  render(<App />); await flush()
  /* v4：索引并进侧栏 .side-ctx，选项类名 .ni 不变 */
  const index = document.querySelector<HTMLElement>('.side-ctx')!
  expect([...index.querySelectorAll('.ni .label')].slice(0, 4).map(e => e.textContent)).toEqual(['全部', '待办', '问题', '记录'])
  fireEvent.click(within(screen.getByRole('navigation', { name: '页面' })).getByRole('button', { name: '搜索' })); await flush()
  const types = () => document.querySelector<HTMLElement>('.find-filters .r2')!
  expect([...types().querySelectorAll('button')].map(e => e.textContent)).toEqual(['全部', '待办', '问题', '记录'])
  fireEvent.click(within(types()).getByRole('button', { name: '问题' }))
  await side('日常')
  expect([...types().querySelectorAll('button')].map(e => e.textContent)).toEqual(['全部', '待办', '记录'])
  expect(within(types()).getByRole('button', { name: '全部' })).toHaveAttribute('aria-pressed', 'true')
  await side('工程')
  expect(within(types()).getByRole('button', { name: '问题' })).toHaveAttribute('aria-pressed', 'true')
})

test('DNI-R1-9 app 界面层不维护独立三类型数组', () => {
  const root = join(process.cwd(), 'app', 'src')
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.tsx') ? [join(dir, e.name)] : [])
  const offenders: string[] = []
  for (const file of files(root)) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const visit = (node: ts.Node) => {
      if (ts.isArrayLiteralExpression(node)) {
        const values = new Set<string>()
        const collect = (child: ts.Node) => { if (ts.isStringLiteral(child)) values.add(child.text); ts.forEachChild(child, collect) }
        collect(node)
        if (['WORK_TASK', 'SITE_ISSUE', 'WORK_NOTE'].every(t => values.has(t))) {
          offenders.push(`${file.slice(root.length + 1)}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  expect(offenders).toEqual([])
})
