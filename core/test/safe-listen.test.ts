import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { listenOnFetchSafePort, type PortAllocator } from './safe-listen.ts'

function sequenceAllocator(ports: number[]) {
  let bound = false
  let listens = 0
  let closes = 0
  const events: string[] = []
  const allocator: PortAllocator = {
    async listen() {
      assert.equal(bound, false, '重新分配前必须释放上一次监听')
      const port = ports[listens++]
      assert.notEqual(port, undefined, '不得超出测试分配序列')
      bound = true
      events.push(`listen:${port}`)
      return port!
    },
    async close() {
      assert.equal(bound, true)
      // 异步释放：必须 await close，不能只发起关闭就重新监听。
      await Promise.resolve()
      bound = false
      closes++
      events.push('close')
    },
  }
  return { allocator, events, listens: () => listens, closes: () => closes, bound: () => bound }
}

describe('测试服务分配 Fetch 可用端口', () => {
  test('终验复现：禁用端口使原生 fetch 报 bad port，signal 没有超时取消', async () => {
    for (const port of [6667, 6668, 6669, 6679, 6697]) {
      const ctrl = new AbortController()
      await assert.rejects(
        () => fetch(`http://127.0.0.1:${port}/`, { signal: ctrl.signal }),
        (error: unknown) => {
          assert.ok(error instanceof TypeError)
          assert.ok(error.cause instanceof Error)
          assert.equal(error.cause.message, 'bad port')
          return true
        },
      )
      assert.equal(ctrl.signal.aborted, false, '这条失败与请求时限无关')
    }
  })

  test('先分到 6667 时，关闭后重新分配并持有安全端口', async () => {
    const h = sequenceAllocator([6667, 45000])
    const port = await listenOnFetchSafePort(createServer(), h.allocator)
    try {
      assert.equal(port, 45000)
      assert.equal(h.listens(), 2)
      assert.equal(h.closes(), 1)
      assert.equal(h.bound(), true, '可用端口必须仍由服务持有')
      assert.deepEqual(h.events, ['listen:6667', 'close', 'listen:45000'])
    } finally {
      if (h.bound()) await h.allocator.close()
    }
  })

  test('包含 X11、IRC、10080 和端口 0 的禁用分配均被释放', async () => {
    const forbidden = [0, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]
    const h = sequenceAllocator([...forbidden, 45000])
    const port = await listenOnFetchSafePort(createServer(), h.allocator)
    try {
      assert.equal(port, 45000)
      assert.equal(h.listens(), forbidden.length + 1)
      assert.equal(h.closes(), forbidden.length)
      assert.equal(h.bound(), true)
    } finally {
      if (h.bound()) await h.allocator.close()
    }
  })

  test('连续 20 次禁用分配后报错，每次监听均已释放', async () => {
    const h = sequenceAllocator(Array<number>(20).fill(6667))
    try {
      await assert.rejects(
        () => listenOnFetchSafePort(createServer(), h.allocator),
        /20.*Fetch.*6667/,
      )
      assert.equal(h.listens(), 20)
      assert.equal(h.closes(), 20)
      assert.equal(h.bound(), false)
    } finally {
      if (h.bound()) await h.allocator.close()
    }
  })

  test('真实监听失败原样抛出，不当成禁用端口重试', async () => {
    const failure = new Error('listen failed')
    let listens = 0
    let closes = 0
    await assert.rejects(() => listenOnFetchSafePort(createServer(), {
      async listen() { listens++; throw failure },
      async close() { closes++ },
    }), error => error === failure)
    assert.equal(listens, 1)
    assert.equal(closes, 0)
  })

  test('禁用监听关闭失败原样抛出，不继续绑定其他端口', async () => {
    const failure = new Error('close failed')
    let listens = 0
    let closes = 0
    await assert.rejects(() => listenOnFetchSafePort(createServer(), {
      async listen() { listens++; return 6667 },
      async close() { closes++; throw failure },
    }), error => error === failure)
    assert.equal(listens, 1)
    assert.equal(closes, 1)
  })

  test('默认分配绑定随机环回端口，真实 fetch 能访问服务', async () => {
    let requests = 0
    const server = createServer((_req, res) => { requests++; res.end('proof') })
    try {
      const port = await listenOnFetchSafePort(server)
      const address = server.address()
      assert.ok(address && typeof address !== 'string')
      assert.equal(address.port, port)
      assert.equal(address.address, '127.0.0.1')
      assert.equal(server.listening, true)
      const res = await fetch(`http://127.0.0.1:${port}/`)
      assert.equal(res.status, 200)
      assert.equal(await res.text(), 'proof')
      assert.equal(requests, 1)
    } finally {
      if (server.listening) await new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve())
      })
    }
    assert.equal(server.listening, false)
  })
})
