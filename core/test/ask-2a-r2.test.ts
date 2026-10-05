import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import { askRun } from '../src/ask/run.ts'
import { patchItem } from '../src/domain/item.ts'
import type { ItemPatch } from '../src/domain/item.ts'
import type { AiContentScope, AiGateway, AiGatewayRequest } from '../src/service/ai-gateway.ts'

const ON: AiContentScope = { title: true, steps: true, note: true, timeline: true }
const fields = ['title', 'steps', 'note'] as const
const scopeFor = (mask: number): AiContentScope => ({ ...ON, ...Object.fromEntries(fields.map((key, i) => [key, !(mask & 1 << i)])) })
const markers = [['改标题', 'title'], ['清除标题', 'title'], ['改步骤', 'steps'], ['清除步骤', 'steps'], ['改备注', 'note'], ['清除备注', 'note']] as const
const OMIT: readonly (readonly [string, ItemPatch, typeof fields[number]])[] = [
  ['改标题', { text: '新公开标题' }, 'note'], ['改步骤', { steps: [{ id: 's', text: '新步骤', done: false }] }, 'note'],
  ['清除备注', { note: '' }, 'title'], ['改标题、截止改为 2026-10-08', { text: '新公开标题', dueAt: '2026-10-08' }, 'note'],
]
async function payload(content: string, scope: AiContentScope, keywords: boolean) {
  const h = makeHarness()
  try {
    h.seed({ id: 'a', text: '公开原题' })
    h.db.run('INSERT INTO timeline(item_id,at_ms,action,content,event_id) VALUES (?,?,?,?,?)', 'a', 3000, 'note', content, 'only')
    const calls: AiGatewayRequest[] = []
    const gateway: AiGateway = { available: () => true, contentScope: () => scope, complete: async (purpose, req) => {
      if (purpose === 'deep') calls.push(req)
      return { ok: true, provider: '假服务', providerId: 'fake', model: 'fake', ms: 1,
        json: purpose === 'fast' ? { keywords: keywords ? [content.slice(0, 2), '公开'] : [] }
          : { answer: '结论', sources: [{ id: 'a', reason: '依据' }], notFound: false } }
    } }
    await askRun({ text: '公开', side: 'work' }, h.svc, gateway, 5000)
    assert.equal(calls.length, 1, '必须实际进入假 deep 网关')
    const raw = calls[0]!.messages[0]!.content, row = JSON.parse(raw).items[0]
    return { raw, row }
  } finally { h.db.close() }
}
for (const keywords of [true, false]) {
  for (const [content, patch, off] of OMIT) {
    test(`R3C01-NEW-OMIT-${content}-${keywords} 真实固定文案在无关类别关闭时仍发送`, async () => {
      const h = makeHarness()
      try {
        h.seed({ id: 'a', text: '公开原题' }); h.svc.patch('a', { note: '旧备注' })
        const entry = patchItem(h.svc.get('a'), patch, { nowMs: 3000, today: '2026-10-04' }).timeline
        assert.equal(entry.content, content)
        const { row } = await payload(entry.content, { ...ON, [off]: false }, keywords)
        assert.deepEqual(row.timeline, [{ ...(keywords ? {} : { action: 'note' }), content, atMs: 3000 }])
      } finally { h.db.close() }
    })
  }
  for (const [content, category] of markers) {
    test(`R3C02-${content}-${keywords} 六固定写法只取决于自身类别及时间线开关`, async () => {
      for (let mask = 0; mask < 8; mask++) {
        const scope = scopeFor(mask), { row } = await payload(content, scope, keywords)
        assert.equal(Object.hasOwn(row, 'timeline'), scope[category], `${content}: mask=${mask}`)
        if (scope[category]) assert.deepEqual(row.timeline, [{ ...(keywords ? {} : { action: 'note' }), content, atMs: 3000 }])
        const blocked = await payload(content, { ...scope, timeline: false }, keywords)
        assert(!Object.hasOwn(blocked.row, 'timeline'))
      }
    })
  }
  test(`R3C03-${keywords} describe 实际产生的正文固定句均受各自开关保护`, async () => {
    const h = makeHarness()
    try {
      h.seed({ id: 'a', text: '公开原题' }); h.svc.patch('a', { note: '旧备注', steps: [{ id: 's', text: '旧步骤', done: false }] })
      const patches: readonly (readonly [ItemPatch, string, typeof fields[number]])[] = [
        [{ text: '新题' }, '改标题', 'title'], [{ text: '' }, '改标题', 'title'],
        [{ steps: [] }, '改步骤', 'steps'], [{ steps: undefined }, '清除步骤', 'steps'],
        [{ note: '' }, '清除备注', 'note'], [{ note: undefined }, '清除备注', 'note'],
      ]
      for (const [patch, content, category] of patches) {
        const entry = patchItem(h.svc.get('a'), patch, { nowMs: 3000, today: '2026-10-04' }).timeline
        assert.equal(entry.content, content)
        for (let mask = 1; mask < 8; mask++) {
          const scope = scopeFor(mask), { row } = await payload(entry.content, scope, keywords)
          assert.equal(Object.hasOwn(row, 'timeline'), scope[category], `${content}: ${mask}`)
        }
      }
    } finally { h.db.close() }
  })
  test(`R3C04-${keywords} 固定句和结构字段用顿号组合时每段及每个类别都须许可`, async () => {
    const combinations = [
      ['改标题、截止改为 2026-10-08', ['title']], ['清除截止、改步骤、改标签', ['steps']],
      ['改备注、清除优先级', ['note']], ['改标题、改步骤、清除备注、优先级改为 normal', fields],
      ['清除标题、清除步骤、改备注', fields],
    ] as const
    for (const [content, categories] of combinations) for (let mask = 0; mask < 8; mask++) {
      const scope = scopeFor(mask), { row } = await payload(content, scope, keywords)
      assert.equal(Object.hasOwn(row, 'timeline'), categories.every(key => scope[key]), `${content}: ${mask}`)
    }
  })
  test(`R3C05-${keywords} 新固定句不能吞正文或未知段，所有关闭组合不外发秘密`, async () => {
    for (const [marker] of markers) for (const content of [`${marker} 秘密正文`, `${marker}、未知秘密`, `${marker}、备注改为 秘密正文`, `${marker}\n秘密正文`]) {
      for (let mask = 1; mask < 8; mask++) {
        const { raw, row } = await payload(content, scopeFor(mask), keywords)
        assert(!raw.includes('秘密正文')); assert(!raw.includes('未知秘密')); assert(!Object.hasOwn(row, 'timeline'), content)
      }
    }
  })
}
