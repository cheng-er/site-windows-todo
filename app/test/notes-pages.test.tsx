import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { AppClient } from '@core/client.ts'
import type { Item } from '@core/types.ts'
import type { NoteDetail, NoteSummary } from '@core/notes/note-types.ts'
import { NOTE_FIELD_TYPES } from '@core/notes/template-types.ts'
import { createNotesMock, mockNoteTemplates } from '../src/notes/mock/notes-mock'
import { createSplitMock } from '../src/notes/mock/split-mock'
import { NoteSplitContext } from '../src/notes/split/client'
import { NotesClientContext, invalidateNotes, useNotesSubscription } from '../src/notes/queries'
import { NoteSidebar } from '../src/notes/pages/NoteSidebar'
import { NoteListPage } from '../src/notes/pages/NoteListPage'
import { NoteEditorSession, NoteEditorPage } from '../src/notes/pages/NoteEditorPage'
import { FieldControl, NoteFields } from '../src/notes/pages/NoteFields'
import { NoteNewMenu } from '../src/notes/pages/NoteNewMenu'
import { NoteTrashPage } from '../src/notes/pages/NoteTrashPage'
import { NoteSearchGroup, TodayNotes } from '../src/notes/pages/NoteSections'
import { ProjectNotesSlot } from '../src/projects/ProjectNotesSlot'
import { ProjectsContext, type ProjectsData } from '../src/projects/queries'
import { TbContext } from '../src/components/TbContext'
import { onOpenNote, openNote } from '../src/notes/nav'
import { setToday } from '../src/lib/date'
import { draftKey } from '../src/notes/pages/note-session'
import { mountTable } from './table-harness'
import { EditorView } from '@codemirror/view'
import { undoDepth } from '@codemirror/commands'

const meeting = mockNoteTemplates[0], journal = mockNoteTemplates[1]
function service() {
  const handler = createNotesMock(), split = createSplitMock(), listeners = new Set<() => void>()
  // 1.7 合并后编辑器右栏是真实的拆出关联组件：笔记与拆出关联共用同一份笔记模拟，和 app/src/notes/mock/index.ts 一致。
  let items: Item[] = []
  const ctx = { items: () => items, addItem: (item: Item) => { items.push(item) }, removeItem: (id: string) => { items = items.filter(item => item.id !== id) },
    projects: () => [], bump: () => listeners.forEach(fn => fn()),
    getNote: (id: string) => handler.store.getNote(id), updateNote: (id: string, mutate: (note: NoteDetail) => void) => handler.store.updateNote(id, mutate),
    listNotes: () => handler.store.listNotes() }
  const call = async (method: string, params?: unknown) => {
    // 与 index 的分派顺序一致：拆出方法也以 notes. 开头，先认领再交给笔记模拟。
    const splitOut = split(method, params, ctx); if (splitOut.handled) return splitOut.result
    const out = handler(method, params, ctx); if (out.handled) return out.result
    throw new Error(method)
  }
  const client = { request: vi.fn(call), mutate: vi.fn(call), subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }, invalidate: () => listeners.forEach(fn => fn()) } as AppClient
  return client
}
const projects: ProjectsData = { enabled: true, projects: [{ id: 'project-preview-1', name: '东城项目', sortOrder: 0, createdAtMs: 1, updatedAtMs: 1, archivedAtMs: null, noteCount: 0, itemCount: 0 }], bindings: {}, loading: false, error: null, retry: vi.fn(), mutate: vi.fn() }
function mount(ui: React.ReactNode, client: AppClient) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const tb = document.createElement('header'); document.body.append(tb)
  return { ...render(<QueryClientProvider client={qc}><ProjectsContext.Provider value={projects}><NotesClientContext.Provider value={client}><NoteSplitContext.Provider value={client}><TbContext.Provider value={tb}>{ui}</TbContext.Provider></NoteSplitContext.Provider></NotesClientContext.Provider></ProjectsContext.Provider></QueryClientProvider>), qc, tb }
}
const getNote = (client: AppClient, id = 'note-preview-1') => client.request<NoteDetail>('notes.get', { id })
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); setToday('2026-10-22'); vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 0); Element.prototype.scrollIntoView = vi.fn() })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); delete window.api; setToday(null); document.querySelectorAll('body > header').forEach(el => el.remove()) })

