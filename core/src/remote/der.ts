/* 最小 DER 编码器 —— 只够拼一张自签证书
 *
 * ## 为什么手写而不是引一个库
 *
 * 这个项目的地基是**零第三方原生模块**，而生成证书的现成库
 * （`@peculiar/x509` 之类）会带进一串纯 JS 依赖。手写的部分只是
 * **结构编码**——真正的密码学（密钥生成、签名）全部交给 `node:crypto`，
 * 所以这里写错了会是「证书解析不了」，不会是「加密强度不够」。
 * 这两类错误的性质差得很远，值得分清楚再决定手写与否。
 *
 * 只实现拼一张 v3 自签证书需要的那几个类型，不做通用 ASN.1 库。
 */

/** 长度字段。<128 一个字节；否则「0x80|字节数」＋大端长度。 */
function len(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n])
  const bytes: number[] = []
  let v = n
  while (v > 0) { bytes.unshift(v & 0xff); v >>>= 8 }
  return Buffer.from([0x80 | bytes.length, ...bytes])
}

const tlv = (tag: number, body: Buffer): Buffer =>
  Buffer.concat([Buffer.from([tag]), len(body.length), body])

export const seq = (...parts: Buffer[]): Buffer => tlv(0x30, Buffer.concat(parts))
export const set = (...parts: Buffer[]): Buffer => tlv(0x31, Buffer.concat(parts))
export const utf8 = (s: string): Buffer => tlv(0x0c, Buffer.from(s, 'utf8'))
export const printable = (s: string): Buffer => tlv(0x13, Buffer.from(s, 'ascii'))
export const bool = (v: boolean): Buffer => tlv(0x01, Buffer.from([v ? 0xff : 0x00]))
export const nul = (): Buffer => tlv(0x05, Buffer.alloc(0))
/** 显式标签 `[n] EXPLICIT`。 */
export const explicit = (n: number, body: Buffer): Buffer => tlv(0xa0 | n, body)
/** 隐式上下文标签 `[n]`，原始内容。 */
export const context = (n: number, body: Buffer): Buffer => tlv(0x80 | n, body)
/** 原样塞一段已经是 DER 的字节（比如 `crypto` 导出的 SPKI）。 */
export const raw = (b: Buffer): Buffer => b

/**
 * INTEGER。**必须处理最高位**：DER 的 INTEGER 是有符号的，
 * 最高位是 1 时要补一个 0x00，否则会被解成负数——
 * 序列号被解成负数的证书，有些解析器直接拒。
 */
export function int(v: Buffer | number): Buffer {
  let b = typeof v === 'number' ? numToBuf(v) : v
  while (b.length > 1 && b[0] === 0 && (b[1]! & 0x80) === 0) b = b.subarray(1)
  if (b.length === 0) b = Buffer.from([0])
  if ((b[0]! & 0x80) !== 0) b = Buffer.concat([Buffer.from([0]), b])
  return tlv(0x02, b)
}

function numToBuf(n: number): Buffer {
  if (n === 0) return Buffer.from([0])
  const out: number[] = []
  let v = n
  while (v > 0) { out.unshift(v & 0xff); v = Math.floor(v / 256) }
  return Buffer.from(out)
}

/** BIT STRING，前导「未用位数」固定 0。 */
export const bitString = (b: Buffer): Buffer => tlv(0x03, Buffer.concat([Buffer.from([0]), b]))
export const octetString = (b: Buffer): Buffer => tlv(0x04, b)

/**
 * OBJECT IDENTIFIER，从点分字符串编。
 * 前两节合成一个字节（40*a+b），其余用 base-128 变长。
 */
export function oid(dotted: string): Buffer {
  const p = dotted.split('.').map(Number)
  const out: number[] = [40 * p[0]! + p[1]!]
  for (const n of p.slice(2)) {
    const chunk: number[] = []
    let v = n
    do { chunk.unshift(v & 0x7f); v >>>= 7 } while (v > 0)
    for (let i = 0; i < chunk.length - 1; i++) chunk[i]! |= 0x80
    out.push(...chunk)
  }
  return tlv(0x06, Buffer.from(out))
}

/**
 * UTCTime `YYMMDDHHMMSSZ`。
 *
 * **只对 1950–2049 有效**——2050 之后必须换 GeneralizedTime。
 * 我们的有效期是十年（2026→2036），落在范围内；
 * 这行注释是给把有效期改成三十年的那个人看的。
 */
export function utcTime(ms: number): Buffer {
  const d = new Date(ms)
  const p = (n: number): string => String(n).padStart(2, '0')
  const y = d.getUTCFullYear()
  if (y < 1950 || y > 2049) throw new Error(`UTCTime 只支持 1950–2049，收到 ${y}`)
  return tlv(0x17, Buffer.from(
    `${p(y % 100)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}`
    + `${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`, 'ascii'))
}
