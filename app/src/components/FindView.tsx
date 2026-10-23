/* 搜索页结果区（P1 批次 5）：五处命中、按位置分组、带命中的那句。
 *
 * 数据有两条路，语义是同一份（core/service/search.ts）：
 *   · 本机 / DevPanel → `items.search` RPC（local-only，真库 SQL 预筛）
 *   · 阶段 4 远程页   → `items.search` 必 FORBIDDEN，退回在已加载的
 *     items 上跑同一套 searchItemList；远程列表不带时间线，
 *     时间线命中自动变少——这是口径决定的，不是故障，界面明说。
 *
 * 高亮用 React 文本节点拼 <mark>，不走 innerHTML，查询词直接渲也不
 * 存在注入面。 */

import { useEffect, useState } from 'react'
import { effectiveTypesForSide, typesForSide } from '@core/domain/item-types.ts'
import { TYPE_OPTION } from '../lib/type-options'
import { hashKey, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query'
import type { AppClient } from '@core/client.ts'
import type {
  CanonicalType, SearchField, SearchHit, SearchParams, SearchResult, SearchSince,
} from '@core/types.ts'
import { searchItemList } from '@core/service/search.ts'
import type { Item } from '../types'
import { closable, TYPE_LABEL } from '../types'
import { businessDateTimeParts } from '../lib/business-date'
import { dueText, today } from '../lib/date'
import { DOMAIN_LABEL, doneWord, md, type DomainSel } from '../lib/item'
import { isRemotePage } from '../lib/http-transport'
import { CompletionButton } from './CompletionButton'
import { EmptyState } from './EmptyState'
import { Icon } from './icons'
import type { MenuAt } from './ItemRow'
import { NoteSearchGroup } from '../notes/pages/NoteSections'
import { useNotesClient } from '../notes/queries'

const menuAt = (e: React.MouseEvent | React.KeyboardEvent): MenuAt => {
  if ('clientX' in e && (e.clientX || e.clientY)) return { x: e.clientX, y: e.clientY }
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
  return { x: Math.min(r.right - 12, window.innerWidth - 200), y: r.top + r.height / 2 }
}

/** 把 text 里的 q 拼成 <mark> 节点。React 文本渲染，没有注入面。 */
function marked(text: string, q: string): React.ReactNode {
  const ql = q.trim().toLowerCase()
  if (!ql) return text
  const low = text.toLowerCase()
  const out: React.ReactNode[] = []
  let i = 0, k = 0
  for (;;) {
    const j = low.indexOf(ql, i)
    if (j < 0) { out.push(text.slice(i)); break }
    if (j > i) out.push(text.slice(i, j))
    out.push(<mark key={k++}>{text.slice(j, j + ql.length)}</mark>)
    i = j + ql.length
  }
  return out
}

/** 深比较（JSON 形态的值）：对象按键比，值为 undefined 的键视同缺失；数组按序比。 */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    const bs = b as unknown[]
    return a.length === bs.length && a.every((v, i) => deepEqual(v, bs[i]))
  }
  const ra = a as Record<string, unknown>
  const rb = b as Record<string, unknown>
  const ka = Object.keys(ra).filter(k => ra[k] !== undefined)
  const kb = Object.keys(rb).filter(k => rb[k] !== undefined)
  return ka.length === kb.length && ka.every(k => deepEqual(ra[k], rb[k]))
}

/** 事项内容是否相同（去掉时间线，命中项的时间线本来就是空的）。片段是按命中时的内容切的，内容一变就不能再信旧片段。 */
const sameContent = (a: Item, b: Item): boolean =>
  deepEqual({ ...a, timeline: undefined }, { ...b, timeline: undefined })

const FIELD_GROUP: { f: SearchField; label: string }[] = [
  { f: 'title', label: '标题里' },
  { f: 'step', label: '步骤里' },
  { f: 'note', label: '备注里' },
  { f: 'tag', label: '标签里' },
  { f: 'timeline', label: '时间线里' },
]

const SINCE_CHOICES: [SearchSince, string][] = [
  ['all', '全部时间'], ['7d', '近 7 天'], ['30d', '近 30 天'],
]

/** 搜索缓存的值：结果，外加查这份结果时的数据版本（stamp）。缓存键只看查询条件，版本记在这里。 */
type SearchCache = { result: SearchResult; stamp: number }

/* 按缓存条目的固定 queryKey 对象记录尝试版本，成功、失败都算。
   跨词、跨 QueryClient 互不干扰，卸载后仍保留；条目回收时随之释放。 */
const attemptedStamps = new WeakMap<QueryKey, number>()

