/* AI 设置与通道的 RPC 边界（P2 线 A）
 *
 * 这里测的是分派层：方法注册、权限、参数白名单、门面未接入的报错、
 * 以及「patch 原样转发给门面」。存储/加密/真实探测在 main 侧测。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import { METHODS, Rpc, RpcError } from '../src/rpc.ts'
import { FilterService } from '../src/service/filters.ts'
import { TemplateService } from '../src/service/templates.ts'
import type { AiFacade, AiSettingsView } from '../src/rpc-ai-settings.ts'
import type { Capability, CompleteResult } from '../src/ai/types.ts'

const expectCode = (fn: () => unknown, code: string) => {
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof RpcError, `应抛 RpcError，实际 ${e}`)
    assert.equal(e.code, code)
    return true
  })
}

const VIEW: AiSettingsView = {
  enabled: false,
  encryptionAvailable: true,
  providers: [],
  routes: { fast: null, deep: null, vision: null },
  content: { title: true, steps: true, note: true, timeline: true },
}

const CAP: Capability = {
  ok: true, latencyMs: 120, structured: true, vision: false, stream: true,
  checkedAt: '2026-10-03T00:00:00.000Z',
}

/** 记录门面被调了什么，断言「传过去的 patch 没被分派层动手脚」。 */
const stubFacade = (): AiFacade & { calls: [string, unknown][] } => {
  const calls: [string, unknown][] = []
  return {
    calls,
    settings: () => { calls.push(['settings', null]); return VIEW },
    configure: (p) => { calls.push(['configure', p]); return { ...VIEW, enabled: true } },
    probe: async (p) => { calls.push(['probe', p]); return CAP },
    available: () => true,
    complete: async (): Promise<CompleteResult> => ({ ok: false, reason: 'not-configured', message: 'stub' }),
    contentScope: () => VIEW.content,
  }
}

let seq = 0
const rpcWith = (ai: AiFacade | null): Rpc => {
  const h = makeHarness()
  const filters = new FilterService(h.db, () => `ai-f-${++seq}`)
  const templates = new TemplateService(h.db, () => `ai-tpl-${++seq}`)
  return new Rpc({ items: h.svc, filters, templates, sync: null, saveFile: null, remote: null, ai })
}

describe('ai.* 注册与权限', () => {
  const METHOD_NAMES = ['ai.settings', 'ai.configure', 'ai.probe']

  test('三条方法都在白名单里', () => {
    for (const m of METHOD_NAMES) assert.ok(Object.hasOwn(METHODS, m), `${m} 未注册`)
  })

  test('三条全是 local-only，且读写标对', () => {
    for (const m of METHOD_NAMES) {
      assert.equal(METHODS[m]!.permission, 'local-only', `${m} 必须 local-only`)
    }
    assert.equal(METHODS['ai.settings']!.kind, 'read')
    assert.equal(METHODS['ai.configure']!.kind, 'write')
    assert.equal(METHODS['ai.probe']!.kind, 'write', '探测要把能力记进设置')
  })

  test('远程调用一律 FORBIDDEN', () => {
    const rpc = rpcWith(stubFacade())
    for (const m of METHOD_NAMES) {
      expectCode(() => rpc.dispatch(m, {}, 'remote'), 'FORBIDDEN')
    }
  })
})

describe('ai.settings', () => {
  test('读方法可以不传参数，返回门面视图', () => {
    const ai = stubFacade()
    const rpc = rpcWith(ai)
    const view = rpc.dispatch('ai.settings', undefined) as AiSettingsView
    assert.equal(view.enabled, false)
    assert.deepEqual(ai.calls, [['settings', null]])
  })

  test('门面未接入 → INTERNAL，不是裸异常', () => {
    const rpc = rpcWith(null)
    expectCode(() => rpc.dispatch('ai.settings', {}), 'INTERNAL')
  })
})

