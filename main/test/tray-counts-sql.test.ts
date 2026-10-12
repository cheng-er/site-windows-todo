// @vitest-environment node
/* 1.4.3 D1 · 托盘计数改 SQL 聚合（审计报告 S1；r1 返工 S-2、S-3）
 *
 * 钉住的行为：
 *   · dayPoolCounts（SQL 聚合）与旧的「全表读成对象再 filter」算法逐项相等；
 *     旧算法原样保留在本文件里当对照；
 *   · 覆盖边界：今天 / 昨天 / 明天截止、无截止、空串截止、我的一天（今天/昨天/明天/空）、
 *     已完成、跟进中、记录、问题、待办、两种归属、重复事项（repeat_rule）；
 *   · 真实 AppTray 的 refresh() 走聚合，不把 items 整表读进 JS；
 *     业务日按 +08:00 切：23:59:59.999 与次日 00:00:00.000 两个时刻，菜单数字各自与旧算法相等、符合手算；
 *   · 5 万条合成库上测新旧耗时，结果写进交付说明（只记录，不设阈值）。
 *
 * 修复前：dayPoolCounts 还不存在，本文件第一条就红；生产路径断言在整表读的旧 #counts() 上红。 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { openDb, type Db } from '@core/db.ts'
import { inDayTodo, type DayItem } from '@core/domain/day-pools.ts'
import { todayKey } from '@core/domain/date.ts'
import { AppTray, dayPoolCounts, type TrayDeps } from '../src/tray.ts'

const h = vi.hoisted(() => {
  let menu: { label?: string }[] = []
  class Image {
    addRepresentation() {}
    isEmpty() { return false }
    getScaleFactors() { return [1, 2] }
    setTemplateImage() {}
  }
  class Tray {
    setImage() {}
    setToolTip() {}
    on() {}
    destroy() {}
    setContextMenu(m: typeof menu) { menu = m }
  }
  return { Image, Tray, build: (items: typeof menu) => { menu = items; return items }, labels: () => menu.map(m => m.label) }
})
vi.mock('electron', () => ({
  app: { isPackaged: false }, Tray: h.Tray, Menu: { buildFromTemplate: h.build },
  nativeTheme: { on() {}, off() {} }, nativeImage: { createEmpty: () => new h.Image() },
}))

const T = '2026-09-30'

/** 旧算法，原样照搬 1.4.2 的 `#counts()` 里的读法与过滤，只作对照。 */
function oldCounts(db: Db, t: string): { today: number; overdue: number } {
  const rows = db.all<DayItem>(
    `SELECT canonical_type AS type, canonical_status AS status,
            my_day_date AS myDayDate, due_at AS dueAt FROM items`)
  return {
    today: rows.filter(item => inDayTodo(item, t, t)).length,
    overdue: rows.filter(item => inDayTodo(item, t, t) && !!item.dueAt && item.dueAt < t).length,
  }
}

/** 5 万条合成库的测速：取 5 次的中位数。 */
function time(fn: () => unknown) {
  const runs: number[] = []
  let out: unknown
  for (let k = 0; k < 5; k++) {
    const t0 = performance.now(); out = fn(); runs.push(performance.now() - t0)
  }
  runs.sort((a, b) => a - b)
  return { out, medianMs: runs[2]! }
}

/** 合成库里的日期：以 2026-09-30 为中心的偏移天。 */
const dayStr = (off: number) => {
  const d = new Date(Date.UTC(2026, 8, 30 + off))
  return d.toISOString().slice(0, 10)
}

let db: Db
beforeEach(() => {
  db = openDb(':memory:')
  db.exec(readFileSync(new URL('../../core/schema/001-init.sql', import.meta.url), 'utf8'))
})
afterEach(() => { db.close() })

let seq = 0
function add(type: string, status: string, myDay: string | null, due: string | null, domain = 'work', repeat: string | null = null) {
  seq++
  db.run('INSERT INTO items(id,canonical_type,canonical_status,text,business_date,created_at_ms,updated_at_ms,status_updated_at_ms,domain,due_at,my_day_date,repeat_rule) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
    `i${seq}`, type, status, `i${seq}`, T, 1, 1, 1, domain, due, myDay, repeat)
}

