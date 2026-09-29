/* AI 接口层 · SSE 分帧（返工 r3 · 终验 §8.3）
 *
 * 按 WHATWG SSE 规范：一个事件只有遇到结束它的空行才完整、才派发；
 * 流结束时缓冲区里还没被空行结束的那一段一律丢弃。
 * https://html.spec.whatwg.org/multipage/server-sent-events.html#event-stream-interpretation
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readSse, type SseEvent } from '../src/ai/sse.ts'

/** 把若干字符串块做成一个字节流，逐块交出（模拟网络分片） */
function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder()
  let i = 0
  return new ReadableStream<Uint8Array>({
    pull(ctrl) {
      if (i < chunks.length) ctrl.enqueue(enc.encode(chunks[i++]!))
      else ctrl.close()
    },
  })
}

async function collect(chunks: string[]): Promise<SseEvent[]> {
  const out: SseEvent[] = []
  for await (const ev of readSse(streamOf(chunks))) out.push(ev)
  return out
}

describe('readSse', () => {
  test('完整事件照常派发（含 event 名、多行 data、注释）', async () => {
    assert.deepEqual(await collect([': hi\n\n', 'event: a\ndata: 1\ndata: 2\n\n', 'data: x\n\n']), [
      { event: 'a', data: '1\n2' },
      { data: 'x' },
    ])
  })

  test('事件被网络切在任意位置也能拼回', async () => {
    assert.deepEqual(await collect(['da', 'ta: [DO', 'NE]\n', '\n']), [{ data: '[DONE]' }])
  })

  test('EOF 时没有换行的尾部被丢弃', async () => {
    assert.deepEqual(await collect(['data: a\n\n', 'data: [DONE]']), [{ data: 'a' }])
  })

  test('EOF 时只有一个换行、没有空行的尾部也被丢弃', async () => {
    assert.deepEqual(await collect(['data: a\n\n', 'event: message_stop\ndata: {}\n']), [{ data: 'a' }])
  })

  test('\r\n 与 \r 作为行结束同样成帧', async () => {
    assert.deepEqual(await collect(['data: a\r\n\r\n', 'data: b\r\r']), [{ data: 'a' }, { data: 'b' }])
  })

  test('只有注释或空流时不派发任何事件', async () => {
    assert.deepEqual(await collect([]), [])
    assert.deepEqual(await collect([': keep-alive\n\n']), [])
  })
})
