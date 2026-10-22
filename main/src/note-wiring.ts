/* W2-笔记服务：在这里创建服务并返回；main.ts 不需要改。 */
import type { ExtraServices, ExtraWiringDeps } from './extra-wiring.ts'
import { NoteTemplateStore } from '../../core/src/notes/template-store.ts'
import { NoteService } from '../../core/src/notes/note-service.ts'

export function createNoteServices(deps: ExtraWiringDeps): ExtraServices {
  const templates = new NoteTemplateStore(deps.userDataDir, () => deps.clock.nowMs(), {
    getFlag: () => deps.db.get<{ v: string }>('SELECT v FROM meta WHERE k=?', 'note_templates_seeded')?.v === '1',
    setFlag: () => deps.db.tx(() => { deps.db.run('INSERT OR REPLACE INTO meta(k,v) VALUES (?,?)', 'note_templates_seeded', '1') }),
  })
  try { templates.ensureSeeded() }
  catch (error) { console.error('笔记模板初始化失败：', error) }
  const notes = new NoteService({ db: deps.db, clock: deps.clock, newId: deps.newId, templates })
  let started = false
  const purge = () => {
    try { if (notes.purgeDue(deps.clock.nowMs()).purged) deps.notifyChanged() }
    catch (error) { console.error('笔记回收站清理失败：', error) }
  }
  return {
    services: { notes, noteTemplates: templates, openNoteTemplatesFolder: () => deps.openPath(templates.root) },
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
