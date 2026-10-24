import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { makeHarness } from '../helpers.ts'
import { createNoteServices } from '../../../main/src/note-wiring.ts'
import { createProjectServices } from '../../../main/src/project-wiring.ts'

export function noteHarness(t: TestContext) {
  const h = makeHarness(), dir = mkdtempSync(join(tmpdir(), 'agent-notes-'))
  t.after(() => { h.db.close(); rmSync(dir, { recursive: true, force: true }) })
  return { ...h, dir, ...attachNoteServices(h, dir) }
}

export function attachNoteServices(h: ReturnType<typeof makeHarness>, dir: string) {
  let n = 0
  const deps = { db: h.db, clock: h.clock, userDataDir: dir, newId: (prefix: string) => `${prefix}_${++n}`,
    openPath: async () => {}, notifyChanged: () => {} }
  const services = { ...createProjectServices(deps).services, ...createNoteServices({ ...deps, items: h.svc }).services }
  return { notes: services.notes!, noteTemplates: services.noteTemplates!, projects: services.projects!,
    noteSplit: services.noteSplit!, noteLinks: services.noteLinks!, noteUndo: services.noteUndo! }
}

/** 撤销拒绝必须保留业务、审计、同步状态和内存版本。 */
export function noteUndoState(h: ReturnType<typeof makeHarness> & Pick<ReturnType<typeof attachNoteServices>, 'notes' | 'projects'>) {
  return {
    tables: Object.fromEntries(['items', 'notes', 'note_links', 'note_edit_log', 'edit_log', 'op_batches',
      'request_keys', 'meta', 'timeline', 'item_projects', 'mobile_tombstones', 'sync_outbox']
      .map(table => [table, h.db.all(`SELECT * FROM ${table} ORDER BY rowid`)])),
    revisions: [h.svc.revision, h.notes.revision, h.projects.revision],
  }
}

export const forbiddenNoteMethods = [
  'notes.delete', 'notes.remove', 'notes.trash', 'notes.trashList', 'notes.restore', 'notes.purge', 'notes.purgeDue',
  'notes.undo', 'notes.undoBatch', 'undo.preview', 'undo.run', 'notes.switchTemplate', 'notes.props.$discard',
  'notes.links.remove', 'noteTemplates.save', 'noteTemplates.write', 'noteTemplates.duplicate', 'noteTemplates.restoreBuiltin',
  'noteTemplates.openFolder', 'projects.create', 'projects.rename', 'projects.archive', 'projects.unarchive', 'projects.remove', 'projects.delete',
]
