import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import type { AppClient } from '../../core/src/client'
import type { Item } from '@core/types.ts'
import type { NoteRelations, SplitPreview } from '../../core/src/notes/split-types'
import type { NoteDetail } from '../../core/src/notes/note-types'
import { ItemNoteLinks, NoteLinksRail, NoteSplitAction, NoteSplitProvider } from '../src/notes/split'
import { useNoteTaskStates } from '../src/notes/split/task-states'
import { onOpenNote } from '../src/notes/nav'
import { createSplitMock } from '../src/notes/mock/split-mock'
import { createNotesMock } from '../src/notes/mock/notes-mock'
import { handleNoteMock } from '../src/notes/mock'
import { createClient } from '../../core/src/client'
import { useLive, useSplitClient } from '../src/notes/split/client'

const from = { id: 'note-1', title: '监理例会', templateId: 'meeting', state: 'active' }
const other = { ...from, id: 'note-2', title: '协调会' }
function preview(): SplitPreview {
  return { noteId: 'note-1', revision: 12, previewToken: 'a'.repeat(64), domain: 'work', projectId: null,
    candidates: ['核收图纸', '安排旁站', '已通知'].map((text, line) => ({ line, text, checked: line === 2, blockId: null, state: line === 2 ? 'checked_in_body' : 'new', suggested: { text, domain: 'work', projectId: null } })) }
}
function relations(): NoteRelations {
  return { links: [
    { id: 'action', noteId: 'note-1', rel: 'action', itemId: 'item-1', targetNoteId: null, sourceBlockId: 't-abcdefgh', createdAtMs: 1, createdBy: 'ui', batchId: 'batch',
      item: { id: 'item-1', text: '核收图纸', status: 'done', dueAt: '2026-10-20', projectId: 'p', projectName: '二期主体结构' }, targetNote: null, sourceInBody: false },
    { id: 'about', noteId: 'note-1', rel: 'about', itemId: null, targetNoteId: 'note-2', sourceBlockId: null, createdAtMs: 2, createdBy: 'ui', batchId: 'link-batch', item: null, targetNote: other as never, sourceInBody: false },
  ], taskStates: { 't-abcdefgh': 'done', 't-missing1': 'missing' }, checkedInBody: 1 }
}
function harness() {
  const listeners = new Set<() => void>(), off = vi.fn()
  const responses: Record<string, unknown> = {
    'notes.split.preview': preview(), 'projects.list': [{ id: 'p', name: '二期主体结构' }],
    'notes.links.forNote': relations(), 'notes.history': [{ batchId: 'batch', atMs: 1, source: 'ui', summary: '拆出 2 条待办', canUndo: true, rows: [] }],
    'notes.links.forItem': { from, related: [from, other, other] },
    'notes.search': { notes: [{ ...other, revision: 1 }], hits: {}, nextCursor: null },
    'items.search': { hits: [{ item: { id: 'item-2', text: '关联事项' } }], otherCount: 0 },
    'undo.preview': { batchId: 'batch', count: 2, skipped: [{ entity: 'item', id: 'changed-item', label: '确认图纸', field: 'text', reason: 'protected' }] },
  }
  const request = vi.fn(async (method: string) => structuredClone(responses[method]))
  const mutate = vi.fn(async (method: string) => method === 'notes.split.commit' ? { batchId: 'batch', created: [{ line: 0, itemId: 'item-1', blockId: 't-abcdefgh' }], existing: [], skipped: [], note: {} }
    : method === 'undo.run' ? { batchId: 'batch', count: 2, undone: 2, skipped: [] } : {})
  const client = { request, mutate, invalidate: vi.fn(() => { for (const fn of listeners) fn() }), subscribe: (cb: () => void) => { listeners.add(cb); cb(); return () => { listeners.delete(cb); off() } } } as unknown as AppClient
  return { client, request, mutate, responses, off, change: () => { for (const fn of listeners) fn() } }
}

