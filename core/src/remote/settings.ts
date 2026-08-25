/* 远程访问的配置 —— 默认关闭，口令存哈希
 *
 * 与云盘配置**刻意分开存**（不同的 meta 键、不同的存法）。
 * 这个不对称本身就是「两个口令必须是两个东西」的工程证明：
 *
 *   · 远程口令存 **scrypt 哈希** —— 服务端只需验证，不需还原；
 *   · 云盘口令存 **可逆密文** —— WebDAV Basic 认证要原文。
 *
 * 一个口令不可能同时满足这两种存法。
 */

import type { Db } from '../db.ts'
import { hashPassword } from './session.ts'

export interface RemoteSettings {
  /** **默认 false**。开启是显式动作（§2.2 定的两条之一）。 */
  enabled: boolean
  port: number
  /** scrypt 串。空 = 还没设口令，那时**不允许开启**。 */
  passwordHash: string
}

export const DEFAULT_REMOTE: RemoteSettings = {
  enabled: false,
  /* 8443 而不是 443：443 在 Windows 上要管理员权限，
   * 而这个应用**不该需要管理员权限**——需要了就会有人用管理员跑它。 */
  port: 8443,
  passwordHash: '',
}

const KEY = 'remote_settings'

export function loadRemote(db: Db): RemoteSettings {
  const row = db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', KEY)
  const base = { ...DEFAULT_REMOTE }
  if (row?.v) {
    try { Object.assign(base, JSON.parse(row.v) as Partial<RemoteSettings>) }
    catch { /* 坏了用默认值：**默认是关闭**，坏配置不会把端口打开 */ }
  }
  return base
}

export function saveRemote(db: Db, s: RemoteSettings): void {
  db.run('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
    KEY, JSON.stringify(s))
}

/** 设口令。**存进去的是哈希，明文不落任何地方。** */
export async function setRemotePassword(db: Db, plain: string): Promise<void> {
  const s = loadRemote(db)
  if (!plain) {
    /* 清口令 = 同时强制关闭远程。**没有口令的开放端口不能存在。** */
    saveRemote(db, { ...s, passwordHash: '', enabled: false })
    return
  }
  saveRemote(db, { ...s, passwordHash: await hashPassword(plain) })
}

/** 能不能开。**没设口令一律不能开** —— 这条不给界面商量的余地。 */
export const canEnable = (s: RemoteSettings): boolean => !!s.passwordHash
