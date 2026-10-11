/* 搜索页搜索（P1 批次 5）—— `items.search` 的实现
 *
 * 和 `items.list({search})` 是**两条互不相干的口径**：
 * 那条搜标题/备注/标签三处、返回整条事项，给远程列表筛选用；
 * 这条搜五处（标题/步骤/备注/标签/时间线）、返回**命中的位置与片段**，
 * 只给本机搜索页用（local-only：时间线是本地审计数据）。
 *
 * 一个实现，三处复用：
 *   · `searchItems`      —— 真库走 SQL 预筛，再按同一套语义逐个判命中
 *   · `searchItemList`   —— 内存数组版：DevPanel 假后端、远程回退都用它
 *   · `itemHits`         —— 语义判定只在这里有一份：SQL 那边只是预筛
 *                         （预筛用 json_each/json_extract 比**解码后**的
 *                         文本——JSON 原文带转义，跟可见文本对不上），
 *                         最后算不算命中由它说了算，两个口径不可能漂移。
 *
 * 时间范围筛的是**命中的位置**的日期，不是事项本身：
 * 近 7 天动过的事能搜到，半年前就没再动过的事不会冒出来。
 */

import type {
  Item, ItemDomain, SearchField, SearchHit, SearchParams, SearchResult, TimelineEntry,
} from '../types.ts'
import { addDays, businessDateTimeParts } from '../domain/date.ts'
import { rowToItem, LOCAL_UPDATED_PROJECTION, type ItemRow } from './mapper.ts'

/* 查询只要 all()：用最小结构类型而不是 import db.ts——
 * 这文件会被 renderer（mock/远程回退）打进 bundle，app 的 tsconfig
 * 不认 node:sqlite 的类型，拉进来整个编译面就裂了。 */
interface SearchDb {
  all<T>(sql: string, ...params: (string | number | null)[]): T[]
}

/* 分组与行序共用这张表：先标题，再步骤/备注/标签，时间线殿后 */
const FIELD_ORDER: SearchField[] = ['title', 'step', 'note', 'tag', 'timeline']
/** 片段上限：含前缀与省略号的**总长**严格不超过 80 个字（终验 D3）。
 *  长度按码点计——一个汉字一个码点，表情（代理对）不会被劈成半个。 */
const SNIP_MAX = 80
/** 句读：命中句的边界按这些符号切 */
const SEG_END = /[。！？!?；;\n]/

/** 时间范围 → 业务日下限（含）。'all' 或缺省 = 不限。 */
export function sinceCutoff(today: string, since: SearchParams['since']): string | null {
  if (!since || since === 'all') return null
  return addDays(today, since === '7d' ? -6 : -29)
}

/** 命中句的片段：含命中词的那一句；装不下时以命中词居中开窗。
 *  两侧被截掉的用 … 标出。返回串**含省略号**总长 ≤ max 个码点（默认 80）。
 *  max 留给调用方拼前缀的余量（如「步骤 2/4：」）。没命中返回 null。 */
export function snippet(text: string, q: string, max = SNIP_MAX): string | null {
  const ql = q.trim().toLowerCase()
  if (!ql) return null
  const i = text.toLowerCase().indexOf(ql)
  if (i < 0) return null

  /* 全程按码点算——边界判断、开窗、长度都在同一个口径上 */
  const chars = [...text]
  const iCp = Array.from(text.slice(0, i)).length       // 命中起始（码点）
  const qCp = Array.from(text.slice(i, i + ql.length)).length // 命中长度（码点）
  let s = 0
  for (let k = iCp - 1; k >= 0; k--) if (SEG_END.test(chars[k]!)) { s = k + 1; break }
  let e = chars.length
  for (let k = iCp + qCp; k < chars.length; k++) if (SEG_END.test(chars[k]!)) { e = k + 1; break }

  const pre = s > 0, post = e < chars.length
  const seg = chars.slice(s, e).join('').trim()
  const budget = max - (pre ? 1 : 0) - (post ? 1 : 0)
  const segLen = [...seg].length
  if (segLen <= budget) return `${pre ? '…' : ''}${seg}${post ? '…' : ''}`

  /* 句子本身还超长 → 以命中词为中心开窗。窗内又可能两侧都要补 …，
   * 窗宽按最坏情况留 2 个码点，总长才守得住 ≤max。 */
  const segChars = [...seg]
  const mi16 = seg.toLowerCase().indexOf(ql)
  const mi = Array.from(seg.slice(0, mi16)).length
  const wBudget = Math.max(1, max - 2)
  const ws = Math.max(0, Math.min(mi - Math.floor(wBudget / 2), segChars.length - wBudget))
  const w = segChars.slice(ws, ws + wBudget).join('')
  return `${pre || ws > 0 ? '…' : ''}${w}${post || ws + wBudget < segChars.length ? '…' : ''}`
}