test('sidebar lists available/unavailable templates, counts and trash; bad templates explain why', async () => {
  const c = service(), onTemplate = vi.fn(), onNew = vi.fn()
  mount(<NoteSidebar client={c} templateId="meeting" trashActive={false} onTemplate={onTemplate} onTrash={vi.fn()} onNew={onNew} />, c)
  expect(await screen.findByRole('button', { name: /会议纪要.*3/ })).toHaveAttribute('aria-current', 'page')
  const bad = screen.getByRole('button', { name: /试验记录/ }); expect(bad).toHaveAttribute('data-unavailable', 'true'); expect(bad.title).toContain('字段类型无效')
  expect(screen.getByRole('button', { name: /回收站.*2/ })).toBeTruthy()
  fireEvent.click(bad); expect(onTemplate).toHaveBeenCalledWith('experiment')
  fireEvent.click(screen.getByRole('button', { name: '记一笔' })); expect(onNew).toHaveBeenCalled()
})
test('new menu disables unavailable types and restores opener focus with Escape', async () => {
  const c = service(), onNew = vi.fn(); mount(<NoteNewMenu client={c} onNew={onNew} />, c)
  const opener = screen.getByRole('button', { name: '＋ 记一笔 ▾' }); opener.focus(); fireEvent.click(opener)
  const menu = await screen.findByRole('menu', { name: '选择笔记类型' })
  expect(await within(menu).findByRole('menuitem', { name: /试验记录/ })).toBeDisabled()
  fireEvent.keyDown(document, { key: 'Escape' }); expect(opener).toHaveFocus()
  fireEvent.click(opener); fireEvent.click(await screen.findByRole('menuitem', { name: /会议纪要/ })); expect(onNew).toHaveBeenCalledWith('meeting')
})
test('type list uses template columns, engineering/domain/date filters and template-scoped search', async () => {
  const c = service(); mount(<NoteListPage client={c} entry={meeting} templateId="meeting" onNew={vi.fn()} />, c)
  const grid = await screen.findByRole('grid', { name: '笔记列表' })
  expect(within(grid).getAllByRole('columnheader').map(n => n.textContent)).toEqual(['标题', '时间', '参会', '地点', '待办', '工程'])
  expect(within(grid).getAllByText('—').length).toBeGreaterThan(0)
  fireEvent.change(screen.getByRole('combobox', { name: '按工程筛选笔记' }), { target: { value: 'none' } })
  await screen.findByText('没有符合条件的笔记')
  fireEvent.change(screen.getByRole('combobox', { name: '按工程筛选笔记' }), { target: { value: '' } })
  fireEvent.change(screen.getByRole('searchbox', { name: '类型内搜索' }), { target: { value: '幕墙' } })
  fireEvent.change(screen.getByRole('combobox', { name: '按归属筛选笔记' }), { target: { value: 'work' } })
  fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2026-10-01' } })
  fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2026-10-31' } })
  await waitFor(() => expect(c.request).toHaveBeenCalledWith('notes.search', expect.objectContaining({ text: '幕墙', templateId: 'meeting', domain: 'work', from: '2026-10-01', to: '2026-10-31' })))
})
test('list arrow/Enter/Escape navigation opens only selected note and ignores IME keys', async () => {
  const c = service(), opened = vi.fn(), stop = onOpenNote(opened)
  mount(<NoteListPage client={c} entry={meeting} templateId="meeting" onNew={vi.fn()} />, c)
  const grid = await screen.findByRole('grid'); fireEvent.keyDown(grid, { key: 'ArrowDown', isComposing: true }); expect(grid).not.toHaveAttribute('aria-activedescendant')
  fireEvent.keyDown(grid, { key: 'ArrowDown' }); const active = grid.getAttribute('aria-activedescendant'); expect(active).toBeTruthy()
  fireEvent.keyDown(grid, { key: 'Enter' }); expect(opened).toHaveBeenCalledTimes(1)
  fireEvent.keyDown(grid, { key: 'Escape' }); expect(grid).not.toHaveAttribute('aria-activedescendant'); stop()
})
test('list distinguishes empty template, no results and failed loading with retry', async () => {
  const c = service(); const h = mount(<NoteListPage client={c} entry={meeting} templateId="empty" onNew={vi.fn()} />, c)
  await screen.findByText('还没有笔记'); h.unmount()
  vi.mocked(c.request).mockRejectedValue(new Error('offline'))
  mount(<NoteListPage client={c} entry={meeting} templateId="meeting" onNew={vi.fn()} />, c)
  await screen.findByText('笔记载入失败'); expect(screen.getByRole('button', { name: '重试' })).toBeTruthy()
})
test('quick capture creates independent notes per click and groups by business day', async () => {
  const c = service(); const h = mount(<NoteListPage client={c} entry={journal} templateId="journal" onNew={vi.fn()} />, c)
  await screen.findByRole('button', { name: /现场要留痕/ })
  for (const text of ['第一条独立感悟', '第二条独立感悟']) { fireEvent.change(screen.getByRole('textbox', { name: '随手记下' }), { target: { value: text } }); fireEvent.click(screen.getByRole('button', { name: '记下' })); await waitFor(() => expect(screen.getByRole('textbox', { name: '随手记下' })).toHaveValue('')) }
  expect(vi.mocked(c.mutate).mock.calls.filter(([m]) => m === 'notes.create')).toHaveLength(2)
  await act(async () => { await h.qc.invalidateQueries({ queryKey: ['notes'] }) })
  expect(screen.getByRole('region', { name: '2026-10-22' })).toBeTruthy()
})
test('all ten field types and system fields edit typed values; related stays out of field area', async () => {
  const c = service(), initial = await getNote(c), change = vi.fn()
  const fields = NOTE_FIELD_TYPES.map(type => ({ key: type, label: type, type, state: 'ok' as const, options: [{ key: 'a', label: '甲' }, { key: 'b', label: '乙' }] }))
  mount(<NoteFields note={{ ...initial, fields, props: { text: '旧内容' } }} definition={meeting.definition} onChange={change} />, c)
  for (const type of NOTE_FIELD_TYPES) expect(screen.getByLabelText(type)).toBeTruthy()
  fireEvent.change(screen.getByLabelText('number'), { target: { value: '3.5' } }); expect(change).toHaveBeenLastCalledWith({ props: { number: 3.5 } })
  fireEvent.click(screen.getByLabelText('checkbox')); expect(change).toHaveBeenLastCalledWith({ props: { checkbox: true } })
  fireEvent.change(screen.getByLabelText('people'), { target: { value: '张工，李工' } }); fireEvent.keyDown(screen.getByLabelText('people'), { key: 'Enter' }); expect(change).toHaveBeenLastCalledWith({ props: { people: ['张工', '李工'] } })
  fireEvent.change(screen.getByLabelText('tags'), { target: { value: '现场,方法' } }); fireEvent.keyDown(screen.getByLabelText('tags'), { key: 'Enter' }); expect(change).toHaveBeenLastCalledWith({ props: { tags: ['现场', '方法'] } })
  fireEvent.change(screen.getByLabelText('date'), { target: { value: '2026-10-22' } }); expect(change).toHaveBeenLastCalledWith({ props: { date: '2026-10-22' } })
  fireEvent.change(screen.getByLabelText('datetime'), { target: { value: '2026-10-22T14:30' } }); expect(change).toHaveBeenLastCalledWith({ props: { datetime: '2026-10-22T14:30' } })
  fireEvent.change(screen.getByLabelText('url'), { target: { value: 'https://example.com/notes' } }); expect(change).toHaveBeenLastCalledWith({ props: { url: 'https://example.com/notes' } })
  fireEvent.change(screen.getByLabelText('select'), { target: { value: 'a' } }); expect(change).toHaveBeenLastCalledWith({ props: { select: 'a' } })
  fireEvent.change(screen.getByLabelText('multiselect'), { target: { value: 'b' } }); expect(change).toHaveBeenLastCalledWith({ props: { multiselect: ['b'] } })
  fireEvent.change(screen.getByLabelText('text'), { target: { value: '' } }); expect(change).toHaveBeenLastCalledWith({ props: { text: null } })
  expect(screen.getByLabelText(/工程/)).toBeTruthy(); expect(screen.getByLabelText(/归属/)).toBeTruthy(); expect(screen.getByLabelText(/日期/)).toBeTruthy(); expect(screen.queryByText('相关')).toBeNull()
})
test('orphan discard uses $discard; move only offers empty same-type targets; mismatch stays readonly', async () => {
  const c = service(), n = await getNote(c), change = vi.fn()
  mount(<NoteFields note={{ ...n, props: { old: '保留值', bad: '旧类型' }, fields: [{ key: 'old', label: '旧名', type: 'text', state: 'orphan' }, { key: 'place', label: '地点', type: 'text', state: 'ok' }, { key: 'bad', label: '旧数', type: 'number', state: 'type_mismatch' }] }} onChange={change} />, c)
  expect(screen.getByText(/类型与模板不符/)).toBeTruthy(); expect(screen.queryByLabelText('旧数')).toBeNull()
  fireEvent.change(screen.getByLabelText('挪动旧名'), { target: { value: 'place' } }); expect(change).toHaveBeenLastCalledWith({ props: { place: '保留值', old: { $discard: true } } })
  fireEvent.click(screen.getByRole('button', { name: '丢弃旧名' })); expect(change).toHaveBeenLastCalledWith({ props: { old: { $discard: true } } })
})
test('fresh editor pre-fills title without create; first edit creates and blank unmount does not', async () => {
  const c = service(), entries = structuredClone(mockNoteTemplates); entries[0].definition!.title = '{{$date:MM-DD}} '
  vi.mocked(c.request).mockImplementation(async (m, p) => m === 'noteTemplates.list' ? entries : service().request(m, p))
  const h = mount(<NoteEditorPage client={c} newTemplate="meeting" onBack={vi.fn()} onNew={vi.fn()} toast={vi.fn()} />, c)
  await waitFor(() => expect(screen.getByLabelText('笔记标题')).toHaveValue('10-22 ')); expect(c.mutate).not.toHaveBeenCalled(); h.unmount(); expect(c.mutate).not.toHaveBeenCalled()
  mount(<NoteEditorPage client={c} newTemplate="meeting" onBack={vi.fn()} onNew={vi.fn()} toast={vi.fn()} />, c)
  fireEvent.change(await screen.findByLabelText('笔记标题'), { target: { value: '第一次输入' } })
  await waitFor(() => expect(c.mutate).toHaveBeenCalledWith('notes.create', expect.objectContaining({ title: '第一次输入' })))
})
async function editor(c = service(), extra: Partial<NoteDetail> = {}) {
  const n = { ...await getNote(c), ...extra }, toast = vi.fn(), back = vi.fn()
  return { ...mount(<NoteEditorSession client={c} initial={n} templates={mockNoteTemplates} onBack={back} onNew={vi.fn()} toast={toast} />, c), c, n, toast, back }
}
test('Ctrl+S saves immediately; composing title blocks save; switching note unmount flushes', async () => {
  const h = await editor(); vi.useFakeTimers()
  const title = screen.getByLabelText('笔记标题'); fireEvent.compositionStart(title); fireEvent.change(title, { target: { value: '输入中文' } }); fireEvent.keyDown(window, { key: 's', ctrlKey: true }); await act(async () => { await vi.advanceTimersByTimeAsync(1000) }); expect(h.c.mutate).not.toHaveBeenCalled()
  fireEvent.compositionEnd(title); fireEvent.keyDown(window, { key: 's', ctrlKey: true }); await act(async () => {}); expect(h.c.mutate).toHaveBeenCalledTimes(1)
  fireEvent.change(title, { target: { value: '切页前一字' } }); h.unmount(); await act(async () => {}); expect(h.c.mutate).toHaveBeenCalledTimes(2)
})
test('conflict banner compares both versions, overwrites at latest revision and supports discard', async () => {
  const c = service(), n = await getNote(c), latest = { ...n, title: '他人标题', body: '他人正文', revision: 8 }
  vi.mocked(c.mutate).mockResolvedValueOnce({ conflict: { latest } })
  vi.mocked(c.mutate).mockResolvedValueOnce({ note: { ...n, title: '我的标题', revision: 9 } })
  await editor(c); fireEvent.change(screen.getByLabelText('笔记标题'), { target: { value: '我的标题' } }); fireEvent.keyDown(window, { key: 's', ctrlKey: true })
  await screen.findByRole('button', { name: '对比两版' }); fireEvent.click(screen.getByRole('button', { name: '对比两版' })); const dialog = screen.getByRole('dialog', { name: '对比两版' }); expect(within(dialog).getByText('我的标题')).toBeTruthy(); expect(within(dialog).getByText('他人正文')).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: '关闭' })); fireEvent.click(screen.getByRole('button', { name: '用我的版本覆盖' }))
  await waitFor(() => expect(c.mutate).toHaveBeenLastCalledWith('notes.update', expect.objectContaining({ expectedRevision: 8 })))
  await waitFor(() => expect(screen.queryByRole('button', { name: '放弃我的改动' })).toBeNull())
  vi.mocked(c.mutate).mockResolvedValueOnce({ conflict: { latest } }); fireEvent.change(screen.getByLabelText('笔记标题'), { target: { value: '另一次' } }); fireEvent.keyDown(window, { key: 's', ctrlKey: true }); fireEvent.click(await screen.findByRole('button', { name: '放弃我的改动' })); expect(screen.getByLabelText('笔记标题')).toHaveValue('他人标题')
})
test('local recovery is offered; successful save clears draft; saved/saving/failed are visible', async () => {
  const c = service(); localStorage.setItem(draftKey('note-preview-1'), JSON.stringify({ patch: { title: '恢复的字' }, revision: 1, sessionId: 'old' }))
  await editor(c); expect(screen.getByLabelText('保存状态')).toHaveTextContent('已保存'); fireEvent.click(screen.getByRole('button', { name: '恢复草稿' })); expect(screen.getByLabelText('笔记标题')).toHaveValue('恢复的字')
  let rejectSave!: (reason: Error) => void
  vi.mocked(c.mutate).mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectSave = reject }))
  fireEvent.keyDown(window, { key: 's', ctrlKey: true }); expect(screen.getByLabelText('保存状态')).toHaveTextContent('保存中')
  await act(async () => rejectSave(new Error('写入失败'))); await waitFor(() => expect(screen.getByLabelText('保存状态')).toHaveTextContent('保存失败'))
  fireEvent.click(screen.getByRole('button', { name: '重试保存' })); await waitFor(() => expect(localStorage.getItem(draftKey('note-preview-1'))).toBeNull())
})
test('template status banners cover updated, unavailable and missing; narrow window defaults to one pane', async () => {
  Object.defineProperty(window, 'innerWidth', { value: 1100, configurable: true })
  const h = await editor(service(), { templateStatus: 'unavailable' }); expect(screen.getByLabelText('保存状态')).toHaveTextContent('模板不可用'); expect(screen.getByRole('button', { name: '编辑', exact: true })).toHaveAttribute('aria-pressed', 'true'); expect(document.querySelector('.note-preview')).toBeNull(); expect(screen.getByRole('button', { name: '展开右栏' })).toBeTruthy(); h.unmount()
  const u = await editor(service(), { templateStatus: 'updated' }); expect(screen.getByText(/模板已更新/)).toBeTruthy(); u.unmount()
  await editor(service(), { templateStatus: 'missing' }); expect(screen.getByText(/模板已缺失/)).toBeTruthy()
  Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true })
})
test('trash menu supplies undo toast, restoring the same note ID', async () => {
  const h = await editor(); fireEvent.click(screen.getByRole('button', { name: '笔记更多操作' })); fireEvent.click(screen.getByRole('menuitem', { name: '移到回收站' }))
  await waitFor(() => expect(h.toast).toHaveBeenCalledWith('已移到回收站', expect.objectContaining({ undo: expect.any(Function) })))
  const opts = h.toast.mock.calls[0][1]; await act(async () => opts.undo()); expect(h.c.mutate).toHaveBeenCalledWith('notes.restore', { id: h.n.id }); expect(h.back).toHaveBeenCalled()
})
test('trash displays deferred cleanup and can restore; trashed editor is readonly', async () => {
  const c = service(), h = mount(<NoteTrashPage client={c} />, c)
  await screen.findByText(/延后 7 天清理/); const rows = screen.getAllByRole('row'); expect(rows).toHaveLength(3)
  fireEvent.click(within(rows[1]).getByRole('button', { name: '恢复' })); await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(2)); h.unmount()
  const n = await getNote(c, 'note-preview-9'); await editor(c, n); expect(screen.getByText(/在回收站/)).toBeTruthy(); expect(screen.getByLabelText('笔记标题')).toHaveAttribute('readonly'); expect(screen.getByLabelText(/归属/)).toBeDisabled(); expect(document.querySelector('.cm-content')).toHaveAttribute('contenteditable', 'false')
})
test('today notes, note search snippets/types and project group open via shared event', async () => {
  const c = service(), opened = vi.fn(), stop = onOpenNote(opened)
  const h = mount(<><TodayNotes client={c} onNew={vi.fn()} /><NoteSearchGroup client={c} query="幕墙" domain="all" /><ProjectNotesSlot projectId="project-preview-1" /></>, c)
  const today = await screen.findByRole('region', { name: '今天的笔记' }); await waitFor(() => expect(within(today).getByText('10-17 监理例会')).toBeTruthy())
  const group = screen.getByRole('group', { name: '笔记命中' }); await waitFor(() => expect(within(group).getByText('幕墙深化图协调会')).toBeTruthy()); expect(within(group).getAllByText('会议纪要').length).toBeGreaterThan(0)
  const project = screen.getByRole('region', { name: '工程笔记' }); await waitFor(() => expect(within(project).getByText('10-17 监理例会')).toBeTruthy()); expect(within(project).queryByText('今天有点累…')).toBeNull()
  fireEvent.click(within(project).getByRole('button', { name: /监理例会/ })); expect(opened).toHaveBeenCalledWith('note-preview-1'); stop(); h.unmount()
})
test('App subscribes openNote and switches from tasks to note editor', async () => {
  const h = await mountTable({ seeds: [] }); act(() => openNote('note-preview-1')); await screen.findByRole('region', { name: '笔记编辑器' }); expect(screen.getByLabelText('笔记标题')).toHaveValue('10-17 监理例会'); h.unmount()
})
test('App unified search presents notes alongside items through the explicit notes context', async () => {
  const h = await mountTable({ seeds: [{ text: '幕墙事项' }] })
  fireEvent.click(screen.getByRole('button', { name: '搜索' })); fireEvent.change(await screen.findByRole('textbox', { name: '搜索事项' }), { target: { value: '幕墙' } })
  const group = await screen.findByRole('group', { name: '笔记命中' })
  await waitFor(() => expect(within(group).getByText('幕墙深化图协调会')).toBeTruthy())
  expect(await screen.findByRole('group', { name: '标题里命中' })).toHaveTextContent('幕墙事项'); expect(h.calls).toContain('notes.search')
  fireEvent.click(within(group).getByRole('button', { name: /幕墙深化图协调会/ })); await screen.findByRole('region', { name: '笔记编辑器' }); h.unmount()
})
test('filtering a focused row out of the list makes Enter open a visible result', async () => {
  const c = service(), opened = vi.fn(), stop = onOpenNote(opened)
  mount(<NoteListPage client={c} entry={meeting} templateId="meeting" onNew={vi.fn()} />, c)
  const grid = await screen.findByRole('grid'); fireEvent.keyDown(grid, { key: 'ArrowDown' })
  fireEvent.change(screen.getByRole('searchbox', { name: '类型内搜索' }), { target: { value: '安全生产' } })
  await waitFor(() => expect(within(screen.getByRole('grid')).getAllByRole('row')).toHaveLength(2))
  fireEvent.keyDown(screen.getByRole('grid'), { key: 'Enter' }); expect(opened).toHaveBeenCalledWith('note-preview-3'); stop()
})
test('preview links request external browser with noopener', async () => {
  Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true })
  const open = vi.spyOn(window, 'open').mockImplementation(() => null)
  await editor(service(), { body: '[官网](https://example.com)' }); fireEvent.click(screen.getByRole('link', { name: '官网' })); expect(open).toHaveBeenCalledWith('https://example.com', '_blank', 'noopener')
})

