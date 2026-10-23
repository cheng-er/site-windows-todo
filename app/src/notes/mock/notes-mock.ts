/* In-memory browser preview; factory isolates each test fixture. No filesystem access. */
import { parse } from 'yaml'
import { BUILTIN_NOTE_TEMPLATES } from '@core/notes/builtin/index.ts'
import { evaluateDefaults, renderTitleHint } from '@core/notes/template-values.ts'
import { noteExcerpt } from '@core/notes/markdown.ts'
import { applyPropsPatch, buildFieldView } from '@core/notes/props.ts'
import type { NoteDetail, NoteListParams, NotePatch } from '@core/notes/note-types.ts'
import type { NoteTemplateDefinition, NoteTemplateEntry } from '@core/notes/template-types.ts'
import { ClientError } from '@core/client.ts'
import { today } from '../../lib/date'
import type { MockNoteHandler, MockNoteStore } from './index'

function createMockTemplates(): NoteTemplateEntry[] {
  const entries: NoteTemplateEntry[] = BUILTIN_NOTE_TEMPLATES.map((t, i) => {
  const [, header, body] = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(t.text)!
  const raw = parse(header) as NoteTemplateDefinition
  const definition: NoteTemplateDefinition = { ...raw, icon: ['👥', '💭', '📖'][i], title: raw.title ?? null,
    fields: raw.fields.map(f => ({ ...f, options: f.options ?? [], default: f.default ?? null })),
    system: { domain: raw.system.domain ?? { show: false, default: null }, project: raw.system.project ?? { show: false }, related: raw.system.related ?? { show: false } } }
  if (t.id === 'meeting') definition.list = [...definition.list, '$project']
  return { id: t.id, file: t.file, text: t.text, body, fileHash: `mock-${t.id}`, defHash: `mock-${t.id}`, status: 'ok', definition, diagnostics: [] }
})
entries.push({ id: 'experiment', file: '试验记录.md', text: '', body: '', fileHash: 'broken', defHash: null, status: 'unavailable', definition: null,
  diagnostics: [{ level: 'error', code: 'bad_field_type', message: '第 8 行：字段类型无效', file: '试验记录.md', line: 8 }] })
  return entries
}
export const mockNoteTemplates = /* @__PURE__ */ createMockTemplates()

export type NotesMock = MockNoteHandler & { readonly store: MockNoteStore }

