/* 测试脚手架
 *
 * 这些测试用 `node --test` 跑，**不装任何测试框架**（Node 24 自带 runner ＋ 类型剥离）。
 * 顺带还证明了一件事：core/ 真的能脱离 Electron 单独跑——
 * 这正是 `docs/architecture/01-架构-进程分工与传输壳.md` §3.1 那条分层约束，测得通就说明分层真的分开了。
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { openDb, type Db } from '../src/db.ts'
import { ItemService, type Clock, type Ids } from '../src/service/items.ts'
import { FilterService } from '../src/service/filters.ts'
import { TemplateService } from '../src/service/templates.ts'
import { Rpc } from '../src/rpc.ts'

const SCHEMA = readFileSync(
  fileURLToPath(new URL('../schema/001-init.sql', import.meta.url)), 'utf8',
)

/** 可拨动的时钟。**测试不依赖真实时间**，否则时间戳断言会随机翻车。 */
export class FakeClock implements Clock {
  #ms: number
  #day: string
  constructor(ms = 1_770_000_000_000, day = '2026-02-02') { this.#ms = ms; this.#day = day }
  nowMs(): number { return this.#ms }
  today(): string { return this.#day }
  tick(by = 1000): void { this.#ms += by }
  setDay(d: string): void { this.#day = d }
}

/** 确定性 id。真实实现在 main 里，这里只要可预测。 */
export class SeqIds implements Ids {
  #n = 0
  item(): string { return `it-${++this.#n}` }
  timeline(): string { return `tl-${++this.#n}` }
  batch(): string { return `b-${++this.#n}` }
}

export interface Harness {
  db: Db
  svc: ItemService
  rpc: Rpc
  clock: FakeClock
  /** 广播收到的 revision 序列 */
  broadcasts: number[]
  /** 直接插一条事项，绕过服务层——用来准备初始状态 */
  seed(patch?: Partial<SeedRow>): string
}

interface SeedRow {
  id: string
  type: string
  status: string
  text: string
  dueAt: string | null
  repeat: string | null
  myDayDate: string | null
  category: string | null
}

let seq = 0

/** 每个测试一个独立的内存库。互不影响，也不碰任何真实文件。 */
export function makeHarness(): Harness {
  const db = openDb(':memory:')
  db.exec(SCHEMA)

  const clock = new FakeClock()
  const svc = new ItemService({ db, clock, ids: new SeqIds() })
  const broadcasts: number[] = []
  const filters = new FilterService(db, () => `f-${++seq}`)
  const templates = new TemplateService(db, () => `tpl-${++seq}`)
  const rpc = new Rpc({ items: svc, filters, templates, sync: null, saveFile: null, remote: null }, rev => broadcasts.push(rev))

  const seed = (patch: Partial<SeedRow> = {}): string => {
    const id = patch.id ?? `seed-${++seq}`
    db.run(
      `INSERT INTO items (id, canonical_type, canonical_status, text, business_date,
         created_by, created_at_ms, updated_at_ms, status_updated_at_ms,
         due_at, repeat_rule, my_day_date, category)
       VALUES (?,?,?,?,?, 'pc', 1000, 1000, 1000, ?,?,?,?)`,
      id,
      patch.type ?? 'WORK_TASK',
      patch.status ?? 'OPEN',
      patch.text ?? '测试事项',
      '2026-02-01',
      patch.dueAt ?? null,
      patch.repeat ?? null,
      patch.myDayDate ?? null,
      patch.category ?? null,
    )
    return id
  }

  return { db, svc, rpc, templates, clock, broadcasts, seed }
}

export const countRows = (db: Db, table: string): number =>
  db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n

/** 测试用的确定性 delivery_id。走真实注入形态，不是稳定 hash。 */
export function seqDeliveryId(prefix = 'd'): () => string {
  let n = 0
  return () => `${prefix}-${++n}`
}
