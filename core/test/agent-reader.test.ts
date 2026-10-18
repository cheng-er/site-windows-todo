import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import { AgentReader, READ_METHODS } from '../src/agent/reader.ts'
import { RpcError } from '../src/errors.ts'
import { todayKey, localInstant } from '../src/domain/date.ts'

function fixture() {
  const h = makeHarness()
  const today = '2026-02-02'
  h.clock.setDay(today)
  // 取进程时区的当天中午，不写死 +08:00：别的 TZ 下跑也成立（1.6 打包前复核 M6）。
  const atMs = localInstant(today, 12, 0)
  const rows = [
    { id: 'carried', myDayDate: '2026-02-01', dueAt: '2026-02-03' },
    { id: 'today', myDayDate: today },
    { id: 'overdue', dueAt: '2026-02-01', type: 'SITE_ISSUE', category: '质量' },
    { id: 'fresh' },
    { id: 'done', status: 'DONE', dueAt: today },
    { id: 'note', type: 'WORK_NOTE' },
  ]
  for (const r of rows) {
    h.seed(r)
    h.db.run('UPDATE items SET business_date=?,status_updated_at_ms=?,created_at_ms=?,tags=?,photos=?,note=?,next_steps=?,repeat_rule=? WHERE id=?',
      today, atMs, atMs, '["工程","工程"]', '["C:/secret.jpg"]', '第一行\n第二行', '[{"id":"s1","text":"核对步骤关键词","done":true}]', '{"kind":"daily"}', r.id)
  }
  h.db.run("INSERT INTO timeline(item_id,at_ms,action,content) VALUES (?,?,?,?)", 'overdue', atMs, 'delay', '{"reason":"等材料","note":"延期关键词"}')
  let revision = 7
  const reader = new AgentReader(h.svc, h.clock, () => revision)
  return { h, reader, bump: () => revision++, today }
}
const bad = (run: () => unknown, code = 'BAD_PARAMS') => assert.throws(run, (e: unknown) => e instanceof RpcError && e.code === code)

test('七个只读方法白名单；写、照片、文件及原型名称全部拒绝', () => {
  const { h, reader } = fixture()
  try {
    assert.equal(READ_METHODS.length, 7)
    for (const method of ['items.create', 'items.patch', 'items.setStatus', 'ai.undo', 'photos.get', 'export.save', 'memory.get', 'constructor', '__proto__', 3, null]) bad(() => reader.dispatch(method, {}), 'UNKNOWN_METHOD')
    assert.deepEqual(reader.dispatch('meta.revision'), { revision: 7 })
    assert.equal(h.svc.revision, 0)
  } finally { h.db.close() }
})

test('today 四组包含问题和待办，排除记录且符合共享边界', () => {
  const { h, reader } = fixture()
  try {
    const result = reader.dispatch('items.list', { view: 'today' }) as any
    assert.deepEqual(Object.keys(result), ['groups'])
    assert.deepEqual(Object.fromEntries(Object.entries(result.groups).map(([k, rows]) => [k, (rows as any[]).map(r => r.id)])), {
      carried: ['carried'], today: ['overdue', 'today'], fresh: ['fresh'], doneToday: ['done'],
    })
  } finally { h.db.close() }
})

