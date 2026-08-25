/* 自签证书 —— 生成一次、持久化，不做「首次指纹核对」那套仪式
 *
 * 裁定（§10.5.2）：**强制 HTTPS，不提供 HTTP 模式。**
 * 理由不是加密本身，是 **`Secure` cookie 属性必须有 HTTPS**——没它 session cookie 就是裸的。
 *
 * 证书生成一次、存下来。用户点过一次浏览器例外就记住了；
 * **证书变了会重新报警，那才是真正起作用的 MITM 信号**。
 * 所以「首次连接核对指纹」那一步被裁掉了：没人会真去比对十六进制串，
 * 那是仪式不是防护。指纹在设置页显示，想核对的人能核对。
 */

import { createPrivateKey, createPublicKey, generateKeyPairSync, createHash, randomBytes, sign } from 'node:crypto'
import { bitString, bool, context, explicit, int, octetString, oid, printable, raw, seq, set, utcTime } from './der.ts'

export interface SelfSigned {
  /** PEM 私钥 */
  key: string
  /** PEM 证书 */
  cert: string
  /** SHA-256 指纹，冒号分隔大写十六进制——和浏览器显示的一致 */
  fingerprint: string
  /** 证书里写了哪些名字（IP / DNS）。换网之后要拿它比对。 */
  names: string[]
  notAfterMs: number
}

const OID_CN = '2.5.4.3'
const OID_ECDSA_SHA256 = '1.2.840.10045.4.3.2'
const OID_BASIC_CONSTRAINTS = '2.5.29.19'
const OID_KEY_USAGE = '2.5.29.15'
const OID_EXT_KEY_USAGE = '2.5.29.37'
const OID_SERVER_AUTH = '1.3.6.1.5.5.7.3.1'
const OID_SAN = '2.5.29.17'

/** 十年。够长到不用管，又落在 UTCTime 的 1950–2049 里。 */
const TEN_YEARS_MS = 10 * 365 * 24 * 3600_000

/**
 * 造一张自签服务器证书。
 *
 * @param ips 要写进 SAN 的 IP。**必须包含用户实际连的那个**——
 *            现代浏览器完全忽略 CN，只看 SAN；漏了就是「证书对不上」，
 *            而那个报错和「不受信任」长得不一样，会让人以为是别的问题。
 */
export function makeSelfSigned(ips: string[], nowMs: number): SelfSigned {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const spki = publicKey.export({ type: 'spki', format: 'der' })

  const uniq = [...new Set(['127.0.0.1', ...ips])]
  const names = ['localhost', ...uniq]

  const algo = seq(oid(OID_ECDSA_SHA256))
  /* CN 用 ASCII。**PrintableString 装不下中文**，而这个字段现代浏览器
   * 根本不看（只看 SAN），没必要为它换成 UTF8String 冒兼容风险。 */
  const name = seq(set(seq(oid(OID_CN), printable('gongcheng-jilu'))))

  const notBefore = nowMs - 24 * 3600_000        // 往前挪一天，容忍两端时钟偏差
  const notAfter = nowMs + TEN_YEARS_MS

  const tbs = seq(
    explicit(0, int(2)),                          // version v3
    int(randomBytes(16)),                         // serialNumber
    algo,
    name,                                         // issuer == subject（自签）
    seq(utcTime(notBefore), utcTime(notAfter)),
    name,
    raw(Buffer.from(spki)),
    explicit(3, seq(
      // basicConstraints: CA:FALSE，critical
      seq(oid(OID_BASIC_CONSTRAINTS), bool(true), octetString(seq(bool(false)))),
      // keyUsage: digitalSignature + keyEncipherment，critical
      seq(oid(OID_KEY_USAGE), bool(true), octetString(bitStringBits([0, 2]))),
      // extKeyUsage: serverAuth
      seq(oid(OID_EXT_KEY_USAGE), octetString(seq(oid(OID_SERVER_AUTH)))),
      // subjectAltName
      seq(oid(OID_SAN), octetString(seq(...names.map(sanEntry)))),
    )),
  )

  const sig = sign('sha256', tbs, privateKey)
  const der = seq(tbs, algo, bitString(sig))

  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    cert: toPem(der, 'CERTIFICATE'),
    fingerprint: fingerprintOf(der),
    names,
    notAfterMs: notAfter,
  }
}

/** SAN 里 DNS 是 `[2]`、IP 是 `[7]`（IPv4 四个字节）。 */
function sanEntry(n: string): Buffer {
  const p = n.split('.')
  const isIpv4 = p.length === 4 && p.every(x => /^\d+$/.test(x) && Number(x) <= 255)
  return isIpv4
    ? context(7, Buffer.from(p.map(Number)))
    : context(2, Buffer.from(n, 'ascii'))
}

/**
 * keyUsage 是个 BIT STRING，位从**最高位**数起。
 * bit 0 = digitalSignature，bit 2 = keyEncipherment。
 * 尾部未用位数要如实填，填错的话有的解析器会报格式错。
 */
function bitStringBits(bits: number[]): Buffer {
  const maxBit = Math.max(...bits)
  const nBytes = Math.floor(maxBit / 8) + 1
  const buf = Buffer.alloc(nBytes)
  for (const b of bits) buf[Math.floor(b / 8)]! |= 0x80 >> (b % 8)
  const unused = nBytes * 8 - (maxBit + 1)
  return Buffer.concat([Buffer.from([0x03, nBytes + 1, unused]), buf])
}

function toPem(der: Buffer, label: string): string {
  const b64 = der.toString('base64').replace(/(.{64})/g, '$1\n')
  return `-----BEGIN ${label}-----\n${b64}${b64.endsWith('\n') ? '' : '\n'}-----END ${label}-----\n`
}

function fingerprintOf(der: Buffer): string {
  const h = createHash('sha256').update(der).digest('hex').toUpperCase()
  return (h.match(/../g) ?? []).join(':')
}

/** 存下来的证书还能不能用：没过期、且覆盖了现在要绑的 IP。 */
export function certUsable(c: SelfSigned | null, ips: string[], nowMs: number): boolean {
  if (!c) return false
  if (nowMs > c.notAfterMs - 30 * 24 * 3600_000) return false     // 剩不到一个月就换
  return ips.every(ip => c.names.includes(ip))
}

/** 私钥能不能读回来。存档坏了要能看出来，而不是在握手时才炸。 */
export function keyLoadable(pem: string): boolean {
  try { createPublicKey(createPrivateKey(pem)); return true } catch { return false }
}
