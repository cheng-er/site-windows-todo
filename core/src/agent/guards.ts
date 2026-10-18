import { createHash, timingSafeEqual } from 'node:crypto'

export const isLoopback = (peer: string | undefined): boolean =>
  peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1'

export const hostAllowed = (host: string | undefined, port: number): boolean =>
  host === `127.0.0.1:${port}` || host === `localhost:${port}`

export const originAbsent = (origin: string | undefined): boolean => origin === undefined
const digest = (s: string) => createHash('sha256').update(s).digest()

/** 先散列为固定长度，再常数时间比较；错误长度也不走普通字符串比较。 */
export function tokenMatches(authorization: string | undefined, token: string): boolean {
  return timingSafeEqual(digest(authorization ?? ''), digest(`Bearer ${token}`))
}
