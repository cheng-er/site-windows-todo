/* 浸泡基准离线验证 —— 不连云盘，也能证明「新版本该写什么」对不对
 *
 *   node --experimental-strip-types build/soak-check.ts [存档目录]
 *
 * ## 它凭什么不用连云盘
 *
 * 阶段 6 的对拍是「新版本该写什么 vs 老版实际写了什么」。
 * **后者已经在试跑存档里了**（每轮都记了云上那份 `下行.json`）。
 * 前者是纯计算——`buildDownlink` 只读库，不碰网络。
 *
 * 所以：拿老库做一次 `--soak` 导入（连未投递 outbox 一起搬），
 * 在那个库上组一次下行，和存档里的 `actual` 比。**全程离线。**
 *
 * ## 它证明的是什么、不是什么
 *
 * **是**：新版的导出逻辑，对着同一批待发变更，算出的结果和老版一致。
 * **不是**：真同步能跑通。那还要真连云盘、真写、真让手机收到。
 */

import { mkdtempSync, rmSync, readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { openDb } from '../core/src/db.ts'
import { buildDownlink } from '../core/src/sync/export.ts'
import { FELL_BACK_TO_DEV_WARN, findArchiveDir, printArchiveMissing } from './archive-dir.mjs'

const OLD_DB = 'D:/CCSwitch/claude/site-windows/data/console.db'
const found = findArchiveDir({ explicit: process.argv[2] })
if (!found.dir) {
  printArchiveMissing()
  process.exit(1)
}
const ARCHIVE = found.dir
console.log(`存档来源：${found.note}`)
if (found.fellBackToDev) console.log(FELL_BACK_TO_DEV_WARN)

/** 从存档里挑**最近一轮取到了对照**的记录。没有对照的轮次比不了。 */
function latestWithActual(): { at: string; actual: Record<string, unknown> } | null {
  if (!existsSync(ARCHIVE)) return null
  const days = readdirSync(ARCHIVE).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse()
  for (const d of days) {
    for (const f of readdirSync(join(ARCHIVE, d)).filter(x => x.endsWith('.json')).sort().reverse()) {
      const r = JSON.parse(readFileSync(join(ARCHIVE, d, f), 'utf8')) as
        { at: string; actual: Record<string, unknown> | null }
      if (r.actual) return { at: r.at, actual: r.actual }
    }
  }
  return null
}

const ref = latestWithActual()
if (!ref) {
  console.error(`存档里没有带对照的轮次：${ARCHIVE}`)
  console.error('  —— 试跑至少要成功连上一次云盘，才会把云上的 下行.json 记下来。')
  process.exit(1)
}

const dir = mkdtempSync(join(tmpdir(), 'soak-check-'))
const soakDb = join(dir, 'soak.db')
try {
  console.log('用 --soak 重新导一份老库…')
  execFileSync(process.execPath, ['core/import/import.mjs', OLD_DB, soakDb, '--soak'],
    { stdio: ['ignore', 'pipe', 'pipe'] })

  const db = openDb(soakDb)
  const pending = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_outbox WHERE delivered = 0')!.n
  console.log(`  搬入未投递 outbox：${pending} 条`)

  /* 能力位照存档里那一份 —— 那是真手机报上来的，
   * 用默认值的话门控行为可能和真实那一轮不同。 */
  const caps = (ref.actual['capabilities'] ?? {}) as Record<string, boolean>
  const built = buildDownlink({
    db,
    nowMs: () => Date.now(),
    caps: {
      canonicalThreeTypes: caps['canonical_three_types'] ?? true,
      canonicalThreeStatuses: caps['canonical_three_statuses'] ?? true,
      fieldPresence: caps['field_presence'] ?? true,
      tombstones: caps['tombstones'] ?? true,
    },
  })
  db.close()

  const key = (e: { item_id?: string; event?: string }): string => `${e.item_id ?? ''}|${e.event ?? ''}`
  const mine = new Map((built.envelope.events as { item_id: string; event: string; payload: unknown }[])
    .map(e => [key(e), e]))
  const theirs = new Map(((ref.actual['events'] ?? []) as { item_id: string; event: string; payload: unknown }[])
    .map(e => [key(e), e]))

  console.log(`\n对照来自 ${ref.at}（云上那份，老版写的）`)
  console.log(`  新版本该发 ${mine.size} 条 · 老版实际发了 ${theirs.size} 条\n`)

  const onlyMine = [...mine.keys()].filter(k => !theirs.has(k))
  const onlyTheirs = [...theirs.keys()].filter(k => !mine.has(k))
  const both = [...mine.keys()].filter(k => theirs.has(k))
  const payloadDiff = both.filter(k =>
    JSON.stringify(mine.get(k)?.payload) !== JSON.stringify(theirs.get(k)?.payload))

  for (const k of onlyMine) console.log(`  只有新版要发   ${k}`)
  for (const k of onlyTheirs) console.log(`  只有老版发了   ${k}`)
  for (const k of payloadDiff) {
    console.log(`  payload 不一致 ${k}`)
    console.log(`     新版 ${JSON.stringify(mine.get(k)?.payload)}`)
    console.log(`     老版 ${JSON.stringify(theirs.get(k)?.payload)}`)
  }

  if (theirs.size === 0 && mine.size === 0) {
    /* **两边都空不算一致。** 和 `compare-dryrun.mjs` 同一条规矩：
     * 「比过了，一样」和「根本没得比」必须分开报。 */
    console.log('  ✗ 两边都是空的 —— 这一轮证明不了任何事情')
    process.exit(1)
  }
  if (onlyMine.length || onlyTheirs.length || payloadDiff.length) {
    console.log(`\n✗ 有差异：只有新版 ${onlyMine.length} · 只有老版 ${onlyTheirs.length}`
      + ` · payload 不一致 ${payloadDiff.length}`)
    process.exit(1)
  }
  console.log(`\n✓ ${both.length} 条事件逐条一致（事件名 · item · payload 全对上）`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