test('I1 create preserves editor caret and undo depth then appends at the correct position', async () => {
  const c = service()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  vi.mocked(c.mutate).mockImplementation(async (m, p) => { if (m === 'notes.create') await gate; return c.request(m, p) })
  mount(<NoteEditorPage client={c} newTemplate="meeting" onBack={vi.fn()} onNew={vi.fn()} toast={vi.fn()} />, c)
  await waitFor(() => expect(document.querySelector('.cm-editor')).toBeTruthy())
  const view = EditorView.findFromDOM(document.querySelector('.cm-editor') as HTMLElement)!, len = view.state.doc.length
  act(() => view.dispatch({ changes: { from: len, insert: '甲' }, selection: { anchor: len + 1 }, userEvent: 'input.type' }))
  const depth = undoDepth(view.state)
  await act(async () => { release(); await gate })
  await waitFor(() => expect(c.mutate).toHaveBeenCalledTimes(1))
  expect(view.state.selection.main.head).toBe(len + 1); expect(undoDepth(view.state)).toBe(depth)
  act(() => view.dispatch({ changes: { from: view.state.selection.main.head, insert: '乙' }, selection: { anchor: len + 2 }, userEvent: 'input.type' }))
  expect(view.state.doc.toString().endsWith('甲乙')).toBe(true)
})