test('摘要和详情精确投影契约，不返回照片路径、令牌及内部字段', () => {
  const { h, reader, today } = fixture()
  try {
    const list = reader.dispatch('items.list', { view: 'issues' }) as any
    const it = list.items[0]
    assert.deepEqual(Object.keys(it).toSorted(), ['id','type','title','status','domain','dueAt','planDate','remindAt','priority','severity','category','steps','tags','notePreview','photos','repeat','businessDate','doneDate','overdueDays'].toSorted())
    assert.equal(it.type, 'issue'); assert.equal(it.status, 'open'); assert.equal(it.photos, 1)
    assert.equal(it.notePreview, '第一行'); assert.equal(it.repeat, '每天'); assert.equal(it.overdueDays, 1)
    assert.deepEqual(it.steps, { done: 1, total: 1 })
    assert.equal(JSON.stringify(list).includes('secret.jpg'), false)
    const detail = reader.dispatch('items.get', { id: 'overdue' }) as any
    assert.deepEqual(detail.photos, [{ index: 0, status: 'retry' }])
    assert.equal(detail.note, '第一行\n第二行')
    assert.deepEqual(detail.steps, [{ text: '核对步骤关键词', done: true }])
    assert.equal(detail.timeline[0].action, 'delay'); assert.match(detail.timeline[0].text, /等材料/)
    assert.equal(todayKey(Date.parse(detail.timeline[0].at)), today)
    bad(() => reader.dispatch('items.get', { id: 'C:/secret.txt' }), 'NOT_FOUND')
    bad(() => reader.dispatch('items.get', { id: 'overdue', path: 'C:/secret.txt' }))
  } finally { h.db.close() }
})

test('列表默认截止升序、空值在后；签名游标分页并拒绝篡改、换筛选和过期', () => {
  const { h, reader, bump } = fixture()
  try {
    const p = { view: 'all', limit: 2 }
    const a = reader.dispatch('items.list', p) as any
    assert.deepEqual(a.items.map((r: any) => r.id), ['overdue', 'done'])
    assert.equal(typeof a.nextCursor, 'string')
    const b = reader.dispatch('items.list', { ...p, cursor: a.nextCursor }) as any
    assert.deepEqual(b.items.map((r: any) => r.id), ['carried', 'fresh'])
    const c = reader.dispatch('items.list', { ...p, cursor: b.nextCursor }) as any
    assert.deepEqual(c.items.map((r: any) => r.id), ['note', 'today']); assert.equal(c.nextCursor, null)
    bad(() => reader.dispatch('items.list', { ...p, cursor: a.nextCursor.slice(1) }))
    bad(() => reader.dispatch('items.list', { ...p, domain: 'work', cursor: a.nextCursor }))
    bump(); bad(() => reader.dispatch('items.list', { ...p, cursor: a.nextCursor }))
    for (let i = 0; i < 101; i++) h.seed({ id: `more-${i}` })
    assert.equal((reader.dispatch('items.list', { view: 'all' }) as any).items.length, 100)
  } finally { h.db.close() }
})

test('列表逐项筛选归属、类型、状态、截止、标签、分类、严重度及五处搜索', () => {
  const { h, reader } = fixture()
  try {
    h.db.run("UPDATE items SET severity='high' WHERE id='overdue'")
    const p = { view: 'issues', domain: 'work', status: 'open', dueFrom: '2026-02-01', dueTo: '2026-02-01', tag: '工程', category: '质量', severity: 'high', q: '延期关键词' }
    assert.deepEqual((reader.dispatch('items.list', p) as any).items.map((it: any) => it.id), ['overdue'])
    assert.equal((reader.dispatch('items.list', { ...p, domain: 'daily' }) as any).items.length, 0)
    assert.equal((reader.dispatch('items.list', { ...p, severity: 'low' }) as any).items.length, 0)
    const result = reader.dispatch('items.search', { q: '步骤关键词', limit: 2 }) as any[]
    assert.equal(result.length, 2); assert.equal(new Set(result.map(r => r.id)).size, 2)
    assert.deepEqual((reader.dispatch('items.search', { q: '延期关键词' }) as any[]).map(r => r.id), ['overdue'])
    assert.equal((reader.dispatch('items.search', { q: '工程' }) as any[]).length, 6)
  } finally { h.db.close() }
})

