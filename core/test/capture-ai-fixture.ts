import { makeHarness } from './helpers.ts'
import { Rpc } from '../src/rpc.ts'
import { FilterService } from '../src/service/filters.ts'
import { TemplateService } from '../src/service/templates.ts'
import type { AiFacade, AiGatewayRequest } from '../src/service/ai-gateway.ts'
import type { CompleteResult, FailReason } from '../src/ai/types.ts'

export const aiDraft = (patch: Record<string, unknown> = {}) => ({
  original: '明天联系监理', title: '联系监理', type: 'WORK_TASK', category: null, domain: 'work',
  planDate: '2026-10-05', due: null, remind: null, date: null, ...patch,
})

export function setup(t: import('node:test').TestContext,
  payload: unknown = { drafts: [aiDraft()], duplicates: [] }, enabled = true, title = true) {
  const h = makeHarness()
  t.after(() => h.db.close())
  t.mock.method(Date, 'now', () => Date.parse('2026-10-04T10:00:00+08:00'))
  const calls: AiGatewayRequest[] = []
  let reply: CompleteResult = { ok: true, json: payload, provider: '本地测试', providerId: 'fake', model: 'fake-model', ms: 1 }
  const ai: AiFacade = {
    available: () => enabled, contentScope: () => ({ title, steps: true, note: true, timeline: true }),
    complete: async (_purpose, req) => { calls.push(req); return reply },
    settings: () => { throw new Error('unused') }, configure: () => { throw new Error('unused') }, probe: async () => { throw new Error('unused') },
  }
  const rpc = new Rpc({ items: h.svc, filters: new FilterService(h.db, () => 'f'), templates: new TemplateService(h.db, () => 't'), ai, sync: null, remote: null, saveFile: null })
  const run = (text = '明天联系监理', side = 'work'): Promise<any> => Promise.resolve(rpc.dispatch('capture.recognize', { text, side }))
  return { h, calls, rpc, run, fail(reason: FailReason) { reply = { ok: false, reason, message: `测试 ${reason}` } } }
}

