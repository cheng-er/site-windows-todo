import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import { TemplateService } from '../src/service/templates.ts'
import { allowedAskTimeline } from '../src/ask/timeline.ts'

const RAW = 'INTERNAL ENGLISH RAW SQLITE_DIAGNOSTIC_143B'
test('r3 M3 模板逐条异常原文进日志，成功结果只带标题和定稿', t => {
  const h = makeHarness(), templates = new TemplateService(h.db, () => 'r3-template')
  const template = templates.save({ name: '合成模板', rows: [{ type: 'WORK_TASK', text: '合成事项' }] })
  const error = new Error(RAW), log = t.mock.method(console, 'error', () => {})
  t.mock.method(h.svc, 'create', () => { throw error })
  try {
    const result = templates.apply(template.id, h.svc)
    assert.deepEqual(result, { created: [], failed: ['合成事项：操作没有完成，请重试。'] })
    assert.equal(JSON.stringify(result).includes(RAW), false)
    assert.ok(log.mock.calls.some(call => call.arguments.includes(error)))
  } finally { h.db.close() }
})

test('r3 S2 真实ItemService安排与取消落库使用哪天做', () => {
  const h = makeHarness()
  try {
    const id = h.svc.create({ type: 'WORK_TASK', text: '真实时间线' }).item.id
    h.svc.setPlanDate(id, '2026-10-09')
    h.svc.setPlanDate(id, null)
    const rows = h.db.all<{ content: string }>("SELECT content FROM timeline WHERE item_id=? AND action='note' ORDER BY rowid", id)
    assert.deepEqual(rows.map(row => row.content), ['哪天做改为 2026-10-09', '取消哪天做'])
    for (const entry of h.svc.get(id)!.timeline.filter(row => row.action === 'note')) {
      assert.equal(allowedAskTimeline(entry, { title: false, steps: false, note: false, timeline: true }), true)
    }
  } finally { h.db.close() }
})
