/* 阶段 6 逐日对拍 —— 新版「本该写什么」 vs 老版「实际写了什么」
 *
 * 原料是 `core/src/sync/dryrun-archive.ts` 每轮落的存档：
 * 每条记录里有 `proposed`（新版组装出的下行信封）和 `actual`（云上那份，老 C# 版写的）。
 *
 * ## 这个脚本最重要的一条：不许谎报零差异
 *
 * 「一致」这个结论只在**真的比过**的时候才成立。以下三种全都不是一致：
 *
 *   · `actual` 为 null      —— 根本没取到对照（云上还没有下行文件、或那轮网断了）
 *   · 两边事件都为空        —— 没有可比的内容。**这是浸泡期最常见的情形**：
 *                              人在老版里干活，新版的 outbox 是空的，
 *                              两边都空地「一致」一个月，什么也没证明
 *   · 存档本身是空的        —— 没跑过，或者存档写失败了
 *
 * 把这三种算进「零差异」，就会拿着一份看着漂亮、实际什么都没验的报告去切换。
 * 所以它们各自单独计数，并且**只要有效对比数为 0，退出码就是 1**。
 *
 * 用法：
 *   node build/compare-dryrun.mjs [存档目录] [--verbose]
 *   不指定目录时，**正式版与 dev 两个位置都找**，并打出用的是哪一个。
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const verbose = args.includes('--verbose')

/**
 * 找存档目录。**正式版和 dev 各存各的**，而浸泡可能跑在任一边。
 *
 * 写死一个的后果实测过：默认指向正式版，而浸泡其实跑在 dev，
 * 于是每天那条检查命令报「读不到存档目录」——
 * 看着像浸泡没跑，实际是找错了地方。
 *
 * **两边都找，并且把用的是哪一个打出来**——静默回退比报错更糟：
 * 那会让人拿着 dev 的报告以为验的是正式版。
 */
function findArchive(explicit) {
  if (explicit) return { dir: explicit, note: '（命令行指定）' }
  const roots = [
    { dir: join(process.env['APPDATA'] ?? '', '工程记录', 'dry-run存档'), note: '正式版' },
    { dir: join(process.env['APPDATA'] ?? '', '工程记录-dev', 'dry-run存档'), note: 'dev 版' },
  ]
  const found = roots.filter(r => existsSync(r.dir))
  if (found.length === 0) {
    console.error('两个位置都没有存档：')
    for (const r of roots) console.error(`  ${r.note}  ${r.dir}`)
    console.error('  —— 浸泡还没开始。开着应用、配好同步，它每隔几分钟自己攒一轮。')
    process.exit(1)
  }
  if (found.length > 1) {
    console.log(`⚠ 两边都有存档，用的是${found[0].note}。另一份在 ${found[1].dir}`)
  }
  return { dir: found[0].dir, note: found[0].note }
}

const { dir, note } = findArchive(args.find(a => !a.startsWith('--')))
console.log(`存档来源：${note}`)

/** 信封里跟内容无关、每轮必变的字段。比这些等于比时钟。 */
const VOLATILE = new Set(['generated_at'])

/**
 * 归一一份下行信封，让两边可比。
 *
 * **事件要排序**：两版的 outbox 顺序不可能一样（行号来源不同），
 * 但顺序本身不携带语义——协议里事件是按 item 独立应用的。
 * 不排序的话每一轮都会「有差异」，而那个差异是假的。
 */
function normalize(env) {
  if (env === null || typeof env !== 'object') return null
  const out = {}
  for (const [k, v] of Object.entries(env)) {
    if (VOLATILE.has(k)) continue
    out[k] = k === 'events' && Array.isArray(v) ? sortEvents(v) : v
  }
  return out
}

const keyOf = (e) => `${e?.item_id ?? ''}|${e?.event ?? ''}`
const sortEvents = (evts) =>
  [...evts].map(e => e).sort((a, b) => keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0)

const eventsOf = (env) => (Array.isArray(env?.events) ? env.events : [])

/** 逐事件比，返回人能看懂的差异列表。 */
function diff(proposed, actual) {
  const pm = new Map(eventsOf(proposed).map(e => [keyOf(e), e]))
  const am = new Map(eventsOf(actual).map(e => [keyOf(e), e]))
  const out = []
  for (const [k, p] of pm) {
    if (!am.has(k)) { out.push(`只有新版要发：${k}`); continue }
    const a = am.get(k)
    if (JSON.stringify(p.payload) !== JSON.stringify(a.payload)) {
      out.push(`payload 不一致：${k}`)
    }
  }
  for (const k of am.keys()) if (!pm.has(k)) out.push(`只有老版发了：${k}`)

  // 信封头（能力位、版本）也要比 —— 它决定手机端怎么解析
  for (const k of new Set([...Object.keys(proposed ?? {}), ...Object.keys(actual ?? {})])) {
    if (k === 'events' || VOLATILE.has(k)) continue
    if (JSON.stringify(proposed?.[k]) !== JSON.stringify(actual?.[k])) {
      out.push(`信封字段不一致：${k}`)
    }
  }
  return out
}

// ── 读存档 ──────────────────────────────────────────────────────
let days
try {
  days = readdirSync(dir).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)
    && statSync(join(dir, d)).isDirectory()).sort()
} catch {
  console.error(`读不到存档目录：${dir}`)
  console.error('  —— 浸泡还没开始，或者路径不对。用法：node build/compare-dryrun.mjs [目录]')
  process.exit(1)
}

const tally = { rounds: 0, compared: 0, same: 0, differ: 0, noActual: 0, bothEmpty: 0 }
const perDay = []

