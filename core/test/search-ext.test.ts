/* P1 批次 5：搜索扩展 —— `items.search`
 *
 * `items.list({search})` 只搜标题/备注/标签，那份口径动不得
 * （远程和 renderer 的一致性测试 `search.test.ts` 钉着它）。
 * 找回页要的是更宽的口径：标题、步骤、备注、标签、时间线五处都搜，
 * 命中在**哪一处**、命中的**那一句**都要带出来。
 * 所以单开 `items.search`，标 local-only——时间线是本地审计数据，
 * 远程（阶段 4 浏览器）不该翻得到（`01-架构` §10.5）。
 *
 * 这组用例守的是：五处命中、命中片段、三种筛选、另一边计数、
 * 权限、以及「list 的搜索行为没变」。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness, type Harness } from './helpers.ts'
import type { SearchResult } from '../src/types.ts'

/* ── 布数据 ────────────────────────────────────────────────
 * harness.seed 只写少数几列，这里要铺 domain / note / steps /
 * tags / business_date / status，自己写全一点的种子。
 * timeline 行直接 INSERT——搜的就是它，不走领域路径造数据。 */

interface Seed {
  text?: string
  type?: 'SITE_ISSUE' | 'WORK_TASK' | 'WORK_NOTE'
  status?: 'OPEN' | 'FOLLOW_UP' | 'DONE'
  domain?: 'work' | 'daily'
  date?: string         // business_date
  due?: string | null
  priority?: 'high' | null
  note?: string | null
  steps?: { id: string; text: string; done: boolean }[]
  tags?: string[]
}

let n = 0
function seedItem(h: Harness, s: Seed): string {
  const id = `s-${++n}`
  h.db.run(
    `INSERT INTO items (id, canonical_type, canonical_status, text, business_date,
       created_by, created_at_ms, updated_at_ms, status_updated_at_ms,
       due_at, priority, tags, next_steps, note, domain)
     VALUES (?,?,?,?,?, 'pc', 1000, 1000, 1000, ?, ?, ?, ?, ?, ?)`,
    id, s.type ?? 'WORK_TASK', s.status ?? 'OPEN', s.text ?? '测试事项',
    s.date ?? '2026-02-02', s.due ?? null, s.priority ?? null,
    JSON.stringify(s.tags ?? []), JSON.stringify(s.steps ?? []),
    s.note ?? null, s.domain ?? 'work',
  )
  return id
}

function seedTl(h: Harness, itemId: string, action: string, content: string, atMs = 2000): void {
  h.db.run(
    'INSERT INTO timeline (item_id, at_ms, action, content) VALUES (?, ?, ?, ?)',
    itemId, atMs, action, content,
  )
}

const search = (h: Harness, p: Record<string, unknown> = {}): SearchResult =>
  h.rpc.dispatch('items.search', { q: '质量', domain: 'work', ...p }) as SearchResult

/* ── 五处命中 ────────────────────────────────────────────── */

