/* WebDAV 的取消传递 —— 照片大小上限那条红线真正生效的前提
 *
 * 缺陷原形：`request()` 用 `addEventListener` 把调用方的 signal 接到内部
 * AbortController，又在 `finally` 里 `removeEventListener`。而 `finally` 在
 * **拿到 Response 那一刻**就跑了（响应头到达即返回，body 还没读）。
 * 照片是流式读的，超过 50 MiB 才 abort——那时监听器早已摘掉，
 * 底层连接继续把整个文件下完。**上限只挡住了写盘，没挡住下载。**
 *
 * 所以这里断言的不是「抛没抛错」，而是**交给 fetch 的那个 signal 有没有真的 aborted**。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createWebdavClient, WebdavError } from '../src/sync/webdav.ts'

const cfg = {
  baseUrl: 'https://example.invalid/webdav',
  user: 'u',
  password: 'p',
  dir: '/同步',
  timeoutMs: 5_000,
  retries: 2,
}

/** 永远读不完的响应体：让「取消」成为唯一的结束方式。 */
function endlessBody(): ReadableStream<Uint8Array> {
  return new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(1024)) },
  })
}

describe('WebDAV · 调用方取消必须传到底层 fetch', () => {
  test('同步轮次取消也中断 HTTP 失败后的重试等待，不再发请求', async () => {
    const ctrl = new AbortController()
    let calls = 0
    const dav = createWebdavClient({ ...cfg, signal: ctrl.signal }, (async () => {
      calls++
      return new Response('', { status: 500 })
    }) as typeof fetch)
    const pending = dav.get('上行.json')
    const rejected = assert.rejects(pending, (error: unknown) => error instanceof WebdavError && !error.retryable)
    await new Promise(resolve => setTimeout(resolve, 10))
    ctrl.abort()
    await rejected
    assert.equal(calls, 1)
  })

  for (const binary of [false, true]) {
    test(`${binary ? '二进制' : '文本'}响应体持续传输超过响应头超时，仍完整成功`, async () => {
      let seen: AbortSignal | null = null
      let cancelled = false
      let calls = 0, index = 0
      const dav = createWebdavClient({ ...cfg, timeoutMs: 20, retries: 0 }, (async (_url, init) => {
        calls++
        seen = init!.signal as AbortSignal
        return new Response(new ReadableStream({
          async pull(controller) {
            await new Promise(resolve => setTimeout(resolve, 10))
            if (cancelled) return
            controller.enqueue(Uint8Array.of('abcdefgh'.charCodeAt(index++)))
            if (index === 8) controller.close()
          },
          cancel() { cancelled = true },
        }))
      }) as typeof fetch)
      const started = Date.now()
      let body: string | null
      if (binary) {
        const response = await dav.getBinary!('photo')
        const chunks: Uint8Array[] = []
        for await (const chunk of response!.body) chunks.push(chunk)
        body = Buffer.concat(chunks).toString()
      } else body = await dav.get('上行.json')
      assert.equal(body, 'abcdefgh')
      assert.ok(Date.now() - started > 20, '传输总时长必须超过响应头超时')
      assert.equal(seen!.aborted, false)
      assert.equal(calls, 1, '成功传输无需重试')
    })

    test(`${binary ? '二进制' : '文本'}响应头后停滞超过超时，退出信号仍及时取消且不重试`, { timeout: 2_000 }, async () => {
      const ctrl = new AbortController()
      let seen: AbortSignal | null = null
      let calls = 0, cancelled = false
      const dav = createWebdavClient({ ...cfg, timeoutMs: 20, ...(binary ? {} : { signal: ctrl.signal }) }, (async (_url, init) => {
        calls++
        seen = init!.signal as AbortSignal
        return new Response(new ReadableStream({ cancel() { cancelled = true } }))
      }) as typeof fetch)
      const task = binary ? dav.getBinary!('photo', ctrl.signal).then(async response => {
        for await (const chunk of response!.body) { void chunk }
      }) : dav.get('上行.json')
      const outcome = task.then(() => 'completed', () => 'cancelled')
      try {
        await new Promise(resolve => setTimeout(resolve, 60))
        assert.equal(seen!.aborted, false, '响应头超时不应取消响应体')
        ctrl.abort()
        assert.equal(await outcome, 'cancelled')
        assert.equal(seen!.aborted, true, '退出必须传递到底层 fetch')
        assert.equal(calls, 1)
      } finally {
        ctrl.abort()
        await outcome
      }
      if (binary) assert.equal(cancelled, true, '取消二进制读取时释放响应体')
    })
  }

  test('body 读到一半取消时，交给 fetch 的 signal 必须已 aborted', async () => {
    let seen: AbortSignal | null = null
    const dav = createWebdavClient(cfg, (async (_url: string, init: RequestInit) => {
      seen = init.signal as AbortSignal
      return new Response(endlessBody(), { status: 200 })
    }) as unknown as typeof fetch)

    const ctrl = new AbortController()
    const res = await dav.getBinary!('工地记录/2026-08-25/原图/x/a.jpg', ctrl.signal)
    assert.ok(res, '应拿到响应')
    assert.ok(seen, 'fetch 应被调用过')
    assert.equal((seen as AbortSignal).aborted, false, '还没取消时不该是 aborted')

    /* 关键的一刻：**Response 已经返回、body 正在读的时候**才取消。
     * 旧实现在这里已经把监听器摘了，所以下面这条断言原先是 false。 */
    let read = 0
    for await (const chunk of res.body) {
      read += chunk.byteLength
      if (read > 4096) { ctrl.abort(); break }
    }

    assert.equal((seen as AbortSignal).aborted, true,
      '取消必须传到 fetch —— 否则大小上限只是不写盘，底层还在继续下载')
  })

  test('调用方已取消时不再发起新请求，也不重试', async () => {
    let calls = 0
    const dav = createWebdavClient(cfg, (async () => {
      calls++
      return new Response('x', { status: 200 })
    }) as unknown as typeof fetch)

    const ctrl = new AbortController()
    ctrl.abort()

    await assert.rejects(
      () => dav.getBinary!('工地记录/2026-08-25/原图/x/a.jpg', ctrl.signal),
      (e: unknown) => e instanceof WebdavError && /已取消/.test(e.message),
    )
    assert.equal(calls, 0, '已取消就不该再打请求')
  })

  test('取消不算网络抖动：中途取消不触发重试', async () => {
    let calls = 0
    const ctrl = new AbortController()
    const dav = createWebdavClient(cfg, (async () => {
      calls++
      ctrl.abort()
      throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    }) as unknown as typeof fetch)

    await assert.rejects(
      () => dav.getBinary!('工地记录/2026-08-25/原图/x/a.jpg', ctrl.signal),
      (e: unknown) => e instanceof WebdavError && /已取消/.test(e.message),
    )
    /* retries=2 意味着「不当取消处理」时会打满 3 次。 */
    assert.equal(calls, 1, '取消之后不该再重试')
  })

  test('没有传 signal 时行为不变：超时仍由内部控制器兜底', async () => {
    let seen: AbortSignal | null = null
    const dav = createWebdavClient(cfg, (async (_url: string, init: RequestInit) => {
      seen = init.signal as AbortSignal
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch)

    const body = await dav.get('上行.json')
    assert.equal(body, '{}')
    assert.ok(seen, '仍应传入一个 signal')
    assert.equal((seen as AbortSignal).aborted, false)
  })
})
