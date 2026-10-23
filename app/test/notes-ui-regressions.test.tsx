import { useRef } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { useModalFocus } from '../src/lib/modal-focus'
import { createMockTransport } from '../src/lib/mock-transport'
import { today } from '../src/lib/date'
import type { Item } from '@core/types.ts'
import type { NoteDetail } from '@core/notes/note-types.ts'
import type { NoteTemplateEntry } from '@core/notes/template-types.ts'
import type { SplitCommitResult, SplitPreview } from '@core/notes/split-types.ts'

test('显式恢复目标：触发按钮先禁用失焦，再挂载弹层，关闭后仍返回按钮', () => {
  const opener = document.createElement('button')
  document.body.append(opener); opener.focus()
  opener.disabled = true
  document.body.tabIndex = -1; document.body.focus()
  expect(document.activeElement).toBe(document.body)
  function Dialog() {
    const ref = useRef<HTMLDivElement>(null)
    useModalFocus(ref, undefined, opener)
    return <div ref={ref} role="dialog"><button>弹层按钮</button></div>
  }
  const view = render(<Dialog />)
  expect(screen.getByText('弹层按钮')).toHaveFocus()
  fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
  expect(screen.getByText('弹层按钮')).toHaveFocus()
  opener.disabled = false; view.unmount()
  expect(opener).toHaveFocus()
  opener.remove(); document.body.removeAttribute('tabindex')
})

test('预览拆出写入事项与工程，详情包含来源，撤销同步移除且不重复创建', async () => {
  const transport = createMockTransport({ scenario: 'normal', net: 'instant', today: () => '2026-10-23' })
  const { note } = await transport.send('notes.create', { templateId: 'meeting', title: '共享事项源回归', body: '- [ ] 待办甲', projectId: 'project-preview-1' }) as { note: NoteDetail }
  const preview = await transport.send('notes.split.preview', { noteId: note.id }) as SplitPreview
  const input = { noteId: note.id, expectedRevision: note.revision, previewToken: preview.previewToken, requestKey: 'ui-shared-item',
    rows: [{ line: 0, text: '待办甲', domain: 'work', projectId: 'project-preview-1', dueAt: '2026-10-24', note: '@张工' }], addToToday: true }
  const result = await transport.send('notes.split.commit', input) as SplitCommitResult
  await transport.send('notes.split.commit', input)
  const id = result.created[0].itemId
  expect(await transport.send('items.get', { id })).toMatchObject({ text: '待办甲', domain: 'work', dueAt: '2026-10-24', note: '@张工', myDayDate: today() })
  expect((await transport.send('items.list', {}) as Item[]).filter(i => i.id === id)).toHaveLength(1)
  expect(await transport.send('projects.bindings', {})).toHaveProperty(id, 'project-preview-1')
  expect(await transport.send('notes.links.forItem', { itemId: id })).toMatchObject({ from: { id: note.id, title: note.title } })
  await transport.send('undo.run', { batchId: result.batchId })
  await expect(transport.send('items.get', { id })).rejects.toThrow('事项不存在')
  expect(await transport.send('projects.bindings', {})).not.toHaveProperty(id)
  expect(await transport.send('notes.links.forItem', { itemId: id })).toMatchObject({ from: null })
})

test('模板编辑和笔记共用状态：复制后可创建，修改后旧笔记提示更新且读取新字段', async () => {
  const transport = createMockTransport({ scenario: 'normal', net: 'instant', today: () => '2026-10-23' })
  const { entry } = await transport.send('noteTemplates.duplicate', { id: 'meeting' }) as { entry: NoteTemplateEntry }
  const { note } = await transport.send('notes.create', { templateId: entry.id, title: '复制模板笔记' }) as { note: NoteDetail }
  expect(note.templateId).toBe(entry.id)
  const text = entry.text.replace('label: 地点', 'label: 会场')
  expect(text).not.toBe(entry.text)
  const saved = await transport.send('noteTemplates.save', { id: entry.id, file: entry.file, expectedFileHash: entry.fileHash, text }) as { entry: NoteTemplateEntry }
  expect(saved.entry.defHash).not.toBe(entry.defHash)
  const old = await transport.send('notes.get', { id: note.id }) as NoteDetail
  expect(old.templateStatus).toBe('updated')
  expect(old.fields.find(f => f.key === 'place')?.label).toBe('会场')
  const fresh = await transport.send('notes.create', { templateId: entry.id, title: '修改模板笔记' }) as { note: NoteDetail }
  expect(fresh.note.templateStatus).toBe('ok')
  expect(fresh.note.defHash).toBe(saved.entry.defHash)
})