export function FindView({
  client, items, stamp, query, domain, onDomain, firstUse = false,
  selectedId, pendingIds, onSelect, onNavigate, onToggle, onMenu,
}: {
  client: AppClient
  /** 已加载的全量事项，给远程回退用 */
  items: Item[]
  /** 全库没有任何事项（首次使用）：空态不教人输入，只说一句还搜不到东西 */
  firstUse?: boolean
  /** items 数据的版本戳——变了重搜（行上点完成要把命中刷掉） */
  stamp: number
  query: string
  domain: DomainSel
  onDomain: (d: DomainSel) => void
  selectedId: string | null
  pendingIds: Set<string>
  onSelect: (id: string) => void
  onNavigate: (id: string) => void
  onToggle: (id: string) => void
  onMenu: (id: string, at: MenuAt) => void
}) {
  const t = today()
  const remote = isRemotePage()
  const notesClient = useNotesClient()
  const [typeF, setTypeF] = useState<CanonicalType | 'all'>('all')
  const [since, setSince] = useState<SearchSince>('all')
  const [incDone, setIncDone] = useState(false)
  /* 返工 r2 · R3：游走焦点（同普通列表）——整页结果只有一个行停靠点：上次聚焦的命中行 → 选中事项的第一条命中 → 第一条。
   * 键用命中键（同一事项可能出现在几个分组里）。 */
  const [focusKey, setFocusKey] = useState<string | null>(null)

  /* 日常域没有「问题」：筛选项按归属过滤；从工程切到日常时残留的
     SITE_ISSUE 选择按「全部」生效——入口看不见了，筛选不许静默留着
     把结果清空（终验 D1）。回到工程时原选择仍在。 */
  const typeChoices: [CanonicalType | 'all', string][] = [
    ['all', '全部'], ...typesForSide(domain).map<[CanonicalType, string]>(type => [type, TYPE_OPTION[type].label]),
  ]
  const effType = effectiveTypesForSide(typeF === 'all' ? undefined : [typeF], domain)?.[0] ?? 'all'

  const q = query.trim()
  const params: SearchParams = {
    q, domain,
    types: effType === 'all' ? undefined : [effType],
    since, includeDone: incDone,
  }

  /* 缓存键只由查询条件组成（审计 I5）：数据版本不进键，而是记在缓存的值里（stamp）。
     staleTime 按版本判新旧：这份缓存查出来时的版本与现在一致才算新鲜，否则算过期。
     于是挂载、换词、切回旧词时，由 React Query 自己发起一次查询，同一版本只查一次。
     QueryClient 是模块级的，缓存跨搜索页的开合一直在，离开期间的数据变化靠这一条兜住。 */
  const queryKey = ['items.search', q, domain, effType, since, incDone]
  const keyHash = hashKey(queryKey)
  const queryCache = useQueryClient().getQueryCache()
  const r = useQuery({
    queryKey,
    queryFn: async ({ queryKey: cacheKey }): Promise<SearchCache> => {
      const at = stamp   // 发起查询时的数据版本
      attemptedStamps.set(cacheKey, at)
      if (remote) return { result: searchItemList(items, params, t), stamp: at }
      return { result: await client.request<SearchResult>('items.search', params), stamp: at }
    },
    enabled: q.length > 0,
    retry: false,
    staleTime: cached => (cached.state.data?.stamp === stamp ? Infinity : 0),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    placeholderData: prev => prev,
  })
  /* 统一追赶条件：当前键空闲、真实缓存不是当前版本、当前键尚未尝试当前版本。
     直接读 Query 状态，避免把上一词占位数据或 observer 的乐观在途状态当成当前缓存。
     挂载/换词的自动查询已在 queryFn 记账，无需另设「换词跳过」分支。
     在途结束（成功或失败）后重新判断，连续变化只补最新版本，同版失败不循环。
     observer 不因单独的 staleTime 变化发请求，因此挂载中仍需要此 effect。 */
  const { data, isFetching, isError, refetch } = r
  useEffect(() => {
    const current = queryCache.get<SearchCache>(keyHash)
    if (!q || !current || current.state.fetchStatus !== 'idle') return
    if (current.state.data?.stamp === stamp || attemptedStamps.get(current.queryKey) === stamp) return
    void refetch({ cancelRefetch: false })
  }, [queryCache, keyHash, stamp, data, isFetching, isError, refetch, q])
  /* 出错判定：本词查询最近一次失败。重试在途时 TanStack 会把无成功数据的查询置回 pending，
     所以「曾失败过且仍在重查」也算出错，免得重试按钮在在途期间消失。 */
  const failed = isError || (r.isPending && r.errorUpdateCount > 0)
  const result: SearchResult = data?.result ?? { hits: [], otherCount: 0 }
  /* 「显示中的结果过期」＝缓存结果的版本已不是当前数据版本（data.stamp !==
     stamp），或显示的是上一个词的占位结果（isPlaceholderData）。过期期间
     不把旧版本内容原样上屏（上屏报告 I01）：
       · 命中行的事项本体按 props items 重取——标题、状态、时间、完成按钮
         一律是当前值；items 里已没有这个 id（删除或归档出列表）的命中不
         显示；
       · 非标题命中的片段来自命中时的旧内容：当前事项与命中时的事项（去掉
         时间线）逐字段不等，就不显示片段行；相等照常显示。判的是内容本身，
         不看 updatedAtMs——乐观编辑等本地改动不一定抬版本戳（上屏修复 r1）；
       · 计数与分组按处理后的命中算，结果容器标 aria-busy。
     不加遮罩、不清空列表；当前版本的结果回来后一切照旧。 */
  const stale = data !== undefined && (data.stamp !== stamp || r.isPlaceholderData)
  const staleSnippets = new Set<SearchHit>()
  let hits = result.hits
  if (stale) {
    const byId = new Map(items.map(it => [it.id, it]))
    hits = result.hits.flatMap(h => {
      const cur = byId.get(h.item.id)
      if (!cur) return []
      const next: SearchHit = { ...h, item: cur }
      if (h.field !== 'title' && !sameContent(cur, h.item)) staleSnippets.add(next)
      return [next]
    })
  }
  const groups = FIELD_GROUP
    .map(g => ({ ...g, hits: hits.filter(h => h.field === g.f) }))
    .filter(g => g.hits.length > 0)
  const itemCount = new Set(hits.map(h => h.item.id)).size
  const hitKey = (h: SearchHit, idx: number) => `${h.item.id}-${h.field}-${idx}`
  const flatHits = groups.flatMap(g => g.hits.map((h, i) => ({ key: hitKey(h, i), id: h.item.id })))
  const currentKey = (focusKey && flatHits.some(x => x.key === focusKey) ? focusKey : null)
    ?? flatHits.find(x => x.id === selectedId)?.key
    ?? flatHits[0]?.key ?? null
  /* ↑/↓ 在命中行之间移焦点，Home / End 到头尾；只移焦点不改选中（Enter 仍打开详情） */
  const onHitsKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
    const row = (e.target as HTMLElement).closest<HTMLElement>('.hit[data-hit-key]')
    if (!row) return
    const cur = flatHits.findIndex(x => x.key === row.dataset['hitKey'])
    const to = e.key === 'ArrowDown' ? cur + 1 : e.key === 'ArrowUp' ? cur - 1
      : e.key === 'Home' ? 0 : e.key === 'End' ? flatHits.length - 1 : null
    if (to === null) return
    e.preventDefault()
    const key = flatHits[Math.max(0, Math.min(flatHits.length - 1, to))]?.key
    if (!key) return
    setFocusKey(key)
    const target = [...e.currentTarget.querySelectorAll<HTMLElement>('.hit[data-hit-key]')].find(r => r.dataset['hitKey'] === key)
    target?.focus()
  }
  const other = domain === 'work' ? 'daily' : 'work'

  const lead = (it: Item) => closable(it.type)
    ? <CompletionButton
        done={it.status === 'DONE'} follow={it.status === 'FOLLOW_UP'}
        onToggle={() => onToggle(it.id)} tabIndex={-1}
        word={doneWord(it.type)} />
    : <span className="ty" title="记录" role="img" aria-label="记录"><Icon name="rec" size="s" /></span>

  const meta = (h: SearchHit) => {
    const it = h.item
    const due = it.dueAt ? dueText(it.dueAt) : null
    return (
      <div className="m">
        {due && <span className={`c num${due.overdue ? ' red' : ''}`}>{due.text}</span>}
        {domain === 'all' && <span className="c">{DOMAIN_LABEL[it.domain]}</span>}
        <span>
          {TYPE_LABEL[it.type]}
          {h.field === 'timeline' && h.atMs
            ? ` · 时间线 · ${md(businessDateTimeParts(h.atMs).date)}`
            : it.businessDate ? ` · ${md(it.businessDate)}` : ''}
        </span>
      </div>
    )
  }

  const hitRow = (h: SearchHit, idx: number) => {
    const it = h.item
    const key = hitKey(h, idx)
    const current = key === currentKey
    return (
      <div
        key={key}
        className={`hit${pendingIds.has(it.id) ? ' pending' : ''}`}
        data-item-id={it.id}
        data-hit-key={key}
        role="option"
        aria-selected={selectedId === it.id}
        tabIndex={current ? 0 : -1}
        onFocus={() => setFocusKey(key)}
        onClick={() => onSelect(it.id)}
        onContextMenu={e => { e.preventDefault(); onMenu(it.id, menuAt(e)) }}
        onKeyDown={e => {
          if (e.target !== e.currentTarget) return
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onNavigate(it.id) }
          if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
            e.preventDefault(); onMenu(it.id, menuAt(e))
          }
        }}
      >
        {lead(it)}
        <div className="b0">
          <div className="t">{marked(it.text, q)}</div>
          {/* 标题命中的命中句就是标题本身，不重复显示（返工 r1）；
              过期期间事项内容已变的非标题命中，旧片段行也不显示（I01） */}
          {h.field !== 'title' && !staleSnippets.has(h) && <div className="s">{marked(h.snippet, q)}</div>}
          {meta(h)}
        </div>
        {/* 返工 r2 · R3：游走焦点——只有当前命中行的 ⋯ 在 Tab 顺序里（tabIndex 0），其余 -1；聚焦时显出 */}
        <button type="button" className="row-menu" tabIndex={current ? 0 : -1}
          aria-label={`${it.text} 的更多操作`} title="更多操作"
          onClick={e => { e.stopPropagation(); onMenu(it.id, menuAt(e)) }}>
          <Icon name="more" size="s" />
        </button>
      </div>
    )
  }

  return (
    <div className="find-body" aria-busy={stale ? 'true' : undefined} onKeyDown={onHitsKeyDown}>
      {/* 筛选行：类型 chips + 时间 chips + 「包括已完成」开关 */}
      <div className="find-filters">
        <span className="ff-lab">类型</span>
        <span className="r2">
          {typeChoices.map(([v, label]) => (
            <button key={v} type="button"
              className={`ch${effType === v ? ' on' : ''}`}
              aria-pressed={effType === v}
              onClick={() => setTypeF(v)}>{label}</button>
          ))}
        </span>
        <span className="ff-lab">时间</span>
        <span className="r2">
          {SINCE_CHOICES.map(([v, label]) => (
            <button key={v} type="button"
              className={`ch${since === v ? ' on' : ''}`}
              aria-pressed={since === v}
              onClick={() => setSince(v)}>{label}</button>
          ))}
        </span>
        <span className="tl">
          <button type="button" role="switch" aria-checked={incDone}
            aria-label="包括已完成"
            className={`tg${incDone ? ' on' : ''}`}
            onClick={() => setIncDone(v => !v)} />
          包括已完成
        </span>
      </div>

      {!q ? (
        firstUse
          ? <EmptyState className="find-hint" title="还没有可搜索的事项" />
          : <p className="rsum find-hint">输入关键字，搜索标题、步骤、备注、标签和时间线。按 Esc 清空。</p>
      ) : (
        <>
          {notesClient && <h2 className="notes-group-title">事项 · {itemCount}</h2>}
          <div className="rsum">
            <span>{DOMAIN_LABEL[domain]}里 <b className="num">{itemCount}</b> 条 · 标题、步骤、备注、标签、时间线都搜了</span>
            {domain !== 'all' && result.otherCount > 0 && (
              <button type="button" className="oside" onClick={() => onDomain(other)}>
                {DOMAIN_LABEL[other]}里还有 {result.otherCount} 条<Icon name="chev" size="xs" />
              </button>
            )}
          </div>
          {remote && (
            <div className="notice">
              <Icon name="warn" size="s" />
              <span>这是远程页，时间线在主机上，这里只能搜标题、备注、步骤和标签。</span>
            </div>
          )}
          {groups.length === 0 && failed && (
            <EmptyState className="find-empty" title="搜索没有完成"
              action={{ label: '重试', onClick: () => void refetch(), disabled: isFetching }} />
          )}
          {groups.length === 0 && !r.isPending && !failed && (
            <EmptyState className="find-empty" title={`没有找到「${q}」`} hint="试试其他关键字，或打开「包括已完成」。" />
          )}
          {groups.map(g => (
            <div key={g.f} role="group" aria-label={`${g.label}命中`}>
              <div className="hg">{g.label} · {g.hits.length}</div>
              {g.hits.map(hitRow)}
            </div>
          ))}
          {notesClient && <NoteSearchGroup client={notesClient} query={q} domain={domain} since={since} />}
        </>
      )}
    </div>
  )
}
