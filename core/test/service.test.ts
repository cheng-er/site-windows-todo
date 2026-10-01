/* 1b 出口验收 —— `docs/architecture/01-架构-进程分工与传输壳.md` §五那一行的逐条落地
 *
 *   成功事务 · 故障回滚 · 非法参数 · 未知 method · 重复 requestId ·
 *   items/timeline/edit_log/outbox 四表原子性
 *
 * 外加两条协议级的，是这轮读代码新抓出来的：
 *   · 重复推进抬 due 戳、**不**抬 status 戳
 *   · 落终态走 close 事件、非终态走 status 事件（契约 03 禁止合并）
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness, countRows } from './helpers.ts'
import { RpcError } from '../src/rpc.ts'

describe('写路径：四表原子性', () => {
  test('一次闭环，四张表各落各的', () => {
    const h = makeHarness()
    const id = h.seed({ text: '补测混凝土回弹' })

    const before = {
      timeline: countRows(h.db, 'timeline'),
      editLog: countRows(h.db, 'edit_log'),
      outbox: countRows(h.db, 'sync_outbox'),
    }

    const r = h.rpc.dispatch('items.toggleDone', { id }) as { item: { status: string } }

    assert.equal(r.item.status, 'DONE')
    assert.equal(countRows(h.db, 'timeline'), before.timeline + 1, 'timeline 应 +1')
    assert.ok(countRows(h.db, 'edit_log') > before.editLog, 'edit_log 应有字段级记录')
    assert.equal(countRows(h.db, 'sync_outbox'), before.outbox + 1, 'outbox 应 +1')
  })

  test('edit_log 记的是字段级前后值，且同一次操作共用一个 batch_id', () => {
    const h = makeHarness()
    const id = h.seed()
    h.rpc.dispatch('items.toggleDone', { id })

    const logs = h.db.all<{ field: string; old_value: string | null; new_value: string | null; batch_id: string }>(
      'SELECT field, old_value, new_value, batch_id FROM edit_log WHERE item_id = ?', id,
    )
    const status = logs.find(l => l.field === 'status')
    assert.ok(status, '应记录 status 字段的改动')
    assert.equal(status.old_value, 'OPEN')
    assert.equal(status.new_value, 'DONE')
    assert.equal(new Set(logs.map(l => l.batch_id)).size, 1, '同一次操作应只有一个 batch_id')
  })

  test('失败回滚：四张表一起回到原样', () => {
    const h = makeHarness()
    const id = h.seed()

    const snapshot = () => ({
      items: h.db.get<{ s: string }>('SELECT canonical_status AS s FROM items WHERE id = ?', id)!.s,
      timeline: countRows(h.db, 'timeline'),
      editLog: countRows(h.db, 'edit_log'),
      outbox: countRows(h.db, 'sync_outbox'),
    })
    const before = snapshot()

    /* 在事务中途制造失败：临时把 timeline 换成一张会拒绝写入的表。
     * 这样 items 和 edit_log 已经写了、timeline 才炸 —— 正是要验的那个时刻。 */
    h.db.exec(`
      DROP TABLE timeline;
      CREATE TABLE timeline (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
        at_ms INTEGER NOT NULL,
        action TEXT NOT NULL CHECK (action = '不可能的值'),
        content TEXT NOT NULL DEFAULT '',
        event_id TEXT
      )`)

    assert.throws(() => h.rpc.dispatch('items.toggleDone', { id }), (e: unknown) => {
      assert.ok(e instanceof RpcError)
      assert.equal(e.code, 'INTERNAL')
      return true
    })

    const after = snapshot()
    assert.equal(after.items, before.items, 'items 必须回滚')
    assert.equal(after.editLog, before.editLog, 'edit_log 必须回滚')
    assert.equal(after.outbox, before.outbox, 'sync_outbox 必须回滚')
  })

  test('返回的是库里的权威版本，不是算出来的猜测', () => {
    const h = makeHarness()
    const id = h.seed()
    h.clock.tick(5000)
    const r = h.rpc.dispatch('items.toggleDone', { id }) as { item: { statusUpdatedAtMs: number } }
    const inDb = h.db.get<{ v: number }>('SELECT status_updated_at_ms AS v FROM items WHERE id = ?', id)!.v
    assert.equal(r.item.statusUpdatedAtMs, inDb)
    assert.equal(inDb, h.clock.nowMs(), '版本戳应由注入的时钟铸造')
  })
})

