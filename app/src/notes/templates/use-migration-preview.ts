import { useEffect, useMemo, useRef, useState } from 'react'
import type { AppClient } from '@core/client.ts'
import type { MigrationNote, TemplateNotesPage } from './rpc-views'
import type { NoteTemplateDefinition } from '@core/notes/template-types.ts'
import { buildFieldView } from '@core/notes/props.ts'
import { changedValueFields } from './template-form'
import { rpcErrorText } from '../../lib/errors'

export async function loadTemplateNotes(client: AppClient, templateId: string): Promise<MigrationNote[]> {
  const notes: MigrationNote[] = [], cursors = new Set<string>()
  let cursor: string | undefined
  do {
    const page = await client.request<TemplateNotesPage>('notes.list', { templateId, limit: 100, ...(cursor ? { cursor } : {}) })
    // summaries 不含 props；按页读取详情，避免一口气发出所有请求。
    for (let start = 0; start < page.notes.length; start += 8) {
      notes.push(...await Promise.all(page.notes.slice(start, start + 8).map(note => client.request<MigrationNote>('notes.get', { id: note.id }))))
    }
    cursor = page.nextCursor ?? undefined
    if (cursor && cursors.has(cursor)) throw new Error('笔记分页游标重复')
    if (cursor) cursors.add(cursor)
  } while (cursor)
  return [...new Map(notes.map(note => [note.id, note])).values()]
}

export function useMigrationPreview(client: AppClient, before: NoteTemplateDefinition, after: NoteTemplateDefinition) {
  const changed = useMemo(() => changedValueFields(before, after), [before, after])
  const signature = JSON.stringify(changed)
  const cache = useRef<{ before: NoteTemplateDefinition; promise: Promise<MigrationNote[]> } | null>(null)
  const [retry, setRetry] = useState(0)
  const [loaded, setLoaded] = useState<{ before: NoteTemplateDefinition; signature: string; notes?: MigrationNote[]; error?: string } | null>(null)
  useEffect(() => {
    if (!changed.length) return
    let active = true
    if (cache.current?.before !== before) cache.current = { before, promise: loadTemplateNotes(client, before.id) }
    const pending = cache.current
    void pending.promise.then(notes => { if (active) setLoaded({ before, signature, notes }) }).catch(e => {
      if (cache.current === pending) cache.current = null
      if (active) setLoaded({ before, signature, error: rpcErrorText(e, '改类型预览未能完成，请重试。') })
    })
    return () => { active = false }
    // signature 包含完整变更定义，忽略请求已过期的结果。
  }, [client, before, changed.length, signature, retry])
  const preview = useMemo(() => {
    const keys = new Set(changed.map(f => f.key))
    const notes = loaded?.before === before && loaded.signature === signature ? loaded.notes : undefined
    if (!notes) return null
    const mismatches = notes.filter(note => buildFieldView(after, before, note.props).fields.some(f => keys.has(f.key) && f.state === 'type_mismatch'))
    return { total: notes.length, count: mismatches.length, titles: mismatches.slice(0, 10).map(note => ({ id: note.id, title: note.title || '未命名笔记' })) }
  }, [loaded, signature, changed, before, after])
  const current = loaded?.before === before && loaded.signature === signature
  return { changed, preview, loading: changed.length > 0 && !current, error: current ? loaded.error : undefined,
    reload: () => { cache.current = null; setLoaded(null); setRetry(n => n + 1) } }
}
