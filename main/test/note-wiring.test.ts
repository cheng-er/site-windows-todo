// @vitest-environment node
import { afterEach, expect, test, vi } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb } from '../../core/src/db.ts'
import { createNoteServices } from '../src/note-wiring.ts'

const cleanup: (() => void)[] = []
afterEach(() => { vi.restoreAllMocks(); for (const fn of cleanup.splice(0)) fn() })
function setup() {
  const db = openDb(':memory:')
  db.exec(fs.readFileSync(new URL('../../core/schema/001-init.sql', import.meta.url), 'utf8'))
  const dir = fs.mkdtempSync(join(tmpdir(), 'shanji-note-wiring-'))
  cleanup.push(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  let now = Date.parse('2026-10-22T12:00:00+08:00'), id = 0
  const notifyChanged = vi.fn(), openPath = vi.fn(async (_path: string) => 'opened')
  const deps = { db, userDataDir: dir, clock: { nowMs: () => now, today: () => '2026-10-22' },
    newId: (prefix: string) => `${prefix}_${++id}`, notifyChanged, openPath }
  return { db, dir, deps, notifyChanged, openPath, tick: (ms: number) => { now += ms } }
}
function timers() {
  const firstUnref = vi.fn(), intervalUnref = vi.fn()
  let first: (() => void) | undefined, repeat: (() => void) | undefined
  const timeout = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => {
    first = fn; return { unref: firstUnref }
  }) as unknown as typeof setTimeout)
  const interval = vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void) => {
    repeat = fn; return { unref: intervalUnref }
  }) as unknown as typeof setInterval)
  return { timeout, interval, firstUnref, intervalUnref, first: () => first!(), repeat: () => repeat!() }
}
test('wiring：userData/模板，meta 初始化只一次；用户删改不重播种；openPath 和 revision 正确接线', async () => {
  const h = setup(), wired = createNoteServices(h.deps)
  expect(h.db.get<{ v: string }>("SELECT v FROM meta WHERE k='note_templates_seeded'")!.v).toBe('1')
  expect(wired.services.noteTemplates!.list()).toHaveLength(3)
  const path = join(h.dir, '模板', '感悟.md'); fs.unlinkSync(path)
  const again = createNoteServices(h.deps)
  expect(again.services.noteTemplates!.list()).toHaveLength(2); expect(fs.existsSync(path)).toBe(false)
  expect(await wired.services.openNoteTemplatesFolder!()).toBe('opened')
  expect(h.openPath).toHaveBeenCalledWith(join(h.dir, '模板'))
  expect(wired.revision()).toBe(0)
  wired.services.notes!.create({ templateId: 'reading' }, { source: 'ui' })
  expect(wired.revision()).toBe(1)
})

test('wiring：start 先延后超期笔记，再1分钟与每6小时清理；两个计时器均 unref；重复 start 不重排', () => {
  const h = setup(), wired = createNoteServices(h.deps), notes = wired.services.notes!
  const a = notes.create({ templateId: 'journal' }, { source: 'ui' }).note
  const b = notes.create({ templateId: 'journal' }, { source: 'ui' }).note
  notes.trash(a.id, 1, { source: 'ui' }); notes.trash(b.id, 1, { source: 'ui' })
  h.db.run('UPDATE notes SET purge_after_ms=? WHERE id=?', h.deps.clock.nowMs() - 8 * 86400000, a.id)
  h.db.run('UPDATE notes SET purge_after_ms=? WHERE id=?', h.deps.clock.nowMs(), b.id)
  const t = timers(); wired.start!(); wired.start!()
  expect(notes.trashList().find(n => n.id === a.id)!.deferred).toBe(true)
  expect(notes.get(b.id).trashed).toBe(true)
  expect(h.notifyChanged).toHaveBeenCalledTimes(1)
  expect(t.timeout).toHaveBeenCalledTimes(1); expect(t.timeout).toHaveBeenCalledWith(expect.any(Function), 60000)
  expect(t.firstUnref).toHaveBeenCalledTimes(1); expect(t.interval).not.toHaveBeenCalled()
  t.first()
  expect(() => notes.get(b.id)).toThrow('找不到笔记')
  expect(h.notifyChanged).toHaveBeenCalledTimes(2)
  expect(t.interval).toHaveBeenCalledWith(expect.any(Function), 21600000); expect(t.intervalUnref).toHaveBeenCalledTimes(1)
  t.repeat(); expect(h.notifyChanged).toHaveBeenCalledTimes(2)
  h.tick(7 * 86400000); t.repeat()
  expect(() => notes.get(a.id)).toThrow('找不到笔记'); expect(h.notifyChanged).toHaveBeenCalledTimes(3)
})

test('wiring：无清理不广播；清理失败报告错误且不广播，后续周期仍可重试', () => {
  const h = setup(), wired = createNoteServices(h.deps), t = timers()
  wired.start!(); t.first(); expect(h.notifyChanged).not.toHaveBeenCalled()
  const fail = vi.spyOn(wired.services.notes!, 'purgeDue').mockImplementationOnce(() => { throw new Error('injected purge failure') })
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  t.repeat(); expect(error).toHaveBeenCalledWith('笔记回收站清理失败：', expect.any(Error)); expect(h.notifyChanged).not.toHaveBeenCalled()
  t.repeat(); expect(fail).toHaveBeenCalledTimes(2)
})

test('wiring：模板为同名文件时初始化不抛，诊断可见、笔记和事项库仍可用', () => {
  const h = setup(), error = vi.spyOn(console, 'error').mockImplementation(() => {})
  fs.writeFileSync(join(h.dir, '模板'), 'occupied')
  const wired = createNoteServices(h.deps), t = timers()
  expect(error).toHaveBeenCalledWith('笔记模板初始化失败：', expect.any(Error))
  expect(wired.services.noteTemplates!.list()).toEqual([])
  expect(wired.services.noteTemplates!.diagnostics().some(d => d.code === 'skipped_path')).toBe(true)
  expect(wired.services.notes!.list().notes).toEqual([])
  expect(() => wired.start!()).not.toThrow()
  h.db.run("INSERT INTO items(id,canonical_type,canonical_status,text,business_date,created_by,created_at_ms,updated_at_ms,status_updated_at_ms) VALUES ('it_1','WORK_TASK','OPEN','事项仍可保存','2026-10-22','pc',1,1,1)")
  expect(h.db.get<{ text: string }>("SELECT text FROM items WHERE id='it_1'")!.text).toBe('事项仍可保存')
  expect(t.timeout).toHaveBeenCalledTimes(1)
  expect(h.db.get("SELECT 1 FROM meta WHERE k='note_templates_seeded'")).toBeUndefined()
})

test('wiring：启动延后检查失败只记日志，仍挂清理计时器且重复 start 不重排', () => {
  const h = setup(), wired = createNoteServices(h.deps), t = timers()
  vi.spyOn(wired.services.notes!, 'deferOverdue').mockImplementation(() => { throw new Error('injected defer failure') })
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(() => { wired.start!(); wired.start!() }).not.toThrow()
  expect(error).toHaveBeenCalledWith('笔记回收站延后检查失败：', expect.any(Error))
  expect(error).toHaveBeenCalledTimes(1); expect(t.timeout).toHaveBeenCalledTimes(1)
  expect(h.notifyChanged).not.toHaveBeenCalled()
  t.first(); expect(wired.services.notes!.list().notes).toEqual([])
})