test('拆分弹层：每行可改内容/截止/工程；正文已勾不选、今天默认不勾；成功 toast+撤销', async () => {
  const h = harness(), changed = vi.fn()
  render(<NoteSplitAction noteId="note-1" revision={12} onCommitted={changed} client={h.client} />)
  fireEvent.click(screen.getByRole('button', { name: '拆出待办…' }))
  const dialog = await screen.findByRole('dialog', { name: '拆出待办' })
  await screen.findByDisplayValue('核收图纸')
  expect(within(dialog).getByText('基于第 12 版正文')).toBeInTheDocument()
  expect(screen.getByLabelText('选择第 1 行')).toBeChecked()
  expect(screen.getByLabelText('选择第 3 行')).not.toBeChecked()
  expect(screen.getByLabelText('同时加到「今天」')).not.toBeChecked()
  fireEvent.change(screen.getByLabelText('待办内容 1'), { target: { value: '确认深化图' } })
  fireEvent.change(screen.getByLabelText('截止 1'), { target: { value: '2026-10-22' } })
  fireEvent.change(screen.getByLabelText('工程 1'), { target: { value: 'p' } })
  fireEvent.click(screen.getByRole('button', { name: '建 2 条待办' }))
  await screen.findByRole('status')
  expect(changed).toHaveBeenCalledOnce()
  const call = h.mutate.mock.calls[0] as unknown as [string, { addToToday: boolean; rows: { text: string; dueAt: string; projectId: string }[] }]
  expect(call[1].addToToday).toBe(false); expect(call[1].rows[0]).toMatchObject({ text: '确认深化图', dueAt: '2026-10-22', projectId: 'p' })
  expect(screen.getByRole('button', { name: '撤销' })).toBeInTheDocument()
})

test('冲突禁用提交并重新预览；失败草稿保留、原请求键重试；弹窗关闭焦点返回', async () => {
  const h = harness()
  h.mutate.mockRejectedValueOnce(new Error('网络失败')).mockResolvedValueOnce({ conflict: { latest: {}, reason: 'revision' } } as never)
  render(<NoteSplitAction noteId="note-1" revision={12} client={h.client} />)
  const opener = screen.getByRole('button', { name: '拆出待办…' }); opener.focus(); fireEvent.click(opener)
  await screen.findByDisplayValue('核收图纸')
  fireEvent.change(screen.getByLabelText('待办内容 1'), { target: { value: '保留草稿' } })
  fireEvent.click(screen.getByRole('button', { name: '建 2 条待办' }))
  await screen.findByText('网络失败'); expect(screen.getByDisplayValue('保留草稿')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '建 2 条待办' }))
  await screen.findByRole('button', { name: '重新预览' })
  expect((h.mutate.mock.calls[0] as unknown as unknown[])[1]).toEqual((h.mutate.mock.calls[1] as unknown as unknown[])[1])
  expect(screen.getByRole('button', { name: '建 2 条待办' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: '重新预览' }))
  await screen.findByDisplayValue('核收图纸')
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(opener).toHaveFocus()
})

test('右栏三块：状态/截止/工程、来源缺失/正文完成提示、点开事项；历史先预览保留项再确认撤销', async () => {
  const h = harness(), open = vi.fn()
  render(<NoteLinksRail noteId="note-1" client={h.client} onOpenItem={open} />)
  await screen.findByText('来源已不在正文')
  expect(screen.getByRole('heading', { name: /拆出的待办/ })).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: '相关' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: '历史' })).toBeInTheDocument()
  expect(screen.getByText('正文已完成 · 未拆 1 行')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: /核收图纸/ })); expect(open).toHaveBeenCalledWith('item-1')
  fireEvent.click(screen.getByRole('button', { name: '撤销' }))
  await screen.findByText(/确认图纸 · 内容：被其他笔记关联/)
  expect(screen.queryByText(/changed-item/)).toBeNull()
  expect(h.mutate).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '确认撤销' }))
  await waitFor(() => expect(h.mutate).toHaveBeenCalledWith('undo.run', { batchId: 'batch' }))
})

