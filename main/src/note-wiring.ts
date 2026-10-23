/* 笔记服务接线；主进程传入现有 ItemService 后启用 W3 跨实体服务。 */
import type { ExtraServices, ExtraWiringDeps } from './extra-wiring.ts'
import { NoteTemplateStore } from '../../core/src/notes/template-store.ts'
import { NoteService } from '../../core/src/notes/note-service.ts'
import type { ItemService } from '../../core/src/service/items.ts'
import { NoteSplitService } from '../../core/src/notes/split.ts'
import { NoteLinksService } from '../../core/src/notes/links.ts'
import { UndoCoordinator } from '../../core/src/notes/undo.ts'
import { NoteHistoryService } from '../../core/src/notes/history.ts'

export function createNoteServices(deps: ExtraWiringDeps & { items?: ItemService }): ExtraServices {
  const templates = new NoteTemplateStore(deps.userDataDir, () => deps.clock.nowMs(), {
    getFlag: () => deps.db.get<{ v: string }>('SELECT v FROM meta WHERE k=?', 'note_templates_seeded')?.v === '1',
    setFlag: () => deps.db.tx(() => { deps.db.run('INSERT OR REPLACE INTO meta(k,v) VALUES (?,?)', 'note_templates_seeded', '1') }),
  })
  try { templates.ensureSeeded() }
  catch (error) { console.error('笔记模板初始化失败：', error) }
  const notes = new NoteService({ db: deps.db, clock: deps.clock, newId: deps.newId, templates })
  const operations = deps.items ? { db: deps.db, clock: deps.clock, newId: deps.newId, items: deps.items, notes } : null
  const noteUndo = operations ? new UndoCoordinator(operations) : null
  const extensions = operations && noteUndo ? { noteSplit: new NoteSplitService(operations), noteLinks: new NoteLinksService(operations),
    noteUndo, noteHistory: new NoteHistoryService({ ...operations, undo: noteUndo }) } : {}
  let started = false
  const purge = () => {
    try { if (notes.purgeDue(deps.clock.nowMs()).purged) deps.notifyChanged() }
    catch (error) { console.error('笔记回收站清理失败：', error) }
  }
  return {
    services: { notes, ...extensions, noteTemplates: templates, openNoteTemplatesFolder: () => deps.openPath(templates.root) },
    revision: () => notes.revision,
    start() {
      if (started) return
      started = true
      try { if (notes.deferOverdue().deferred) deps.notifyChanged() }
      catch (error) { console.error('笔记回收站延后检查失败：', error) }
      setTimeout(() => { purge(); setInterval(purge, 6 * 60 * 60 * 1000).unref() }, 60 * 1000).unref()
    },
  }
}