/** 前缀 + 正文都进 80 字预算的片段（步骤/标签用）。 */
function snipWithPrefix(prefix: string, text: string, q: string): string | null {
  const body = snippet(text, q, SNIP_MAX - [...prefix].length)
  return body === null ? null : `${prefix}${body}`
}

/** 一条时间线的**可搜文本**（按尝试顺序）。
 *  延期记录的 content 是 JSON——界面拿到的是片段，搜的也应是语义字段
 *  （说明、原因），不是 `{"fromDue":…}` 原文；解析失败退回原文不丢命中。 */
export function entrySearchTexts(e: TimelineEntry): string[] {
  if (e.action !== 'delay') return [e.content]
  try {
    const r = JSON.parse(e.content) as { note?: unknown; reason?: unknown }
    const parts = [r.note, r.reason].filter((x): x is string => typeof x === 'string' && x.length > 0)
    return parts.length ? parts : [e.content]
  } catch {
    return [e.content]
  }
}

/** 一条事项对 q 的全部命中（0–5 条）。cutoff 非空时按命中位置的日期筛。
 *  `entries` 是该事项的时间线**候选**条目——SQL 版只传 LIKE 命中的，
 *  语义判定这里再做一遍，所以多传不会错、少传会漏。 */
export function itemHits(it: Item, entries: TimelineEntry[], q: string, cutoff: string | null): SearchHit[] {
  const out: SearchHit[] = []
  /* hit.item 不背整条时间线：1000 条事项 × 各自几十条流水塞回结果里，
   * IPC 载荷翻几番。片段和 atMs 就是界面要的全部。 */
  const bare: Item = { ...it, timeline: [] }
  const okItem = !cutoff || it.businessDate >= cutoff

  if (okItem) {
    const title = snippet(it.text, q)
    if (title) out.push({ item: bare, field: 'title', snippet: title })

    const steps = it.steps ?? []
    const si = steps.findIndex(s => snippet(s.text, q) !== null)
    if (si >= 0) {
      /* 「步骤 N/M：」前缀占 80 字预算的一部分（终验 D3） */
      const s = snipWithPrefix(`步骤 ${si + 1}/${steps.length}：`, steps[si]!.text, q)
      if (s) out.push({ item: bare, field: 'step', snippet: s })
    }

    const note = it.note ? snippet(it.note, q) : null
    if (note) out.push({ item: bare, field: 'note', snippet: note })

    const ql = q.trim().toLowerCase()
    const tag = it.tags.find(t => t.toLowerCase().includes(ql))
    if (tag !== undefined) {
      /* 「标签 · 」前缀同样进预算；超长标签按码点截 */
      const prefix = '标签 · '
      const budget = SNIP_MAX - [...prefix].length
      const tc = [...tag]
      const body = tc.length <= budget ? tag : `${tc.slice(0, budget - 1).join('')}…`
      out.push({ item: bare, field: 'tag', snippet: `${prefix}${body}` })
    }
  }

  /* 时间线：取最近一条命中的条目（一条可能改过好几次，界面只带一句） */
  const tl = entries
    .filter(e => !cutoff || businessDateTimeParts(e.atMs).date >= cutoff)
    .toSorted((a, b) => b.atMs - a.atMs)
  for (const e of tl) {
    const hit = entrySearchTexts(e).map(t => snippet(t, q)).find(s => s !== null)
    if (hit) {
      out.push({ item: bare, field: 'timeline', snippet: hit, atMs: e.atMs })
      break
    }
  }
  return out
}

/** 内存版：DevPanel 假后端与阶段 4 的远程回退共用。
 *  事项的 `timeline` 得是真货——mock 有；远程列表没有，就自动退成不搜时间线。 */
export function searchItemList(items: Item[], p: SearchParams, today: string): SearchResult {
  const q = p.q.trim()
  if (!q) return { hits: [], otherCount: 0 }
  const cutoff = sinceCutoff(today, p.since)

  const inScope = (it: Item, domain: ItemDomain | 'all'): boolean =>
    (domain === 'all' || it.domain === domain) &&
    (!p.types?.length || p.types.includes(it.type)) &&
    (!!p.includeDone || it.status !== 'DONE')

  const scan = (domain: ItemDomain | 'all'): SearchHit[] => {
    const out: SearchHit[] = []
    for (const it of items) {
      if (!inScope(it, domain)) continue
      out.push(...itemHits(it, it.timeline ?? [], q, cutoff))
    }
    out.sort((a, b) => FIELD_ORDER.indexOf(a.field) - FIELD_ORDER.indexOf(b.field))
    return out
  }

  const hits = scan(p.domain)
  const otherCount = p.domain === 'all' ? 0
    : new Set(scan(p.domain === 'work' ? 'daily' : 'work').map(h => h.item.id)).size
  return { hits, otherCount }
}