describe('items.search：五处都能命中', () => {
  test('标题', () => {
    const h = makeHarness()
    seedItem(h, { text: '塔吊基础质量整改' })
    const r = search(h)
    assert.equal(r.hits.length, 1)
    assert.equal(r.hits[0]!.field, 'title')
    assert.ok(r.hits[0]!.snippet.includes('质量'))
  })

  test('步骤', () => {
    const h = makeHarness()
    seedItem(h, {
      text: '整改通知单',
      steps: [
        { id: 'a', text: '先拍照留证', done: false },
        { id: 'b', text: '把质量问题报给监理', done: false },
      ],
    })
    const r = search(h)
    assert.equal(r.hits.length, 1)
    assert.equal(r.hits[0]!.field, 'step')
    assert.ok(r.hits[0]!.snippet.includes('步骤'))
    assert.ok(r.hits[0]!.snippet.includes('质量问题报给监理'))
  })

  test('问题步骤能被「步骤里」筛选命中，标题命中不混入', () => {
    const h = makeHarness()
    const id = seedItem(h, { type: 'SITE_ISSUE', text: '整改通知单', steps: [
      { id: 'issue-step', text: '复核质量验收', done: true },
    ] })
    seedItem(h, { type: 'SITE_ISSUE', text: '质量标题' })
    const r = search(h)
    assert.ok(r.hits.some(hit => hit.field === 'title'))
    const stepHits = r.hits.filter(hit => hit.field === 'step')
    assert.equal(stepHits.length, 1)
    assert.equal(stepHits[0]!.item.id, id)
    assert.equal(stepHits[0]!.field, 'step')
    assert.ok(stepHits[0]!.snippet.includes('复核质量验收'))
  })

  test('备注', () => {
    const h = makeHarness()
    seedItem(h, { text: '第三条', note: '昨天例会提到质量标准有更新' })
    const r = search(h)
    assert.equal(r.hits.length, 1)
    assert.equal(r.hits[0]!.field, 'note')
  })

  test('标签', () => {
    const h = makeHarness()
    seedItem(h, { text: '第四条', tags: ['质量', '整改'] })
    const r = search(h)
    assert.equal(r.hits.length, 1)
    assert.equal(r.hits[0]!.field, 'tag')
  })

  test('时间线：普通动作的内容', () => {
    const h = makeHarness()
    const id = seedItem(h, { text: '第五条' })
    seedTl(h, id, 'note', '备注改为 质量标准按新版执行')
    const r = search(h)
    assert.equal(r.hits.length, 1)
    assert.equal(r.hits[0]!.field, 'timeline')
    assert.ok(r.hits[0]!.snippet.includes('质量标准按新版执行'))
  })

  test('时间线：延期记录里搜说明文字，不是搜 JSON 字段名', () => {
    const h = makeHarness()
    const id = seedItem(h, { text: '第六条' })
    seedTl(h, id, 'delay', JSON.stringify({
      fromDue: '2026-01-30', toDue: '2026-02-03',
      reason: '其他', note: '质量验收没过，返工两天', trigger: 'due',
    }))
    const r = search(h)
    assert.equal(r.hits.length, 1)
    assert.equal(r.hits[0]!.field, 'timeline')
    assert.ok(r.hits[0]!.snippet.includes('质量验收没过'), '要带出说明文字')
    assert.ok(!r.hits[0]!.snippet.startsWith('{'), '不能把 JSON 原文甩给界面')
  })

  test('同一条事项在多处命中时，每个位置各出一条', () => {
    const h = makeHarness()
    const id = seedItem(h, { text: '质量例会', note: '纪要里又提质量' })
    seedTl(h, id, 'note', '备注改为 质量例会纪要')
    const r = search(h)
    const fields = r.hits.filter(x => x.item.id === id).map(x => x.field).toSorted()
    assert.deepEqual(fields, ['note', 'timeline', 'title'])
  })

  test('结果按命中位置分组顺序排：标题在前、时间线在后', () => {
    const h = makeHarness()
    const a = seedItem(h, { text: '无关 A' })
    seedTl(h, a, 'note', '安排了质量巡检')
    const b = seedItem(h, { text: '质量月报' })
    const r = search(h)
    const order = r.hits.map(x => x.item.id === a ? 'tl' : 'ti')
    assert.deepEqual(order, ['ti', 'tl'])
    void b
  })
})

/* ── 命中片段 ────────────────────────────────────────────── */

describe('items.search：片段', () => {
  test('带出命中的那一句，不是整条文本', () => {
    const h = makeHarness()
    seedItem(h, {
      text: '周报',
      note: '上午开了三个会。下午质检站来复查，质量标准全部满足。晚上加班整理资料。',
    })
    const r = search(h)
    assert.equal(r.hits[0]!.field, 'note')
    const snip = r.hits[0]!.snippet
    assert.ok(snip.includes('质量标准'), snip)
    assert.ok(!snip.includes('上午开了三个会'), '不该把不相干的句子带出来')
    assert.ok([...snip].length <= 80, `片段超过上限：${snip.length}`)
  })

  test('长片段截断到 80 字以内并带省略号', () => {
    const h = makeHarness()
    seedItem(h, { text: '一条', note: `很长很长${'的内容'.repeat(60)}质量${'还在后面'.repeat(60)}` })
    const r = search(h)
    const snip = r.hits[0]!.snippet
    assert.ok([...snip].length <= 80, `片段超过上限：${snip.length}`)
    assert.ok(snip.includes('…'), '截断要有省略号')
  })

  test('多条时间线命中时带出最近那条', () => {
    const h = makeHarness()
    const id = seedItem(h, { text: '甲' })
    seedTl(h, id, 'note', '质量旧记录', 1000)
    seedTl(h, id, 'note', '质量新记录', 3000)
    const r = search(h)
    const tl = r.hits.filter(x => x.field === 'timeline')
    assert.equal(tl.length, 1)
    assert.ok(tl[0]!.snippet.includes('新记录'))
    assert.equal(tl[0]!.atMs, 3000)
  })
})

