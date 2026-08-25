/* AppClient —— 1c 出口验收里「订阅可注销 / revision 断档会重拉」两条
 *
 * 这里全部脱离 Electron 跑：client 只依赖 Transport 接口，
 * 测试注入一个假 transport。这正是 §2.1 那个设计的好处——
 * 逻辑能在没有窗口、没有 IPC 的情况下验完。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createClient, type Transport, type StaleReason } from '../src/client.ts'

function fakeTransport() {
  let emit: ((rev: number) => void) | null = null
  let listeners = 0
  const sent: { method: string; params: unknown; requestId?: string }[] = []

  const transport: Transport = {
    async send(method, params, requestId) {
      sent.push({ method, params, requestId })
      return { ok: true }
    },
    onChange(cb) {
      emit = cb
      listeners++
      return () => { emit = null; listeners-- }
    },
  }
  return {
    transport, sent,
    push: (rev: number) => emit?.(rev),
    get listeners() { return listeners },
    get wired() { return emit !== null },
  }
}

describe('订阅生命周期', () => {
  test('订阅一建立就先要求一次全量', () => {
    /* 订阅建立**之前**发生的变更没人会告诉你。
     * 假设「订阅上了就同步了」是这类设计最常见的洞。 */
    const t = fakeTransport()
    const c = createClient(t.transport)
    const seen: StaleReason[] = []
    c.subscribe(r => seen.push(r))
    assert.deepEqual(seen, ['resubscribe'])
  })

  test('退订后不再收到通知', () => {
    const t = fakeTransport()
    const c = createClient(t.transport)
    const seen: StaleReason[] = []
    const off = c.subscribe(r => seen.push(r))
    seen.length = 0

    t.push(1)
    assert.equal(seen.length, 1)

    off()
    t.push(2)
    assert.equal(seen.length, 1, '退订之后不该再进来')
  })

  test('最后一个订阅者走了才真的断开传输', () => {
    // 只要还有人在听就不能断，否则第二个组件会静默收不到通知
    const t = fakeTransport()
    const c = createClient(t.transport)
    const off1 = c.subscribe(() => {})
    const off2 = c.subscribe(() => {})
    assert.equal(t.listeners, 1, '多个订阅者共用一条传输')

    off1()
    assert.ok(t.wired, '还有人在听，不能断')
    off2()
    assert.ok(!t.wired, '没人听了才断')
  })

  test('重新订阅能再次收到通知', () => {
    const t = fakeTransport()
    const c = createClient(t.transport)
    const off = c.subscribe(() => {})
    off()

    const seen: StaleReason[] = []
    c.subscribe(r => seen.push(r))
    seen.length = 0
    t.push(1)
    assert.deepEqual(seen, ['change'], '重连后传输要重新挂上')
  })

  test('一个订阅者抛异常不影响其他人', () => {
    const t = fakeTransport()
    const c = createClient(t.transport)
    c.subscribe(() => { throw new Error('这个组件写挂了') })
    const seen: StaleReason[] = []
    c.subscribe(r => seen.push(r))
    seen.length = 0

    assert.doesNotThrow(() => t.push(1))
    assert.deepEqual(seen, ['change'])
  })
})

describe('revision 断档', () => {
  test('连续的 revision 是普通变更', () => {
    const t = fakeTransport()
    const c = createClient(t.transport)
    const seen: StaleReason[] = []
    c.subscribe(r => seen.push(r))
    seen.length = 0

    t.push(1); t.push(2); t.push(3)
    assert.deepEqual(seen, ['change', 'change', 'change'])
  })

  test('跳号 → gap，调用方据此全量重拉', () => {
    /* 广播只是提示不是事实源（§3.3）：可能丢、可能乱序、
     * 也可能在 renderer 忙的时候被合并掉。所以只用它判断「有没有漏」。 */
    const t = fakeTransport()
    const c = createClient(t.transport)
    const seen: StaleReason[] = []
    c.subscribe(r => seen.push(r))
    seen.length = 0

    t.push(1)
    t.push(5)          // 中间 2/3/4 丢了
    assert.deepEqual(seen, ['change', 'gap'])
  })

  test('重复的 revision 也算断档，不当成正常', () => {
    const t = fakeTransport()
    const c = createClient(t.transport)
    const seen: StaleReason[] = []
    c.subscribe(r => seen.push(r))
    seen.length = 0
    t.push(3)
    t.push(3)
    assert.deepEqual(seen, ['change', 'gap'])
  })

  test('退订再订阅时不拿陈旧基准去比', () => {
    const t = fakeTransport()
    const c = createClient(t.transport)
    const off = c.subscribe(() => {})
    t.push(10)
    off()

    const seen: StaleReason[] = []
    c.subscribe(r => seen.push(r))
    seen.length = 0
    t.push(1)          // 新一轮从头开始（比如 main 重启了）
    assert.deepEqual(seen, ['change'], '不该因为记着 10 就误判成 gap')
  })
})

describe('幂等键', () => {
  test('mutate 自动带 requestId，request 不带', () => {
    // 在 client 里生成而不是在调用点：忘记传的话防重就白做了
    const t = fakeTransport()
    const c = createClient(t.transport)
    void c.request('items.list', {})
    void c.mutate('items.toggleDone', { id: 'a' })

    assert.equal(t.sent[0]?.requestId, undefined)
    assert.ok(t.sent[1]?.requestId, 'mutate 必须带幂等键')
  })

  test('每次 mutate 的 requestId 都不同', () => {
    const t = fakeTransport()
    const c = createClient(t.transport)
    void c.mutate('items.toggleDone', { id: 'a' })
    void c.mutate('items.toggleDone', { id: 'a' })
    assert.notEqual(t.sent[0]?.requestId, t.sent[1]?.requestId,
      '两次不同的用户操作是两笔写，不能被当成重放')
  })
})

describe('手动失效', () => {
  test('invalidate 通知所有订阅者', () => {
    // 窗口重新聚焦、网络恢复这些时机，广播不会来，得自己触发
    const t = fakeTransport()
    const c = createClient(t.transport)
    const seen: StaleReason[] = []
    c.subscribe(r => seen.push(r))
    seen.length = 0
    c.invalidate()
    assert.deepEqual(seen, ['manual'])
  })
})