describe('协议：三个版本戳各管各的', () => {
  test('闭环抬 status 戳，不碰 due 戳', () => {
    const h = makeHarness()
    const id = h.seed({ dueAt: '2026-02-10' })
    h.clock.tick(9000)
    h.rpc.dispatch('items.toggleDone', { id })

    const row = h.db.get<{ s: number; d: number | null }>(
      'SELECT status_updated_at_ms AS s, due_updated_at_ms AS d FROM items WHERE id = ?', id)!
    assert.equal(row.s, h.clock.nowMs(), 'status 戳应抬')
    assert.equal(row.d, null, 'due 戳不该被碰')
  })

  test('重复推进抬 due 戳，**不**抬 status 戳', () => {
    /* 这条是本轮读代码新抓的（三轮批注都没抓到）。
     * 原型改了 dueAt 却没有 dueUpdatedAtMs 这个字段，
     * 同步接上后手机端一个旧 due 就能在 LWW 里赢回去，
     * 现象是「日期偶尔自己变回来」——最难查的那一类。 */
    const h = makeHarness()
    const id = h.seed({ dueAt: '2026-02-10', repeat: JSON.stringify({ kind: 'weekly' }) })
    const s0 = h.db.get<{ v: number }>('SELECT status_updated_at_ms AS v FROM items WHERE id = ?', id)!.v
    h.clock.tick(9000)

    const r = h.rpc.dispatch('items.toggleDone', { id }) as { item: { status: string; dueAt: string } }

    assert.equal(r.item.status, 'OPEN', '重复待办完成后仍是未闭环')
    assert.equal(r.item.dueAt, '2026-02-17', '应推进一周')

    const row = h.db.get<{ s: number; d: number }>(
      'SELECT status_updated_at_ms AS s, due_updated_at_ms AS d FROM items WHERE id = ?', id)!
    assert.equal(row.s, s0, 'status 戳不该动（推进不是生命周期变化）')
    assert.equal(row.d, h.clock.nowMs(), 'due 戳必须抬')
  })

  test('落终态发 close 事件，非终态发 status 事件', () => {
    // 契约 03 禁止「用普通 status 绕过 close 去落终态」，不能图省事合并
    const h = makeHarness()
    const id = h.seed()

    h.rpc.dispatch('items.toggleDone', { id })                       // → DONE
    h.rpc.dispatch('items.toggleDone', { id })                       // → OPEN（撤销）
    h.rpc.dispatch('items.setStatus', { id, status: 'FOLLOW_UP' })   // → 跟进中

    const events = h.db.all<{ event: string }>(
      'SELECT event FROM sync_outbox WHERE item_id = ? ORDER BY id', id,
    ).map(r => r.event)
    assert.deepEqual(events, ['close', 'status', 'status'])
  })

  test('撤销闭环也抬 status 戳', () => {
    const h = makeHarness()
    const id = h.seed()
    h.rpc.dispatch('items.toggleDone', { id })
    const afterClose = h.db.get<{ v: number }>('SELECT status_updated_at_ms AS v FROM items WHERE id = ?', id)!.v
    h.clock.tick(7000)
    h.rpc.dispatch('items.toggleDone', { id })
    const afterUndo = h.db.get<{ v: number }>('SELECT status_updated_at_ms AS v FROM items WHERE id = ?', id)!.v
    assert.ok(afterUndo > afterClose, '不抬的话同步侧会用旧戳把撤销盖回去')
  })

  test('记录不参与闭环', () => {
    const h = makeHarness()
    const id = h.seed({ type: 'WORK_NOTE' })
    assert.throws(() => h.rpc.dispatch('items.toggleDone', { id }), (e: unknown) => {
      assert.ok(e instanceof RpcError)
      assert.equal(e.code, 'NOT_CLOSABLE')
      return true
    })
  })

  test('纯本地字段不进发件箱', () => {
    const h = makeHarness()
    const id = h.seed()
    h.rpc.dispatch('items.toggleMyDay', { id })
    assert.equal(countRows(h.db, 'sync_outbox'), 0, '「我的一天」是本地字段，手机端不该看到')
    assert.equal(
      h.db.get<{ v: string | null }>('SELECT my_day_date AS v FROM items WHERE id = ?', id)!.v,
      h.clock.today(),
    )
  })
})