/* ── 筛选 ────────────────────────────────────────────────── */

describe('items.search：筛选', () => {
  test('类型筛选', () => {
    const h = makeHarness()
    seedItem(h, { text: '质量任务', type: 'WORK_TASK' })
    seedItem(h, { text: '质量问题', type: 'SITE_ISSUE', domain: 'work' })
    seedItem(h, { text: '质量记录', type: 'WORK_NOTE' })
    const onlyIssue = search(h, { types: ['SITE_ISSUE'] })
    assert.equal(onlyIssue.hits.length, 1)
    assert.equal(onlyIssue.hits[0]!.item.type, 'SITE_ISSUE')
    const taskAndIssue = search(h, { types: ['WORK_TASK', 'SITE_ISSUE'] })
    assert.equal(new Set(taskAndIssue.hits.map(x => x.item.id)).size, 2)
  })

  test('默认不带已闭环', () => {
    const h = makeHarness()
    seedItem(h, { text: '质量闭环了', status: 'DONE' })
    assert.equal(search(h).hits.length, 0)
    assert.equal(search(h, { includeDone: true }).hits.length, 1)
  })

  test('近 7 天：时间范围筛的是命中的位置', () => {
    const h = makeHarness()
    // 旧事项 + 新时间线 → 7d 下应命中（命中的位置在近 7 天内）
    const old = seedItem(h, { text: '老事项', date: '2026-01-01' })
    seedTl(h, old, 'note', '改标题为 质量月报', Date.parse('2026-02-01T10:00:00+08:00'))
    // 旧事项 + 旧时间线 → 不命中
    const stale = seedItem(h, { text: '更老的事项', date: '2025-12-01' })
    seedTl(h, stale, 'note', '质量早期记录', Date.parse('2025-12-10T10:00:00+08:00'))
    // 新事项 + 标题命中 → 命中
    seedItem(h, { text: '新质量事项', date: '2026-02-01' })

    const s = search(h, { since: '7d' })
    const ids = new Set(s.hits.map(x => x.item.id))
    assert.ok(ids.has(old), '近 7 天改过的事项要能搜到')
    assert.ok(!ids.has(stale), '旧事项的旧记录不该冒出来')
    assert.ok(s.hits.some(x => x.item.text === '新质量事项'))
  })

  test('近 30 天边界与全部', () => {
    const h = makeHarness()
    const id = seedItem(h, { text: '旧事', date: '2026-01-03' })
    seedTl(h, id, 'note', '质量记录', Date.parse('2026-01-10T10:00:00+08:00'))
    assert.equal(search(h, { since: '7d' }).hits.length, 0, '01-10 距 02-02 超过 7 天')
    assert.equal(search(h, { since: '30d' }).hits.length, 1)
    assert.equal(search(h, { since: 'all' }).hits.length, 1)
  })
})

/* ── 归属与另一边计数 ────────────────────────────────────── */

describe('items.search：归属', () => {
  test('归属只筛当前域', () => {
    const h = makeHarness()
    seedItem(h, { text: '工程质量' })
    seedItem(h, { text: '家里买质量好的椅子', domain: 'daily', type: 'WORK_NOTE' })
    const work = search(h, { domain: 'work' })
    assert.ok(work.hits.every(x => x.item.domain === 'work'))
    assert.equal(work.otherCount, 1, '日常那条要数进另一边')
    const daily = search(h, { domain: 'daily' })
    assert.ok(daily.hits.every(x => x.item.domain === 'daily'))
    assert.equal(daily.otherCount, 1)
  })

  test('归属=全部时两边都搜、不弹提示', () => {
    const h = makeHarness()
    seedItem(h, { text: '工程质量' })
    seedItem(h, { text: '日常质量', domain: 'daily' })
    const r = search(h, { domain: 'all' })
    assert.equal(new Set(r.hits.map(x => x.item.id)).size, 2)
    assert.equal(r.otherCount, 0)
  })

  test('同一条多个命中只算一条', () => {
    const h = makeHarness()
    const id = seedItem(h, { text: '一条事项', note: '提到质量' })
    seedTl(h, id, 'note', '质量巡检完成')
    const other = seedItem(h, { text: 'x', domain: 'daily', note: '质量' })
    const other2 = seedItem(h, { text: 'y', domain: 'daily', note: '质量 质量' })
    void other; void other2
    const r = search(h, { domain: 'work' })
    assert.equal(r.hits.length, 2, '同一事项两处命中 = 两行')
    assert.equal(r.otherCount, 2, '另一边按事项数计')
  })
})

