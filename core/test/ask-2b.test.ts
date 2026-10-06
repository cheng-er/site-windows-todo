import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import { askRun } from '../src/ask/run.ts'
import { allowedAskTimeline } from '../src/ask/timeline.ts'
import type { AiContentScope, AiGateway, AiGatewayRequest } from '../src/service/ai-gateway.ts'

const ON: AiContentScope = { title: true, steps: true, note: true, timeline: true }
const marker = '闭水秘密NFKC'
const allow = (content: string) => allowedAskTimeline({ atMs: 1, action: 'note', content }, ON)

test('2bC1 全开也不发全角照片、零宽照片和全角盘符', () => {
  for (const content of [
    `ｐｈｏｔｏ ${marker}`,
    `ph\u200boto ${marker}`,
    `照\u200b片：Ｄ：／${marker}.jpg`,
    `Ｄ：／${marker}.jpg`,
    `见 C：${marker}`,
  ]) assert.equal(allow(content), false, content)
})

test('2bC2 普通分数和没有扩展名的斜杠路径仍按原规则', () => {
  assert.equal(allow(`进度 3/4 ${marker}`), true)
  assert.equal(allow(`/vault/${marker}`), true)
})

test('2bC3 无关键词时 deep 正文不含全角照片秘密', async () => {
  const content = `ｐｈｏｔｏ ${marker}`
  const h = makeHarness()
  try {
    h.seed({ id: 'a', text: '闭水公开事项' })
    h.db.run('INSERT INTO timeline(item_id,at_ms,action,content,event_id) VALUES (?,?,?,?,?)', 'a', 2000, 'note', content, 'event')
    const requests: AiGatewayRequest[] = []
    const gateway: AiGateway = {
      available: () => true,
      contentScope: () => ON,
      complete: async (purpose, req) => {
        if (purpose === 'deep') requests.push(req)
        return {
          ok: true, provider: '假服务', providerId: 'fake', model: 'fake', ms: 1,
          json: purpose === 'fast' ? { keywords: [] } : { answer: '结论', sources: [{ id: 'a', reason: '依据' }], notFound: false },
        }
      },
    }
    await askRun({ text: '闭水', side: 'work' }, h.svc, gateway, 3000)
    assert.equal(requests.length, 1)
    const raw = requests[0]!.messages[0]!.content
    assert.equal(raw.includes(marker), false)
    assert.equal(raw.includes('ｐｈｏｔｏ'), false)
  } finally { h.db.close() }
})