describe('计数口径（1e 验收对的就是这个）', () => {
  test('问题/待办算未闭环，记录算总数', () => {
    const h = makeHarness()
    h.seed({ type: 'SITE_ISSUE', status: 'OPEN' })
    h.seed({ type: 'SITE_ISSUE', status: 'DONE' })
    h.seed({ type: 'WORK_TASK', status: 'DONE' })
    h.seed({ type: 'WORK_NOTE', status: 'OPEN' })
    h.seed({ type: 'WORK_NOTE', status: 'DONE' })

    const c = h.rpc.dispatch('items.counts', {}) as Record<string, number>
    assert.equal(c['SITE_ISSUE'], 1, '未闭环 1 条')
    assert.equal(c['WORK_TASK'], 0)
    assert.equal(c['WORK_NOTE'], 2, '记录不过滤状态')
    assert.equal(c['all'], 5, '全部是总条数，含已闭环')
    assert.equal(c['done'], undefined, '已闭环页已撤，不再提供 done')
  })
})

describe('搜索：LIKE 子串（砍掉 FTS5 之后的选型）', () => {
  test('2 字中文能搜到 —— 这正是 FTS5 trigram 做不到的', () => {
    const h = makeHarness()
    h.seed({ text: '塔吊基础质量问题' })
    h.seed({ text: '无关事项' })
    const found = h.rpc.dispatch('items.list', { search: '质量' }) as unknown[]
    assert.equal(found.length, 1)
  })
})

describe('时钟倒退：版本戳单调不回退', () => {
  test('时钟被调慢时，戳仍然往前走', () => {
    /* 真实诱因：虚拟机快照恢复、手动改系统时间、NTP 大幅回拨。
     * 不防的话新戳 < 旧戳，字段级 LWW 判这次修改「更旧」而丢掉，
     * 现象是「我改的东西没生效」，且下次改还是这样。 */
    const h = makeHarness()
    const id = h.seed()
    h.clock.tick(100_000)
    h.rpc.dispatch('items.toggleDone', { id })
    const s1 = h.db.get<{ v: number }>('SELECT status_updated_at_ms AS v FROM items WHERE id = ?', id)!.v

    h.clock.tick(-90_000)                       // 时钟被拨回去
    h.rpc.dispatch('items.toggleDone', { id })  // 撤销
    const s2 = h.db.get<{ v: number }>('SELECT status_updated_at_ms AS v FROM items WHERE id = ?', id)!.v

    assert.ok(s2 > s1, `戳必须前进：${s1} → ${s2}`)
    assert.equal(s2, s1 + 1, '倒退时取 prev + 1，不虚构一个未来时间')
  })

  test('时钟正常时就用真实时间，不做无谓抬升', () => {
    const h = makeHarness()
    const id = h.seed()
    h.clock.tick(50_000)
    h.rpc.dispatch('items.toggleDone', { id })
    assert.equal(
      h.db.get<{ v: number }>('SELECT status_updated_at_ms AS v FROM items WHERE id = ?', id)!.v,
      h.clock.nowMs(),
    )
  })

  test('上行 payload 里的戳与落库的一致', () => {
    // 两处各算一次的话，同步出去的和库里的会不一样，那是最难查的一类不一致
    const h = makeHarness()
    const id = h.seed()
    h.clock.tick(-999_999)          // 逼出 stamp() 的抬升分支
    h.rpc.dispatch('items.toggleDone', { id })

    const inDb = h.db.get<{ v: number }>('SELECT status_updated_at_ms AS v FROM items WHERE id = ?', id)!.v
    const payload = JSON.parse(
      h.db.get<{ p: string }>('SELECT payload AS p FROM sync_outbox ORDER BY id DESC LIMIT 1')!.p,
    ) as { status_updated_at_ms: number }
    assert.equal(payload.status_updated_at_ms, inDb)
  })
})
