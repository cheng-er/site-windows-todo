/* 模板 —— 固定检查清单一键建多条
 *
 * 场景（`00-总体规划` §三）：每天开工前那几条固定要查的，
 * 一条条敲太慢；存成模板，一键建出来。
 *
 * ## 为什么存在 meta 里而不是新开一张表
 *
 * `app-db.ts` **拒绝自动迁移** ——schema 版本对不上就报错退出，
 * 这是有意的（悄悄改用户的库比报错糟得多）。所以加一张表就意味着
 * 一次显式迁移动作，而模板只是几条配置、从不做关系查询。
 *
 * `meta` 里存一个 JSON 数组，和同步配置的存法一致。**代价要说清楚**：
 * 模板多到几百条时全量读写会变慢——真到那天再迁表，现在为它加迁移不划算。
 *
 * ## 应用模板不是「批量插入」的捷径
 *
 * 每一条都走 `ItemService.create`，一条一个事务。
 * 图快在这里绕开 service 直接 INSERT 的话，
 * **时间线、发件箱、edit_log 全都不会写**——手机端收不到，审计也断了。
 */

import type { Db } from '../db.ts'
import type { Item, Template, TemplateRow } from '../types.ts'

export type { Template, TemplateRow }
import { DomainError } from '../domain/item.ts'

const KEY = 'templates'
/** 一个模板里最多几条。挡的是「误存了 500 条选中项」那种事故。 */
const MAX_ROWS = 50
const MAX_TEMPLATES = 30

/** 应用模板要用到的最小写接口。传 `ItemService` 即可。 */
export interface TemplateCreator {
  create(input: { type: Item['type']; text: string; category?: Item['category'] }):
    { item: Item }
  setDomain(id: string, domain: 'work' | 'daily'): unknown
}

export class TemplateService {
  readonly #db: Db
  readonly #newId: () => string

  constructor(db: Db, newId: () => string) {
    this.#db = db
    this.#newId = newId
  }

  list(): Template[] {
    const row = this.#db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', KEY)
    if (!row?.v) return []
    try {
      const parsed = JSON.parse(row.v) as unknown
      return Array.isArray(parsed) ? parsed.filter(isTemplate) : []
    } catch {
      /* 坏 JSON 退化成空列表，不让一条脏数据把设置页打不开。
       * 与 `FilterService` 同样的处置。 */
      return []
    }
  }

  save(input: { id?: string; name: string; rows: TemplateRow[] }): Template {
    const name = input.name.trim()
    if (!name) throw new DomainError('BAD_FIELD', '模板名不能为空')
    if (input.rows.length === 0) throw new DomainError('BAD_FIELD', '模板至少要有一条')
    if (input.rows.length > MAX_ROWS) {
      throw new DomainError('BAD_FIELD', `一个模板最多 ${MAX_ROWS} 条（收到 ${input.rows.length} 条）`)
    }

    const all = this.list()
    const id = input.id ?? this.#newId()
    const next: Template = { id, name, rows: input.rows }
    const at = all.findIndex(t => t.id === id)
    if (at >= 0) all[at] = next
    else {
      if (all.length >= MAX_TEMPLATES) {
        throw new DomainError('BAD_FIELD', `最多 ${MAX_TEMPLATES} 个模板`)
      }
      all.push(next)
    }
    this.#write(all)
    return next
  }

  remove(id: string): void {
    const all = this.list()
    const left = all.filter(t => t.id !== id)
    if (left.length === all.length) throw new DomainError('NOT_FOUND', '模板不存在')
    this.#write(left)
  }

  /**
   * 一键建多条。
   *
   * **不做「全成功或全失败」**：建到第三条时坏了，前两条留着比全撤了好——
   * 用户看到「建了 2 条，第 3 条失败」能自己补，全撤了他得从头再来一遍。
   * 逐条失败只返回标题和通用提示；异常原文与 INTERNAL 一样写日志。
   */
  apply(id: string, creator: TemplateCreator, domain: 'work' | 'daily' | 'all' = 'work'): { created: string[]; failed: string[] } {
    const t = this.list().find(x => x.id === id)
    if (!t) throw new DomainError('NOT_FOUND', '模板不存在')

    const created: string[] = []
    const failed: string[] = []
    for (const r of t.rows) {
      try {
        created.push(this.#db.tx(() => {
          const item = creator.create({ type: r.type, text: r.text, category: r.category }).item
          if (r.type !== 'SITE_ISSUE' && domain === 'daily') creator.setDomain(item.id, 'daily')
          return item.id
        }))
      } catch (e) {
        console.error('templates.apply: INTERNAL 原始异常：', e)
        failed.push(`${r.text}：操作没有完成，请重试。`)
      }
    }
    return { created, failed }
  }

  #write(all: Template[]): void {
    this.#db.run(
      'INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
      KEY, JSON.stringify(all))
  }
}

const TYPES = new Set(['SITE_ISSUE', 'WORK_TASK', 'WORK_NOTE'])

/** 存进去的是我们自己写的，但**读出来的可能是任何东西**（手改过、旧版本写的）。 */
function isTemplate(v: unknown): v is Template {
  if (v === null || typeof v !== 'object') return false
  const t = v as Record<string, unknown>
  return typeof t['id'] === 'string' && typeof t['name'] === 'string'
    && Array.isArray(t['rows'])
    && t['rows'].every(r => r !== null && typeof r === 'object'
      && typeof (r as Record<string, unknown>)['text'] === 'string'
      && TYPES.has((r as Record<string, unknown>)['type'] as string))
}
