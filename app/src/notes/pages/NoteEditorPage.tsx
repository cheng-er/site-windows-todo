import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { AppClient } from '@core/client.ts'
import type { NoteConflictResult, NoteDetail } from '@core/notes/note-types.ts'
import type { NoteTemplateEntry } from '@core/notes/template-types.ts'
import { evaluateDefaults, renderTitleHint } from '@core/notes/template-values.ts'
import { MarkdownEditor, type MarkdownEditorHandle } from '../editor/MarkdownEditor'
import { NotePreview } from '../preview/NotePreview'
import { NoteLinksRail, NoteSplitAction } from '../split'
import { useNoteTaskStates } from '../split/task-states'
import { NOTES_KEY, invalidateNotes, useNoteTemplates } from '../queries'
import { NoteSession } from './note-session'
import { NoteFields } from './NoteFields'
import { NoteNewMenu } from './NoteNewMenu'
import { TbSlot } from '../../components/TbSlot'
import { Popover } from '../../components/Popover'
import { useModalFocus } from '../../lib/modal-focus'
import { projectLabel, useProjectsData } from '../../projects/queries'
import { noteFieldValue } from '../field-value'
import { pushEscape } from '../../lib/esc-stack'
import { today } from '../../lib/date'
import type { ToastFn } from '../../lib/toast'

function freshNote(entry: NoteTemplateEntry): NoteDetail {
  const d = entry.definition!, at = Date.now(), props = evaluateDefaults(d, at)
  return { id: `new:${d.id}`, templateId: d.id, templateStatus: 'ok', title: renderTitleHint(d, props, today()) ?? '',
    body: entry.body, props, fields: d.fields.map(f => ({ ...f, state: 'ok' })), defHash: entry.defHash ?? '', links: [], trashed: false,
    domain: d.system.domain.default ?? 'work', projectId: null, businessDate: today(), revision: 0,
    excerpt: '', listValues: [], createdAtMs: at, updatedAtMs: at }
}
export function NoteEditorPage({ client, id, newTemplate, onBack, onNew, toast, onOpenItem }: {
  /** 右栏点拆出的待办 / 相关事项时打开事项详情。 */
  onOpenItem?(id: string): void
  client: AppClient; id?: string; newTemplate?: string; onBack(): void; onNew(id: string): void; toast: ToastFn
}) {
  const templates = useNoteTemplates(client)
  const detail = useQuery({ queryKey: [...NOTES_KEY, 'detail', id], queryFn: () => client.request<NoteDetail>('notes.get', { id }), enabled: !!id, refetchOnMount: 'always' })
  const entry = templates.data?.find(e => e.id === newTemplate)
  if (id && detail.isError) return <p className="notes-empty" role="alert">笔记载入失败 <button type="button" onClick={() => void detail.refetch()}>重试</button><button type="button" onClick={onBack}>返回</button></p>
  if (newTemplate && templates.isError) return <p className="notes-empty" role="alert">模板载入失败 <button type="button" onClick={() => void templates.refetch()}>重试</button></p>
  if (id ? !detail.data || !detail.isFetchedAfterMount : templates.isPending) return <p className="notes-empty" role="status">正在打开笔记…</p>
  if (newTemplate && (!entry?.definition || entry.status !== 'ok')) return <p className="notes-empty" role="alert">模板不可用，不能新建。<button type="button" onClick={onBack}>返回</button></p>
  return <NoteEditorSession client={client} initial={detail.data ?? freshNote(entry!)} newTemplate={newTemplate} templates={templates.data ?? []} onBack={onBack} onNew={onNew} toast={toast} onOpenItem={onOpenItem} />
}