describe('ai.configure', () => {
  test('未知字段被拒，不是被忽略（顶层与嵌套都查）', () => {
    const rpc = rpcWith(stubFacade())
    expectCode(() => rpc.dispatch('ai.configure', { enabled: true, junk: 1 }), 'BAD_PARAMS')
    expectCode(() => rpc.dispatch('ai.configure', { addProvider: { name: 'x', junk: 1 } }), 'BAD_PARAMS')
    expectCode(() => rpc.dispatch('ai.configure', { setKey: { id: 'a', value: 'k', tail: 'x' } }), 'BAD_PARAMS')
  })

  test('routes 只认三个用途名', () => {
    const rpc = rpcWith(stubFacade())
    expectCode(() => rpc.dispatch('ai.configure', { routes: { slow: null } }), 'BAD_PARAMS')
    expectCode(() => rpc.dispatch('ai.configure', { routes: { fast: 'abc' } }), 'BAD_PARAMS')
  })

  test('content 只认四个字段且是布尔', () => {
    const rpc = rpcWith(stubFacade())
    expectCode(() => rpc.dispatch('ai.configure', { content: { photos: true } }), 'BAD_PARAMS')
    expectCode(() => rpc.dispatch('ai.configure', { content: { title: 'yes' } }), 'BAD_PARAMS')
  })

  test('类型不对的字段被拒', () => {
    const rpc = rpcWith(stubFacade())
    expectCode(() => rpc.dispatch('ai.configure', { enabled: 'yes' }), 'BAD_PARAMS')
    expectCode(() => rpc.dispatch('ai.configure', { addProvider: { models: 'abc' } }), 'BAD_PARAMS')
    expectCode(() => rpc.dispatch('ai.configure', { addProvider: { format: 'gpt' } }), 'BAD_PARAMS')
  })

  test('合法 patch 原样转发给门面，返回更新后的视图', () => {
    const ai = stubFacade()
    const rpc = rpcWith(ai)
    const patch = {
      enabled: true,
      addProvider: { presetId: 'deepseek', models: ['deepseek-flash'], key: 'sk-x' },
      routes: { fast: { providerId: 'deepseek', model: 'deepseek-flash' } },
      content: { note: false },
    }
    const view = rpc.dispatch('ai.configure', patch) as AiSettingsView
    assert.equal(view.enabled, true)
    assert.deepEqual(ai.calls, [['configure', patch]], 'patch 要原样到门面')
  })

  test('门面未接入 → INTERNAL', () => {
    const rpc = rpcWith(null)
    expectCode(() => rpc.dispatch('ai.configure', { enabled: true }), 'INTERNAL')
  })
})

describe('ai.probe', () => {
  test('缺字段 / 多余字段 → BAD_PARAMS', () => {
    const rpc = rpcWith(stubFacade())
    expectCode(() => rpc.dispatch('ai.probe', {}), 'BAD_PARAMS')
    expectCode(() => rpc.dispatch('ai.probe', { providerId: 'a' }), 'BAD_PARAMS')
    expectCode(() => rpc.dispatch('ai.probe', { providerId: 'a', model: 'm', prompt: 'hi' }), 'BAD_PARAMS')
  })

  test('转发给门面，异步返回 Capability', async () => {
    const ai = stubFacade()
    const rpc = rpcWith(ai)
    const cap = await (rpc.dispatch('ai.probe', { providerId: 'deepseek', model: 'deepseek-flash' }) as Promise<Capability>)
    assert.equal(cap.ok, true)
    assert.equal(cap.latencyMs, 120)
    assert.deepEqual(ai.calls, [['probe', { providerId: 'deepseek', model: 'deepseek-flash' }]])
  })

  test('门面未接入 → INTERNAL（facade 检查在进 async 之前，同步抛）', () => {
    const rpc = rpcWith(null)
    expectCode(() => rpc.dispatch('ai.probe', { providerId: 'a', model: 'm' }), 'INTERNAL')
  })
})
