import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { AppClient } from '@core/client.ts'
import type { NoteDetail } from '@core/notes/note-types.ts'
import { NoteSession, applyNotePatch, draftKey } from '../src/notes/pages/note-session'

const note = (extra: Partial<NoteDetail> = {}): NoteDetail => ({ id: 'n1', templateId: 'meeting', templateStatus: 'ok', title: '原题', body: '原文', props: {}, fields: [], links: [], trashed: false, defHash: 'hash', domain: 'work', projectId: null, businessDate: '2026-10-22', revision: 4, createdAtMs: 1, updatedAtMs: 1, excerpt: '', listValues: [], ...extra })
function fixture(extra: Partial<NoteDetail> = {}, newTemplate?: string) {
  let server = note(extra)
  const mutate = vi.fn(async (_method, p) => { server = { ...applyNotePatch(server, p.patch ?? p), revision: server.revision + 1, id: 'n1' }; return { note: server } })
  const client = { mutate, request: vi.fn(), subscribe: () => () => {}, invalidate: vi.fn() } as AppClient
  return { mutate, client, session: new NoteSession(client, server, vi.fn(), newTemplate) }
}
beforeEach(() => { vi.useFakeTimers(); localStorage.clear() })
afterEach(() => { vi.useRealTimers() })

test('800ms debounce and stable sessionId save only latest edits', async () => {
  const h = fixture(); h.session.edit({ body: '一' })
  await vi.advanceTimersByTimeAsync(799); expect(h.mutate).not.toHaveBeenCalled()
  h.session.edit({ body: '二' }); await vi.advanceTimersByTimeAsync(800)
  expect(h.mutate).toHaveBeenCalledTimes(1)
  expect(h.mutate.mock.calls[0][1]).toMatchObject({ expectedRevision: 4, patch: { body: '二' } })
  h.session.edit({ title: '新题' }); await h.session.flush()
  expect(h.mutate.mock.calls[1][1]).toMatchObject({ expectedRevision: 5, sessionId: h.mutate.mock.calls[0][1].sessionId })
  expect(h.session.getSnapshot().state).toBe('saved')
})
test('composition suppresses timer and explicit save until composition end', async () => {
  const h = fixture(); h.session.setComposing(true); h.session.edit({ body: '中文' })
  await vi.advanceTimersByTimeAsync(1000); await h.session.flush(); expect(h.mutate).not.toHaveBeenCalled()
  h.session.setComposing(false); await vi.advanceTimersByTimeAsync(800); expect(h.mutate).toHaveBeenCalledTimes(1)
})
test('leaving flushes immediately and keeps in-flight work recoverable', async () => {
  const h = fixture(); let finish!: (r: { note: NoteDetail }) => void
  h.mutate.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  h.session.edit({ body: '切页前' }); const saving = h.session.leave()
  expect(h.mutate).toHaveBeenCalledTimes(1); expect(h.session.getSnapshot().state).toBe('saving')
  expect(localStorage.getItem(draftKey('n1'))).toContain('切页前')
  finish({ note: note({ body: '切页前', revision: 5 }) }); await saving
  expect(localStorage.getItem(draftKey('n1'))).toBeNull()
})
test('edits during an in-flight save serialize with next revision and never get overwritten', async () => {
  const h = fixture(); let finish!: (r: { note: NoteDetail }) => void
  h.mutate.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  h.session.edit({ body: '第一版' }); const saving = h.session.flush(); h.session.edit({ body: '第二版' })
  finish({ note: note({ body: '第一版', revision: 5 }) }); await saving
  expect(h.mutate.mock.calls[1][1]).toMatchObject({ expectedRevision: 5, patch: { body: '第二版' } })
  expect(h.session.getSnapshot().note.body).toBe('第二版')
})
test('save failure persists full patch, retry clears local draft after success', async () => {
  const h = fixture(); h.mutate.mockRejectedValueOnce(new Error('磁盘忙'))
  h.session.edit({ title: '未保存题', body: '未保存文', props: { place: '现场' } }); await h.session.flush()
  expect(h.session.getSnapshot()).toMatchObject({ state: 'failed', dirty: true, error: '磁盘忙' })
  expect(JSON.parse(localStorage.getItem(draftKey('n1'))!).patch).toMatchObject({ title: '未保存题', body: '未保存文', props: { place: '现场' } })
  await h.session.flush(); expect(localStorage.getItem(draftKey('n1'))).toBeNull()
})
test('conflict preserves my version; overwrite uses latest revision; discard loads server', async () => {
  const h = fixture(), latest = note({ body: '服务器版', revision: 9 })
  h.mutate.mockResolvedValueOnce({ conflict: { latest } } as never)
  h.session.edit({ body: '我的版本' }); await h.session.flush()
  expect(h.session.getSnapshot()).toMatchObject({ state: 'conflict', note: { body: '我的版本' }, latest: { body: '服务器版' } })
  await vi.advanceTimersByTimeAsync(1600); expect(h.mutate).toHaveBeenCalledTimes(1)
  await h.session.overwrite(); expect(h.mutate.mock.calls[1][1]).toMatchObject({ expectedRevision: 9, patch: { body: '我的版本' } })
  h.session.edit({ body: '再改' }); h.session.conflict(latest); h.session.discard()
  expect(h.session.getSnapshot()).toMatchObject({ state: 'saved', dirty: false, note: { body: '服务器版' } })
})
test('reopening offers recovery and keeps original revision for conflict detection', async () => {
  localStorage.setItem(draftKey('n1'), JSON.stringify({ patch: { body: '旧草稿' }, revision: 2, sessionId: 'old' }))
  const h = fixture(); expect(h.session.getSnapshot().note.body).toBe('原文'); expect(h.session.getSnapshot().recovery).not.toBeNull()
  h.session.recover(); expect(h.session.getSnapshot().note.body).toBe('旧草稿')
  await h.session.flush(); expect(h.mutate.mock.calls[0][1].expectedRevision).toBe(2)
  expect(localStorage.getItem(draftKey('n1'))).toBeNull()
})
test('unavailable template is fifth state and still allows saving existing content', async () => {
  const h = fixture({ templateStatus: 'unavailable' }); expect(h.session.getSnapshot().state).toBe('unavailable')
  h.session.edit({ body: '照常写' }); await h.session.flush(); expect(h.mutate).toHaveBeenCalledTimes(1); expect(h.session.getSnapshot().state).toBe('unavailable')
})
test('empty new page leaves no note; first title, body or field edit creates once', async () => {
  const empty = fixture({ id: 'new:meeting' }, 'meeting'); await empty.session.leave(); expect(empty.mutate).not.toHaveBeenCalled()
  for (const patch of [{ title: '标题' }, { body: '正文' }, { props: { place: '现场' } }]) {
    const h = fixture({ id: 'new:meeting' }, 'meeting'); h.session.edit(patch); await h.session.flush()
    expect(h.mutate).toHaveBeenCalledTimes(1); expect(h.mutate.mock.calls[0][0]).toBe('notes.create')
  }
})
test('trashed notes reject editor changes', async () => {
  const h = fixture({ trashed: true }); h.session.edit({ body: '不应该写' }); await h.session.flush(); expect(h.mutate).not.toHaveBeenCalled()
})
test('reverting to original values avoids NO_CHANGE failure and clears pending status', async () => {
  const h = fixture(); h.session.edit({ body: '暂时修改' }); h.session.edit({ body: '原文' }); await h.session.flush()
  expect(h.mutate).not.toHaveBeenCalled(); expect(h.session.getSnapshot()).toMatchObject({ state: 'saved', dirty: false })
})
test('close during in-flight save persists the sent patch and orphan discard marker', async () => {
  const h = fixture({ props: { old: '旧值' }, fields: [{ key: 'old', label: '旧名', type: 'text', state: 'orphan' }] })
  let finish!: (r: { note: NoteDetail }) => void; h.mutate.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  h.session.edit({ props: { old: { $discard: true } }, body: '在途内容' }); const saving = h.session.flush(); const leaving = h.session.leave()
  expect(JSON.parse(localStorage.getItem(draftKey('n1'))!).patch).toMatchObject({ props: { old: { $discard: true } }, body: '在途内容' })
  finish({ note: note({ body: '在途内容', revision: 5 }) }); await saving; await leaving
})
test('closing during IME keeps live text after an earlier in-flight save succeeds', async () => {
  const h = fixture(); let finish!: (r: { note: NoteDetail }) => void
  h.mutate.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  h.session.edit({ body: '先前输入' }); const saving = h.session.flush()
  h.session.setComposing(true); const leaving = h.session.leave('先前输入和组合中的中文')
  finish({ note: note({ body: '先前输入', revision: 5 }) }); await saving; await leaving
  expect(h.mutate).toHaveBeenCalledTimes(1)
  expect(h.session.getSnapshot()).toMatchObject({ dirty: true, note: { body: '先前输入和组合中的中文' } })
  expect(JSON.parse(localStorage.getItem(draftKey('n1'))!)).toMatchObject({ revision: 5, patch: { body: '先前输入和组合中的中文' } })
})
test('editor reset callbacks with the current text do not mark a clean note dirty', async () => {
  const h = fixture(); h.session.adopt(note({ body: '服务端的新正文', revision: 5 }))
  h.session.edit({ body: '服务端的新正文' }); await vi.advanceTimersByTimeAsync(1000)
  expect(h.session.getSnapshot().dirty).toBe(false); expect(h.mutate).not.toHaveBeenCalled()
})