export function createNotesMock(): NotesMock {
  const entries = structuredClone(mockNoteTemplates), notes = new Map<string, NoteDetail>()
  let seq = 0
  const template = (id: string) => entries.find(t => t.id === id)
  const get = (id: string): NoteDetail => {
    const n = notes.get(id)
    if (!n) throw new ClientError('NOT_FOUND', '笔记不存在')
    return structuredClone(n)
  }
  const create = (p: { templateId: string } & NotePatch) => {
    const entry = template(p.templateId)
    if (entry?.status !== 'ok' || !entry.definition) throw new ClientError('BAD_FIELD', '模板不可用')
    const d = entry.definition, now = Date.now(), businessDate = p.businessDate ?? today(), props = { ...evaluateDefaults(d, now), ...p.props }
    const note: NoteDetail = { id: `note-preview-${++seq}`, templateId: d.id, templateStatus: 'ok', title: p.title ?? renderTitleHint(d, props, businessDate) ?? '', body: p.body ?? entry.body,
      props, fields: d.fields.map(f => ({ ...f, state: 'ok' })), defHash: entry.defHash!, links: [], trashed: false,
      domain: p.domain ?? d.system.domain.default ?? 'work', projectId: p.projectId ?? null, businessDate, createdAtMs: now, updatedAtMs: now, revision: 1, listValues: [], excerpt: '' }
    notes.set(note.id, note); return note
  }
  create({ templateId: 'meeting', title: '10-17 监理例会', projectId: 'project-preview-1', props: { place: '项目部会议室', attendees: ['张工', '李监理', '王经理'] },
    body: '## 议题\n1. 幕墙深化图第二版进度\n2. 塔吊附着处安全网破损整改\n\n## 结论\n- 幕墙单位承诺下周一交第二版，逾期按合同发函\n- 安全网今天下班前修复，监理明早复查\n\n## 待办\n- [ ] 周一核收幕墙深化图第二版 @张工\n- [x] 通知架子班组修复安全网\n- [ ] 安排下周三混凝土浇筑旁站' })
  create({ templateId: 'meeting', title: '幕墙深化图协调会', projectId: 'project-preview-2', props: { place: '线上', attendees: ['赵工', '孙工'] } })
  create({ templateId: 'meeting', title: '安全生产周例会', businessDate: '2026-10-10', projectId: 'project-preview-1' })
  create({ templateId: 'reading', title: '建筑施工手册 · 模板工程', props: { book: '建筑施工手册（第5版）', chapter: '模板工程', progress: 42 }, body: '## 摘录\n支撑体系需要整体验算。\n\n## 想法\n把这次学习用到现场检查。' })
  create({ templateId: 'journal', title: '现场要留痕', body: '口头通知等于没通知，现场的事一定要拍照、发群、留痕。', props: { mood: 'calm', tags: ['现场', '方法'] } })
  create({ templateId: 'journal', title: '正式函比催促更有效', body: '和幕墙单位打交道，催三次不如发一次正式函。', props: { tags: ['合同'] } })
  create({ templateId: 'journal', title: '把思路写下来', businessDate: '2026-10-15', body: '写下来之后，下一步反而更清楚了。', props: { mood: 'happy', tags: ['学习'] } })
  const deleted = create({ templateId: 'meeting', title: '10-03 临时碰头会' })
  deleted.trashed = true; deleted.trashedAtMs = Date.now() - 86400000; deleted.purgeAfterMs = Date.now() + 29 * 86400000
  const deferred = create({ templateId: 'journal', title: '今天有点累…' })
  deferred.trashed = true; deferred.trashedAtMs = Date.now() - 50 * 86400000; deferred.purgeAfterMs = Date.now() + 7 * 86400000
  const view = (note: NoteDetail): NoteDetail => {
    const entry = template(note.templateId)
    const listValues = (entry?.definition?.list ?? []).map(key => {
      const field = entry?.definition?.fields.find(f => f.key === key)
      const value = key === '$businessDate' ? note.businessDate : key === '$project' ? note.projectId : key === '$domain' ? note.domain : key === '$updated' ? note.updatedAtMs : note.props[key]
      return { key, label: field?.label ?? key, value }
    })
    return structuredClone({ ...note, excerpt: noteExcerpt(note.body), listValues })
  }
  const filter = (p: NoteListParams) => [...notes.values()].filter(n => !n.trashed && (!p.templateId || n.templateId === p.templateId) && (!p.projectId || (p.projectId === 'none' ? n.projectId === null : n.projectId === p.projectId)) && (!p.domain || n.domain === p.domain) && (!p.from || n.businessDate >= p.from) && (!p.to || n.businessDate <= p.to))
  /* 共享读写面：拆出模拟通过它读写同一份笔记；每次修改只递增一次 revision。
   * getNote 返回副本，updateNote 的 mutate 拿到的是内存里的那一篇。 */
  const store: MockNoteStore = {
    getNote: id => get(id),
    updateNote: (id, mutate) => {
      const note = notes.get(id)
      if (!note) throw new ClientError('NOT_FOUND', '笔记不存在')
      mutate(note)
      note.revision++; note.updatedAtMs = Date.now(); notes.set(id, note)
      return structuredClone(note)
    },
    listNotes: () => [...notes.values()].map(n => structuredClone(n)),
  }
  const handler: NotesMock = Object.assign((method: string, params: unknown, ctx: Parameters<MockNoteHandler>[2]): ReturnType<MockNoteHandler> => {
    if (!method.startsWith('notes.') && !method.startsWith('noteTemplates.')) return { handled: false }
    const p = (params ?? {}) as NoteListParams & { id: string; text: string; patch: NotePatch; expectedRevision: number; templateId: string }
    let result: unknown
    switch (method) {
      case 'noteTemplates.list': result = structuredClone(entries); break
      case 'noteTemplates.get': result = structuredClone(template(p.id) ?? null); break
      case 'noteTemplates.openFolder': result = null; break
      case 'notes.list':
      case 'notes.search': {
        const search = method === 'notes.search' ? (p.text ?? '').trim().toLowerCase() : ''
        const matches = (n: NoteDetail) => [n.title, n.body, ...Object.values(n.props).flat().map(String)].some(v => v.toLowerCase().includes(search))
        const all = filter(p).filter(n => !search || matches(n)).sort((a, b) => (search ? Number(b.title.toLowerCase().includes(search)) - Number(a.title.toLowerCase().includes(search)) : 0) || (p.sort === 'businessDate' ? b.businessDate.localeCompare(a.businessDate) : 0) || b.updatedAtMs - a.updatedAtMs || b.id.localeCompare(a.id))
        const offset = Number(p.cursor ?? 0), limit = Math.min(100, p.limit ?? 50), page = all.slice(offset, offset + limit)
        result = { notes: page.map(view), nextCursor: offset + limit < all.length ? String(offset + limit) : null,
          ...(method === 'notes.search' ? { hits: Object.fromEntries(page.map(n => [n.id, { field: n.title.toLowerCase().includes(search) ? 'title' : 'body', snippet: noteExcerpt(n.body) }])) } : {}) }
        break
      }
      case 'notes.today': result = filter({}).filter(n => n.businessDate === today() || n.updatedAtMs >= new Date(`${today()}T00:00:00`).getTime()).slice(0, 20).map(view); break
      case 'notes.get': result = view(get(p.id)); break
      case 'notes.create': { const n = create(p as unknown as { templateId: string } & NotePatch); result = { note: view(n) }; ctx.bump(); break }
      case 'notes.update':
      case 'notes.switchTemplate':
      case 'notes.trash': {
        const n = get(p.id)
        if (p.expectedRevision !== n.revision) { result = { conflict: { latest: view(n) } }; break }
        if (n.trashed) throw new ClientError('BAD_FIELD', '请先恢复笔记')
        if (method === 'notes.update') {
          const def = template(n.templateId)!.definition!, patch = p.patch
          const props = patch.props ? applyPropsPatch(def.fields, n.fields.map(f => ({ ...f, options: f.options ?? [], default: null })), n.props, patch.props, { allowDiscard: true }) : n.props
          Object.assign(n, { ...patch, props })
        } else if (method === 'notes.switchTemplate') {
          const entry = template(p.templateId)
          if (entry?.status !== 'ok' || !entry.definition) throw new ClientError('BAD_FIELD', '模板不可用')
          n.templateId = p.templateId; n.fields = buildFieldView(entry.definition, { fields: n.fields.map(f => ({ ...f, options: f.options ?? [], default: null })) }, n.props).fields
        } else { n.trashed = true; n.trashedAtMs = Date.now(); n.purgeAfterMs = Date.now() + 30 * 86400000 }
        n.revision++; n.updatedAtMs = Date.now(); notes.set(n.id, n); result = { note: view(n) }; ctx.bump(); break
      }
      case 'notes.restore': { const n = get(p.id); n.trashed = false; delete n.trashedAtMs; delete n.purgeAfterMs; n.revision++; notes.set(n.id, n); result = { note: view(n) }; ctx.bump(); break }
      case 'notes.trashList': result = [...notes.values()].filter(n => n.trashed).map(n => ({ ...view(n), remainingDays: Math.max(0, Math.ceil((n.purgeAfterMs! - Date.now()) / 86400000)), deferred: n.id === deferred.id })); break
      default: throw new ClientError('NOT_FOUND', `模拟未实现：${method}`)
    }
    return { handled: true, result }
  }, { store })
  return handler
}
export const notesMock: NotesMock = createNotesMock()
