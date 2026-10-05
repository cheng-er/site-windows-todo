/* P1 批次 7：随手记保存 —— items.createDrafts
 *
 * 盯住任务单 §3.3「保存」：
 *   · 勾选的草稿在**同一个事务**里全部建好：类型、标题、归属、安排日、截止日、提醒；
 *   · 中途出错整个回滚——一条都不留，revision 不涨、不广播；
 *   · 方法是 local-only（归属、安排日都是电脑本地概念），远程方法清单不变（rpc.test.ts 钉着）；
 *   · 问题一律归工程、问题必须有分类——违反就整批失败，不悄悄改掉。
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { businessDateTimeParts, parseReminderInstant } from '../src/domain/date.ts'
import { makeHarness, countRows } from './helpers.ts'
import { METHODS, RpcError } from '../src/rpc.ts'
import { META_CAPTURE_STATE, META_CAPTURE_BATCHES } from '../src/types.ts'

const DAY = '2026-09-29'

function env() {
  const h = makeHarness()
  h.clock.setDay(DAY)
  return h
}

interface ItemLike {
  id: string
  type: string
  text: string
  category?: string
  domain: string
  myDayDate?: string
  dueAt?: string
  remindAt?: string
  businessDate: string
  timeline: { action: string; content: string }[]
}
const itemsOf = (r: unknown) => (r as { items: ItemLike[] }).items

const TABLES = ['items', 'timeline', 'sync_outbox', 'edit_log'] as const
const snapshot = (h: ReturnType<typeof env>) =>
  Object.fromEntries(TABLES.map(t => [t, countRows(h.db, t)]))

describe('items.createDrafts：一次建多条', () => {
  it('类型、标题、归属、安排日、截止、提醒一次写好', () => {
    const h = env()
    const out = itemsOf(h.rpc.dispatch('items.createDrafts', {
      drafts: [
        {
          type: 'WORK_TASK', text: '给监理回电话', domain: 'work',
          planDate: '2026-09-30', remindAt: '2026-09-30 15:00:00',
        },
        {
          type: 'WORK_TASK', text: '交电费', domain: 'daily',
          dueAt: '2026-10-02',
        },
        {
          type: 'SITE_ISSUE', text: '5 号楼外架连墙件缺两处', category: '安全', domain: 'work',
        },
      ],
    }))
    assert.equal(out.length, 3)

    const a = h.svc.get(out[0]!.id)
    assert.equal(a.text, '给监理回电话')
    assert.equal(a.type, 'WORK_TASK')
    assert.equal(a.domain, 'work')
    assert.equal(a.myDayDate, '2026-09-30')
    const p = businessDateTimeParts(parseReminderInstant(a.remindAt!)!)
    assert.deepEqual(p, { date: '2026-09-30', hour: 15, minute: 0 })

    const b = h.svc.get(out[1]!.id)
    assert.equal(b.domain, 'daily')
    assert.equal(b.dueAt, '2026-10-02')
    assert.equal(b.myDayDate, undefined)
    assert.equal(b.remindAt, undefined)

    const c = h.svc.get(out[2]!.id)
    assert.equal(c.type, 'SITE_ISSUE')
    assert.equal(c.category, '安全')
    assert.equal(c.domain, 'work')
  })

  it('提醒走发件箱（remind 事件），归属独立入发件箱——和主窗口新建再改的口径一致', () => {
    const h = env()
    const out = itemsOf(h.rpc.dispatch('items.createDrafts', {
      drafts: [{
        type: 'WORK_TASK', text: '体检', domain: 'daily',
        planDate: '2026-10-01', remindAt: '2026-10-01 09:00:00',
      }],
    }))
    const id = out[0]!.id
    const events = h.db.all<{ event: string }>(
      'SELECT event FROM sync_outbox WHERE item_id = ? ORDER BY id', id).map(r => r.event)
    assert.deepEqual(events, ['create', 'domain', 'remind'])
  })

  it('记录的日期写进业务日；和今天一样就不多记一笔', () => {
    const h = env()
    const out = itemsOf(h.rpc.dispatch('items.createDrafts', {
      drafts: [
        { type: 'WORK_NOTE', text: '三楼闭水试验做完', domain: 'work', businessDate: '2026-09-28' },
        { type: 'WORK_NOTE', text: '今天的记录', domain: 'work', businessDate: DAY },
      ],
    }))
    assert.equal(h.svc.get(out[0]!.id).businessDate, '2026-09-28')
    const b = h.svc.get(out[1]!.id)
    assert.equal(b.businessDate, DAY)
    assert.deepEqual(b.timeline.map(t => t.action), ['create'])
  })

  it('一次保存只涨一次 revision、只广播一次', () => {
    const h = env()
    const before = h.svc.revision
    h.rpc.dispatch('items.createDrafts', {
      drafts: [
        { type: 'WORK_TASK', text: '一', domain: 'daily', remindAt: '2026-09-30 09:00:00' },
        { type: 'WORK_TASK', text: '二', domain: 'work' },
      ],
    })
    assert.equal(h.svc.revision, before + 1)
    assert.deepEqual(h.broadcasts, [before + 1])
  })
})

describe('items.createDrafts：一个事务，出错整批回滚', () => {
  const failing: [string, Record<string, unknown>][] = [
    ['问题记成日常', { type: 'SITE_ISSUE', text: '渗水', category: '质量', domain: 'daily' }],
    ['问题没分类', { type: 'SITE_ISSUE', text: '渗水', domain: 'work' }],
    ['安排日不是真实日期', { type: 'WORK_TASK', text: 'x', domain: 'work', planDate: '2026-02-30' }],
    ['截止日不是真实日期', { type: 'WORK_TASK', text: 'x', domain: 'work', dueAt: '2026-13-01' }],
  ]
  for (const [name, bad] of failing) {
    it(`第二条${name} → 第一条也不留`, () => {
      const h = env()
      const before = snapshot(h)
      const rev = h.svc.revision
      assert.throws(
        () => h.rpc.dispatch('items.createDrafts', {
          drafts: [
            { type: 'WORK_TASK', text: '先建好的一条', domain: 'daily', remindAt: '2026-09-30 09:00:00' },
            bad,
          ],
        }),
        (e: unknown) => e instanceof RpcError && e.code === 'BAD_FIELD')
      assert.deepEqual(snapshot(h), before)
      assert.equal(h.svc.revision, rev)
      assert.deepEqual(h.broadcasts, [])
    })
  }

  it('一条都没有 → BAD_FIELD，不写库', () => {
    const h = env()
    const before = snapshot(h)
    assert.throws(() => h.rpc.dispatch('items.createDrafts', { drafts: [] }),
      (e: unknown) => e instanceof RpcError && e.code === 'BAD_FIELD')
    assert.deepEqual(snapshot(h), before)
  })

  it('参数形状不对 → BAD_PARAMS（字段白名单，不收版本戳之类）', () => {
    const h = env()
    for (const bad of [
      {},
      { drafts: [{ type: 'WORK_TASK', text: '', domain: 'work' }] },
      { drafts: [{ type: 'WORK_TASK', text: 'x', domain: 'all' }] },
      { drafts: [{ type: 'WORK_TASK', text: 'x', domain: 'work', statusUpdatedAtMs: 1 }] },
      { drafts: [{ type: 'WORK_TASK', text: 'x', domain: 'work', remindAt: '明天' }] },
    ]) {
      assert.throws(() => h.rpc.dispatch('items.createDrafts', bad),
        (e: unknown) => e instanceof RpcError && e.code === 'BAD_PARAMS')
    }
  })
})

describe('items.createDrafts 是 local-only', () => {
  it('权限标记 local-only、kind 是 write', () => {
    assert.equal(METHODS['items.createDrafts']?.permission, 'local-only')
    assert.equal(METHODS['items.createDrafts']?.kind, 'write')
  })

  it('远程调一律 FORBIDDEN，参数合法也不行', () => {
    const h = env()
    assert.throws(
      () => h.rpc.dispatch('items.createDrafts',
        { drafts: [{ type: 'WORK_TASK', text: 'x', domain: 'work' }] }, 'remote'),
      (e: unknown) => e instanceof RpcError && e.code === 'FORBIDDEN')
    assert.equal(countRows(h.db, 'items'), 0)
  })

  it('capture.* 门面方法全是 local-only', () => {
    const names = Object.keys(METHODS).filter(n => n.startsWith('capture.'))
    assert.ok(names.length > 0)
    for (const n of names) assert.equal(METHODS[n]!.permission, 'local-only', n)
  })
})

/* ── 返工 r2 · F1：保存和清草稿同一个事务；同一批只存一次 ────────────
 * 终验复现：保存成功后「已记下」停留期间退出，重启还能恢复这批草稿、再存一次就重复。
 * 决定：createDrafts 在写事项的同一个事务里删掉 meta 里的随手记暂存；
 *       每批带批次 ID，提交过的记下来，同一批再来什么都不写、回「已保存过」。 */
