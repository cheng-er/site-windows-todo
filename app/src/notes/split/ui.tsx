import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { AppClient } from '@core/client.ts'
import type { Item, SearchResult } from '@core/types.ts'
import type { NoteSearchResultView } from '@core/notes/note-types.ts'
import type { Project } from '@core/project-types.ts'
import type { ItemNoteRelations, NoteHistoryEntry, NoteRef, NoteRelations, SplitCandidate, SplitPreview, SplitResult, SplitRow, UndoPlan, UndoResult } from '@core/notes/split-types.ts'
import { fieldLabel, reasonLabel } from '@core/notes/undo-labels.ts'
import { useModalFocus } from '../../lib/modal-focus'
import { pushEscape } from '../../lib/esc-stack'
import { openNote } from '../nav'
import { useLive, useSplitClient } from './client'
import './split.css'

const message = (e: unknown) => e instanceof Error ? e.message : String(e)
function ErrorBox({ error, retry, polite }: { error?: Error | string; retry?(): void; polite?: boolean }) {
  return error ? <div className="ns-error" role={polite ? undefined : 'alert'} aria-live={polite ? 'polite' : undefined}>{typeof error === 'string' ? error : error.message} {retry && <button onClick={retry}>重试</button>}</div> : null
}
function Modal({ title, onClose, children, restoreTarget }: { restoreTarget?: HTMLElement | null; title: string; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useModalFocus(ref, undefined, restoreTarget)
  useEffect(() => pushEscape(onClose), [onClose])
  return createPortal(<div className="ns-mask"><div ref={ref} className="ns-dialog" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
    <header><h3>{title}</h3><button aria-label="关闭" onClick={onClose}>×</button></header>{children}</div></div>, document.body)
}
function UndoButton({ client, batchId, onChanged, onOpenChange }: { client: AppClient; batchId: string; onChanged?(): void; onOpenChange?(open: boolean): void }) {
  const [plan, setPlanState] = useState<UndoPlan | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [opener, setOpener] = useState<HTMLElement | null>(null)
  const setPlan = (next: UndoPlan | null) => { setPlanState(next); onOpenChange?.(next !== null) }
  const preview = async () => {
    setBusy(true); setError('')
    try { setPlan(await client.request<UndoPlan>('undo.preview', { batchId })) } catch (e) { setError(message(e)) } finally { setBusy(false) }
  }
  const run = async () => {
    setBusy(true)
    try { const result = await client.mutate<UndoResult>('undo.run', { batchId }); setPlan(null); if (result.undone > 0 || result.alreadyUndone) onChanged?.(); client.invalidate(); if (result.alreadyUndone) setError('这个批次已经撤销'); else if (!result.undone) setError('当前没有可撤销的改动，已保留全部内容') }
    catch (e) { setError(message(e)) } finally { setBusy(false) }
  }
  return <><button disabled={busy} onClick={e => { setOpener(e.currentTarget); void preview() }}>撤销</button><ErrorBox error={error} />
    {plan && <Modal restoreTarget={opener} title="撤销这批改动" onClose={() => { if (!busy) setPlan(null) }}>
      <p>{plan.alreadyUndone ? '这个批次已经撤销。' : `可撤销 ${plan.count} 项改动。执行时会重新核对当前状态。`}</p>
      {!!plan.skipped.length && <><p>以下改动会保留：</p><ul className="ns-skips">{plan.skipped.map((s, i) => <li key={i}>{s.label || (s.entity === 'item' ? '事项' : s.entity === 'note' ? '笔记' : '关联')}{s.field ? ` · ${fieldLabel(s.field)}` : ''}：{reasonLabel(s.reason)}</li>)}</ul></>}
      <ErrorBox error={error} /><footer><button disabled={busy} onClick={() => setPlan(null)}>取消</button><button className="ns-primary" disabled={busy || !!plan.alreadyUndone || !plan.count} onClick={() => { void run() }}>确认撤销</button></footer>
    </Modal>}</>
}
type Draft = SplitRow & { selected: boolean; state: SplitCandidate['state'] }
const stateLabel = (c: SplitCandidate) => c.state === 'linked' ? `已关联待办 · ${c.taskState === 'done' ? '已完成' : '未处理'}`
  : c.state === 'checked_in_body' ? '正文已完成 · 默认不建（可勾上）' : c.state === 'orphan_marker' ? '原待办已删除' : c.state === 'duplicate' ? '重复的待办标记' : ''

type SplitActionProps = { noteId: string; revision: number; disabled?: boolean; onCommitted?(): void; client?: AppClient }
export function NoteSplitAction(props: SplitActionProps): ReactNode { return <SplitAction key={props.noteId} {...props} /> }
function SplitAction({ noteId, revision, disabled, onCommitted, client: override }: SplitActionProps): ReactNode {
  const client = useSplitClient(override), [open, setOpen] = useState(false), [preview, setPreview] = useState<SplitPreview | null>(null)
  const [rows, setRows] = useState<Draft[]>([]), [today, setToday] = useState(false), [error, setError] = useState(''), [conflict, setConflict] = useState(false)
  const [busy, setBusy] = useState(false), [result, setResult] = useState<Extract<SplitResult, { batchId: string }> | null>(null)
  const guard = useRef(false), retryRequest = useRef<{ body: string; key: string } | null>(null)
  const [undoOpen, setUndoOpen] = useState(false)
  const active = useRef(true), [opener, setOpener] = useState<HTMLElement | null>(null)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  useEffect(() => {
    // 撤销确认框开着时不自动关闭提示（确认框是提示的子元素，会被一起卸掉）；关上后重新计时。
    if (!result || undoOpen) return
    const timer = setTimeout(() => setResult(null), 9000)
    return () => clearTimeout(timer)
  }, [result, undoOpen])
  const projects = useLive<Project[]>(open ? client : null, 'projects.list', {})
  const load = async () => {
    if (!client || guard.current) return
    guard.current = true; setBusy(true); setError('')
    try {
      const p = await client.request<SplitPreview>('notes.split.preview', { noteId })
      if (!active.current) return
      setPreview(p); setRows(p.candidates.map(c => ({ line: c.line, ...c.suggested, selected: c.state === 'new' && !!c.suggested.text.trim(), state: c.state })))
      setToday(false); setConflict(false); retryRequest.current = null
    } catch (e) { setError(message(e)) } finally { guard.current = false; setBusy(false) }
  }
  const submit = async () => {
    if (!client || !preview || guard.current) return
    const payload = { noteId, expectedRevision: preview.revision, previewToken: preview.previewToken,
      rows: rows.filter(r => r.selected).map(({ selected: _selected, state: _state, ...row }) => row), addToToday: today }
    const body = JSON.stringify(payload)
    if (retryRequest.current?.body !== body) retryRequest.current = { body, key: crypto.randomUUID() }
    guard.current = true; setBusy(true); setError('')
    try {
      const r = await client.mutate<SplitResult>('notes.split.commit', { ...payload, requestKey: retryRequest.current.key })
      if (!active.current) return
      if ('conflict' in r) { setConflict(true); setError('正文或待办状态已变化，请重新预览后确认。'); return }
      setResult(r); setOpen(false); onCommitted?.(); client.invalidate()
    } catch (e) { setError(message(e)) } finally { guard.current = false; setBusy(false) }
  }
  if (!client) return null
  const selected = rows.filter(r => r.selected).length
  const emptySelected = rows.some(r => r.selected && !r.text.trim())
  return <div className="note-split ns"><button disabled={disabled || busy} onClick={e => { setOpener(e.currentTarget); setOpen(true); void load() }}>拆出待办…</button>
    {result && <div className="ns-toast" role="status">已建 {result.created.length} 条待办，并关联到这篇纪要
      <small>已关联待办 {result.created.length + result.existing.length} 条 · 正文已完成 · 未拆 {result.skipped.filter(s => s.reason === 'checked_in_body').length} 行 · 本次未选 {result.skipped.filter(s => s.reason === 'not_selected').length} 行</small>
      {!!result.created.length && <UndoButton client={client} batchId={result.batchId} onOpenChange={setUndoOpen} onChanged={() => { setResult(null); setUndoOpen(false); onCommitted?.() }} />}
      <button aria-label="关闭拆分提示" onClick={() => setResult(null)}>×</button></div>}
    {open && <Modal restoreTarget={opener} title="拆出待办" onClose={() => { if (!busy) setOpen(false) }}>
      <p>把勾选的行建成闪记待办，并与这篇纪要关联。建好后可以整批撤销。</p>
      <p className="ns-muted">基于第 {preview?.revision ?? revision} 版正文</p>
      {busy && !preview && <p role="status">正在预览…</p>}
      <ErrorBox error={error} retry={!preview ? () => { void load() } : undefined} />
      {conflict && <button onClick={() => { void load() }}>重新预览</button>}
      <ErrorBox error={projects.error} retry={projects.retry} />
      <div className="ns-table"><div className="ns-row ns-head"><span /><span>待办内容</span><span>截止</span><span>工程</span></div>
        {preview?.candidates.map((c, index) => {
          const row = rows[index], locked = !['new', 'checked_in_body'].includes(c.state)
          if (!row) return null
          const update = (patch: Partial<Draft>) => setRows(all => all.map((r, i) => i === index ? { ...r, ...patch } : r))
          return <div className={`ns-row ${row.selected ? '' : 'ns-off'}`} key={c.line}>
            <input aria-label={`选择第 ${c.line + 1} 行`} type="checkbox" disabled={locked || busy || conflict} checked={row.selected} onChange={e => update({ selected: e.target.checked })} />
            <div><input aria-label={`待办内容 ${c.line + 1}`} disabled={locked || busy || conflict} value={row.text} onChange={e => update({ text: e.target.value })} />{!row.text.trim() && <small>内容为空，不会拆出</small>}{stateLabel(c) && <small>{stateLabel(c)}</small>}</div>
            <input type="date" aria-label={`截止 ${c.line + 1}`} disabled={locked || busy || conflict} value={row.dueAt ?? ''} onChange={e => update({ dueAt: e.target.value || undefined })} />
            <select aria-label={`工程 ${c.line + 1}`} disabled={locked || busy || conflict} value={row.projectId ?? ''} onChange={e => update({ projectId: e.target.value || null })}>
              <option value="">未分配</option>{row.projectId && !projects.data?.some(p => p.id === row.projectId) && <option value={row.projectId}>当前工程</option>}
              {projects.data?.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select></div>
        })}</div>
      {preview && !preview.candidates.length && <p>正文中没有待办行。</p>}
      <p className="ns-muted">日期按随手记规则识别，可以改；@人名记进备注；工程默认跟纪要。</p>
      {emptySelected && <p role="status" className="ns-muted">选中的待办内容为空，请填写内容或取消勾选。</p>}
      <footer><label><input type="checkbox" checked={today} disabled={busy || conflict} onChange={e => setToday(e.target.checked)} /> 同时加到「今天」</label>
        <button disabled={busy} onClick={() => setOpen(false)}>取消</button><button className="ns-primary" disabled={busy || conflict || !selected || emptySelected} onClick={() => { void submit() }}>建 {selected} 条待办</button></footer>
    </Modal>}</div>
}

function NoteButton({ note }: { note: NoteRef }) {
  return <button className="ns-note-link" disabled={note.state === 'purged'} onClick={() => openNote(note.id)}>{note.title || '无标题'}{note.state === 'trashed' ? ' · 在回收站' : note.state === 'purged' ? ' · 已清理' : ''}</button>
}
function LinkPicker({ client, noteId, itemId, onClose, onChanged }: { client: AppClient; noteId?: string; itemId?: string; onClose(): void; onChanged?(): void }) {
  const [kind, setKind] = useState<'note' | 'item'>('note'), [q, setQ] = useState(''), [query, setQuery] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  useEffect(() => { const timer = setTimeout(() => setQuery(q), 180); return () => clearTimeout(timer) }, [q])
  const noteResults = useLive<NoteSearchResultView>(kind === 'note' && query.trim() ? client : null, 'notes.search', { text: query, limit: 20 })
  const itemResults = useLive<SearchResult>(kind === 'item' && query.trim() ? client : null, 'items.search', { q: query, domain: 'all', includeDone: true })
  const add = async (id: string) => {
    setBusy(true); setError('')
    try { await client.mutate('notes.links.add', itemId ? { noteId: id, itemId, rel: 'about' } : kind === 'note' ? { noteId, targetNoteId: id, rel: 'about' } : { noteId, itemId: id, rel: 'about' }); client.invalidate(); onChanged?.(); onClose() }
    catch (e) { setError(message(e)) } finally { setBusy(false) }
  }
  const choices = kind === 'note' ? noteResults.data?.notes.filter(n => n.id !== noteId).map(n => ({ id: n.id, text: n.title || '无标题' })) ?? []
    : [...new Map(itemResults.data?.hits.map(h => [h.item.id, { id: h.item.id, text: h.item.text }]) ?? []).values()]
  return <Modal title={itemId ? '关联笔记' : '添加关联'} onClose={() => { if (!busy) onClose() }}>
    {!itemId && <div className="ns-tabs"><button aria-pressed={kind === 'note'} onClick={() => setKind('note')}>笔记</button><button aria-pressed={kind === 'item'} onClick={() => setKind('item')}>事项</button></div>}
    <input className="ns-search" aria-label="搜索关联" placeholder="输入关键字搜索" value={q} onChange={e => setQ(e.target.value)} />
    <ErrorBox error={error || (kind === 'note' ? noteResults.error : itemResults.error)} />
    <div className="ns-choices">{choices.map(c => <button disabled={busy} key={c.id} onClick={() => { void add(c.id) }}>{c.text} ＋</button>)}</div>
    {query.trim() && !choices.length && <p className="ns-muted">没有匹配的结果</p>}<footer><button disabled={busy} onClick={onClose}>取消</button></footer>
  </Modal>
}
function ItemDialog({ client, itemId, onClose }: { client: AppClient; itemId: string; onClose(): void }) {
  const item = useLive<Item>(client, 'items.get', { id: itemId })
  return <Modal title="事项详情" onClose={onClose}><ErrorBox error={item.error} retry={item.retry} />{item.data && <>
    <h2>{item.data.text}</h2><p>{item.data.status === 'DONE' ? '已完成' : '未处理'}{item.data.dueAt ? ` · 截止 ${item.data.dueAt}` : ''}</p>
    {item.data.note && <p>{item.data.note}</p>}<ItemNoteLinks itemId={itemId} client={client} /></>}</Modal>
}

type LinksRailProps = { noteId: string; onChanged?(): void; client?: AppClient; onOpenItem?(id: string): void }
export function NoteLinksRail(props: LinksRailProps): ReactNode { return <LinksRail key={props.noteId} {...props} /> }
function LinksRail({ noteId, onChanged, client: override, onOpenItem }: LinksRailProps): ReactNode {
  const client = useSplitClient(override), relations = useLive<NoteRelations>(client, 'notes.links.forNote', { noteId }), history = useLive<NoteHistoryEntry[]>(client, 'notes.history', { noteId })
  const [adding, setAdding] = useState(false), [opened, setOpened] = useState<string | null>(null), [error, setError] = useState('')
  if (!client) return null
  const actions = relations.data?.links.filter(l => l.rel === 'action') ?? [], related = relations.data?.links.filter(l => l.rel === 'about') ?? []
  const remove = async (id: string) => {
    try { await client.mutate('notes.links.remove', { linkId: id }); client.invalidate(); onChanged?.() } catch (e) { setError(message(e)) }
  }
  const openItem = (id: string) => { if (onOpenItem) onOpenItem(id); else setOpened(id) }
  return <aside className="note-links-rail ns" aria-label="笔记关联与历史"><ErrorBox error={error || relations.error} retry={relations.retry} />
    <section><h4>拆出的待办 <span>{actions.length}</span></h4>{relations.loading && <p role="status">正在读取…</p>}
      {!relations.loading && !actions.length && <p className="ns-muted">还没拆。正文里的待办可在确认后拆出。</p>}
      {actions.map(l => <div className="ns-card" key={l.id}><button className={`ns-item ${l.item?.status === 'done' ? 'ns-done' : ''}`} onClick={() => l.itemId && openItem(l.itemId)}>
        <span>{l.item?.status === 'done' ? '✓' : '○'}</span><span><span className="ns-task-title">{l.item?.text ?? '原待办已删除'}</span><small>{l.item?.status === 'done' ? '已完成' : '未处理'}{l.item?.dueAt ? ` · 截止 ${l.item.dueAt}` : ''}{l.item?.projectName ? ` · ${l.item.projectName}` : ''}</small></span></button>
        {!l.sourceInBody && <small>来源已不在正文</small>}</div>)}
      {!!relations.data?.checkedInBody && <p className="ns-muted">正文已完成 · 未拆 {relations.data.checkedInBody} 行</p>}</section>
    <section><h4>相关</h4>{related.map(l => <div className="ns-card ns-related" key={l.id}>{l.item ? <button onClick={() => openItem(l.item!.id)}>{l.item.text}</button> : l.targetNote ? <NoteButton note={l.targetNote} /> : <span>目标已清理</span>}
      <button className="ns-remove" aria-label="移除关联" onClick={() => { void remove(l.id) }}>×</button></div>)}<button className="ns-muted" onClick={() => setAdding(true)}>＋ 添加关联</button></section>
    <section><h4>历史</h4><ErrorBox error={history.error} retry={history.retry} />{history.data?.map(entry => <div className="ns-history" key={entry.batchId}>
      <time>{new Date(entry.atMs).toLocaleString()}</time> {entry.source === 'ai' ? `助理（${entry.provider ?? ''} / ${entry.model ?? ''}）` : entry.source === 'maintenance' ? '系统' : '你'}{entry.summary}
      {entry.canUndo ? <UndoButton client={client} batchId={entry.batchId} onChanged={onChanged} /> : <small>{entry.reason && reasonLabel(entry.reason)}</small>}</div>)}
      {history.data?.length === 0 && <p className="ns-muted">还没有改动历史</p>}</section>
    {adding && <LinkPicker client={client} noteId={noteId} onClose={() => setAdding(false)} onChanged={onChanged} />}
    {opened && <ItemDialog client={client} itemId={opened} onClose={() => setOpened(null)} />}
  </aside>
}

type ItemLinksProps = { itemId: string; client?: AppClient }
export function ItemNoteLinks(props: ItemLinksProps): ReactNode { return <ItemLinks key={props.itemId} {...props} /> }
function ItemLinks({ itemId, client: override }: ItemLinksProps): ReactNode {
  const client = useSplitClient(override), links = useLive<ItemNoteRelations>(client, 'notes.links.forItem', { itemId })
  const [adding, setAdding] = useState(false)
  if (!client) return null
  const from = links.data?.from, related = [...new Map((links.data?.related ?? []).filter(n => n.id !== from?.id && n.state === 'active').map(n => [n.id, n])).values()]
  return <section className="item-note-links ns"><ErrorBox error={links.error} retry={links.retry} polite />
    {from && <div className="ns-from"><span>来自{from.templateId === 'meeting' ? '会议纪要' : '笔记'}「<NoteButton note={from} />」</span>{from.state !== 'purged' && <button onClick={() => openNote(from.id)}>打开 →</button>}</div>}
    <h4>相关笔记</h4>{related.map(n => <div className="ns-card" key={n.id}><NoteButton note={n} /></div>)}
    <button className="ns-muted" onClick={() => setAdding(true)}>＋ 关联笔记</button>
    {adding && <LinkPicker client={client} itemId={itemId} onClose={() => setAdding(false)} />}
  </section>
}
