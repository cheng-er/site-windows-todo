/* AI 接口层 · Server-Sent Events 读取
 *
 * 两种格式的流式都是 SSE（text/event-stream）：
 *   - OpenAI 兼容：只有 `data:` 行，以 `data: [DONE]` 结束；
 *   - Anthropic：`event:` + `data:` 成对出现。
 * 规范：https://html.spec.whatwg.org/multipage/server-sent-events.html#event-stream-interpretation
 * 事件以空行分隔；`:` 开头是注释；多行 data 用换行拼起来。
 * 网络分片可能把一行切在任意位置，所以按缓冲区找完整事件再交出去。
 * 只派发被空行结束的完整事件；EOF 时残留的未成帧尾部丢弃（返工 r3）。
 */

export interface SseEvent {
  event?: string
  data: string
}

export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      buf += done ? decoder.decode() : decoder.decode(value, { stream: true })
      for (;;) {
        const m = /\r\n\r\n|\n\n|\r\r/.exec(buf)
        if (!m) break
        const block = buf.slice(0, m.index)
        buf = buf.slice(m.index + m[0].length)
        const ev = parseBlock(block)
        if (ev) yield ev
      }
      /* 返工 r3（终验 §8.3）：流结束时缓冲区里还没被空行结束的那一段**一律丢弃**，不派发。
       * 规范原文：到达文件末尾时，尚未派发的事件数据要丢弃——流结束本身不等于最后一个事件完整。
       * 否则末尾没空行的 `data: [DONE]`、`message_stop`、带 finish_reason 的分片会被当成正常结束信号。 */
      if (done) return
    }
  } finally {
    reader.releaseLock()
  }
}

function parseBlock(block: string): SseEvent | null {
  let event: string | undefined
  const data: string[] = []
  for (const line of block.split(/\r\n|\n|\r/)) {
    if (line === '' || line.startsWith(':')) continue
    const i = line.indexOf(':')
    const field = i < 0 ? line : line.slice(0, i)
    let val = i < 0 ? '' : line.slice(i + 1)
    if (val.startsWith(' ')) val = val.slice(1)
    if (field === 'event') event = val
    else if (field === 'data') data.push(val)
  }
  if (data.length === 0 && event === undefined) return null
  return event === undefined ? { data: data.join('\n') } : { event, data: data.join('\n') }
}
