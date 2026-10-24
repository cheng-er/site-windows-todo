import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import type { AppClient } from '@core/client.ts'
import type { NoteSearchResultView, NoteSummary } from '@core/notes/note-types.ts'
import type { DomainSel } from '../../lib/item'
import { today } from '../../lib/date'
import { isRemotePage } from '../../lib/http-transport'
import { openNote } from '../nav'
import { NOTES_KEY, useNoteTemplates } from '../queries'
import { NoteNewMenu } from './NoteNewMenu'
import { businessDateTimeParts } from '../../lib/business-date'

export function TodayNotes({ client, onNew }: { client: AppClient; onNew(id: string): void }) {
  const day = today()
  const templates = useNoteTemplates(client)
  const q = useQuery({ queryKey: [...NOTES_KEY, 'today', day], queryFn: () => client.request<NoteSummary[]>('notes.today', {}), enabled: !isRemotePage() })
  if (isRemotePage()) return null
  return <section className="notes-today" aria-label="今天的笔记"><header><h2>今天的笔记 <small>{q.data?.length ?? '…'}</small></h2><NoteNewMenu client={client} onNew={onNew} /></header>
    {q.isError ? <p role="alert">今天的笔记载入失败 <button type="button" onClick={() => void q.refetch()}>重试</button></p> : q.isPending ? <p role="status">正在读取笔记…</p> : !q.data?.length ? <p className="notes-hint">今天还没有笔记，记下一个想法吧。</p> : <div className="notes-today-list">{q.data.map(n => {
      const type = templates.data?.find(t => t.id === n.templateId), p = businessDateTimeParts(n.updatedAtMs)
      return <button type="button" key={n.id} onClick={() => openNote(n.id)}><span aria-label={type?.definition?.name ?? n.templateId}>{type?.definition?.icon ?? '◇'}</span><b>{n.title || '未命名笔记'}</b><p>{n.excerpt}</p><time dateTime={new Date(n.updatedAtMs).toISOString()}>{String(p.hour).padStart(2, '0')}:{String(p.minute).padStart(2, '0')}</time></button>
    })}</div>}
  </section>
}

export function NoteSearchGroup({ client, query, domain, since = 'all' }: { client: AppClient; query: string; domain: DomainSel; since?: 'all' | '7d' | '30d' }) {
  const templates = useNoteTemplates(client)
  const t = new Date(`${today()}T12:00:00`)
  if (since !== 'all') t.setDate(t.getDate() - (since === '7d' ? 6 : 29))
  const from = since === 'all' ? undefined : `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
  const q = useInfiniteQuery({ queryKey: [...NOTES_KEY, 'search', query.trim(), domain, from], initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => client.request<NoteSearchResultView>('notes.search', { text: query.trim(), domain: domain === 'all' ? undefined : domain, from, cursor: pageParam }),
    enabled: !!query.trim() && !isRemotePage(), getNextPageParam: result => result.nextCursor ?? undefined })
  if (!query.trim() || isRemotePage()) return null
  const notes = q.data?.pages.flatMap(p => p.notes) ?? []
  return <section className="notes-search-group" role="group" aria-label="笔记命中"><h2 className="notes-group-title">笔记 · {notes.length}{q.hasNextPage ? '+' : ''}</h2>
    {q.isPending ? <p role="status">正在搜索笔记…</p>
      : q.isError ? <p role="alert">笔记搜索没有完成 <button type="button" onClick={() => void q.refetch()}>重试笔记搜索</button></p>
        : !notes.length ? <p className="notes-hint">没有找到匹配的笔记</p>
          : q.data?.pages.map((page, i) => <div key={i}>{page.notes.map(n => <button className="notes-search-hit" type="button" key={n.id} onClick={() => openNote(n.id)}><b>{n.title || '未命名笔记'}</b><small>{templates.data?.find(tpl => tpl.id === n.templateId)?.definition?.name ?? n.templateId}</small><p>{page.hits[n.id]?.snippet ?? n.excerpt}</p></button>)}</div>)}
    {q.hasNextPage && <button type="button" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>更多笔记结果</button>}
  </section>
}