test('相关添加用搜索选择、移除调用正确；事项详情来源和相关去重，openNote 导航', async () => {
  const h = harness(), navigate = vi.fn(), off = onOpenNote(navigate)
  const view = render(<ItemNoteLinks itemId="item-1" client={h.client} />)
  await screen.findByText('协调会')
  expect(screen.getAllByText('协调会')).toHaveLength(1); expect(screen.getAllByText('监理例会')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: '打开 →' })); expect(navigate).toHaveBeenCalledWith('note-1')
  fireEvent.click(screen.getByRole('button', { name: '协调会' })); expect(navigate).toHaveBeenCalledWith('note-2')
  fireEvent.click(screen.getByRole('button', { name: '＋ 关联笔记' }))
  fireEvent.change(screen.getByLabelText('搜索关联'), { target: { value: '协调' } })
  fireEvent.click(await screen.findByRole('button', { name: '协调会 ＋' }))
  await waitFor(() => expect(h.mutate).toHaveBeenCalledWith('notes.links.add', { noteId: 'note-2', itemId: 'item-1', rel: 'about' }))
  off(); view.unmount()
  render(<NoteLinksRail noteId="note-1" client={h.client} />)
  fireEvent.click(await screen.findByRole('button', { name: '移除关联' }))
  await waitFor(() => expect(h.mutate).toHaveBeenCalledWith('notes.links.remove', { linkId: 'about' }))
})

for (const state of ['trashed', 'purged']) test(`事项来源 ${state} 提示准确`, async () => {
  const h = harness(); h.responses['notes.links.forItem'] = { from: { ...from, state }, related: [] }
  render(<ItemNoteLinks itemId="item-1" client={h.client} />)
  const button = await screen.findByRole('button', { name: state === 'trashed' ? /在回收站/ : /已清理/ })
  expect(button).toHaveProperty('disabled', state === 'purged')
  if (state === 'purged') expect(screen.queryByRole('button', { name: '打开 →' })).toBeNull()
})

test('task states 通过现有失效订阅自动刷新；按块返回 open/done/missing，卸载退订', async () => {
  const h = harness()
  function Probe() { return <output>{JSON.stringify(useNoteTaskStates('note-1'))}</output> }
  const view = render(<NoteSplitProvider client={h.client}><Probe /></NoteSplitProvider>)
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('done'))
  h.responses['notes.links.forNote'] = { ...relations(), taskStates: { 't-abcdefgh': 'open', 't-missing1': 'missing' } }
  act(() => h.change())
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('open'))
  expect(screen.getByRole('status')).toHaveTextContent('missing')
  view.unmount(); expect(h.off).toHaveBeenCalled()
})

function mockNotes() {
  const notes = createNotesMock(), split = createSplitMock(), bump = vi.fn()
  let items: Item[] = []
  const ctx = { items: () => items, addItem: (item: Item) => { items.push(item) }, removeItem: (id: string) => { items = items.filter(item => item.id !== id) },
    projects: () => [{ id: 'project-preview-1', name: '东城项目' }, { id: 'project-preview-2', name: '办公区改造' }],
    bump, getNote: (id: string) => notes.store.getNote(id),
    updateNote: (id: string, mutate: (note: NoteDetail) => void) => notes.store.updateNote(id, mutate),
    listNotes: () => notes.store.listNotes() }
  const call = (method: string, params: unknown): any => {
    const result = split(method, params, ctx)
    expect(result.handled).toBe(true)
    return result.handled ? result.result : undefined
  }
  return { notes, ctx, call }
}

test('index 分派先把 notes.split.* 交给 splitMock，不会当作 notesMock 的未实现方法', () => {
  const { ctx } = mockNotes()
  const out = handleNoteMock('notes.split.preview', { noteId: 'note-preview-1' }, ctx)
  expect(out.handled).toBe(true)
  expect(out.handled ? out.result : null).toMatchObject({ noteId: 'note-preview-1', revision: 1 })
})

test('split-mock 预览 notes-mock 的笔记；拆出写同一篇正文（块标记、revision +1），撤销移除标记', () => {
  const { notes, call } = mockNotes()
  const noteId = 'note-preview-1', before = notes.store.getNote(noteId)
  const p = call('notes.split.preview', { noteId })
  expect(p.revision).toBe(before.revision)
  expect(p.candidates.map((c: { text: string }) => c.text)).toEqual(['周一核收幕墙深化图第二版 @张工', '通知架子班组修复安全网', '安排下周三混凝土浇筑旁站'])
  const input = { noteId, expectedRevision: p.revision, previewToken: p.previewToken, requestKey: 'shared-note-split',
    rows: [{ line: p.candidates[0].line, text: '周一核收幕墙深化图第二版', domain: 'work' }], addToToday: false }
  const result = call('notes.split.commit', input)
  expect(call('notes.split.commit', input)).toEqual(result)
  const stored = notes.store.getNote(noteId)
  expect(stored.revision).toBe(before.revision + 1)
  expect(stored.body).toContain(`^${result.created[0].blockId}`)
  expect(call('notes.links.forNote', { noteId }).links.some((l: any) => l.itemId === result.created[0].itemId && l.sourceInBody)).toBe(true)
  call('undo.run', { batchId: result.batchId })
  const undone = notes.store.getNote(noteId)
  expect(undone.body).toBe(before.body)
  expect(undone.body).not.toContain('^t-')
  expect(undone.revision).toBe(before.revision + 2)
  expect(call('notes.links.forNote', { noteId }).links.filter((l: any) => l.rel === 'action')).toHaveLength(0)
})