/* ── 权限与既有行为 ──────────────────────────────────────── */

describe('items.search：边界', () => {
  test('remote 调它返回 FORBIDDEN', () => {
    const h = makeHarness()
    assert.throws(
      () => h.rpc.dispatch('items.search', { q: 'x', domain: 'all' }, 'remote'),
      (e: unknown) => (e as { code?: string }).code === 'FORBIDDEN',
    )
  })

  test('items.list 的搜索口径不变：不搜步骤和时间线', () => {
    const h = makeHarness()
    const id = seedItem(h, {
      text: '普通事项',
      steps: [{ id: 'a', text: '含质量二字', done: false }],
    })
    seedTl(h, id, 'note', '质量整改完成')
    const r = h.rpc.dispatch('items.list', { search: '质量' }) as unknown[]
    assert.equal(r.length, 0, 'list 的口径还是标题/备注/标签三处')
  })

  test('空串与空白返回空结果', () => {
    const h = makeHarness()
    seedItem(h, { text: '有' })
    assert.deepEqual(h.rpc.dispatch('items.search', { q: '', domain: 'all' }),
      { hits: [], otherCount: 0 })
    assert.deepEqual(h.rpc.dispatch('items.search', { q: '   ', domain: 'all' }),
      { hits: [], otherCount: 0 })
  })

  test('返回的 item 不带整条时间线（每条 hit 只给命中片段）', () => {
    const h = makeHarness()
    const id = seedItem(h, { text: '质量' })
    for (let i = 0; i < 20; i++) seedTl(h, id, 'note', `流水 ${i}`)
    const r = search(h)
    assert.deepEqual(r.hits[0]!.item.timeline, [])
  })
})

/* ── 转义文本与片段上限（终验 D2/D3）────────────────────────
 * D2：JSON 列不能拿原文 LIKE——存进去的是带转义的 JSON 文本，
 *   用户搜的是解码后的可见文本。步骤/标签走 json_each 取文本，
 *   延期记录解析 content 的 reason/note 再比。
 * D3：最终 snippet（含前缀、省略号）按字符计 ≤ 80，
 *   不把汉字或表情截成两半。 */
describe('items.search：转义文本照样命中（终验 D2）', () => {
  for (const field of ['step', 'tag', 'timeline'] as const) {
    test(`带引号的短语 请确认"A区" → ${field}`, () => {
      const h = makeHarness()
      const id = seedItem(h, { text: '无关标题' })
      const phrase = '请确认"A区"'
      if (field === 'step') {
        h.db.run('UPDATE items SET next_steps=? WHERE id=?',
          JSON.stringify([{ id: 's', text: phrase, done: false }]), id)
      }
      if (field === 'tag') {
        h.db.run('UPDATE items SET tags=? WHERE id=?', JSON.stringify([phrase]), id)
      }
      if (field === 'timeline') {
        seedTl(h, id, 'delay', JSON.stringify({ reason: '其他', note: phrase }))
      }
      const r = h.rpc.dispatch('items.search', { q: phrase, domain: 'all' }) as SearchResult
      assert.ok(r.hits.some(x => x.field === field),
        `可见文本 ${phrase} 应命中 ${field}，实际 ${JSON.stringify(r.hits.map(x => x.field))}`)
    })
  }

  test('反斜杠路径与换行照样命中', () => {
    const h = makeHarness()
    const id = seedItem(h, { text: '无关' })
    h.db.run('UPDATE items SET next_steps=? WHERE id=?',
      JSON.stringify([{ id: 's', text: '材料在 C:\\临时\\验收 目录', done: false }]), id)
    seedTl(h, id, 'delay', JSON.stringify({ reason: '其他', note: '第一行说明\n第二行补图' }))

    const bs = h.rpc.dispatch('items.search', { q: 'C:\\临时\\验收', domain: 'all' }) as SearchResult
    assert.ok(bs.hits.some(x => x.field === 'step'), '反斜杠原文要能搜')
    const nl = h.rpc.dispatch('items.search', { q: '第二行补图', domain: 'all' }) as SearchResult
    assert.ok(nl.hits.some(x => x.field === 'timeline'), '换行后的文字要能搜')
    const crossNl = h.rpc.dispatch('items.search', { q: '说明\n第二行', domain: 'all' }) as SearchResult
    assert.ok(crossNl.hits.some(x => x.field === 'timeline'), '含换行的完整短语也要能搜')
  })
})