test('C1 overwrite resubmits only unsaved fields and adopts untouched latest body and systems', async () => {
  const h = fixture(), latest = note({ title: '对方标题', body: '对方正文', projectId: 'other', domain: 'daily', businessDate: '2026-10-21', revision: 9 })
  h.mutate.mockResolvedValueOnce({ conflict: { latest } } as never)
  h.mutate.mockImplementationOnce(async (_m, p) => ({ note: applyNotePatch(latest, p.patch) }))
  h.session.edit({ props: { place: '我的地点' } }); await h.session.flush()
  await h.session.overwrite()
  expect(h.mutate.mock.calls[1][1]).toMatchObject({ expectedRevision: 9, patch: { props: { place: '我的地点' } } })
  expect(Object.keys(h.mutate.mock.calls[1][1].patch)).toEqual(['props'])
  expect(h.session.getSnapshot()).toMatchObject({ note: { title: latest.title, body: latest.body, projectId: 'other', domain: 'daily', businessDate: latest.businessDate }, resetKey: 1 })
})
test('C1 overwrite keeps my edited body and title while taking latest untouched project', async () => {
  const h = fixture(), latest = note({ title: '对方题', body: '对方文', projectId: 'other', revision: 9 })
  h.mutate.mockResolvedValueOnce({ conflict: { latest } } as never)
  h.mutate.mockImplementationOnce(async (_m, p) => ({ note: applyNotePatch(latest, p.patch) }))
  h.session.edit({ title: '我的题', body: '我的文' }); await h.session.flush(); await h.session.overwrite()
  expect(h.mutate.mock.calls[1][1].patch).toEqual({ title: '我的题', body: '我的文' })
  expect(h.session.getSnapshot()).toMatchObject({ note: { title: '我的题', body: '我的文', projectId: 'other' }, resetKey: 0 })
})
test('I2 next edit after failure retries automatically with bounded backoff', async () => {
  const h = fixture(); h.mutate.mockRejectedValueOnce(new Error('暂忙'))
  h.session.edit({ body: '第一版' }); await h.session.flush()
  h.session.edit({ body: '第二版' }); await vi.advanceTimersByTimeAsync(1599)
  expect(h.mutate).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(h.mutate).toHaveBeenCalledTimes(2)
  expect(h.session.getSnapshot()).toMatchObject({ state: 'saved', dirty: false, note: { body: '第二版' } })
})
test('M8 adopt merges edits made while reload or trash was awaiting and preserves draft', async () => {
  const h = fixture(); h.session.edit({ body: '等待期间新输入', props: { place: '新地点' } })
  h.session.adopt(note({ title: '服务端新题', revision: 5, trashed: true }))
  expect(h.session.getSnapshot()).toMatchObject({ dirty: true, note: { title: '服务端新题', body: '等待期间新输入', props: { place: '新地点' }, trashed: true }, resetKey: 0 })
  expect(localStorage.getItem(draftKey('n1'))).toContain('等待期间新输入')
  h.session.adopt(note({ title: '恢复后', revision: 6 })); await h.session.flush()
  expect(h.mutate.mock.calls[0][1]).toMatchObject({ expectedRevision: 6, patch: { body: '等待期间新输入' } })
})
test('M9 unresolved recovery survives successful save and failure until explicit dismissal', async () => {
  const old = JSON.stringify({ patch: { body: '待决定的旧草稿' }, revision: 2, sessionId: 'old' })
  localStorage.setItem(draftKey('n1'), old)
  const h = fixture(); h.session.edit({ title: '继续编辑' }); await h.session.flush()
  expect(localStorage.getItem(draftKey('n1'))).toBe(old)
  expect(h.session.getSnapshot().recovery).not.toBeNull()
  h.mutate.mockRejectedValueOnce(new Error('失败')); h.session.edit({ title: '又编辑' }); await h.session.flush()
  expect(localStorage.getItem(draftKey('n1'))).toBe(old)
  h.session.dismissRecovery(); expect(localStorage.getItem(draftKey('n1'))).not.toBe(old)
})
test('M9 continued failed edits and original draft remain separately recoverable after reopening', async () => {
  const old = JSON.stringify({ patch: { body: '旧草稿' }, revision: 2, sessionId: 'old' })
  localStorage.setItem(draftKey('n1'), old)
  const h = fixture(); h.mutate.mockRejectedValueOnce(new Error('失败'))
  h.session.edit({ body: '这次的新草稿' }); await h.session.flush()
  const reopened = fixture().session
  expect(reopened.getSnapshot().recovery?.patch.body).toBe('旧草稿')
  reopened.dismissRecovery()
  expect(reopened.getSnapshot().recovery?.patch.body).toBe('这次的新草稿')
  reopened.recover(); expect(reopened.getSnapshot().note.body).toBe('这次的新草稿')
  await reopened.flush(); expect(localStorage.length).toBe(0)
})

test('adopt: pending body while latest body changed elsewhere becomes a conflict instead of silently overwriting', async () => {
  const h = fixture(); h.session.edit({ body: '我在写' })
  const latest = note({ body: '原文 ^t-abcdefgh', revision: 5 })
  h.session.adopt(latest)
  const snap = h.session.getSnapshot()
  expect(snap.state).toBe('conflict')
  expect(snap.latest?.body).toBe('原文 ^t-abcdefgh')
  expect(snap.note.body).toBe('我在写')
  expect(h.mutate).not.toHaveBeenCalled()
})
test('adopt: pending title only still merges onto latest body without conflict', async () => {
  const h = fixture(); h.session.edit({ title: '新题' })
  h.session.adopt(note({ body: '原文 ^t-abcdefgh', revision: 5 }))
  const snap = h.session.getSnapshot()
  expect(snap.state).not.toBe('conflict')
  expect(snap.note.body).toBe('原文 ^t-abcdefgh')
  expect(snap.note.title).toBe('新题')
})