test('split-mock 关联双向、事项来源去重与移除批次可撤销', () => {
  const { call } = mockNotes()
  const noteId = 'note-preview-1', p = call('notes.split.preview', { noteId })
  const result = call('notes.split.commit', { noteId, expectedRevision: p.revision, previewToken: p.previewToken, requestKey: 'relation-split',
    rows: [{ line: p.candidates[0].line, text: '测试事项', domain: 'work' }], addToToday: false })
  const itemId = result.created[0].itemId
  const a = call('notes.links.add', { noteId: 'note-preview-2', targetNoteId: noteId, rel: 'about' })
  expect(call('notes.links.forNote', { noteId }).links.some((l: any) => l.targetNote?.id === 'note-preview-2')).toBe(true)
  call('notes.links.add', { noteId, itemId, rel: 'about' })
  call('notes.links.add', { noteId: 'note-preview-2', itemId, rel: 'about' })
  expect(call('notes.links.forItem', { itemId }).related.map((n: any) => n.id)).toEqual(['note-preview-2'])
  const removed = call('notes.links.remove', { linkId: a.link.id })
  call('undo.run', { batchId: removed.batchId })
  expect(call('notes.links.forNote', { noteId }).links.some((l: any) => l.id === a.link.id)).toBe(true)
  expect(call('undo.run', { batchId: removed.batchId }).alreadyUndone).toBe(true)
})

test('split-mock 拆出保留已选工程：forNote 的新 action 带 projectId 与模拟工程名', () => {
  const { call } = mockNotes()
  const noteId = 'note-preview-1', p = call('notes.split.preview', { noteId })
  call('notes.split.commit', { noteId, expectedRevision: p.revision, previewToken: p.previewToken, requestKey: 'project-split',
    rows: [{ line: p.candidates[0].line, text: '带工程的事项', domain: 'work', projectId: 'project-preview-1' }], addToToday: false })
  const action = call('notes.links.forNote', { noteId }).links.find((l: any) => l.rel === 'action')
  expect(action.item).toMatchObject({ projectId: 'project-preview-1', projectName: '东城项目' })
})

test('useSplitClient 无上下文与 override 时返回 null，拆出与关联组件不渲染；Provider 提供后正常', async () => {
  function Probe() { return <output>{useSplitClient() ? 'client' : 'null'}</output> }
  const h = harness()
  const probe = render(<Probe />)
  expect(screen.getByText('null')).toBeInTheDocument()
  probe.unmount()
  render(<NoteSplitAction noteId="note-1" revision={12} />)
  expect(screen.queryByRole('button', { name: '拆出待办…' })).toBeNull()
  render(<NoteLinksRail noteId="note-1" />)
  expect(screen.queryByRole('complementary', { name: '笔记关联与历史' })).toBeNull()
  render(<NoteSplitProvider client={h.client}><NoteSplitAction noteId="note-1" revision={12} /></NoteSplitProvider>)
  expect(await screen.findByRole('button', { name: '拆出待办…' })).toBeInTheDocument()
})

for (const mode of ['timer', 'close', 'undo'] as const) test(`返工 M1：拆分成功提示 ${mode} 后清除`, async () => {
  const h = harness(), view = render(<NoteSplitAction noteId="note-1" revision={12} client={h.client} />)
  fireEvent.click(screen.getByRole('button', { name: '拆出待办…' }))
  await screen.findByDisplayValue('核收图纸')
  vi.useFakeTimers()
  try {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '建 2 条待办' })) })
    expect(screen.getByRole('status')).toHaveTextContent('已建 1 条待办')
    if (mode === 'timer') {
      await act(async () => { vi.advanceTimersByTime(8000) })
      expect(screen.getByRole('status')).toBeInTheDocument()
      await act(async () => { vi.advanceTimersByTime(1000) })
    } else if (mode === 'close') fireEvent.click(screen.getByRole('button', { name: '关闭拆分提示' }))
    else {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '撤销' })) })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '确认撤销' })) })
    }
    expect(screen.queryByRole('status')).toBeNull()
  } finally { view.unmount(); vi.useRealTimers() }
})