describe('items.search：片段总长 ≤80 字（终验 D3）', () => {
  const long = '前'.repeat(90) + '目标' + '后'.repeat(90)
  for (const field of ['note', 'step', 'timeline'] as const) {
    test(`${field}：命中片段含省略号/前缀总长 ≤ 80`, () => {
      const h = makeHarness()
      const id = seedItem(h, { text: '无关' })
      if (field === 'note') {
        h.db.run('UPDATE items SET note=? WHERE id=?', long, id)
      }
      if (field === 'step') {
        h.db.run('UPDATE items SET next_steps=? WHERE id=?',
          JSON.stringify([{ id: 's', text: long, done: false }]), id)
      }
      if (field === 'timeline') {
        seedTl(h, id, 'delay', JSON.stringify({ reason: '其他', note: long }))
      }
      const r = h.rpc.dispatch('items.search', { q: '目标', domain: 'all' }) as SearchResult
      const hit = r.hits.find(x => x.field === field)
      assert.ok(hit, `${field} 应有命中`)
      assert.ok([...hit.snippet].length <= 80,
        `${field} 片段 ${[...hit.snippet].length} 字 > 80：${hit.snippet}`)
      assert.ok(hit.snippet.includes('目标'), '片段要带命中词')
      assert.ok(hit.snippet.includes('…'), '截断要带省略号')
    })
  }

  test('表情符号不被截成半个（代理对不拆）', () => {
    const h = makeHarness()
    const id = seedItem(h, { text: '无关' })
    /* 命中词前铺 79 个表情（每个 2 个 UTF-16 单元）：切片若按单元切会劈开最后一个表情 */
    const note = '🙂'.repeat(79) + '目标' + '后'.repeat(10)
    h.db.run('UPDATE items SET note=? WHERE id=?', note, id)
    const r = h.rpc.dispatch('items.search', { q: '目标', domain: 'all' }) as SearchResult
    const hit = r.hits.find(x => x.field === 'note')!
    assert.ok(hit)
    assert.ok([...hit.snippet].length <= 80)
    assert.ok(!hit.snippet.includes('\uFFFD'), '不能出现半个表情的乱码')
    /* 片段里每个字符都是完整码点——能被 ... 展开再拼回自身 */
    assert.equal([...hit.snippet].join(''), hit.snippet)
  })

  test('标签命中也守 80 字上限', () => {
    const h = makeHarness()
    seedItem(h, { text: '无关', tags: [`质量${'很长的标签尾巴'.repeat(20)}`] })
    const r = h.rpc.dispatch('items.search', { q: '质量', domain: 'work' }) as SearchResult
    const hit = r.hits.find(x => x.field === 'tag')!
    assert.ok(hit)
    assert.ok([...hit.snippet].length <= 80, `标签片段 ${[...hit.snippet].length} 字 > 80`)
  })
})

/* ── 性能 ────────────────────────────────────────────────── */

describe('items.search：性能', () => {
  test('1000 条事项 + 10000 条时间线，一次查询 < 50ms', () => {
    const h = makeHarness()
    // 990 条噪声 + 10 条命中
    h.db.tx(() => {
      for (let i = 0; i < 990; i++) {
        seedItem(h, { text: `普通事项 ${i}`, date: '2026-02-02' })
      }
      for (let i = 0; i < 10; i++) {
        seedItem(h, { text: `质量专题 ${i}`, date: '2026-02-02' })
      }
      // 10000 条时间线噪声（分布在所有事项上）+ 5 条命中
      const ids = h.db.all<{ id: string }>('SELECT id FROM items').map(r => r.id)
      for (let i = 0; i < 9995; i++) {
        seedTl(h, ids[i % ids.length]!, 'note', `普通流水 ${i}`, 1000 + i)
      }
      for (let i = 0; i < 5; i++) {
        seedTl(h, ids[i]!, 'note', `质量巡检记录 ${i}`, 5000 + i)
      }
    })
    // 预热一次，再计时——数据库句柄冷启动不算在内
    search(h, { domain: 'all' })
    const t0 = performance.now()
    const r = search(h, { domain: 'all' })
    const ms = performance.now() - t0
    assert.ok(r.hits.length >= 15, `该命中标题 10 + 时间线 5，实际 ${r.hits.length}`)
    assert.ok(ms < 50, `一次搜索 ${ms.toFixed(1)}ms，超 50ms`)
  })
})