export function NoteEditorSession({ client, initial, newTemplate, templates, onBack, onNew, toast, onOpenItem }: {
  client: AppClient; initial: NoteDetail; newTemplate?: string; templates: NoteTemplateEntry[]; onBack(): void; onNew(id: string): void; toast: ToastFn; onOpenItem?(id: string): void
}) {
  const qc = useQueryClient()
  const projects = useProjectsData()
  const changed = (membership = true) => { void invalidateNotes(qc, membership); void qc.invalidateQueries({ queryKey: ['projects'] }) }
  const [session] = useState(() => new NoteSession(client, initial, changed, newTemplate))
  const snap = useSyncExternalStore(session.subscribe, session.getSnapshot)
  const note = snap.note
  const editor = useRef<MarkdownEditorHandle>(null)
  const [mode, setMode] = useState<'edit' | 'both' | 'preview'>(() => window.innerWidth < 1200 ? 'edit' : 'both')
  const [rail, setRail] = useState(() => window.innerWidth >= 1200)
  const [menu, setMenu] = useState<HTMLButtonElement | null>(null), [switching, setSwitching] = useState(false), [comparing, setComparing] = useState(false), [busy, setBusy] = useState(false)
  const entry = templates.find(e => e.id === note.templateId)
  const taskStates = useNoteTaskStates(note.id.startsWith('new:') ? null : note.id)
  const compositionCount = useRef(0)
  const wasNarrow = useRef(window.innerWidth < 1200)
  useLayoutEffect(() => () => { void session.leave(editor.current?.getText()) }, [session])
  useEffect(() => {
    const resize = () => { const narrow = window.innerWidth < 1200; if (narrow && !wasNarrow.current) { setMode('edit'); setRail(false) } wasNarrow.current = narrow }
    const save = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (!e.isComposing && !editor.current?.isComposing()) void session.flush() } }
    const unload = () => { void session.leave(editor.current?.getText()) }
    window.addEventListener('resize', resize); window.addEventListener('keydown', save); window.addEventListener('beforeunload', unload); window.addEventListener('pagehide', unload)
    return () => { window.removeEventListener('resize', resize); window.removeEventListener('keydown', save); window.removeEventListener('beforeunload', unload); window.removeEventListener('pagehide', unload) }
  }, [session])
  useEffect(() => {
    // External changes update a clean editor. A dirty editor keeps its revision and lets the service arbitrate.
    if (initial.revision > note.revision && !snap.dirty && initial.id === note.id) session.adopt(initial)
  }, [initial, note.revision, note.id, snap.dirty, session])
  const reload = async () => {
    if (!await session.flush()) return
    const latest = await client.request<NoteDetail>('notes.get', { id: note.id })
    session.adopt(latest)
    changed(false)
  }
  const trash = async () => {
    setMenu(null); setBusy(true)
    try {
      if (!await session.flush()) return
      const current = session.getSnapshot().note
      const result = await client.mutate<NoteConflictResult>('notes.trash', { id: current.id, expectedRevision: current.revision })
      if ('conflict' in result) { session.conflict(result.conflict.latest); return }
      session.adopt(result.note); changed()
      toast('已移到回收站', { undo: () => { void client.mutate<{ note: NoteDetail }>('notes.restore', { id: current.id }).then(r => { session.adopt(r.note); changed(); toast('笔记已恢复') }).catch(() => toast('恢复失败，请在回收站重试', { tone: 'error' })) } })
      if (session.getSnapshot().dirty) toast('等待期间的新输入已保留为草稿，恢复笔记后可继续保存。')
      else onBack()
    } catch (e) { toast(e instanceof Error ? e.message : '移到回收站失败', { tone: 'error' }) }
    finally { setBusy(false) }
  }
  const switchTemplate = async (templateId: string) => {
    setBusy(true)
    try {
      if (!await session.flush()) return
      const current = session.getSnapshot().note
      const result = await client.mutate<NoteConflictResult>('notes.switchTemplate', { id: current.id, templateId, expectedRevision: current.revision })
      if ('conflict' in result) session.conflict(result.conflict.latest)
      else { session.adopt(result.note); changed(); setSwitching(false) }
    } catch (e) { toast(e instanceof Error ? e.message : '切换模板失败', { tone: 'error' }) }
    finally { setBusy(false) }
  }
  const stateLabel = { saved: snap.dirty ? '待保存' : note.id.startsWith('new:') ? '草稿 · 输入后自动保存' : '已保存', saving: note.templateStatus === 'unavailable' || note.templateStatus === 'missing' ? '模板不可用 · 保存中…' : '保存中…', failed: '保存失败', conflict: '有冲突', unavailable: `模板不可用${snap.dirty ? ' · 待保存' : ' · 已保存'}` }[snap.state]
  return <section className="notes-page notes-editor-page" aria-label="笔记编辑器"
    onKeyDown={e => { if (e.key === 'Escape' && !e.nativeEvent.isComposing && !compositionCount.current && e.target instanceof HTMLInputElement) { e.stopPropagation(); onBack() } }}
    onCompositionStartCapture={() => { compositionCount.current++; session.setComposing(true) }}
    onCompositionEndCapture={() => { compositionCount.current = Math.max(0, compositionCount.current - 1); session.setComposing(false) }}>
    <TbSlot><button type="button" className="notes-button" onClick={onBack}>‹ 返回</button><h1 className="tb-title">{entry?.definition?.icon} {entry?.definition?.name ?? note.templateId}</h1><span className="grow" /><NoteNewMenu client={client} onNew={onNew} /><button type="button" className="notes-button" aria-label={rail ? '收起右栏' : '展开右栏'} aria-expanded={rail} onClick={() => setRail(v => !v)}>◫</button><button type="button" className="notes-button" aria-label="笔记更多操作" aria-haspopup="menu" onClick={e => setMenu(e.currentTarget)}>⋯</button></TbSlot>
    {menu && <Popover anchor={menu} width={240} alignEnd className="notes-new-pop" onClose={() => setMenu(null)}><div role="menu" aria-label="笔记操作"><button type="button" role="menuitem" disabled={busy || note.trashed || note.id.startsWith('new:')} onClick={() => void trash()}>移到回收站</button><button type="button" role="menuitem" disabled={busy || note.trashed || note.id.startsWith('new:')} onClick={() => { setMenu(null); setSwitching(true) }}>切换模板</button></div></Popover>}
    {switching && <NoteDialog title="切换模板" onClose={() => setSwitching(false)}><p>正文和全部字段保留；新模板里没有的字段将作为旧字段显示。</p>{templates.map(e => <button type="button" key={e.id ?? e.file} disabled={busy || e.status !== 'ok' || e.id === note.templateId} onClick={() => { if (e.id) void switchTemplate(e.id) }}>{e.definition?.name ?? e.id ?? e.file}</button>)}</NoteDialog>}
    {comparing && snap.latest && <NoteDialog title="对比两版" onClose={() => setComparing(false)}><div className="notes-compare">{[{ name: '我的版本', note }, { name: '最新版本', note: snap.latest }].map(v => <section key={v.name}><h3>{v.name} · 第 {v.note.revision} 版</h3><h4>{v.note.title}</h4><dl className="notes-compare-fields"><dt>工程</dt><dd>{projectLabel(projects?.projects ?? [], v.note.projectId)}</dd><dt>归属</dt><dd>{v.note.domain === 'work' ? '工程' : '日常'}</dd><dt>日期</dt><dd>{v.note.businessDate}</dd>{v.note.fields.map(f => <div key={f.key}><dt>{f.label}</dt><dd>{noteFieldValue(v.note.props[f.key], { ...f, options: f.options ?? [] })}</dd></div>)}</dl><pre>{v.note.body}</pre></section>)}</div></NoteDialog>}
    <div className={`notes-editor-layout${rail ? ' with-rail' : ''}`}><div className="notes-editor-main">
      {note.trashed && <p className="notes-banner">在回收站 · 此笔记只读，请先恢复。<button type="button" disabled={busy} onClick={() => { setBusy(true); void client.mutate<{ note: NoteDetail }>('notes.restore', { id: note.id }).then(r => { session.adopt(r.note); changed() }).catch(() => toast('恢复失败，请重试', { tone: 'error' })).finally(() => setBusy(false)) }}>恢复笔记</button></p>}
      {snap.recovery && <p className="notes-banner">发现未保存的本机草稿。<button type="button" disabled={note.trashed} onClick={() => session.recover()}>恢复草稿</button><button type="button" onClick={() => session.dismissRecovery()}>丢弃草稿</button></p>}
      {note.templateStatus !== 'ok' && <p className="notes-banner">{note.templateStatus === 'updated' ? '模板已更新；保存时会采纳兼容的字段定义。' : note.templateStatus === 'missing' ? '模板已缺失；按保存的字段定义编辑，正文照常可写。' : '当前模板不可用；按保存的字段定义编辑，正文照常可写。'}</p>}
      {note.fields.some(f => f.state === 'type_mismatch') && <p className="notes-banner">有 {note.fields.filter(f => f.state === 'type_mismatch').length} 个字段与模板不符，原值只读保留。请到模板编辑器处理迁移。</p>}
      {snap.state === 'conflict' && <div className="notes-banner notes-error" role="alert"><b>这篇笔记在你编辑时被改过，你的改动还在编辑器里。</b><div><button type="button" onClick={() => setComparing(true)}>对比两版</button><button type="button" onClick={() => { setComparing(false); session.discard() }}>放弃我的改动</button><button type="button" onClick={() => { setComparing(false); void session.overwrite() }}>用我的版本覆盖</button></div></div>}
      <div className="notes-crumb">{entry?.definition?.name ?? note.templateId} › {note.businessDate} <span role="status" aria-label="保存状态" data-state={snap.state}>{stateLabel}</span>{snap.state === 'failed' && <button type="button" onClick={() => void session.flush()}>重试保存</button>}</div>
      {snap.error && <p className="notes-error" role="alert">{snap.error}</p>}
      <input className="notes-title" aria-label="笔记标题" placeholder="写个标题" maxLength={200} value={note.title} readOnly={note.trashed} onChange={e => session.edit({ title: e.target.value })} />
      <NoteFields note={note} definition={entry?.definition} onChange={patch => session.edit(patch)} />
      <div className="notes-editor-toolbar"><div className="segment" role="group" aria-label="编辑模式">{(['edit', 'both', 'preview'] as const).map((m, i) => <button type="button" key={m} aria-pressed={mode === m} onClick={() => setMode(m)}>{['编辑', '编辑 + 预览', '预览'][i]}</button>)}</div><span className="grow" />{entry?.status === 'ok' && entry.definition?.actions.includes('split_tasks') && !note.id.startsWith('new:') && <NoteSplitAction noteId={note.id} revision={note.revision} disabled={note.trashed || snap.dirty || busy} onCommitted={() => { void reload().catch(() => toast('笔记重载失败，请重新打开', { tone: 'error' })) }} />}</div>
      <div className={`notes-panes mode-${mode}`}>
        {mode !== 'preview' && <MarkdownEditor ref={editor} docId={session.docId} initialText={note.body} resetKey={snap.resetKey} readOnly={note.trashed} taskBadges={taskStates}
          onComposingChange={v => session.setComposing(v)} onChange={body => session.edit({ body })} onSave={() => { void session.flush() }} onEscape={onBack} />}
        {mode !== 'edit' && <NotePreview body={note.body} ctx={{ taskState: block => taskStates[block] ?? null }} onOpenLink={url => { window.open(url, '_blank', 'noopener') }} />}
      </div>
    </div>{rail && !note.id.startsWith('new:') && <aside className="notes-links-rail" aria-label="笔记关联"><NoteLinksRail noteId={note.id} onOpenItem={onOpenItem} onChanged={() => { void reload().catch(() => toast('笔记重载失败，请重新打开', { tone: 'error' })) }} /></aside>}</div>
  </section>
}

function NoteDialog({ title, onClose, children }: { title: string; onClose(): void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useModalFocus(ref)
  useEffect(() => pushEscape(onClose), [onClose])
  return <div className="notes-dialog-backdrop" onClick={onClose}><div ref={ref} className="notes-dialog" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onClick={e => e.stopPropagation()}><header><h2>{title}</h2><button type="button" aria-label="关闭" onClick={onClose}>×</button></header>{children}</div></div>
}