test('最大长度需转义筛选生成的游标仍可继续翻页', () => {
  const { h, reader } = fixture()
  try {
    const q = '"'.repeat(200), tag = '"'.repeat(200)
    h.db.run('UPDATE items SET text=?,tags=?,severity=?', q, JSON.stringify([tag]), 'high')
    const p = { view: 'issues', domain: 'work', status: 'open', dueFrom: '2026-01-01', dueTo: '2026-12-31', tag, category: '质量', severity: 'high', q, limit: 1 }
    h.seed({ id: 'second-issue', type: 'SITE_ISSUE', category: '质量', dueAt: '2026-03-03', text: q })
    h.db.run('UPDATE items SET tags=?,severity=? WHERE id=?', JSON.stringify([tag]), 'high', 'second-issue')
    const first = reader.dispatch('items.list', p) as any
    assert.equal(typeof first.nextCursor, 'string')
    assert.equal((reader.dispatch('items.list', { ...p, cursor: first.nextCursor }) as any).items.length, 1)
  } finally { h.db.close() }
})

test('目录包括交叉计数、七日统计、时间跨度、常用标签、中文字段和写入规矩', () => {
  const { h, reader, today } = fixture()
  try {
    const value = reader.dispatch('overview') as any
    assert.equal(value.counts.reduce((n: number, r: any) => n + r.count, 0), 6)
    assert.equal(value.today, 2); assert.equal(value.overdue, 1); assert.equal(value.dueWithin7Days, 1)
    assert.deepEqual(value.categories, [{ category: '质量', count: 1 }])
    assert.deepEqual(value.tags, [{ tag: '工程', count: 6 }])
    assert.deepEqual(value.businessDateRange, { from: today, to: today })
    assert.equal(value.recent.length, 7)
    assert.deepEqual(value.recent.at(-1), { day: today, created: 6, done: 1, delayed: 1 })
    assert.match(value.fieldNotes.planDate, /安排/)
    assert.deepEqual(value.rules, ['不能删除', '截止往后挪要写延期原因', 'AI 写入可撤销'])
    h.db.run("UPDATE items SET tags=? WHERE id=?", JSON.stringify(Array.from({ length: 25 }, (_, j) => `标签${j}`)), 'fresh')
    assert.equal((reader.dispatch('overview') as any).tags.length, 20)
  } finally { h.db.close() }
})

for (const groupBy of ['status', 'category', 'domain', 'week']) test(`stats 按 ${groupBy} 分组并按业务日闭区间筛选`, () => {
  const { h, reader, today } = fixture()
  try {
    const stats = reader.dispatch('stats', { groupBy, from: today, to: today }) as any
    assert.equal(stats.groupBy, groupBy)
    assert.equal(stats.counts.reduce((n: number, r: any) => n + r.count, 0), 6)
    if (groupBy === 'week') assert.deepEqual(stats.counts, [{ key: '2026-02-02', count: 6 }])
    assert.deepEqual((reader.dispatch('stats', { groupBy, from: '2026-02-03' }) as any).counts, [])
  } finally { h.db.close() }
})

test('参数拒绝超限、非法日期、倒置区间和未知键，内部错误不泄漏原文', () => {
  const { h, reader } = fixture()
  try {
    for (const params of [{ view: 'all', limit: 101 }, { view: 'all', limit: 0 }, { view: 'all', dueFrom: '2026-02-30' }, { view: 'all', dueFrom: '2026-02-02', dueTo: '2026-02-01' }, { view: 'all', sort: 'title' }, { view: 'bad' }, []]) bad(() => reader.dispatch('items.list', params))
    bad(() => reader.dispatch('stats', { groupBy: 'type' }))
    bad(() => reader.dispatch('items.search', { q: '' }))
    bad(() => reader.dispatch('meta.revision', { token: 'leak' }))
    const faulty = new AgentReader({ list: () => { throw new Error('SQL secret path') }, get: h.svc.get.bind(h.svc), search: h.svc.search.bind(h.svc) }, h.clock, () => 0)
    assert.throws(() => faulty.dispatch('overview'), (e: any) => e.code === 'INTERNAL' && e.message === '内部错误')
  } finally { h.db.close() }
})
