/* 远程会话 —— 口令哈希 · 会话票 · CSRF 票
 *
 * 裁定见 §10.5.2 / §10.5.3。
 *
 * ## 为什么是 scrypt 而不是 argon2
 *
 * npm 上那个 `argon2` 是 node-gyp 原生扩展，会破**零第三方原生模块**
 * 这条地基——`node:sqlite` 当初就是为它选的。为一个口令哈希把
 * `electron-rebuild` 那套请回来，代价完全不成比例。
 *
 * `crypto.scrypt` 是 Node 内置，单用户局域网应用把参数给足完全够。
 *
 * ## 存法是不对称的，这个不对称本身就是「两个口令必须分开」的证明
 *
 *   · **远程口令存哈希**（这里）—— 服务端只需验证，不需还原；
 *   · **云盘口令存可逆密文**（`main/src/sync-settings.ts`）—— WebDAV Basic 要原文。
 *
 * 同一个口令不可能同时满足这两种存法。所以它们必须是两个东西。
 */

import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

/* 参数。N=2^15 在这台机器上约 100ms 一次——
 * 对单用户登录无感，对暴力破解是三个数量级的成本。 */
const N = 32768
const KEYLEN = 32
const SALT_LEN = 16

/** `scrypt$N$salt_b64$hash_b64` */
export async function hashPassword(plain: string): Promise<string> {
  const salt = randomBytes(SALT_LEN)
  const key = await scryptAsync(plain, salt)
  return `scrypt$${N}$${salt.toString('base64')}$${key.toString('base64')}`
}

/**
 * 验口令。**恒定时间比较**——用 `===` 的话，
 * 逐字节提前返回会泄漏「前几位对了」，那足以把暴力破解降到线性。
 */
export async function verifyPassword(plain: string, stored: string): Promise<boolean> {
  const parts = stored.split('$')
  if (parts.length !== 4 || parts[0] !== 'scrypt') return false
  const n = Number(parts[1])
  if (!Number.isInteger(n) || n < 1024 || n > 1 << 20) return false
  let salt: Buffer, want: Buffer
  try {
    salt = Buffer.from(parts[2]!, 'base64')
    want = Buffer.from(parts[3]!, 'base64')
  } catch { return false }
  if (want.length === 0) return false

  const got = await scryptAsync(plain, salt, want.length, n)
  return got.length === want.length && timingSafeEqual(got, want)
}

/** `scrypt` 是回调式的。**不用 `scryptSync`**：它会把 main 卡住 100ms，界面会顿。 */
function scryptAsync(plain: string, salt: Buffer, len = KEYLEN, n = N): Promise<Buffer> {
  return new Promise((res, rej) => {
    /* `maxmem` 要跟着 N 抬：默认 32MB，N=2^15 时 128*N*r 正好顶到上限，
     * 不给就会报一个和口令毫无关系的 `memory limit exceeded`。 */
    scrypt(plain, salt, len, { N: n, maxmem: 256 * 1024 * 1024 }, (e, key) => {
      if (e) rej(e); else res(key)
    })
  })
}

/* ── 会话 ─────────────────────────────────────────────────── */

export interface Session {
  id: string
  /** CSRF 票。写请求要在头里带上它，光有 cookie 不够。 */
  csrf: string
  createdMs: number
  lastSeenMs: number
  /** 从哪个 IP 登进来的。给「远程状态可见」用。 */
  peer: string
}

/** 会话有效期：12 小时不动就过期。工地一天用下来不用重登，隔夜要重登。 */
const TTL_MS = 12 * 60 * 60_000
/** 同时最多几个会话。多了就把最旧的挤掉——单人用，不需要几十个。 */
const MAX_SESSIONS = 8

export class SessionStore {
  readonly #map = new Map<string, Session>()

  create(peer: string, nowMs: number): Session {
    this.#sweep(nowMs)
    if (this.#map.size >= MAX_SESSIONS) {
      let oldestKey = ''
      let oldest = Infinity
      for (const [k, s] of this.#map) if (s.lastSeenMs < oldest) { oldest = s.lastSeenMs; oldestKey = k }
      if (oldestKey) this.#map.delete(oldestKey)
    }
    const s: Session = {
      id: randomBytes(32).toString('base64url'),
      csrf: randomBytes(24).toString('base64url'),
      createdMs: nowMs, lastSeenMs: nowMs, peer,
    }
    this.#map.set(s.id, s)
    return s
  }

  /** 取会话并续期。过期的当作不存在。 */
  touch(id: string | undefined, nowMs: number): Session | null {
    const s = this.get(id, nowMs)
    if (s) s.lastSeenMs = nowMs
    return s
  }

  /** 检查会话但不续期；SSE 广播与心跳不能延长登录。 */
  get(id: string | undefined, nowMs: number): Session | null {
    if (!id) return null
    const s = this.#map.get(id)
    if (!s) return null
    if (nowMs - s.lastSeenMs > TTL_MS) { this.#map.delete(id); return null }
    return s
  }

  revoke(id: string): void { this.#map.delete(id) }
  /** 关掉远程时用：**所有会话立刻作废**。 */
  revokeAll(): void { this.#map.clear() }

  list(nowMs: number): Session[] {
    this.#sweep(nowMs)
    return [...this.#map.values()]
  }

  #sweep(nowMs: number): void {
    for (const [k, s] of this.#map) if (nowMs - s.lastSeenMs > TTL_MS) this.#map.delete(k)
  }
}

/**
 * 恒定时间比字符串。CSRF 票用。
 *
 * 长度不同直接 false 是可以的——长度本来就不是秘密。
 */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}
