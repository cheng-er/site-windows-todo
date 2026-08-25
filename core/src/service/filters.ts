/* 保存的筛选 —— 电脑本地表，不同步
 *
 * 比事项简单得多：没有版本戳、没有发件箱、不进时间线。
 * 但**仍然走同一个事务与 revision 机制**，
 * 否则左栏的筛选列表不会跟着广播刷新，多窗口就会各看各的。
 */

import type { Db } from '../db.ts'
import type { Filter, SavedFilter } from '../types.ts'
import { DomainError } from '../domain/item.ts'

interface Row { id: string; name: string; filter: string; sort_order: number }

export class FilterService {
  readonly #db: Db
  readonly #newId: () => string

  constructor(db: Db, newId: () => string) {
    this.#db = db
    this.#newId = newId
  }

  list(): SavedFilter[] {
    return this.#db
      .all<Row>('SELECT * FROM saved_filters ORDER BY sort_order, name')
      .map(r => ({
        id: r.id,
        name: r.name,
        // 坏 JSON 退化成空筛选，不让一条脏数据把整个左栏打不开
        filter: safeParse(r.filter),
        sortOrder: r.sort_order,
      }))
  }

  save(input: { id?: string; name: string; filter: Filter }): SavedFilter {
    const name = input.name.trim()
    if (!name) throw new DomainError('BAD_FIELD', '清单名不能为空')

    const id = input.id ?? this.#newId()
    const json = JSON.stringify(input.filter)

    this.#db.run(
      `INSERT INTO saved_filters (id, name, filter, sort_order)
       VALUES (?, ?, ?, COALESCE((SELECT MAX(sort_order) + 1 FROM saved_filters), 0))
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, filter = excluded.filter`,
      id, name, json,
    )
    const row = this.#db.get<Row>('SELECT * FROM saved_filters WHERE id = ?', id)!
    return { id: row.id, name: row.name, filter: safeParse(row.filter), sortOrder: row.sort_order }
  }

  remove(id: string): void {
    const r = this.#db.run('DELETE FROM saved_filters WHERE id = ?', id)
    if (Number(r.changes) === 0) throw new DomainError('NOT_FOUND', '筛选不存在')
  }
}

function safeParse(s: string): Filter {
  try {
    const v: unknown = JSON.parse(s)
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Filter : {}
  } catch {
    return {}
  }
}