const stash = (h: ReturnType<typeof env>, v = '{"text":"明天下午三点给监理回电话"}') =>
  h.db.run('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', META_CAPTURE_STATE, v)
const stashed = (h: ReturnType<typeof env>) =>
  h.db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_CAPTURE_STATE)?.v

describe('items.createDrafts：清暂存与建事项同一个事务（r2 F1）', () => {
  it('成功：事项建好的同时暂存的草稿已经没了（不靠界面清）', () => {
    const h = env()
    stash(h)
    h.rpc.dispatch('items.createDrafts', { batchId: 'b-1', drafts: [{ type: 'WORK_TASK', text: '给监理回电话', domain: 'work' }] })
    assert.equal(countRows(h.db, 'items'), 1)
    assert.equal(stashed(h), undefined)
  })

  it('失败回滚：暂存的草稿原样留着，批次也不记（改好再存照常写）', () => {
    const h = env()
    stash(h)
    assert.throws(() => h.rpc.dispatch('items.createDrafts', {
      batchId: 'b-1',
      drafts: [{ type: 'WORK_TASK', text: '一', domain: 'work' }, { type: 'SITE_ISSUE', text: '渗水', domain: 'work' }],
    }))
    assert.equal(stashed(h), '{"text":"明天下午三点给监理回电话"}')
    assert.equal(countRows(h.db, 'items'), 0)
    h.rpc.dispatch('items.createDrafts', {
      batchId: 'b-1',
      drafts: [{ type: 'WORK_TASK', text: '一', domain: 'work' }, { type: 'SITE_ISSUE', text: '渗水', category: '质量', domain: 'work' }],
    })
    assert.equal(countRows(h.db, 'items'), 2)
  })

  for (const n of [1, 3]) {
    it(`同一批次第二次提交（${n} 条）：什么都不写，回「已保存过」`, () => {
      const h = env()
      const drafts = Array.from({ length: n }, (_, i) => ({ type: 'WORK_TASK', text: `第 ${i + 1} 条`, domain: 'work' }))
      h.rpc.dispatch('items.createDrafts', { batchId: 'b-x', drafts })
      const before = snapshot(h)
      const rev = h.svc.revision
      /* 模拟：退出前暂存没来得及清（或旧版本留下的），重启后又提交了同一批 */
      stash(h, '{"text":"残留"}')
      const again = h.rpc.dispatch('items.createDrafts', { batchId: 'b-x', drafts }) as { alreadySaved?: boolean; items: unknown[] }
      assert.equal(again.alreadySaved, true)
      assert.deepEqual(again.items, [])
      assert.deepEqual(snapshot(h), before)
      assert.equal(h.svc.revision, rev)
      /* 已保存过也把残留的暂存清掉——界面据此当成功、清空 */
      assert.equal(stashed(h), undefined)
    })
  }

  it('不同批次各写各的；批次账有上限，不无限长', () => {
    const h = env()
    for (let i = 0; i < 260; i++) {
      h.rpc.dispatch('items.createDrafts', { batchId: `b-${i}`, drafts: [{ type: 'WORK_NOTE', text: `n${i}`, domain: 'work' }] })
    }
    assert.equal(countRows(h.db, 'items'), 260)
    const kept = JSON.parse(h.db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_CAPTURE_BATCHES)!.v) as string[]
    assert.ok(kept.length <= 200)
    assert.ok(kept.includes('b-259'))
  })

  it('批次 ID 形状不对 → BAD_PARAMS', () => {
    const h = env()
    for (const batchId of ['', 1, 'x'.repeat(65)]) {
      assert.throws(() => h.rpc.dispatch('items.createDrafts', { batchId, drafts: [{ type: 'WORK_TASK', text: 'x', domain: 'work' }] }),
        (e: unknown) => e instanceof RpcError && e.code === 'BAD_PARAMS')
    }
  })
})
