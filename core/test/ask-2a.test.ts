import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import { askRun } from '../src/ask/run.ts'
import { allowedAskTimeline, askTimelineHits } from '../src/ask/timeline.ts'
import { itemHits } from '../src/service/search.ts'
import type { AiContentScope, AiGateway, AiGatewayRequest } from '../src/service/ai-gateway.ts'

const ON: AiContentScope = { title: true, steps: true, note: true, timeline: true }
const allow = (content: string, scope = ON) => allowedAskTimeline({ atMs: 1, action: 'note', content }, scope)
const variants = [
  '分类改为 协调，备注改为 闭水旧秘密',
  '分类改为 协调\n备注改为 闭水旧秘密',
  ' 备注改为 闭水旧秘密',
  '分类改为 协调、 备注改为 闭水旧秘密',
  '分类改为 协调；备注改为 闭水旧秘密',
  '修改备注：闭水旧秘密',
  '备注: 闭水旧秘密',
]
for (const keywords of [true, false]) {
  for (const [index, content] of variants.entries()) {
    test(`A2C01-L7-${index + 1}-${keywords} 备注关闭时旧文案不进入deep请求`, async t => {
      const h = makeHarness(); t.after(() => h.db.close()); h.seed({ id: 'a', text: '闭水事项' })
      h.db.run('INSERT INTO timeline(item_id,at_ms,action,content,event_id) VALUES (?,?,?,?,?)', 'a', 2000, 'note', content, 'old-note')
      const requests: AiGatewayRequest[] = []
      const gateway: AiGateway = { available: () => true, contentScope: () => ({ ...ON, note: false }), complete: async (purpose, req) => {
        if (purpose === 'deep') requests.push(req)
        return { ok: true, provider: '假服务', providerId: 'fake', model: 'fake', ms: 1,
          json: purpose === 'fast' ? { keywords: keywords ? ['闭水'] : [] }
            : { answer: '结论', sources: [{ id: 'a', reason: '依据' }], notFound: false } }
      } }
      await askRun({ text: '闭水', side: 'work' }, h.svc, gateway, 3000)
      assert.equal(requests.length, 1)
      const raw = requests[0]!.messages[0]!.content
      assert(!raw.includes('闭水旧秘密'), content)
      assert(!Object.hasOwn(JSON.parse(raw).items[0], 'timeline'), content)
      assert.equal(JSON.parse(raw).items[0].title, '闭水事项')
    })
  }
}
test('A2C02 任意位置的标题步骤备注需全部许可，照片及legacy photos修改拒绝', () => {
  for (const [key, label] of [['title', '标题'], ['steps', '步骤'], ['note', '备注']] as const) {
    for (const separator of [',', '，', ';', '；', ' ', '\n']) {
      const content = `分类改为 协调${separator}修改${label}: 闭水`
      assert.equal(allow(content), true, content)
      assert.equal(allow(content, { ...ON, [key]: false }), false, content)
    }
    assert.equal(allow('前文 标题：甲\n步骤;乙，备注 丙', { ...ON, [key]: false }), false, key)
  }
  assert.equal(allow('前文 标题：甲\n步骤;乙，备注 丙'), true)
  for (const content of ['前文，附照片：私密路径', '  照片\n改为 私密路径', '分类改为 X；photos改为 私密路径']) {
    assert.equal(allow(content), false, content)
  }
})
test('A2C03 现行结构文案与允许类别正常放行，时间线总开关仍生效', () => {
  const structural = ['分类改为 协调', '严重度改为 high', '优先级改为 high', '截止改为 2026-10-05',
    '提醒改为 2026-10-05T02:30:00.000Z', '业务日改为 2026-10-05', '重复改为每周', '安排日改为 2026-10-05',
    '改为不安排', '加入我的一天', '移出我的一天', '归属改为工程', '删除']
  for (const content of structural) {
    const entry = { atMs: 1, action: 'note' as const, content }
    assert.equal(allowedAskTimeline(entry, { title: false, steps: false, note: false, timeline: true }), true, content)
    assert.equal(allowedAskTimeline(entry, { ...ON, timeline: false }), false, content)
  }
  for (const content of ['严重度改为 严重', '优先级改为 重要', '提醒改为 2026-10-05', '重复改为 每周', '闭水普通追加文字']) {
    assert.equal(allow(content, { ...ON, note: false }), false, content)
    assert.equal(allow(content), true, content)
  }
  for (const content of ['改标题', '清除标题', '标题改为 闭水', '改步骤', '清除步骤', '步骤改为 闭水',
    '备注改为 闭水', '清除备注', '改标签', '清除标签', '改标题、改步骤、备注改为 闭水']) {
    assert.equal(allowedAskTimeline({ atMs: 1, action: 'note', content }, ON), true, content)
  }
})
test('A2C04 n4 直接回查：无原条目或时间戳片段不对应就不发（抓N3）', t => {
  const h = makeHarness(); t.after(() => h.db.close()); h.seed({ id: 'a' })
  const item = h.svc.get('a'), entry = { atMs: 2000, action: 'status' as const, content: '闭水状态' }
  const hits = itemHits(item, [entry], '闭水', null).filter(hit => hit.field === 'timeline')
  assert.equal(hits.length, 1)
  assert.deepEqual(askTimelineHits(item, hits, [entry], ['闭水'], ON), [{ atMs: 2000, content: hits[0]!.snippet }])
  assert.deepEqual(askTimelineHits(item, hits, [], ['闭水'], ON), [])
  assert.deepEqual(askTimelineHits(item, hits, [{ ...entry, atMs: 2001 }], ['闭水'], ON), [])
  assert.deepEqual(askTimelineHits(item, [{ ...hits[0]!, snippet: '另一片段' }], [entry], ['闭水'], ON), [])
})