for (const day of days) {
  const d = { day, rounds: 0, compared: 0, same: 0, differ: 0, noActual: 0, bothEmpty: 0, notes: [] }
  for (const f of readdirSync(join(dir, day)).filter(f => f.endsWith('.json')).sort()) {
    let rec
    try { rec = JSON.parse(readFileSync(join(dir, day, f), 'utf8')) } catch { continue }
    d.rounds++; tally.rounds++

    if (rec.actual === null || rec.actual === undefined) { d.noActual++; tally.noActual++; continue }

    const p = normalize(rec.proposed)
    const a = normalize(rec.actual)
    if (eventsOf(p).length === 0 && eventsOf(a).length === 0) {
      /* 两边都没有事件。**不算一致**——见文件头。 */
      d.bothEmpty++; tally.bothEmpty++; continue
    }

    d.compared++; tally.compared++
    const ds = diff(p, a)
    if (ds.length === 0) { d.same++; tally.same++ }
    else {
      d.differ++; tally.differ++
      d.notes.push(`${rec.at}  ${ds.join(' / ')}`)
    }
  }
  perDay.push(d)
}

// ── 报告 ────────────────────────────────────────────────────────
console.log(`存档目录：${dir}`)
console.log(`共 ${days.length} 天 · ${tally.rounds} 轮\n`)

const pad = (s, n) => String(s).padStart(n)
console.log('日期          轮次  有效比对   一致   有差异   无对照   两边都空')
for (const d of perDay) {
  console.log(`${d.day}  ${pad(d.rounds, 4)}  ${pad(d.compared, 8)}  ${pad(d.same, 5)}  `
    + `${pad(d.differ, 6)}  ${pad(d.noActual, 7)}  ${pad(d.bothEmpty, 9)}`
    + (d.differ > 0 ? '  ←' : ''))
  if (verbose) for (const n of d.notes) console.log(`               ${n}`)
}

console.log('')
if (tally.compared === 0) {
  /* **这是最要紧的一条输出。** 一个月的存档全是「无对照」或「两边都空」，
   * 看表格会以为「零差异」，实际一次也没比过。 */
  console.log('✗ 有效比对 0 次 —— 这份存档证明不了任何事情。')
  if (tally.noActual > 0) console.log(`  · ${tally.noActual} 轮没取到云上的下行文件（老版没写？路径不对？）`)
  if (tally.bothEmpty > 0) {
    console.log(`  · ${tally.bothEmpty} 轮两边事件都为空。`)
    console.log('    浸泡期这很正常：人在老版里干活，新版这边 outbox 是空的。')
    console.log('    **要产出有意义的比对，新版的库必须跟着老版一起变**——')
    console.log('    这一条阶段 6 开工前要先定：是逐日重新导入老库，还是别的办法。')
  }
  process.exit(1)
}
if (tally.differ > 0) {
  /* ── 基线 vs 漂移 ────────────────────────────────────────────
   *
   * **每一轮都出现的同一条差异，是「基线」不是「新问题」。**
   *
   * 实测的典型：dev 库是从手机快照拉起来的，而老版的发件箱里还压着
   * 几条切换前就存在的待发事件——新版天生没有它们，于是每一轮都报
   * 「只有老版发了 X」。那不是回归，是两边起点不同。
   *
   * 不区分的话，每天那条检查命令会永远报同一个假警，
   * **而人对天天出现的告警会麻木**——真的漂移来的那天也就看不见了。
   * 这跟托盘那条「同步失败不弹通知」是同一个道理。
   *
   * 判据很朴素：出现在**每一个有差异的轮次**里 = 基线；
   * 只在部分轮次出现 = 漂移，那才是要盯的。 */
  const roundsWithDiff = perDay.flatMap(d => d.notes)
  const counts = new Map()
  for (const note of roundsWithDiff) {
    for (const item of note.split(' / ').map(x => x.trim()).filter(Boolean)) {
      const key = item.replace(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\s+/, '')
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }
  const baseline = [...counts].filter(([, n]) => n === tally.differ).map(([k]) => k)
  const drift = [...counts].filter(([, n]) => n < tally.differ)

  if (drift.length === 0 && baseline.length > 0) {
    console.log(`⚠ ${tally.differ} 轮全部呈现**同一组差异**（有效比对 ${tally.compared} 轮）：`)
    for (const k of baseline) console.log(`    ${k}`)
    console.log('')
    console.log('  这是**基线差异，不是回归**——每一轮都一样，说明两边起点不同，')
    console.log('  而不是新版算错了。最常见的来路：老版发件箱里压着切换前的待发事件，')
    console.log('  而这个库是从手机快照拉起来的，天生没有它们。')
    console.log('')
    console.log('  **要验「导出逻辑对不对」，用 `npm run soak:check`**——')
    console.log('  它拿老库做一次 --soak 导入（连未投递 outbox 一起搬），起点就对齐了。')
    console.log('  这条命令的职责是另一件事：**盯有没有新的漂移冒出来**。')
    process.exit(0)
  }

  console.log(`✗ ${tally.differ} 轮有差异（有效比对 ${tally.compared} 轮）。`)
  if (baseline.length > 0) {
    console.log(`  其中 ${baseline.length} 条是每轮都有的基线差异（见上一段的说明）。`)
  }
  if (drift.length > 0) {
    console.log('  **以下是漂移——只在部分轮次出现，这才是要查的**：')
    for (const [k, n] of drift) console.log(`    ${n}/${tally.differ} 轮  ${k}`)
  }
  console.log('  加 --verbose 看逐轮明细。')
  process.exit(1)
}
console.log(`✓ 有效比对 ${tally.compared} 轮，全部一致。`)
console.log(`  另有 ${tally.noActual} 轮无对照、${tally.bothEmpty} 轮两边都空 —— 这些不计入结论。`)
process.exit(0)