test('I2 invalid URL stays beside field and does not reject body save; correction saves URL', async () => {
  const c = service(), n = await getNote(c, 'note-preview-4')
  mount(<NoteEditorSession client={c} initial={n} templates={mockNoteTemplates} onBack={vi.fn()} onNew={vi.fn()} toast={vi.fn()} />, c)
  const url = screen.getByLabelText('链接')
  fireEvent.change(url, { target: { value: 'www.exa' } })
  expect(screen.getAllByRole('alert').some(el => el.textContent?.includes('http://'))).toBe(true); expect(url).toHaveAttribute('aria-invalid', 'true')
  const view = EditorView.findFromDOM(document.querySelector('.cm-editor') as HTMLElement)!
  act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: '正文仍应保存' } }))
  fireEvent.keyDown(window, { key: 's', ctrlKey: true })
  await waitFor(() => expect(c.mutate).toHaveBeenCalledTimes(1))
  const patch = vi.mocked(c.mutate).mock.calls[0][1] as { patch: object }
  expect(patch.patch).toEqual({ body: n.body + '正文仍应保存' })
  fireEvent.change(url, { target: { value: 'https://example.com' } }); fireEvent.keyDown(window, { key: 's', ctrlKey: true })
  await waitFor(() => expect(c.mutate).toHaveBeenCalledTimes(2))
  expect(screen.queryAllByRole('alert').some(el => el.textContent?.includes('http://'))).toBe(false)
})
test('I2 contract validation rejects oversized people, tags, text and invalid date without emitting', () => {
  const change = vi.fn()
  const fields = [
    { type: 'people' as const, invalid: '人'.repeat(41) }, { type: 'tags' as const, invalid: '签'.repeat(21) },
    { type: 'tags' as const, invalid: Array.from({ length: 11 }, (_, i) => `标签${i}`).join(',') },
    { type: 'people' as const, invalid: Array.from({ length: 51 }, (_, i) => `人员${i}`).join(',') },
    { type: 'text' as const, invalid: '文'.repeat(2001) }, { type: 'date' as const, invalid: '2026-02-30' },
  ]
  for (const [i, f] of fields.entries()) {
    const h = render(<FieldControl field={{ key: `f${i}`, label: `f${i}`, type: f.type, state: 'ok' }} value={f.type === 'date' ? '2026-02-28' : null} required={f.type === 'date'} onChange={change} />)
    fireEvent.change(screen.getByLabelText(`f${i}`), { target: { value: f.invalid } })
    if (f.type === 'people' || f.type === 'tags') fireEvent.keyDown(screen.getByLabelText(`f${i}`), { key: 'Enter' })
    expect(screen.getByRole('alert')).toBeTruthy(); expect(change).not.toHaveBeenCalled(); h.unmount()
  }
})
test('I3 people and tags render removable capsules and plus adds a value', async () => {
  await editor()
  expect(screen.getByRole('button', { name: '添加参会' })).toBeTruthy()
  expect(document.querySelectorAll('.notes-token.people')).toHaveLength(3)
  fireEvent.click(screen.getByRole('button', { name: '移除张工' }))
  expect(screen.queryByRole('button', { name: '移除张工' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '添加参会' }))
  const input = screen.getByLabelText('参会'); expect(input).toHaveFocus()
  fireEvent.change(input, { target: { value: '新同事' } }); fireEvent.keyDown(input, { key: 'Enter' })
  expect(screen.getByRole('button', { name: '移除新同事' })).toBeTruthy()
})
test('I4 notes sidebar retains indexes and each index returns to its item view', async () => {
  const h = await mountTable({ seeds: [] })
  for (const label of ['今天', '全部事项', '待办', '问题', '记录']) {
    act(() => openNote('note-preview-1')); await screen.findByRole('region', { name: '笔记编辑器' })
    const nav = document.querySelector('.side-ctx') as HTMLElement
    expect(nav).toBeTruthy(); fireEvent.click(within(nav).getByRole('button', { name: new RegExp(label) }))
    await waitFor(() => expect(screen.queryByRole('region', { name: '笔记编辑器' })).toBeNull())
  }
  h.unmount()
})
test('I5 autosave and change broadcast do not refetch counts; membership changes do', async () => {
  const c = service(), n = await getNote(c)
  function Subscription() { useNotesSubscription(c); return null }
  const h = mount(<><Subscription /><NoteSidebar client={c} templateId="meeting" trashActive={false} onTemplate={vi.fn()} onTrash={vi.fn()} onNew={vi.fn()} /><NoteEditorSession client={c} initial={n} templates={mockNoteTemplates} onBack={vi.fn()} onNew={vi.fn()} toast={vi.fn()} /></>, c)
  await screen.findByRole('button', { name: /会议纪要.*3/ })
  const countCalls = () => vi.mocked(c.request).mock.calls.filter(([m]) => m === 'notes.list').length
  const before = countCalls()
  vi.useFakeTimers(); fireEvent.change(screen.getByLabelText('笔记标题'), { target: { value: '自动保存不重拉篇数' } })
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) }); expect(countCalls()).toBe(before)
  vi.useRealTimers()
  for (const method of ['notes.create', 'notes.trash', 'notes.restore', 'notes.switchTemplate']) {
    const previous = countCalls()
    await act(async () => { await c.mutate(method, method === 'notes.create' ? { templateId: 'meeting' } : { id: n.id, templateId: 'reading', expectedRevision: (await getNote(c)).revision }); await invalidateNotes(h.qc, true) })
    expect(countCalls()).toBeGreaterThan(previous)
  }
})
test('M4 pending status is unambiguous and unavailable includes dirty and saving', async () => {
  const h = await editor(); fireEvent.change(screen.getByLabelText('笔记标题'), { target: { value: '改题' } })
  expect(screen.getByLabelText('保存状态')).toHaveTextContent(/^待保存$/); h.unmount()
  const c = service(); await editor(c, { templateStatus: 'unavailable' })
  fireEvent.change(screen.getByLabelText('笔记标题'), { target: { value: '模板不可用仍编辑' } })
  expect(screen.getByLabelText('保存状态')).toHaveTextContent('模板不可用 · 待保存')
  vi.mocked(c.mutate).mockImplementationOnce(() => new Promise(() => {}))
  fireEvent.keyDown(window, { key: 's', ctrlKey: true }); expect(screen.getByLabelText('保存状态')).toHaveTextContent('模板不可用 · 保存中')
})
test('M5 timeline shows mood and tags outside list columns; today rows have icon and time', async () => {
  const c = service(), h = mount(<NoteListPage client={c} entry={journal} templateId="journal" onNew={vi.fn()} />, c)
  await screen.findByText('平静'); expect(await screen.findByText('#现场 #方法')).toBeTruthy(); h.unmount()
  mount(<TodayNotes client={c} onNew={vi.fn()} />, c)
  const row = await screen.findByRole('button', { name: /10-17 监理例会/ })
  expect(within(row).getByLabelText('会议纪要')).toHaveTextContent('👥'); expect(row.querySelector('time')).toHaveTextContent(/\d{2}:\d{2}/)
})
test('M6 clearing multiselect writes null', () => {
  const change = vi.fn()
  render(<FieldControl field={{ key: 'multi', label: '多选', type: 'multiselect', state: 'ok', options: [{ key: 'a', label: '甲' }] }} value={['a']} onChange={change} />)
  const input = screen.getByLabelText('多选') as HTMLSelectElement; input.options[0].selected = false; fireEvent.change(input)
  expect(change).toHaveBeenCalledWith(null)
})
test('M7 reopening waits for fresh detail before constructing a session from cached data', async () => {
  const c = service(), n = await getNote(c)
  let release!: (value: NoteDetail) => void
  const call = vi.mocked(c.request).getMockImplementation()!
  vi.mocked(c.request).mockImplementation((m, p) => m === 'notes.get' ? new Promise<NoteDetail>(resolve => { release = resolve }) : call(m, p))
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 300000 } } })
  qc.setQueryData(['notes', 'detail', n.id], { ...n, title: '过期缓存' })
  render(<QueryClientProvider client={qc}><NoteEditorPage client={c} id={n.id} onBack={vi.fn()} onNew={vi.fn()} toast={vi.fn()} /></QueryClientProvider>)
  expect(screen.getByRole('status')).toHaveTextContent('正在打开'); expect(screen.queryByLabelText('笔记标题')).toBeNull()
  await act(async () => release({ ...n, title: '最新标题', revision: 9 }))
  expect(await screen.findByLabelText('笔记标题')).toHaveValue('最新标题')
})
test('M10 quick capture text survives navigation and legacy values are formatted', async () => {
  const c = service(), ui = <NoteListPage client={c} entry={journal} templateId="journal" onNew={vi.fn()} />
  const h = mount(ui, c); fireEvent.change(screen.getByLabelText('随手记下'), { target: { value: '未点记下的内容' } }); h.unmount()
  const h2 = mount(ui, c); expect(screen.getByLabelText('随手记下')).toHaveValue('未点记下的内容')
  fireEvent.click(screen.getByRole('button', { name: '记下' })); await waitFor(() => expect(screen.getByLabelText('随手记下')).toHaveValue('')); expect(sessionStorage.getItem('shanji:quick-capture:journal')).toBeNull(); h2.unmount()
  mount(<NoteFields note={{ ...await getNote(c), fields: [{ key: 'old', label: '旧人', type: 'people', state: 'orphan' }], props: { old: ['张工', '李工'] } }} onChange={vi.fn()} />, c)
  expect(screen.getByText(/张工、李工/)).toBeTruthy(); expect(screen.queryByText(/\["张工"/)).toBeNull()
})
test('M8 trash response retains input typed during await and stays open for recovery', async () => {
  const h = await editor(), original = vi.mocked(h.c.mutate).getMockImplementation()!
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  vi.mocked(h.c.mutate).mockImplementation(async (m, p) => { if (m === 'notes.trash') await gate; return original(m, p) })
  fireEvent.click(screen.getByRole('button', { name: '笔记更多操作' })); fireEvent.click(screen.getByRole('menuitem', { name: '移到回收站' }))
  await waitFor(() => expect(h.c.mutate).toHaveBeenCalledWith('notes.trash', expect.anything()))
  fireEvent.change(screen.getByLabelText('笔记标题'), { target: { value: '等待回收期间的新题' } })
  await act(async () => release())
  expect(screen.getByLabelText('笔记标题')).toHaveValue('等待回收期间的新题')
  expect(localStorage.getItem(draftKey(h.n.id))).toContain('等待回收期间的新题'); expect(h.back).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '恢复笔记' })); await waitFor(() => expect(screen.getByLabelText('笔记标题')).not.toHaveAttribute('readonly'))
  fireEvent.keyDown(window, { key: 's', ctrlKey: true })
  await waitFor(() => expect(h.c.mutate).toHaveBeenCalledWith('notes.update', expect.objectContaining({ patch: { title: '等待回收期间的新题' } })))
})
test('type list $actions column shows split task completion from actionStats', async () => {
  const base = service()
  const withStats = async (method: string, params?: unknown) => {
    const out = await base.request<{ notes: NoteSummary[] }>(method, params)
    if (method !== 'notes.list') return out
    return { ...out, notes: out.notes.map((n, i) => i === 0 ? { ...n, actionStats: { total: 2, done: 1 } } : n) }
  }
  const c = { ...base, request: vi.fn(withStats) } as AppClient
  mount(<NoteListPage client={c} entry={meeting} templateId="meeting" onNew={vi.fn()} />, c)
  const grid = await screen.findByRole('grid', { name: '笔记列表' })
  expect(await within(grid).findByText('1 未完成 / 2')).toBeTruthy()
})
