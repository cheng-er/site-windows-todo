/* AI 接口层 · 打码（任务单 §2.10：日志和错误信息里不能出现 key）
 *
 * 两道：
 *   1. 已知的 key 原文（以及它在 URL 编码后的样子）整段替换；
 *   2. 兜底把 `Bearer xxx`、`x-api-key: xxx` 这种形状替换掉——
 *      防的是服务端回显了别的凭据、或者 key 被截断后不再整段匹配。
 * 所有对外的 message、每一行日志、回喂给模型的错误说明，都必须经过 sanitize()——唯一出口。
 *
 * 返工 r2（终验 D1）：**先整段替换 key，再截断**。
 * 原先是先截到 300 字再打码，key 被截成半截后整串匹配不上，前缀就漏了出去；
 * 另有两处（认不出的 200 响应、schema 错误里的取值）在更早的地方自己截断，同样失效。
 * 现在上游一律不截断，只在这里按“打码 → 压空白 → 截断”的顺序处理一次。
 */

const MASK = '***'

/** 对外文字的默认长度上限 */
export const MAX_MESSAGE = 300

/**
 * 唯一出口：打码（完整 key 整段替换）→ 空白压成一个空格 → 截断到 max。
 * 顺序不能换：截断必须发生在打码之后，否则半截 key 匹配不上。
 */
export function sanitize(text: string, secrets: readonly (string | undefined)[], max = MAX_MESSAGE): string {
  const one = redact(text, secrets).replace(/\s+/g, ' ').trim()
  return one.length > max ? one.slice(0, max) + '…' : one
}

export function redact(text: string, secrets: readonly (string | undefined)[]): string {
  let out = text
  for (const s of secrets) {
    if (!s) continue
    const k = s.trim()
    if (k.length < 4) continue   // 太短的串替换会误伤正常文字；这种 key 本身也不现实
    for (const v of new Set([k, encodeURIComponent(k)])) out = out.split(v).join(MASK)
  }
  return out
    .replace(/(Bearer\s+)[^\s"',;}]+/gi, `$1${MASK}`)
    .replace(/(x-api-key["']?\s*[:=]\s*["']?)[^\s"',;}]+/gi, `$1${MASK}`)
}