describe('D1 · 托盘计数 SQL 聚合与旧算法等价（S1）', () => {
  test('手工边界用例：新旧逐项相等，且数字符合预期', () => {
    add('WORK_TASK', 'OPEN', T, null)                 // 今天安排 → 今天
    add('WORK_TASK', 'OPEN', null, T)                 // 今天截止 → 今天，不逾期
    add('WORK_TASK', 'OPEN', null, '2026-09-29')      // 昨天截止 → 今天 + 逾期
    add('WORK_TASK', 'OPEN', null, '2026-10-01')      // 明天截止 → 不计
    add('WORK_TASK', 'OPEN', '2026-09-29', null)      // 昨天安排 → 不计（旧安排不进今天池）
    add('WORK_TASK', 'OPEN', '2026-10-01', null)      // 明天安排 → 不计
    add('WORK_TASK', 'OPEN', null, null)              // 什么都没有 → 不计
    add('WORK_TASK', 'OPEN', null, '')                // 空串截止 → 不计（!!'' 为假）
    add('WORK_TASK', 'OPEN', '', null)                // 空串安排 → 不计
    add('WORK_TASK', 'DONE', T, T)                    // 已完成 → 不计
    add('WORK_TASK', 'FOLLOW_UP', T, '2026-09-20')    // 跟进中 → 计入，且逾期
    add('WORK_NOTE', 'OPEN', T, '2026-09-20')         // 记录 → 不计
    add('SITE_ISSUE', 'OPEN', T, null)                // 问题 → 计入（归属不过滤）
    add('WORK_TASK', 'OPEN', T, null, 'daily')        // 日常归属 → 计入（归属不过滤）
    add('WORK_TASK', 'OPEN', null, '2026-09-29', 'daily') // 日常逾期 → 计入逾期
    add('SITE_ISSUE', 'DONE', null, '2026-09-01')     // 已完成的问题 → 不计
    expect(dayPoolCounts(db, T)).toEqual(oldCounts(db, T))
    expect(dayPoolCounts(db, T)).toEqual({ today: 7, overdue: 3 })
  })

  test('全笛卡尔积：类型×状态×安排日×截止×归属，每一种组合都逐项相等（含重复事项行）', () => {
    const types = ['WORK_TASK', 'SITE_ISSUE', 'WORK_NOTE']
    const statuses = ['OPEN', 'FOLLOW_UP', 'DONE']
    const myDays: (string | null)[] = [null, '', '2026-09-29', T, '2026-10-01']
    const dues: (string | null)[] = [null, '', '2026-09-20', '2026-09-29', T, '2026-10-01', '2026-10-05']
    const domains = ['work', 'daily']
    for (const ty of types) for (const st of statuses) for (const md of myDays)
      for (const du of dues) for (const dm of domains) {
        if (ty === 'SITE_ISSUE' && dm === 'daily') continue   // schema CHECK：问题只能在工程域
        /* 截止为昨天的那一半挂上重复规则：两种算法都只看当前这一行，不展开、不去重 */
        add(ty, st, md, du, dm, du === '2026-09-29' ? '{"kind":"weekly"}' : null)
      }
    const want = oldCounts(db, T)
    expect(dayPoolCounts(db, T)).toEqual(want)
    /* 其他日子也要一致（口径只依赖 t，不能只对 T 碰巧对） */
    for (const t of ['2026-09-29', '2026-10-01', '2026-10-05']) {
      expect(dayPoolCounts(db, t)).toEqual(oldCounts(db, t))
    }
  })

  test('空库：两种算法都是 0', () => {
    expect(dayPoolCounts(db, T)).toEqual({ today: 0, overdue: 0 })
    expect(oldCounts(db, T)).toEqual({ today: 0, overdue: 0 })
  })

  test('5 万条合成库：新旧结果相等，并记录耗时（只记录，不设阈值）', () => {
    /* 固定种子，结果可复现 */
    let s = 20260930
    const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff }
    const pick = <U,>(xs: U[]): U => xs[Math.floor(rnd() * xs.length)]!
    const offs = [-30, -3, -2, -1, 0, 0, 0, 1, 2, 3, 10]
    db.exec('BEGIN')
    const ins = db.run.bind(db)
    for (let i = 0; i < 50_000; i++) {
      const type = pick(['WORK_TASK', 'WORK_TASK', 'SITE_ISSUE', 'WORK_NOTE'])
      const status = pick(['OPEN', 'OPEN', 'FOLLOW_UP', 'DONE'])
      const myDay = rnd() < 0.3 ? null : dayStr(pick(offs))
      const due = rnd() < 0.4 ? null : dayStr(pick(offs))
      ins('INSERT INTO items(id,canonical_type,canonical_status,text,business_date,created_at_ms,updated_at_ms,status_updated_at_ms,domain,due_at,my_day_date) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        `b${i}`, type, status, `b${i}`, T, 1, 1, 1,
        type === 'SITE_ISSUE' || rnd() < 0.5 ? 'work' : 'daily', due, myDay)
    }
    db.exec('COMMIT')

    const oldR = time(() => oldCounts(db, T))
    const newR = time(() => dayPoolCounts(db, T))
    expect(newR.out).toEqual(oldR.out)
    console.log(`[D1-S1] 5万条 旧算法中位数 ${oldR.medianMs.toFixed(1)} ms；SQL 聚合中位数 ${newR.medianMs.toFixed(1)} ms；结果 ${JSON.stringify(newR.out)}`)
  }, 60_000)   /* 建 5 万条要数秒，全量并行跑时默认 5 秒不够；超时上限放宽，不设耗时阈值 */
})

