import { useState, type KeyboardEvent } from 'react'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AppClient } from '@core/client.ts'
import type { NoteDetail, NoteListResult, NoteSearchResultView, NoteSummary } from '@core/notes/note-types.ts'
import type { NoteTemplateEntry } from '@core/notes/template-types.ts'
import { TbSlot } from '../../components/TbSlot'
import { projectLabel, useProjectsData } from '../../projects/queries'
import { today } from '../../lib/date'
import { businessDateTimeParts } from '../../lib/business-date'
import { openNote } from '../nav'
import { noteTemplateLabel } from '../template-label'
import { noteFieldValue } from '../field-value'
import { NOTES_KEY, invalidateNotes } from '../queries'
import { FieldControl } from './NoteFields'

const SYSTEM_LABELS: Record<string, string> = { $businessDate: '日期', $domain: '归属', $project: '工程', $actions: '待办', $updated: '更新于' }
const timeText = (at: number, date = false) => {
  const p = businessDateTimeParts(at)
  return `${date ? p.date + ' ' : ''}${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`
}
export function NoteListPage({ client, entry, templateId, onNew }: { client: AppClient; entry: NoteTemplateEntry | null; templateId: string; onNew(id: string): void }) {
  const [search, setSearch] = useState(''), [projectId, setProjectId] = useState(''), [domain, setDomain] = useState(''), [from, setFrom] = useState(''), [to, setTo] = useState('')
  const [focused, setFocused] = useState<string | null>(null)
  const projects = useProjectsData()
  const params = { templateId, projectId: projectId || undefined, domain: domain || undefined, from: from || undefined, to: to || undefined, limit: 50 }
  const query = useInfiniteQuery({ queryKey: [...NOTES_KEY, 'type', params, search.trim()], initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => client.request<NoteListResult | NoteSearchResultView>(search.trim() ? 'notes.search' : 'notes.list', { ...params, cursor: pageParam, ...(search.trim() ? { text: search.trim() } : {}), sort: 'businessDate' }),
    getNextPageParam: result => result.nextCursor ?? undefined })
  const notes = query.data?.pages.flatMap(p => p.notes) ?? []
  const definition = entry?.definition
  const name = entry ? noteTemplateLabel(entry) : '笔记'
  const columns = definition?.list ?? notes[0]?.listValues.map(v => v.key) ?? ['$businessDate', '$project', '$updated']
  const label = (key: string) => SYSTEM_LABELS[key] ?? definition?.fields.find(f => f.key === key)?.label ?? notes[0]?.listValues.find(v => v.key === key)?.label ?? key
  const value = (note: NoteSummary, key: string): string => {
    if (key === '$businessDate') return note.businessDate
    if (key === '$domain') return note.domain === 'work' ? '工程' : '日常'
    if (key === '$project') return projectLabel(projects?.projects ?? [], note.projectId)
    if (key === '$updated') return timeText(note.updatedAtMs, true)
    if (key === '$actions') return note.actionStats?.total ? `${note.actionStats.total - note.actionStats.done} 未完成 / ${note.actionStats.total}` : '—'
    const field = definition?.fields.find(f => f.key === key), raw = note.listValues.find(v => v.key === key)?.value
    return noteFieldValue(raw, field)
  }
  const filtered = !!(search || projectId || domain || from || to)
  const onListKeyDown = (e: KeyboardEvent<HTMLTableElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    const i = notes.findIndex(n => n.id === focused)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const n = notes[Math.max(0, Math.min(notes.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]
      if (n) { setFocused(n.id); document.getElementById(`note-row-${n.id}`)?.scrollIntoView?.({ block: 'nearest' }) }
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const n = notes[i] ?? notes[0]
      if (n) openNote(n.id)
    } else if (e.key === 'Escape') {
      e.stopPropagation(); setFocused(null); e.currentTarget.blur()
    }
  }
  return <section className="notes-page" aria-label={`${name}笔记列表`}>
    <TbSlot><h1 className="tb-title">{definition?.icon} {name}</h1><span className="tb-sub">{notes.length} 篇{query.hasNextPage ? '以上' : ''}</span><span className="grow" /><button type="button" className="notes-primary" disabled={entry?.status !== 'ok'} onClick={() => onNew(templateId)}>＋ 新建</button></TbSlot>
    {entry?.status !== 'ok' && <p className="notes-banner">当前模板不可用；已有笔记按快照打开，暂时不能新建。</p>}
    <div className="notes-filters">
      <input type="search" aria-label="类型内搜索" placeholder={`在${definition?.name ?? '这个类型'}里找…`} maxLength={100} value={search} onChange={e => setSearch(e.target.value)} />
      <select aria-label="按工程筛选笔记" value={projectId} onChange={e => setProjectId(e.target.value)}><option value="">全部工程</option><option value="none">未分配</option>{projects?.projects.map(p => <option key={p.id} value={p.id}>{projectLabel(projects.projects, p.id)}</option>)}</select>
      <select aria-label="按归属筛选笔记" value={domain} onChange={e => setDomain(e.target.value)}><option value="">全部归属</option><option value="work">工程</option><option value="daily">日常</option></select>
      <label>从 <input type="date" aria-label="开始日期" value={from} onChange={e => setFrom(e.target.value)} /></label><label>至 <input type="date" aria-label="结束日期" value={to} onChange={e => setTo(e.target.value)} /></label>
    </div>
    {definition?.actions.includes('quick_capture') && <QuickCapture client={client} entry={entry!} />}
    {query.isError ? <p className="notes-empty" role="alert">笔记载入失败 <button type="button" onClick={() => void query.refetch()}>重试</button></p> : query.isPending ? <p className="notes-empty" role="status">正在读取笔记…</p> : !notes.length ? <div className="notes-empty"><h2>{filtered ? '没有符合条件的笔记' : '还没有笔记'}</h2><p>{filtered ? '换个关键字或调整筛选。' : '从一条想法或一次会议开始。'}</p>{!filtered && <button type="button" disabled={entry?.status !== 'ok'} onClick={() => onNew(templateId)}>＋ 新建</button>}</div>
      : definition?.actions.includes('quick_capture') ? <div className="notes-timeline">{[...new Set(notes.map(n => n.businessDate))].map(day => <section key={day} aria-label={day}><h2>{day}</h2>{notes.filter(n => n.businessDate === day).map(n => <button type="button" key={n.id} onClick={() => openNote(n.id)}><time>{timeText(n.createdAtMs)}</time><div><b>{n.title || n.excerpt.slice(0, 32) || '未命名笔记'}</b><p>{n.excerpt}</p><TimelineFields client={client} note={n} entry={entry!} /></div></button>)}</section>)}</div>
        : <div className="notes-table-wrap"><table className="notes-table" role="grid" aria-label="笔记列表" tabIndex={0} aria-activedescendant={focused && notes.some(n => n.id === focused) ? `note-row-${focused}` : undefined}
          onKeyDown={onListKeyDown}>
          <thead><tr><th scope="col">标题</th>{columns.map(c => <th scope="col" key={c}>{label(c)}</th>)}</tr></thead><tbody>{notes.map(n => <tr key={n.id} id={`note-row-${n.id}`} aria-selected={focused === n.id} onClick={e => { setFocused(n.id); e.currentTarget.closest('table')?.focus() }} onDoubleClick={() => openNote(n.id)}><td><button type="button" tabIndex={-1} onClick={e => { e.stopPropagation(); openNote(n.id) }}>{n.title || '未命名笔记'}</button></td>{columns.map(c => <td key={c}>{value(n, c)}</td>)}</tr>)}</tbody>
        </table></div>}
    {query.hasNextPage && <button type="button" className="notes-load" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>加载更多</button>}
  </section>
}

function TimelineFields({ client, note, entry }: { client: AppClient; note: NoteSummary; entry: NoteTemplateEntry }) {
  const fields = entry.definition?.fields.filter(f => f.key === 'mood' || f.type === 'tags') ?? []
  const missing = fields.some(f => !note.listValues.some(v => v.key === f.key))
  const detail = useQuery({ queryKey: [...NOTES_KEY, 'timeline', note.id, note.revision], queryFn: () => client.request<NoteDetail>('notes.get', { id: note.id }), enabled: missing, staleTime: 300000 })
  if (detail.isError) return <small role="alert">心情与标签载入失败，请重新打开此页。</small>
  return <>{fields.map(f => {
    const raw = note.listValues.find(v => v.key === f.key)?.value ?? detail.data?.props[f.key]
    return raw == null ? null : <small key={f.key}>{f.type === 'tags' && Array.isArray(raw) ? raw.map(v => `#${v}`).join(' ') : noteFieldValue(raw, f)} </small>
  })}</>
}

function QuickCapture({ client, entry }: { client: AppClient; entry: NoteTemplateEntry }) {
  const key = `shanji:quick-capture:${entry.id}`
  const [draft] = useState(() => {
    try { const raw = JSON.parse(sessionStorage.getItem(key) ?? 'null') as { body?: unknown; props?: Record<string, unknown> } | null
      return { body: typeof raw?.body === 'string' ? raw.body : '', props: raw?.props ?? {}, error: '' }
    } catch { return { body: '', props: {}, error: '随手记草稿无法读取，请保留本页内容。' } }
  })
  const [body, setBody] = useState(draft.body), [props, setProps] = useState<Record<string, unknown>>(draft.props), [busy, setBusy] = useState(false), [error, setError] = useState(draft.error)
  const qc = useQueryClient()
  const persistDraft = (nextBody: string, nextProps: Record<string, unknown>) => {
    try { if (nextBody || Object.keys(nextProps).length) sessionStorage.setItem(key, JSON.stringify({ body: nextBody, props: nextProps })); else sessionStorage.removeItem(key) }
    catch { setError('随手记草稿无法保留，请先点记下再离开。') }
  }
  const capture = async () => {
    if (!body.trim() || busy) return
    setBusy(true); setError('')
    try { await client.mutate('notes.create', { templateId: entry.id, body, props, businessDate: today() }); setBody(''); setProps({}); persistDraft('', {}); void invalidateNotes(qc, true) }
    catch (e) { setError(e instanceof Error ? e.message : '没有记下，请重试。') }
    finally { setBusy(false) }
  }
  return <div className="notes-capture"><textarea aria-label="随手记下" placeholder="有什么想记下来的？" value={body} disabled={busy} onChange={e => { setBody(e.target.value); persistDraft(e.target.value, props) }} /><div><span>记到 {today()}</span><span className="grow" />{entry.definition?.fields.filter(f => f.key === 'mood' || f.type === 'tags').map(f => <label key={f.key}>{f.label}<FieldControl field={{ ...f, state: 'ok' }} value={props[f.key]} disabled={busy} onChange={v => { const next = { ...props, [f.key]: v }; setProps(next); persistDraft(body, next) }} /></label>)}<button type="button" className="notes-primary" disabled={busy || !body.trim() || entry.status !== 'ok'} onClick={() => void capture()}>{busy ? '正在记下…' : '记下'}</button></div>{error && <p role="alert">{error}</p>}</div>
}
