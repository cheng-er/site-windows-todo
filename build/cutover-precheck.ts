/* 切换前只读体检
 *
 *   node --experimental-strip-types build/cutover-precheck.ts [库路径]
 *
 * 默认 `%APPDATA%\工程记录\data.db`。
 * 把 db + wal 拷到临时目录再打开，原库不开写句柄。用完删副本。
 * **只摆事实，不说「可以切换了」。** 写闸判据走 write-gate.ts，这里不另写一份。
 */

import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { openDb } from '../core/src/db.ts'
import { lockedDryRunOnly, writeGateLock } from '../core/src/sync/write-gate.ts'

const yn = (v: unknown): string => (v ? '有' : '无')

const src = process.argv[2]
  ?? join(process.env['APPDATA'] ?? '', '工程记录', 'data.db')

if (!existsSync(src)) {
  console.error(`找不到库：${src}`)
  process.exit(1)
}

const dir = mkdtempSync(join(tmpdir(), 'cutover-precheck-'))
const copy = join(dir, basename(src))

try {
  copyFileSync(src, copy)
  for (const suf of ['-wal', '-shm'] as const) {
    if (existsSync(src + suf)) copyFileSync(src + suf, copy + suf)
  }

  const db = openDb(copy, { readonly: true })
  try {
    db.exec('PRAGMA query_only = ON')

    const n = (sql: string): number => Number(db.get<{ n: number }>(sql)?.n ?? 0)
    const meta = (k: string): string | undefined =>
      db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', k)?.v

    const items = n('SELECT COUNT(*) AS n FROM items')
    const outbox = n('SELECT COUNT(*) AS n FROM sync_outbox')
    const undelivered = n('SELECT COUNT(*) AS n FROM sync_outbox WHERE delivered = 0')
    const pending = meta('sync_pending_downlink_v1')
    const soak = meta('soak_import_at_ms')
    const cutover = meta('cutover_import_at_ms')

    let stored = true
    const rawSettings = meta('sync_settings')
    if (rawSettings) {
      try {
        const parsed = JSON.parse(rawSettings) as { dryRunOnly?: unknown }
        if (typeof parsed.dryRunOnly === 'boolean') stored = parsed.dryRunOnly
      } catch { /* 坏配置当默认 true，和 loadSettings 一样 */ }
    }

    const lock = writeGateLock(db)
    const lockHow = lock === 'soak' ? '结构强制（浸泡标记）'
      : lock === 'no-cutover' ? '结构强制（尚未导入老库）'
        : '配置决定'
    const dryRun = lockedDryRunOnly(db, stored)

    console.log(`库：${src}`)
    console.log(`事项：${items} 条`)
    console.log(`sync_outbox：总 ${outbox} 行 / 未送达 ${undelivered} 行`)
    console.log(`pending delivery：${yn(pending)}`)
    console.log(`soak_import_at_ms：${yn(soak)}`)
    console.log(`cutover_import_at_ms：${yn(cutover)}`)
    console.log(`写闸：${dryRun ? '只试跑，不写云盘' : '会写云盘'}（${lockHow}）`)
  } finally {
    db.close()
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
