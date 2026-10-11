import { addDays, todayKey } from '../domain/date.ts'
import { itemHits } from '../service/search.ts'
import { localUpdatedAt } from '../service/mapper.ts'
import type { ItemService } from '../service/items.ts'
import type { Item, SearchHit } from '../types.ts'
import type { AskQuery } from './contracts.ts'

/** 与 items.search 的命中判定保持同一函数引用；查询直接走 service.search。 */
export const askHitMatcher = itemHits
export interface AskMatch { item: Item; hits: SearchHit[] }
const dateValue = (it: Item, field: NonNullable<AskQuery['dateField']>): string | undefined =>
  field === 'planDate' ? it.myDayDate : field === 'updatedAtMs' ? todayKey(localUpdatedAt(it)) : it[field]
const overdue = (it: Item, today: string): boolean => it.type !== 'WORK_NOTE' && it.status !== 'DONE' && !!it.dueAt && it.dueAt < today
export const askOverdue = overdue
export function askComparator(query: AskQuery, today: string): (a: AskMatch, b: AskMatch) => number {
  const rank = (it: Item): number => overdue(it, today) ? 0
    : it.type !== 'WORK_NOTE' && it.status !== 'DONE' && !!it.dueAt && it.dueAt >= today && it.dueAt <= addDays(today, 7) ? 1
      : it.priority === 'high' ? 2 : 3
  return ({ item: a }, { item: b }) => {
    if (query.sort === 'updatedAtMs') return localUpdatedAt(b) - localUpdatedAt(a) || a.id.localeCompare(b.id)
    if (query.sort) {
      const av = dateValue(a, query.sort), bv = dateValue(b, query.sort)
      const order = av === bv ? 0 : av === undefined ? 1 : bv === undefined ? -1 : av.localeCompare(bv)
      if (order) return order
    } else {
      const order = rank(a) - rank(b)
      if (order) return order
    }
    return localUpdatedAt(b) - localUpdatedAt(a) || a.id.localeCompare(b.id)
  }
}
export function findAskItems(svc: Pick<ItemService, 'search' | 'list'>, q: AskQuery, today: string): AskMatch[] {
  const matches = new Map<string, AskMatch>()
  if (q.keywords.length) {
    for (const keyword of q.keywords) {
      const result = svc.search({ q: keyword, domain: q.domain, includeDone: true, types: q.types })
      for (const hit of result.hits) {
        const m = matches.get(hit.item.id) ?? { item: hit.item, hits: [] }
        if (!m.hits.some(h => h.field === hit.field && h.snippet === hit.snippet && h.atMs === hit.atMs)) m.hits.push(hit)
        matches.set(hit.item.id, m)
      }
    }
  } else for (const item of svc.list()) matches.set(item.id, { item, hits: [] })
  return [...matches.values()].filter(({ item: it }) => {
    if (q.domain !== 'all' && it.domain !== q.domain) return false
    if (q.types.length && !q.types.includes(it.type)) return false
    if (q.status === 'open' && it.status === 'DONE' || q.status === 'done' && it.status !== 'DONE') return false
    if (q.dateField) {
      const date = dateValue(it, q.dateField)
      if (!date || date < q.from! || date > q.to!) return false
    }
    return true
  }).toSorted(askComparator(q, today)).slice(0, 60)
}