test('复验 N1：撤销确认框打开期间提示不自动消失，关上后重新计时', async () => {
  const h = harness(), view = render(<NoteSplitAction noteId="note-1" revision={12} client={h.client} />)
  fireEvent.click(screen.getByRole('button', { name: '拆出待办…' }))
  await screen.findByDisplayValue('核收图纸')
  vi.useFakeTimers()
  try {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '建 2 条待办' })) })
    await act(async () => { vi.advanceTimersByTime(3000) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '撤销' })) })
    expect(screen.getByRole('button', { name: '确认撤销' })).toBeInTheDocument()
    await act(async () => { vi.advanceTimersByTime(20000) })
    expect(screen.getByRole('button', { name: '确认撤销' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '取消' })) })
    await act(async () => { vi.advanceTimersByTime(9000) })
    expect(screen.queryByRole('status')).toBeNull()
  } finally { view.unmount(); vi.useRealTimers() }
})

test('返工 M2：历史英文原因转中文，预览已删除实体不显示内部 ID', async () => {
  const h = harness()
  h.responses['notes.history'] = [
    { batchId: 'preserved', atMs: 1, source: 'ui', summary: '拆出 1 条待办', canUndo: false, reason: 'changed_after_create', rows: [] },
    { batchId: 'batch', atMs: 2, source: 'ui', summary: '修改字段', canUndo: true, rows: [] },
  ]
  h.responses['undo.preview'] = { batchId: 'batch', count: 0, skipped: [{ entity: 'note', id: 'private-id', field: 'body', reason: 'note_missing' }] }
  render(<NoteLinksRail noteId="note-1" client={h.client} />)
  await screen.findByText('创建后已被修改')
  fireEvent.click(screen.getByRole('button', { name: '撤销' }))
  await screen.findByText(/笔记 · 正文：笔记已清理/)
  expect(screen.queryByText(/private-id|changed_after_create/)).toBeNull()
  expect(screen.getByRole('button', { name: '确认撤销' })).toBeDisabled()
})

test('返工 M9：真实客户端挂载仅请求一次，失效与重试各一次，卸载退订', async () => {
  const send = vi.fn(async () => '最新值'), off = vi.fn()
  const client = createClient({ send, onChange: () => off })
  function Probe() { const live = useLive<string>(client, 'probe', {}); return <><output>{live.data}</output><button onClick={live.retry}>重试读取</button></> }
  const view = render(<Probe />)
  await screen.findByText('最新值'); expect(send).toHaveBeenCalledTimes(1)
  await act(async () => { client.invalidate() }); expect(send).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByRole('button', { name: '重试读取' }))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(3))
  view.unmount(); expect(off).toHaveBeenCalled()
})

test('空待办默认不选并解释原因，手动选空行禁用并提示，填写内容后可提交', async () => {
  const h = harness(), p = preview()
  p.candidates[0].text = ''; p.candidates[0].suggested.text = '  '
  h.responses['notes.split.preview'] = p
  render(<NoteSplitAction noteId="note-1" revision={12} client={h.client} />)
  fireEvent.click(screen.getByRole('button', { name: '拆出待办…' }))
  await screen.findByDisplayValue('安排旁站')
  expect(screen.getByLabelText('选择第 1 行')).not.toBeChecked()
  expect(screen.getByText('内容为空，不会拆出')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '建 1 条待办' })).toBeEnabled()
  fireEvent.click(screen.getByLabelText('选择第 1 行'))
  expect(screen.getByRole('button', { name: '建 2 条待办' })).toBeDisabled()
  expect(screen.getByText('选中的待办内容为空，请填写内容或取消勾选。')).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('待办内容 1'), { target: { value: '补齐内容' } })
  expect(screen.getByRole('button', { name: '建 2 条待办' })).toBeEnabled()
  expect(screen.queryByText('内容为空，不会拆出')).toBeNull()
})