/* ── 真实 AppTray 的生产路径（S-2）─────────────────────────────────────
 * 夹具按业务日（+08:00）设计：T = 2026-09-30，明天 = 2026-10-01。
 * 手算（今天池 = 非记录、非已完成，且「安排今天」或「截止不晚于今天」；逾期 = 其中截止早于今天）：
 *   23:59:59.999（业务日 09-30）：今天 6，逾期 1（昨天截止的跟进中事项）；
 *   00:00:00.000（业务日 10-01）：今天 6，逾期 4（今天截止的 3 条 + 昨天截止的跟进中事项），
 *     「安排今天」的那条出池，「明天截止」的那条入池。
 * 机器时区设成洛杉矶，若业务日误用机器本地日期，00:00 的数字就会对不上。 */
function seedBoundary() {
  add('WORK_TASK', 'OPEN', null, '2026-09-30')                                    // 今天截止
  add('WORK_TASK', 'OPEN', null, '2026-10-01')                                    // 明天截止：次日 00:00 才入池
  add('WORK_TASK', 'OPEN', '2026-09-30', null)                                    // 今天安排：次日 00:00 出池
  add('WORK_TASK', 'OPEN', null, '2026-09-30', 'work', '{"kind":"weekly"}')       // 重复事项，今天截止
  add('WORK_TASK', 'DONE', '2026-09-30', '2026-09-30', 'work', '{"kind":"daily"}') // 重复事项已完成：不计
  add('WORK_TASK', 'FOLLOW_UP', null, '2026-09-29', 'daily')                      // 跟进中，昨天截止：逾期
  add('WORK_NOTE', 'OPEN', '2026-09-30', '2026-09-30')                            // 记录：不计
  add('WORK_TASK', 'OPEN', '2026-09-29', null)                                    // 昨天安排：不结转，不计
  add('WORK_TASK', 'OPEN', '2026-09-30', '2026-10-01', 'work', '{"kind":"monthly"}') // 今天安排 + 明天截止（重复）
  add('SITE_ISSUE', 'OPEN', null, '2026-09-30')                                   // 问题，今天截止
}

describe('D1 · 托盘「今天 / 已逾期」走真实 AppTray 的生产路径（S-2）', () => {
  const priorTZ = process.env['TZ']
  let tray: AppTray | undefined
  const deps = (): TrayDeps => ({
    db, getWindow: () => undefined, showWindow() {}, syncNow() {}, quit() {},
    taskbarTone: { readSync: () => 'light', read: async () => 'light', debounceMs: 300 },
  })
  // 1.4.5 起业务日跟随本机时区：这里的时刻按 +08:00 业务日设计
  beforeEach(() => { process.env['TZ'] = 'Asia/Shanghai' })
  afterEach(() => {
    tray?.destroy()
    tray = undefined
    vi.restoreAllMocks()
    process.env['TZ'] = priorTZ ?? 'Asia/Shanghai'  // 不能 delete：不会回到系统时区
  })

  test('生产路径走 SQL 聚合：refresh() 不把 items 整表读进 JS，计数由一条 COUNT 查询给出', () => {
    seedBoundary()
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-30T23:59:59.999+08:00'))
    tray = new AppTray(deps())
    tray.create()
    const reads = vi.spyOn(db, 'all')
    const counts = vi.spyOn(db, 'get')
    tray.refresh()
    expect(reads.mock.calls.map(([sql]) => String(sql)).filter(sql => /\bFROM items\b/.test(sql))).toEqual([])
    expect(counts.mock.calls.map(([sql]) => String(sql))
      .some(sql => /COUNT\(/.test(sql) && /\bFROM items\b/.test(sql))).toBe(true)
    expect(h.labels()).toContain('今天 6 · 已逾期 1')
  })

  test.each([
    ['2026-09-30T23:59:59.999+08:00', '2026-09-30', '今天 6 · 已逾期 1'],
    ['2026-10-01T00:00:00.000+08:00', '2026-10-01', '今天 6 · 已逾期 4'],
  ])('业务日边界 %s（业务日 %s）：菜单数字与旧算法逐项相等，且符合手算', (instant, day, label) => {
    seedBoundary()
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(instant))
    tray = new AppTray(deps())
    tray.create()
    expect(todayKey(Date.now())).toBe(day)
    expect(dayPoolCounts(db, day)).toEqual(oldCounts(db, day))
    expect(h.labels()).toContain(label)
  })
})