/** 真库版：SQL 只做**候选预筛**（LIKE 粗筛），语义判定走 itemHits，
 *  与内存版不可能漂成两套口径。 */
export function searchItems(db: SearchDb, p: SearchParams, today: string): SearchResult {
  const q = p.q.trim()
  if (!q) return { hits: [], otherCount: 0 }
  const cutoff = sinceCutoff(today, p.since)

  const scan = (domain: ItemDomain | 'all'): SearchHit[] => {
    /* 作用域条件——domain / 类型 / 未闭环。两处 SQL 共用，别名都是 i。 */
    const scope: string[] = []
    const args: (string | number | null)[] = []
    if (domain !== 'all') { scope.push('i.domain = ?'); args.push(domain) }
    if (p.types?.length) {
      scope.push(`i.canonical_type IN (${p.types.map(() => '?').join(',')})`)
      args.push(...p.types)
    }
    if (!p.includeDone) scope.push(`i.canonical_status <> 'DONE'`)
    const where = scope.length ? scope.join(' AND ') + ' AND ' : ''
    const like = `LIKE '%'||?||'%'`

    /* 候选事项：文本列 + 解码后的 JSON 列。终验 D2：不能拿 JSON 原文
     * LIKE——存的是带转义的文本（`\"A区\"`），用户搜的是解码后的可见
     * 文本（`"A区"`）。步骤/标签用 json_each 取出文本再比；延期记录
     * 解析 content 里的 reason/note；解析不出的退回原文兜底。
     * 这只是候选预筛——算不算命中仍由 itemHits 判，口径不漂移。 */
    const rows = db.all<ItemRow>(
      `SELECT i.*, ${LOCAL_UPDATED_PROJECTION} FROM items i WHERE ${where}(
         i.text ${like} OR COALESCE(i.note,'') ${like}
         OR (json_valid(i.tags) AND EXISTS (
              SELECT 1 FROM json_each(i.tags) je WHERE je.value ${like}))
         OR (json_valid(i.next_steps) AND EXISTS (
              SELECT 1 FROM json_each(i.next_steps) je
              WHERE CASE je.type
                      WHEN 'object' THEN json_extract(je.value,'$.text')
                      WHEN 'text' THEN je.value ELSE NULL END ${like}))
         OR EXISTS (SELECT 1 FROM timeline t WHERE t.item_id = i.id AND (
              (t.action <> 'delay' AND t.content ${like})
              OR (t.action = 'delay' AND json_valid(t.content) AND (
                    COALESCE(json_extract(t.content,'$.reason'),'') ${like}
                    OR COALESCE(json_extract(t.content,'$.note'),'') ${like}))
              OR (t.action = 'delay' AND NOT json_valid(t.content) AND t.content ${like})))
       ) ORDER BY i.business_date DESC, i.created_at_ms DESC`,
      ...args, q, q, q, q, q, q, q, q,
    )
    if (!rows.length) return []

    /* 候选事项的时间线命中行——同一份解码口径：非延期比原文，
     * 延期比 reason/note（解析不出退回原文） */
    const tlRows = db.all<{ item_id: string; at_ms: number; action: string; content: string }>(
      `SELECT t.item_id, t.at_ms, t.action, t.content
       FROM timeline t JOIN items i ON i.id = t.item_id
       WHERE ${where}(
         (t.action <> 'delay' AND t.content ${like})
         OR (t.action = 'delay' AND json_valid(t.content) AND (
               COALESCE(json_extract(t.content,'$.reason'),'') ${like}
               OR COALESCE(json_extract(t.content,'$.note'),'') ${like}))
         OR (t.action = 'delay' AND NOT json_valid(t.content) AND t.content ${like}))
       ORDER BY t.at_ms DESC`,
      ...args, q, q, q, q,
    )
    const byItem = new Map<string, TimelineEntry[]>()
    for (const r of tlRows) {
      const e: TimelineEntry = { id: '', atMs: r.at_ms, action: r.action as TimelineEntry['action'], content: r.content }
      const arr = byItem.get(r.item_id)
      if (arr) arr.push(e); else byItem.set(r.item_id, [e])
    }

    const hits: SearchHit[] = []
    for (const r of rows) {
      const item = rowToItem(r)
      hits.push(...itemHits(item, byItem.get(item.id) ?? [], q, cutoff))
    }
    /* 组序钉死；组内沿用 SQL 的「业务日新→旧」序（sort 稳定） */
    hits.sort((a, b) => FIELD_ORDER.indexOf(a.field) - FIELD_ORDER.indexOf(b.field))
    return hits
  }

  const hits = scan(p.domain)
  const otherCount = p.domain === 'all' ? 0
    : new Set(scan(p.domain === 'work' ? 'daily' : 'work').map(h => h.item.id)).size
  return { hits, otherCount }
}
